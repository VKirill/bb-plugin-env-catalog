/**
 * Pure 2FA / TOTP URI parsing, Google Authenticator migration decoding, and formatting.
 * No Node built-ins or I/O so both server and browser UI share identical parsing rules.
 */
import { decodeBase32, encodeBase32, normalizeBase32 } from "./base32.js";

export const TOTP_ALGORITHMS = ["SHA1", "SHA256", "SHA512"] as const;
export type TotpAlgorithm = (typeof TOTP_ALGORITHMS)[number];

export const TOTP_DEFAULT_PERIOD = 30;
export const TOTP_DEFAULT_DIGITS = 6;
export const TOTP_MIN_PERIOD = 15;
export const TOTP_MAX_PERIOD = 120;

export interface ParsedTotpAccount {
  secret: string;
  issuer: string;
  account: string;
  algorithm: TotpAlgorithm;
  digits: 6 | 8;
  period: number;
}

export interface ParsedTotpImport {
  accounts: ParsedTotpAccount[];
  skippedHotp: number;
  source: "otpauth" | "migration" | "secret";
}

function normalizeAlgorithm(raw: string | null | undefined): TotpAlgorithm {
  const clean = (raw ?? "SHA1").trim().replace(/-/g, "").toUpperCase();
  if (clean === "SHA1" || clean === "SHA256" || clean === "SHA512") return clean;
  throw new Error(`Unsupported TOTP algorithm: ${raw}`);
}

function normalizeDigits(raw: string | number | null | undefined): 6 | 8 {
  const n = typeof raw === "number" ? raw : Number(raw ?? TOTP_DEFAULT_DIGITS);
  if (n === 6 || n === 8) return n;
  throw new Error("TOTP digits must be 6 or 8");
}

function normalizePeriod(raw: string | number | null | undefined): number {
  const n = typeof raw === "number" ? raw : Number(raw ?? TOTP_DEFAULT_PERIOD);
  if (!Number.isInteger(n) || n < TOTP_MIN_PERIOD || n > TOTP_MAX_PERIOD) {
    throw new Error(`TOTP period must be an integer between ${TOTP_MIN_PERIOD} and ${TOTP_MAX_PERIOD} seconds`);
  }
  return n;
}

function splitLabel(label: string, explicitIssuer: string): { issuer: string; account: string } {
  const trimmedLabel = label.trim();
  const trimmedIssuer = explicitIssuer.trim();
  const colon = trimmedLabel.indexOf(":");
  if (colon !== -1) {
    const prefix = trimmedLabel.slice(0, colon).trim();
    const rest = trimmedLabel.slice(colon + 1).trim();
    return {
      issuer: trimmedIssuer || prefix,
      account: rest || trimmedLabel,
    };
  }
  return {
    issuer: trimmedIssuer,
    account: trimmedLabel,
  };
}

/** Parse a standard `otpauth://totp/...` URI. */
export function parseOtpauthUri(uri: string): ParsedTotpAccount {
  const trimmed = uri.trim();
  if (!/^otpauth:\/\//i.test(trimmed)) {
    throw new Error("Expected an otpauth:// URI");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid otpauth:// URI");
  }

  const otpType = (parsed.hostname || parsed.host).toLowerCase();
  if (otpType === "hotp") {
    throw new Error("HOTP (counter-based) codes are not supported; only TOTP is supported");
  }
  if (otpType !== "totp") {
    throw new Error(`Only otpauth://totp/ URLs are supported (got '${otpType}')`);
  }

  let rawLabel = parsed.pathname.replace(/^\/+/, "");
  try {
    rawLabel = decodeURIComponent(rawLabel);
  } catch {
    // Keep undecoded label if percent-encoding is malformed.
  }

  const secretParam = parsed.searchParams.get("secret") ?? "";
  decodeBase32(secretParam);
  const secret = normalizeBase32(secretParam);
  const { issuer, account } = splitLabel(rawLabel, parsed.searchParams.get("issuer") ?? "");

  return {
    secret,
    issuer,
    account,
    algorithm: normalizeAlgorithm(parsed.searchParams.get("algorithm")),
    digits: normalizeDigits(parsed.searchParams.get("digits")),
    period: normalizePeriod(parsed.searchParams.get("period")),
  };
}

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

