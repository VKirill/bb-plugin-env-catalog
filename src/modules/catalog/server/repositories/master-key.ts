import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readSync,
  unlinkSync,
  writeSync,
  type Stats,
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

function describeFileType(stats: Stats): string {
  if (stats.isDirectory()) return "directory";
  if (stats.isFIFO()) return "named pipe";
  if (stats.isSocket()) return "socket";
  if (stats.isCharacterDevice()) return "character device";
  if (stats.isBlockDevice()) return "block device";
  return "non-regular file";
}

/**
 * Read an existing key file without ever blocking or reading unbounded data.
 *
 * The path is opened with O_NONBLOCK (POSIX), so a named pipe without a writer cannot hang
 * startup; the type and size are then checked on the OPEN descriptor (no stat/read TOCTOU gap),
 * and the key bytes are read only from a regular file. At most MASTER_KEY_BYTES + 1 bytes are
 * read, which is enough to detect a file that grew after fstat.
 *
 * Returns the 32-byte key, or null only when the path does not exist (ENOENT). A wrong size or
 * file type throws MasterKeyError; any other failure is logged with the path and an error code
 * (never key material) and rethrown. The path is never modified.
 */
function readExistingKey(keyPath: string, log?: MasterKeyLogger): Buffer | null {
  // O_NONBLOCK is undefined on Windows, which has no FIFOs in the filesystem namespace.
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0);
  let fd: number;
  try {
    fd = openSync(keyPath, flags);
  } catch (err) {
    if (isErrno(err, "ENOENT")) return null;
    log?.error?.(`[master-key] Failed to read master.key at ${keyPath}: ${errorCode(err)}`);
    throw err;
  }
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile()) {
      const type = describeFileType(stats);
      log?.error?.(`[master-key] Failed to read master.key at ${keyPath}: not a regular file (${type})`);
      throw new MasterKeyError(
        `Invalid master.key at ${keyPath}: expected a regular ${MASTER_KEY_BYTES}-byte file, found a ${type}. ` +
          `Refusing to replace it to protect encrypted records. ` +
          `Restore a valid 32-byte master.key or remove the path intentionally before restarting.`,
      );
    }
    if (stats.size !== MASTER_KEY_BYTES) throw invalidKeyError(keyPath, stats.size, log);
    const buf = Buffer.alloc(MASTER_KEY_BYTES + 1);
    let length = 0;
    while (length < buf.length) {
      const n = readSync(fd, buf, length, buf.length - length, null);
      if (n === 0) break;
      length += n;
    }
    // The file changed between fstat and read (truncated or grown): still fail closed.
    if (length !== MASTER_KEY_BYTES) throw invalidKeyError(keyPath, length, log);
    log?.info?.(`[master-key] Loaded existing 32-byte master.key from ${keyPath}`);
    return buf.subarray(0, MASTER_KEY_BYTES);
  } catch (err) {
    if (!(err instanceof MasterKeyError)) {
      log?.error?.(`[master-key] Failed to read master.key at ${keyPath}: ${errorCode(err)}`);
    }
    throw err;
  } finally {
    closeSync(fd);
  }
}

function invalidKeyError(keyPath: string, found: number, log?: MasterKeyLogger): MasterKeyError {
  log?.error?.(
    `[master-key] Refusing to overwrite invalid master.key at ${keyPath} (expected 32 bytes, found ${found})`,
  );
  return new MasterKeyError(
    `Invalid master.key at ${keyPath}: expected ${MASTER_KEY_BYTES} bytes, found ${found} bytes. ` +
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
  const existing = readExistingKey(keyPath, log);
  if (existing) return existing;

  const created = randomBytes(MASTER_KEY_BYTES);
  let tempPath: string | undefined;
  try {
    mkdirSync(dirname(keyPath), { recursive: true });
    tempPath = writeTempKey(keyPath, created, log);
    linkSync(tempPath, keyPath);
  } catch (writeErr) {
    if (!isErrno(writeErr, "EEXIST")) {
      log?.error?.(`[master-key] Failed to create master.key at ${keyPath}: ${errorCode(writeErr)}`);
      throw writeErr;
    }
    // A concurrent startup created the key first (or something else now occupies the path);
    // reuse it only after the same non-blocking type and size checks.
    log?.warn?.(
      `[master-key] Concurrent master.key creation detected at ${keyPath}; re-reading existing key`,
    );
    const raced = readExistingKey(keyPath, log);
    if (!raced) {
      log?.error?.(`[master-key] Failed to read master.key at ${keyPath}: ENOENT`);
      throw new MasterKeyError(
        `master.key at ${keyPath} disappeared right after a concurrent creation; refusing to continue.`,
      );
    }
    return raced;
  } finally {
    // master.key (if published) is a second link to the same inode; drop the temp name.
    if (tempPath) removeTempKey(tempPath, log);
  }
  log?.info?.(`[master-key] Created new 32-byte master.key at ${keyPath} (mode 0600)`);
  return created;
}
