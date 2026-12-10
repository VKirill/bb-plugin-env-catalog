// Unit tests for the fail-closed master.key guard (src/modules/catalog).
// Every case uses an isolated temp dir; an invalid existing key must never be overwritten.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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

// Several processes start at the same moment against a missing master.key. Each one must load the
// same 32-byte key: none may see a partially written file and fail as "corrupted", and the
// published key must never be replaced. Children print only a SHA-256 digest, never the key.
const MODULE_URL = pathToFileURL(
  join(import.meta.dirname, "..", "src", "modules", "catalog", "server", "repositories", "master-key.ts"),
).href;
const CHILD_SCRIPT = `
const [keyPath, startAt] = process.argv.slice(-2);
const { loadOrCreateMasterKey } = await import(${JSON.stringify(MODULE_URL)});
const { createHash } = await import("node:crypto");
while (Date.now() < Number(startAt)) {}
try {
  const key = loadOrCreateMasterKey(keyPath);
  process.stdout.write(JSON.stringify({ ok: true, length: key.length, digest: createHash("sha256").update(key).digest("hex") }));
} catch (err) {
  process.stdout.write(JSON.stringify({ ok: false, error: String(err && err.message) }));
}
`;

type ChildResult = { ok: boolean; length?: number; digest?: string; error?: string };

function runChild(keyPath: string, startAt: number): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", CHILD_SCRIPT, "--", keyPath, String(startAt)],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`child exited with ${code}: ${err}`));
      try {
        resolve(JSON.parse(out) as ChildResult);
      } catch {
        reject(new Error(`child printed no result: ${out} ${err}`));
      }
    });
  });
}

test("concurrent startups against a missing key all obtain the same published 32-byte key", { timeout: 180_000 }, async () => {
  const ROUNDS = 6;
  const PROCESSES = 6;
  for (let round = 0; round < ROUNDS; round++) {
    const dir = tempDir();
    const keyDir = join(dir, "plugins", "env-catalog");
    const keyPath = join(keyDir, "master.key");
    // Children busy-wait until the same instant so their create attempts overlap.
    const startAt = Date.now() + 1500;
    const results = await Promise.all(Array.from({ length: PROCESSES }, () => runChild(keyPath, startAt)));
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
