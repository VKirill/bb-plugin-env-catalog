/**
 * Pure RFC 4648 Base32 helpers for TOTP secrets.
 * No Node built-ins so this module works in both the BB server and the browser UI.
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < ALPHABET.length; i++) {
  LOOKUP[ALPHABET.charCodeAt(i)] = i;
}

/** Strip spaces, hyphens and trailing padding, and uppercase a Base32 string. */
export function normalizeBase32(input: string): string {
  return input.trim().replace(/[\s-]+/g, "").replace(/=+$/u, "").toUpperCase();
}

/** Decode an RFC 4648 Base32 secret into raw key bytes. Throws on empty or invalid input. */
export function decodeBase32(input: string): Uint8Array {
  const clean = normalizeBase32(input);
  if (!clean) {
    throw new Error("TOTP secret cannot be empty");
  }

  let bits = 0;
  let value = 0;
  const out: number[] = [];

  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i);
    const digit = code < 128 ? LOOKUP[code] : -1;
    if (digit === -1) {
      throw new Error("TOTP secret must be valid Base32 (A-Z, 2-7)");
    }
    value = (value << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }

  if (out.length === 0) {
    throw new Error("TOTP secret is too short");
  }
  return new Uint8Array(out);
}

/** Encode raw key bytes into unpadded uppercase RFC 4648 Base32. */
export function encodeBase32(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let bits = 0;
  let value = 0;
  let out = "";

  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i]!;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(value >>> bits) & 0x1f];
    }
  }

  if (bits > 0) {
    out += ALPHABET[(value << (5 - bits)) & 0x1f];
  }
  return out;
}

export function isValidBase32(input: string): boolean {
  try {
    decodeBase32(input);
    return true;
  } catch {
    return false;
  }
}
