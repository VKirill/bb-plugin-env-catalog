// Unit tests for the fail-closed master.key guard (src/modules/catalog).
// Every case uses an isolated temp dir; an invalid existing key must never be overwritten.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  MASTER_KEY_BYTES,
  MasterKeyError,
  loadOrCreateMasterKey,
} from "../src/modules/catalog/server/repositories/master-key.ts";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ec-key-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    // Temp-only scratch under os.tmpdir(); safe to remove recursively.
    rmSync(dir, { recursive: true, force: true });
  }
});

function spyLogger() {
  const logs = { info: [] as string[], warn: [] as string[], error: [] as string[] };
  return {
    logs,
    logger: {
      info: (m: string) => logs.info.push(m),
      warn: (m: string) => logs.warn.push(m),
      error: (m: string) => logs.error.push(m),
    },
  };
}

test("missing file creates a 32-byte key with 0600 permissions (non-Windows)", () => {
  const dir = tempDir();
  const keyPath = join(dir, "nested", "master.key");
  const { logs, logger } = spyLogger();
  const key = loadOrCreateMasterKey(keyPath, logger);
  assert.equal(key.length, MASTER_KEY_BYTES);
  assert.deepEqual(readFileSync(keyPath), key);
  assert.match(logs.info.join("\n"), /Created new 32-byte master\.key/);
  if (process.platform !== "win32") {
    assert.equal(statSync(keyPath).mode & 0o777, 0o600);
  }
});

test("existing valid 32-byte key is reused unchanged", () => {
  const dir = tempDir();
  const keyPath = join(dir, "master.key");
  const original = Buffer.alloc(32, 7);
  writeFileSync(keyPath, original);
  const { logs, logger } = spyLogger();
  const key = loadOrCreateMasterKey(keyPath, logger);
  assert.deepEqual(key, original);
  assert.deepEqual(readFileSync(keyPath), original);
  assert.match(logs.info.join("\n"), /Loaded existing 32-byte master\.key/);
  assert.equal(logs.error.length, 0);
});

for (const size of [0, 16, 64]) {
  test(`existing ${size}-byte key throws MasterKeyError and is left untouched`, () => {
    const dir = tempDir();
    const keyPath = join(dir, "master.key");
    const original = Buffer.alloc(size, 3);
    writeFileSync(keyPath, original);
    const { logs, logger } = spyLogger();
    assert.throws(
      () => loadOrCreateMasterKey(keyPath, logger),
      (err: unknown) => {
        assert.ok(err instanceof MasterKeyError);
        assert.match((err as Error).message, /expected 32 bytes/);
        assert.match((err as Error).message, /Refusing to overwrite/);
        return true;
      },
    );
    assert.deepEqual(readFileSync(keyPath), original);
    assert.match(logs.error.join("\n"), /Refusing to overwrite invalid master\.key/);
    // No key material in logs: neither raw filler detection nor hex/base64 of the bytes.
    const allLogs = [...logs.info, ...logs.warn, ...logs.error].join("\n");
    assert.equal(allLogs.includes(original.toString("hex")), size === 0);
    assert.equal(allLogs.includes(original.toString("base64")), size === 0);
  });
}

test("a directory at keyPath throws and is left untouched", () => {
  const dir = tempDir();
  const keyPath = join(dir, "master.key");
  mkdirSync(keyPath);
  const { logs, logger } = spyLogger();
  assert.throws(() => loadOrCreateMasterKey(keyPath, logger));
  assert.ok(statSync(keyPath).isDirectory());
  assert.match(logs.error.join("\n"), /Failed to read master\.key/);
});

// Child processes load master-key.ts on their own. Each child imports the module, prints "ready",
// then waits for one line on stdin before calling loadOrCreateMasterKey. The parent sends "go" only
// after every child reported ready, so the calls overlap without busy-waiting. Children print only
// a SHA-256 digest of the key, never the key itself.
const MODULE_URL = pathToFileURL(
  join(import.meta.dirname, "..", "src", "modules", "catalog", "server", "repositories", "master-key.ts"),
).href;
const CHILD_SCRIPT = `
const [keyPath] = process.argv.slice(-1);
const { loadOrCreateMasterKey } = await import(${JSON.stringify(MODULE_URL)});
const { createHash } = await import("node:crypto");
process.stdout.write("ready\\n");
await new Promise((resolve) => process.stdin.once("data", resolve));
process.stdin.pause();
try {
  const key = loadOrCreateMasterKey(keyPath);
  process.stdout.write(JSON.stringify({ ok: true, length: key.length, digest: createHash("sha256").update(key).digest("hex") }));
} catch (err) {
  process.stdout.write(JSON.stringify({ ok: false, name: String(err && err.name), error: String(err && err.message) }));
}
`;

