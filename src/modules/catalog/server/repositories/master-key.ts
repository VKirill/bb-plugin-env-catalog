import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const MASTER_KEY_BYTES = 32;

export interface MasterKeyLogger {
  info?(message: string): void;
  warn?(message: string): void;
  error?(message: string): void;
}

export class MasterKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MasterKeyError";
  }
}

function errorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.length > 0 ? code : "UNKNOWN";
}

function isErrno(err: unknown, code: string): boolean {
  return (err as { code?: unknown } | null)?.code === code;
}

function validateKey(buf: Buffer, keyPath: string, log?: MasterKeyLogger): Buffer {
  if (buf.length === MASTER_KEY_BYTES) {
    log?.info?.(`[master-key] Loaded existing 32-byte master.key from ${keyPath}`);
    return buf;
  }
  log?.error?.(
    `[master-key] Refusing to overwrite invalid master.key at ${keyPath} (expected 32 bytes, found ${buf.length})`,
  );
  throw new MasterKeyError(
    `Invalid master.key at ${keyPath}: expected ${MASTER_KEY_BYTES} bytes, found ${buf.length} bytes. ` +
      `Refusing to overwrite the existing file to protect encrypted records. ` +
      `Restore a valid 32-byte master.key or remove it intentionally before restarting.`,
  );
}

/**
 * Load the AES-256 master key, creating it only when it is absent.
 *
 * Fail-closed: an existing file with a wrong length, or a path that cannot
 * be read for a reason other than ENOENT, is never overwritten. Overwriting
 * would silently orphan every record encrypted with the previous key.
 */
export function loadOrCreateMasterKey(keyPath: string, log?: MasterKeyLogger): Buffer {
  let existing: Buffer;
  try {
    existing = readFileSync(keyPath);
  } catch (err) {
    if (!isErrno(err, "ENOENT")) {
      log?.error?.(`[master-key] Failed to read master.key at ${keyPath}: ${errorCode(err)}`);
      throw err;
    }

    mkdirSync(dirname(keyPath), { recursive: true });
    const created = randomBytes(MASTER_KEY_BYTES);
    try {
      writeFileSync(keyPath, created, { mode: 0o600, flag: "wx" });
    } catch (writeErr) {
      if (!isErrno(writeErr, "EEXIST")) {
        log?.error?.(
          `[master-key] Failed to create master.key at ${keyPath}: ${errorCode(writeErr)}`,
        );
        throw writeErr;
      }
      // A concurrent startup created the key first; reuse (and validate) it.
      log?.warn?.(
        `[master-key] Concurrent master.key creation detected at ${keyPath}; re-reading existing key`,
      );
      let raced: Buffer;
      try {
        raced = readFileSync(keyPath);
      } catch (readErr) {
        log?.error?.(
          `[master-key] Failed to read master.key at ${keyPath}: ${errorCode(readErr)}`,
        );
        throw readErr;
      }
      return validateKey(raced, keyPath, log);
    }
    log?.info?.(`[master-key] Created new 32-byte master.key at ${keyPath} (mode 0600)`);
    return created;
  }
  return validateKey(existing, keyPath, log);
}
