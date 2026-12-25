/**
 * Server-side RFC 6238 TOTP code generation and policy authorization.
 * Plaintext secrets never leave this service; callers receive only time-limited codes.
 */
import { createHmac } from "node:crypto";
import type { AccessPayload, CredentialKind, TotpAccess } from "../../../../../kinds.js";
import type { Policy } from "../../../catalog/models/policy.js";
import { decodeBase32 } from "../../models/base32.js";
import { parseOtpauthUri, totpWindow, type TotpAlgorithm } from "../../models/otpauth.js";

export type TotpChannel = "tool" | "cli" | "owner";

export interface GeneratedTotpCode {
  code: string;
  remainingSeconds: number;
  period: number;
  digits: 6 | 8;
  expiresAtMs: number;
}

const NODE_HASH: Record<TotpAlgorithm, "sha1" | "sha256" | "sha512"> = {
  SHA1: "sha1",
  SHA256: "sha256",
  SHA512: "sha512",
};

/** Policy check executed BEFORE decryption so unauthorized entries are never decrypted. */
export function canIssueTotpCode(policy: Policy, via: TotpChannel): boolean {
  if (via === "owner") return true;
  if (policy.mode === "ordinary") return true;
  if (policy.mode === "protected") return policy.operation === "totp.code";
  return via === "tool" && policy.operation === "totp.code";
}

/** Extract TOTP parameters from a `totp` entry or a legacy `otpauth://totp/` secret entry. */
export function extractTotpAccess(record: {
  kind: CredentialKind;
  value: string | null;
  access: AccessPayload | null;
}): TotpAccess | null {
  if (record.kind === "totp" && record.access && "secret" in record.access) {
    return record.access;
  }
  if (record.kind === "secret" && record.value && /^otpauth:\/\/totp\//i.test(record.value.trim())) {
    try {
      const parsed = parseOtpauthUri(record.value);
      return {
        secret: parsed.secret,
        issuer: parsed.issuer || undefined,
        account: parsed.account || undefined,
        algorithm: parsed.algorithm,
        digits: parsed.digits,
        period: parsed.period,
      };
    } catch {
      return null;
    }
  }
  return null;
}

/** Compute an RFC 6238 TOTP code at `nowMs`. */
export function generateTotpCode(access: TotpAccess, nowMs = Date.now()): GeneratedTotpCode {
  const key = Buffer.from(decodeBase32(access.secret));
  const { counter, remainingSeconds, expiresAtMs } = totpWindow(nowMs, access.period);

  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));

  const digest = createHmac(NODE_HASH[access.algorithm], key).update(counterBuf).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);

  const modulo = 10 ** access.digits;
  const code = String(binary % modulo).padStart(access.digits, "0");

  return {
    code,
    remainingSeconds,
    period: access.period,
    digits: access.digits,
    expiresAtMs,
  };
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Aborted while waiting for next TOTP window"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Aborted while waiting for next TOTP window"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Generate a TOTP code, optionally waiting for the next time window if fewer than
 * `waitIfLessThan` seconds remain (clamped to 0..15s).
 */
export async function generateTotpWithWait(
  access: TotpAccess,
  waitIfLessThan = 0,
  signal?: AbortSignal,
  now: () => number = Date.now,
): Promise<GeneratedTotpCode> {
  const threshold = Math.max(0, Math.min(15, Math.trunc(waitIfLessThan)));
  const first = generateTotpCode(access, now());
  if (threshold <= 0 || first.remainingSeconds >= threshold) {
    return first;
  }
  const waitMs = Math.max(100, first.expiresAtMs - now() + 120);
  await sleepAbortable(waitMs, signal);
  return generateTotpCode(access, now());
}