type ChildResult = { ok: boolean; length?: number; digest?: string; name?: string; error?: string };
type Child = { ready: Promise<void>; go: () => void; result: Promise<ChildResult> };

function startChild(keyPath: string, timeoutMs = 60_000): Child {
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", CHILD_SCRIPT, "--", keyPath],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  let out = "";
  let err = "";
  let markReady!: () => void;
  const ready = new Promise<void>((resolve) => (markReady = resolve));
  const result = new Promise<ChildResult>((resolve, reject) => {
    // A load that blocks (e.g. on a FIFO) must fail the test instead of hanging it.
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`child did not finish within ${timeoutMs} ms (blocked?): ${out} ${err}`));
    }, timeoutMs);
    child.stdout.on("data", (d) => {
      out += d;
      if (out.startsWith("ready\n")) markReady();
    });
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`child exited with ${code}: ${err}`));
      try {
        resolve(JSON.parse(out.slice("ready\n".length)) as ChildResult);
      } catch {
        reject(new Error(`child printed no result: ${out} ${err}`));
      }
    });
  });
  // Surface an early exit (before "ready") through `ready` as well.
  const readyOrFail = Promise.race([ready, result.then(() => {})]);
  return { ready: readyOrFail, go: () => child.stdin.end("go\n"), result };
}

test("concurrent startups against a missing key all obtain the same published 32-byte key", { timeout: 180_000 }, async () => {
  const ROUNDS = 6;
  const PROCESSES = 6;
  for (let round = 0; round < ROUNDS; round++) {
    const dir = tempDir();
    const keyDir = join(dir, "plugins", "env-catalog");
    const keyPath = join(keyDir, "master.key");
    const children = Array.from({ length: PROCESSES }, () => startChild(keyPath));
    // Barrier: release every child only after all of them have imported the module.
    await Promise.all(children.map((c) => c.ready));
    for (const c of children) c.go();
    const results = await Promise.all(children.map((c) => c.result));
    assert.deepEqual(results.filter((r) => !r.ok), [], `round ${round}: every process must load the key`);
    const onDisk = readFileSync(keyPath);
    assert.equal(onDisk.length, MASTER_KEY_BYTES);
    const expected = createHash("sha256").update(onDisk).digest("hex");
    for (const r of results) {
      assert.equal(r.length, MASTER_KEY_BYTES);
      assert.equal(r.digest, expected, `round ${round}: a process obtained a different key`);
    }
    // No temporary key files are left next to master.key.
    assert.deepEqual(readdirSync(keyDir), ["master.key"]);
  }
});

// A named pipe without a writer at keyPath must fail startup instead of blocking it. The load runs
// in a child with a kill timeout, so a regression fails this test rather than hanging the suite.
test(
  "a named pipe at keyPath fails closed without blocking and is left untouched (macOS/Linux)",
  { skip: process.platform === "win32" ? "no filesystem FIFOs on Windows" : false, timeout: 60_000 },
  async () => {
    const dir = tempDir();
    const keyPath = join(dir, "master.key");
    execFileSync("mkfifo", ["-m", "600", keyPath]);
    const child = startChild(keyPath, 15_000);
    await child.ready;
    child.go();
    const result = await child.result;
    assert.equal(result.ok, false);
    assert.equal(result.name, "MasterKeyError");
    assert.match(result.error ?? "", /expected a regular 32-byte file, found a named pipe/);
    assert.ok(lstatSync(keyPath).isFIFO(), "the FIFO must not be replaced");
    assert.deepEqual(readdirSync(dir), ["master.key"]);
  },
);

test("a named pipe at keyPath logs the file type without key material (in-process, macOS/Linux)", {
  skip: process.platform === "win32" ? "no filesystem FIFOs on Windows" : false,
}, () => {
  const dir = tempDir();
  const keyPath = join(dir, "master.key");
  execFileSync("mkfifo", ["-m", "600", keyPath]);
  const { logs, logger } = spyLogger();
  // Safe in-process only because the child test above proves the call does not block.
  assert.throws(() => loadOrCreateMasterKey(keyPath, logger), MasterKeyError);
  assert.match(logs.error.join("\n"), /Failed to read master\.key at .*: not a regular file \(named pipe\)/);
  assert.deepEqual(logs.info, []);
  assert.ok(lstatSync(keyPath).isFIFO());
});
