// Unit tests for the fail-closed master.key guard (src/modules/catalog).
// Every case uses an isolated temp dir; an invalid existing key must never be overwritten.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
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