function decodeBase64Bytes(raw: string): Uint8Array {
  const clean = raw
    .trim()
    .replace(/\s+/g, "+")
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .replace(/=+$/u, "");
  if (!clean) throw new Error("Empty migration payload");

  const out: number[] = [];
  let bits = 0;
  let acc = 0;
  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i);
    const digit = code < 128 ? B64_LOOKUP[code] : -1;
    if (digit === -1) throw new Error("Invalid base64 in otpauth-migration payload");
    acc = (acc << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >>> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

interface ProtoField {
  field: number;
  wire: number;
  varint?: number;
  bytes?: Uint8Array;
}

function readVarint(buf: Uint8Array, start: number): { value: number; next: number } {
  let result = 0;
  let multiplier = 1;
  let pos = start;
  while (pos < buf.length) {
    const byte = buf[pos++]!;
    result += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) return { value: result, next: pos };
    multiplier *= 128;
    if (pos - start > 10) throw new Error("Malformed protobuf varint");
  }
  throw new Error("Truncated protobuf varint");
}

function parseProtoFields(buf: Uint8Array): ProtoField[] {
  const fields: ProtoField[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    pos = tag.next;
    const field = Math.floor(tag.value / 8);
    const wire = tag.value & 0x7;
    if (wire === 0) {
      const val = readVarint(buf, pos);
      pos = val.next;
      fields.push({ field, wire, varint: val.value });
    } else if (wire === 2) {
      const len = readVarint(buf, pos);
      pos = len.next;
      if (pos + len.value > buf.length) throw new Error("Truncated protobuf field");
      fields.push({ field, wire, bytes: buf.subarray(pos, pos + len.value) });
      pos += len.value;
    } else if (wire === 5) {
      if (pos + 4 > buf.length) throw new Error("Truncated protobuf fixed32");
      pos += 4;
    } else if (wire === 1) {
      if (pos + 8 > buf.length) throw new Error("Truncated protobuf fixed64");
      pos += 8;
    } else {
      throw new Error(`Unsupported protobuf wire type ${wire}`);
    }
  }
  return fields;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

const MIGRATION_ALG: Record<number, TotpAlgorithm | undefined> = {
  0: "SHA1",
  1: "SHA1",
  2: "SHA256",
  3: "SHA512",
};

const MIGRATION_DIGITS: Record<number, 6 | 8 | undefined> = {
  0: 6,
  1: 6,
  2: 8,
};

/** Parse a Google Authenticator `otpauth-migration://offline?data=...` export URI. */
export function parseGoogleMigrationUri(uri: string): { accounts: ParsedTotpAccount[]; skippedHotp: number } {
  const trimmed = uri.trim();
  if (!/^otpauth-migration:\/\//i.test(trimmed)) {
    throw new Error("Expected an otpauth-migration:// URI");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid otpauth-migration:// URI");
  }
  const data = parsed.searchParams.get("data");
  if (!data) {
    throw new Error("otpauth-migration URI is missing the data parameter");
  }

  const payload = decodeBase64Bytes(data);
  const accounts: ParsedTotpAccount[] = [];
  let skippedHotp = 0;

  for (const outer of parseProtoFields(payload)) {
    if (outer.field !== 1 || outer.wire !== 2 || !outer.bytes) continue;
    let secretBytes: Uint8Array | null = null;
    let rawName = "";
    let rawIssuer = "";
    let algorithm: TotpAlgorithm = "SHA1";
    let digits: 6 | 8 = 6;
    let otpType = 2; // 2 = TOTP, 1 = HOTP

    for (const inner of parseProtoFields(outer.bytes)) {
      if (inner.field === 1 && inner.wire === 2 && inner.bytes) {
        secretBytes = inner.bytes;
      } else if (inner.field === 2 && inner.wire === 2 && inner.bytes) {
        rawName = utf8Decoder.decode(inner.bytes);
      } else if (inner.field === 3 && inner.wire === 2 && inner.bytes) {
        rawIssuer = utf8Decoder.decode(inner.bytes);
      } else if (inner.field === 4 && inner.wire === 0 && inner.varint !== undefined) {
        const mapped = MIGRATION_ALG[inner.varint];
        if (!mapped) throw new Error(`Unsupported TOTP algorithm in migration payload (${inner.varint})`);
        algorithm = mapped;
      } else if (inner.field === 5 && inner.wire === 0 && inner.varint !== undefined) {
        digits = MIGRATION_DIGITS[inner.varint] ?? 6;
      } else if (inner.field === 6 && inner.wire === 0 && inner.varint !== undefined) {
        otpType = inner.varint;
      }
    }

    if (!secretBytes || secretBytes.length === 0) continue;
    if (otpType === 1) {
      skippedHotp++;
      continue;
    }
    if (otpType !== 0 && otpType !== 2) continue;

    const secret = encodeBase32(secretBytes);
    const { issuer, account } = splitLabel(rawName, rawIssuer);
    accounts.push({
      secret,
      issuer,
      account,
      algorithm,
      digits,
      period: TOTP_DEFAULT_PERIOD,
    });
  }

  if (accounts.length === 0) {
    throw new Error(
      skippedHotp > 0
        ? "Migration QR contains only HOTP accounts; only TOTP accounts are supported"
        : "No TOTP accounts found in Google Authenticator migration QR",
    );
  }
  return { accounts, skippedHotp };
}

/** Parse either `otpauth-migration://`, `otpauth://totp/`, or a raw Base32 secret. */
export function parseTotpInput(raw: string): ParsedTotpImport {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Paste an otpauth:// URL, Google Authenticator export URL, or Base32 secret");
  }
  if (/^otpauth-migration:\/\//i.test(trimmed)) {
    const res = parseGoogleMigrationUri(trimmed);
    return { ...res, source: "migration" };
  }
  if (/^otpauth:\/\//i.test(trimmed)) {
    return { accounts: [parseOtpauthUri(trimmed)], skippedHotp: 0, source: "otpauth" };
  }
  decodeBase32(trimmed);
  return {
    accounts: [
      {
        secret: normalizeBase32(trimmed),
        issuer: "",
        account: "",
        algorithm: "SHA1",
        digits: TOTP_DEFAULT_DIGITS,
        period: TOTP_DEFAULT_PERIOD,
      },
    ],
    skippedHotp: 0,
    source: "secret",
  };
}

