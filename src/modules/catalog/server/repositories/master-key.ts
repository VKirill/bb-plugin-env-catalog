import { randomBytes } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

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
 * Write `key` to a private temp file beside `keyPath` and flush it to disk. Returns the temp path.
 * If anything fails after the file was created, the file (which may already hold key bytes) is
 * removed here, because the caller never receives its path.
 */
function writeTempKey(keyPath: string, key: Buffer, log?: MasterKeyLogger): string {
  const tempPath = join(
    dirname(keyPath),
    `.${basename(keyPath)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  const fd = openSync(tempPath, "wx", 0o600);
  try {
    try {
      let offset = 0;
      while (offset < key.length) offset += writeSync(fd, key, offset, key.length - offset);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch (err) {
    log?.error?.(`[master-key] Failed to write temporary key file ${tempPath}: ${errorCode(err)}`);
    removeTempKey(tempPath, log);
    throw err;
  }
  return tempPath;
}

function removeTempKey(tempPath: string, log?: MasterKeyLogger): void {
  try {
    unlinkSync(tempPath);
  } catch (err) {
    if (!isErrno(err, "ENOENT")) {
      log?.warn?.(`[master-key] Could not remove temporary key file ${tempPath}: ${errorCode(err)}`);
    }
  }
}

/**
 * Load the AES-256 master key, creating it only when it is absent.
 *
 * Fail-closed: an existing file with a wrong length, or a path that cannot
 * be read for a reason other than ENOENT, is never overwritten. Overwriting
 * would silently orphan every record encrypted with the previous key.
 *
 * Creation is atomic and never replaces a key: the 32 bytes are written and
 * fsynced to a temp file first, then published with `link()`, which fails
 * with EEXIST when `keyPath` already exists. A concurrent startup therefore
 * sees either no key or a complete one, never a partially written file.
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

    const created = randomBytes(MASTER_KEY_BYTES);
    let tempPath: string | undefined;
    try {
      mkdirSync(dirname(keyPath), { recursive: true });
      tempPath = writeTempKey(keyPath, created, log);
      linkSync(tempPath, keyPath);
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
    } finally {
      // master.key (if published) is a second link to the same inode; drop the temp name.
      if (tempPath) removeTempKey(tempPath, log);
    }
    log?.info?.(`[master-key] Created new 32-byte master.key at ${keyPath} (mode 0600)`);
    return created;
  }
  return validateKey(existing, keyPath, log);
}