/** Build a canonical `otpauth://totp/...` URI for owner reveal / backup. */
export function formatOtpauthUri(input: {
  secret: string;
  issuer?: string;
  account?: string;
  algorithm?: TotpAlgorithm;
  digits?: number;
  period?: number;
}): string {
  const secret = normalizeBase32(input.secret);
  const issuer = input.issuer?.trim() ?? "";
  const account = input.account?.trim() ?? "";
  const label = issuer && account
    ? `${issuer}:${account}`
    : account || issuer || "account";
  const params = new URLSearchParams();
  params.set("secret", secret);
  if (issuer) params.set("issuer", issuer);
  if (input.algorithm && input.algorithm !== "SHA1") params.set("algorithm", input.algorithm);
  if (input.digits && input.digits !== TOTP_DEFAULT_DIGITS) params.set("digits", String(input.digits));
  if (input.period && input.period !== TOTP_DEFAULT_PERIOD) params.set("period", String(input.period));
  return `otpauth://totp/${encodeURIComponent(label)}?${params.toString()}`;
}

function slugPart(text: string): string {
  return text
    .trim()
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase();
}

/** Suggest a valid env-var name (`TOTP_<SLUG>`) without colliding with existing names. */
export function suggestTotpName(
  issuer: string | undefined,
  account: string | undefined,
  taken: Iterable<string> = [],
): string {
  const used = new Set(Array.from(taken, (n) => n.trim().toUpperCase()));
  const primary = slugPart(issuer || "") || slugPart((account || "").split("@")[0] ?? "") || "ACCOUNT";
  const base = `TOTP_${primary}`;
  if (!used.has(base)) return base;

  const secondary = slugPart((account || "").split("@")[0] ?? "");
  if (secondary && secondary !== primary) {
    const withAcc = `${base}_${secondary}`;
    if (!used.has(withAcc)) return withAcc;
  }

  let idx = 2;
  while (used.has(`${base}_${idx}`)) idx++;
  return `${base}_${idx}`;
}

/** Format a 6-digit or 8-digit TOTP code for human reading (`123 456` / `1234 5678`). */
export function formatTotpCode(code: string): string {
  const clean = code.trim();
  if (clean.length === 6) return `${clean.slice(0, 3)} ${clean.slice(3)}`;
  if (clean.length === 8) return `${clean.slice(0, 4)} ${clean.slice(4)}`;
  return clean;
}

/** Compute seconds remaining in the current TOTP window and its exact expiry timestamp. */
export function totpWindow(nowMs: number, period = TOTP_DEFAULT_PERIOD): {
  counter: number;
  remainingSeconds: number;
  expiresAtMs: number;
} {
  const periodMs = period * 1000;
  const counter = Math.floor(nowMs / periodMs);
  const expiresAtMs = (counter + 1) * periodMs;
  const remainingSeconds = Math.max(1, Math.ceil((expiresAtMs - nowMs) / 1000));
  return { counter, remainingSeconds, expiresAtMs };
}
