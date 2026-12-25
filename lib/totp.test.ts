// Unit & end-to-end tests for 2FA / TOTP: Base32, RFC 6238 vectors, otpauth:// &
// Google Authenticator migration parsing, env_totp tool, CLI, RPC, policies, and privacy.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { maskAccess, packStoredValue, publicAccessView, revealText, unpackStoredValue } from "../kinds.ts";
import plugin from "../server.ts";
import {
  decodeBase32,
  encodeBase32,
  formatOtpauthUri,
  formatTotpCode,
  generateTotpCode,
  parseGoogleMigrationUri,
  parseOtpauthUri,
  parseTotpInput,
  suggestTotpName,
} from "../src/modules/totp/index.ts";

type Handler = (input: any, ctx?: any) => Promise<any>;

function encodeVarint(n: number): number[] {
  const out: number[] = [];
  let v = n >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return out;
}

function protoBytes(field: number, bytes: Uint8Array): Uint8Array {
  const tag = encodeVarint((field << 3) | 2);
  const len = encodeVarint(bytes.length);
  return Buffer.concat([Buffer.from(tag), Buffer.from(len), Buffer.from(bytes)]);
}

function protoVarint(field: number, value: number): Uint8Array {
  return Buffer.from([...encodeVarint((field << 3) | 0), ...encodeVarint(value)]);
}

function buildMigrationUri(
  items: Array<{ secret: Uint8Array; name: string; issuer: string; algorithm?: number; digits?: number; type?: number }>,
): string {
  const outerParts = items.map((item) => {
    const inner = Buffer.concat([
      protoBytes(1, item.secret),
      protoBytes(2, Buffer.from(item.name, "utf8")),
      protoBytes(3, Buffer.from(item.issuer, "utf8")),
      protoVarint(4, item.algorithm ?? 1),
      protoVarint(5, item.digits ?? 1),
      protoVarint(6, item.type ?? 2),
    ]);
    return protoBytes(1, inner);
  });
  const b64 = Buffer.concat(outerParts).toString("base64");
  return `otpauth-migration://offline?data=${encodeURIComponent(b64)}`;
}

async function boot(opts: { formAnswer?: (request: any) => unknown } = {}) {
  const handlers = new Map<string, Handler>();
  const tools = new Map<string, (input: any, ctx: any) => Promise<string>>();
  let cli: { run: (argv: string[], ctx: any) => Promise<any> } | undefined;
  const forms: any[] = [];
  const dataDir = mkdtempSync(join(tmpdir(), "ec-totp-test-"));
  const db = new Database(":memory:");
  const bb: any = {
    pluginId: "env-catalog",
    log: { info() {}, warn() {}, error() {}, debug() {} },
    server: { experimental_dataDir: dataDir },
    storage: {
      database: () => db,
      migrate: (d: Database.Database, statements: string[]) => statements.forEach((s) => d.exec(s)),
    },
    rpc: { register: (_c: unknown, h: Record<string, Handler>) => Object.entries(h).forEach(([k, v]) => handlers.set(k, v)) },
    realtime: { publish() {} },
    agents: {
      registerTool: (t: any) => tools.set(t.name, t.execute),
      contributeInstructions() {},
    },
    cli: { register: (c: any) => (cli = c) },
    settings: { define: () => ({ get: async () => ({}), onChange() {} }) },
    ui: {
      requestInput: (request: unknown) => (
        forms.push(request),
        opts.formAnswer ? Promise.resolve(opts.formAnswer(request)) : new Promise(() => {})
      ),
    },
    sdk: {
      threads: { get: async ({ threadId }: { threadId: string }) => ({ id: threadId, title: `Thread ${threadId}`, projectId: "proj_1" }) },
      projects: { get: async () => ({ name: "TestProj" }) },
    },
    onDispose() {},
  };
  await plugin(bb);
  const call = (method: string, input: unknown, ctx?: unknown) => handlers.get(method)!(input, ctx);
  const tick = () => new Promise((r) => setTimeout(r, 25));
  const agentCtx = (threadId = "thr_totp") => ({ threadId, projectId: "proj_1", signal: new AbortController().signal });
  return { call, tools, cli: () => cli!, forms, tick, agentCtx };
}

test("Base32 encode/decode round-trip and validation", () => {
  const raw = Buffer.from("Hello!\xde\xad\xbe\xef", "latin1");
  const b32 = encodeBase32(raw);
  assert.deepEqual(Buffer.from(decodeBase32(b32)), raw);
  assert.deepEqual(Buffer.from(decodeBase32(`  ${b32.toLowerCase().slice(0, 4)}-${b32.slice(4)}===  `)), raw);
  assert.throws(() => decodeBase32(""), /empty/i);
  assert.throws(() => decodeBase32("INVALID0189"), /Base32/i);
});

test("RFC 6238 official test vectors match for SHA1, SHA256, and SHA512", () => {
  const sha1Secret = encodeBase32(Buffer.from("12345678901234567890", "ascii"));
  const sha256Secret = encodeBase32(Buffer.from("12345678901234567890123456789012", "ascii"));
  const sha512Secret = encodeBase32(
    Buffer.from("1234567890123456789012345678901234567890123456789012345678901234", "ascii"),
  );

  assert.equal(generateTotpCode({ secret: sha1Secret, algorithm: "SHA1", digits: 8, period: 30 }, 59 * 1000).code, "94287082");
  assert.equal(
    generateTotpCode({ secret: sha1Secret, algorithm: "SHA1", digits: 8, period: 30 }, 1111111109 * 1000).code,
    "07081804",
  );
  assert.equal(
    generateTotpCode({ secret: sha1Secret, algorithm: "SHA1", digits: 8, period: 30 }, 1234567890 * 1000).code,
    "89005924",
  );
  assert.equal(
    generateTotpCode({ secret: sha256Secret, algorithm: "SHA256", digits: 8, period: 30 }, 59 * 1000).code,
    "46119246",
  );
  assert.equal(
    generateTotpCode({ secret: sha256Secret, algorithm: "SHA256", digits: 8, period: 30 }, 1234567890 * 1000).code,
    "91819424",
  );
  assert.equal(
    generateTotpCode({ secret: sha512Secret, algorithm: "SHA512", digits: 8, period: 30 }, 59 * 1000).code,
    "90693936",
  );
  assert.equal(
    generateTotpCode({ secret: sha512Secret, algorithm: "SHA512", digits: 8, period: 30 }, 1234567890 * 1000).code,
    "93441116",
  );
  assert.equal(formatTotpCode("123456"), "123 456");
  assert.equal(formatTotpCode("12345678"), "1234 5678");
});

test("otpauth://totp/ and Google Authenticator migration URIs parse accurately", () => {
  const uri = "otpauth://totp/GitHub:VKirill?secret=JBSWY3DPEHPK3PXP&issuer=GitHub&algorithm=SHA256&digits=8&period=60";
  const single = parseOtpauthUri(uri);
  assert.equal(single.secret, "JBSWY3DPEHPK3PXP");
  assert.equal(single.issuer, "GitHub");
  assert.equal(single.account, "VKirill");
  assert.equal(single.algorithm, "SHA256");
  assert.equal(single.digits, 8);
  assert.equal(single.period, 60);

  const formatted = formatOtpauthUri(single);
  const roundTripped = parseOtpauthUri(formatted);
  assert.deepEqual(roundTripped, single);

  assert.throws(() => parseOtpauthUri("otpauth://hotp/Test?secret=JBSWY3DPEHPK3PXP&counter=0"), /HOTP/i);

  const migrationUri = buildMigrationUri([
    { secret: Buffer.from("secret-alpha"), name: "eLama:user@example.com", issuer: "eLama Global", algorithm: 1, digits: 1, type: 2 },
    { secret: Buffer.from("secret-beta"), name: "VKirill", issuer: "GitHub", algorithm: 2, digits: 2, type: 2 },
    { secret: Buffer.from("secret-hotp"), name: "legacy", issuer: "OldBank", algorithm: 1, digits: 1, type: 1 },
  ]);
  const migrated = parseGoogleMigrationUri(migrationUri);
  assert.equal(migrated.accounts.length, 2);
  assert.equal(migrated.skippedHotp, 1);
  assert.equal(migrated.accounts[0]!.issuer, "eLama Global");
  assert.equal(migrated.accounts[0]!.account, "user@example.com");
  assert.equal(migrated.accounts[0]!.digits, 6);
  assert.equal(migrated.accounts[1]!.issuer, "GitHub");
  assert.equal(migrated.accounts[1]!.algorithm, "SHA256");
  assert.equal(migrated.accounts[1]!.digits, 8);

  const rawSecret = parseTotpInput("jbsw-y3dp ehpk 3pxp");
  assert.equal(rawSecret.source, "secret");
  assert.equal(rawSecret.accounts[0]!.secret, "JBSWY3DPEHPK3PXP");

  assert.equal(suggestTotpName("eLama Global", "user@example.com"), "TOTP_ELAMA_GLOBAL");
  assert.equal(suggestTotpName("GitHub", "VKirill", ["TOTP_GITHUB"]), "TOTP_GITHUB_VKIRILL");
  assert.equal(suggestTotpName("GitHub", "VKirill", ["TOTP_GITHUB", "TOTP_GITHUB_VKIRILL"]), "TOTP_GITHUB_2");
});

test("kinds.ts packs, masks, and omits TOTP secrets safely", () => {
  const packed = packStoredValue("totp", undefined, {
    secret: "jbsw y3dp ehpk 3pxp",
    issuer: "GitHub",
    account: "VKirill",
    algorithm: "SHA1",
    digits: 6,
    period: 30,
  });
  const unpacked = unpackStoredValue("totp", packed);
  assert.equal(unpacked.kind, "totp");
  assert.equal(unpacked.value, null);
  assert.ok(unpacked.access && "secret" in unpacked.access);
  assert.equal(unpacked.access.secret, "JBSWY3DPEHPK3PXP");

  const masked = maskAccess("totp", packed);
  assert.equal(masked, "GitHub · VKirill");
  assert.doesNotMatch(masked, /JBSWY3DPEHPK3PXP/);

  const pub = publicAccessView(unpacked.access);
  assert.equal(pub?.hasSecret, true);
  assert.equal("secret" in (pub ?? {}), false);

  const revealed = revealText("totp", packed);
  assert.match(revealed, /^otpauth:\/\/totp\//);
  assert.match(revealed, /secret=JBSWY3DPEHPK3PXP/);
});

test("env_totp returns live code without exposing secret; env_get and CLI get block raw TOTP secret", async () => {
  const h = await boot();
  const secret = "JBSWY3DPEHPK3PXP";
  const saved = JSON.parse(
    await h.tools.get("env_set")!(
      { name: "TOTP_GITHUB", kind: "totp", uri: `otpauth://totp/GitHub:VKirill?secret=${secret}&issuer=GitHub` },
      h.agentCtx(),
    ),
  );
  assert.equal(saved.success, true);
  assert.equal(saved.kind, "totp");

  const listed = JSON.parse(await h.tools.get("env_list")!({ kind: "totp" }, h.agentCtx()));
  assert.equal(listed.count, 1);
  assert.equal(listed.variables[0].name, "TOTP_GITHUB");
  assert.equal(listed.variables[0].summary, "GitHub · VKirill");
  assert.doesNotMatch(JSON.stringify(listed), new RegExp(secret));

  // env_totp returns only the current 6-digit code, never the Base32 secret.
  const totpRes = JSON.parse(
    await h.tools.get("env_totp")!({ name: "TOTP_GITHUB", purpose: "login to GitHub" }, h.agentCtx()),
  );
  assert.equal(totpRes.found, true);
  assert.match(totpRes.code, /^\d{6}$/);
  assert.equal(totpRes.period, 30);
  assert.equal(totpRes.issuer, "GitHub");
  assert.doesNotMatch(JSON.stringify(totpRes), new RegExp(secret));

  // env_get must NEVER return raw TOTP secret.
  const getRes = JSON.parse(await h.tools.get("env_get")!({ name: "TOTP_GITHUB" }, h.agentCtx()));
  assert.equal(getRes.found, true);
  assert.equal(getRes.secretOmitted, true);
  assert.doesNotMatch(JSON.stringify(getRes), new RegExp(secret));

  // CLI `get` refuses raw TOTP secret, while `totp --raw` prints only the 6-digit code.
  const cliGet = await h.cli().run(["get", "TOTP_GITHUB", "--raw"], { threadId: "thr_cli" });
  assert.equal(cliGet.exitCode, 1);
  assert.match(cliGet.stderr, /bb env-catalog totp/);
  assert.doesNotMatch(cliGet.stderr, new RegExp(secret));

  const cliTotp = await h.cli().run(["totp", "TOTP_GITHUB", "--raw", "--purpose", "browser login"], { threadId: "thr_cli" });
  assert.equal(cliTotp.exitCode, 0);
  assert.match(cliTotp.stdout, /^\d{6}$/);

  await h.tick();
  const { entries } = await h.call("journal_list", {});
  const dumped = JSON.stringify(entries);
  assert.doesNotMatch(dumped, new RegExp(secret));
  assert.doesNotMatch(dumped, new RegExp(`"${totpRes.code}"`));
  assert.ok(entries.some((e: any) => e.name === "TOTP_GITHUB" && e.outcome === "used" && e.via === "tool"));
  assert.ok(entries.some((e: any) => e.name === "TOTP_GITHUB" && e.outcome === "used" && e.via === "cli"));
  assert.ok(entries.some((e: any) => e.name === "TOTP_GITHUB" && e.outcome === "denied" && e.via === "tool"));
});

test("policy enforcement on TOTP: strict, protected, owner-only, and owner RPC live code", async () => {
  const h = await boot();
  const { unlockToken } = await h.call("lock_set", { currentPasscode: null, passcode: "1234" });

  // Disallow HTTP operation on totp and totp.code on secret.
  await assert.rejects(
    () =>
      h.call("env_save", {
        unlockToken,
        name: "TOTP_BAD_OP",
        kind: "totp",
        access: { secret: "JBSWY3DPEHPK3PXP" },
        policy: { mode: "strict", operation: "tavily.search" },
      }),
    /Protected entry/,
  );
  await assert.rejects(
    () =>
      h.call("env_save", {
        unlockToken,
        name: "SECRET_BAD_OP",
        kind: "secret",
        value: "sk-12345",
        policy: { mode: "strict", operation: "totp.code" },
      }),
    /Protected entry/,
  );

  // 1. Strict + totp.code: tool allowed, CLI denied, owner RPC allowed.
  await h.call("env_save", {
    unlockToken,
    name: "TOTP_STRICT",
    kind: "totp",
    access: { secret: "JBSWY3DPEHPK3PXP", issuer: "StrictApp" },
    policy: { mode: "strict", operation: "totp.code" },
  });
  const strictTool = JSON.parse(await h.tools.get("env_totp")!({ name: "TOTP_STRICT" }, h.agentCtx()));
  assert.equal(strictTool.found, true);
  assert.match(strictTool.code, /^\d{6}$/);
  const strictCli = await h.cli().run(["totp", "TOTP_STRICT", "--raw"], {});
  assert.equal(strictCli.exitCode, 1);
  const strictRpc = await h.call("env_totp_code", { unlockToken, name: "TOTP_STRICT" });
  assert.match(strictRpc.code, /^\d{6}$/);

  // 2. Protected + totp.code: both tool and CLI allowed; export omits it.
  await h.call("env_save", {
    unlockToken,
    name: "TOTP_PROTECTED",
    kind: "totp",
    access: { secret: "JBSWY3DPEHPK3PXP", issuer: "ProtectedApp" },
    policy: { mode: "protected", operation: "totp.code" },
  });
  const protCli = await h.cli().run(["totp", "TOTP_PROTECTED", "--raw"], {});
  assert.equal(protCli.exitCode, 0);
  assert.match(protCli.stdout, /^\d{6}$/);
  const exported = await h.call("env_export", { unlockToken, format: "json" });
  assert.doesNotMatch(exported.content, /TOTP_PROTECTED/);

  // 3. Owner-only (strict + null): both tool and CLI denied; unlocked owner RPC succeeds.
  await h.call("env_save", {
    unlockToken,
    name: "TOTP_OWNER",
    kind: "totp",
    access: { secret: "JBSWY3DPEHPK3PXP", issuer: "Bank" },
    policy: { mode: "strict", operation: null },
  });
  const ownerTool = JSON.parse(await h.tools.get("env_totp")!({ name: "TOTP_OWNER" }, h.agentCtx()));
  assert.equal(ownerTool.restricted, true);
  const ownerCli = await h.cli().run(["totp", "TOTP_OWNER", "--raw"], {});
  assert.equal(ownerCli.exitCode, 1);
  const ownerRpc = await h.call("env_totp_code", { unlockToken, name: "TOTP_OWNER" });
  assert.match(ownerRpc.code, /^\d{6}$/);
});

test("CLI import-totp and RPC env_save_totp_batch import multiple Google Authenticator accounts cleanly", async () => {
  const h = await boot();
  const migrationUri = buildMigrationUri([
    { secret: Buffer.from("elama-key-1234"), name: "kirill@example.com", issuer: "eLama Global", algorithm: 1, digits: 1, type: 2 },
    { secret: Buffer.from("roblox-key-5678"), name: "VECHKAS0V", issuer: "Roblox", algorithm: 1, digits: 1, type: 2 },
  ]);

  const cliImport = await h.cli().run(["import-totp", migrationUri, "--json"], { threadId: "thr_imp" });
  assert.equal(cliImport.exitCode, 0);
  const parsed = JSON.parse(cliImport.stdout);
  assert.equal(parsed.imported, 2);
  assert.equal(parsed.accounts[0].name, "TOTP_ELAMA_GLOBAL");
  assert.equal(parsed.accounts[1].name, "TOTP_ROBLOX");
  assert.doesNotMatch(cliImport.stdout, /secret/i);

  const code = await h.cli().run(["totp", "TOTP_ELAMA_GLOBAL", "--raw"], {});
  assert.equal(code.exitCode, 0);
  assert.match(code.stdout, /^\d{6}$/);

  const batch = await h.call("env_save_totp_batch", {
    entries: [
      { name: "TOTP_ELAMA_GLOBAL", access: { secret: "JBSWY3DPEHPK3PXP", issuer: "eLama" } },
      { name: "TOTP_CLOUDFLARE", access: { secret: "JBSWY3DPEHPK3PXP", issuer: "Cloudflare" } },
    ],
    overwrite: false,
  });
  assert.deepEqual(batch.saved, ["TOTP_CLOUDFLARE"]);
  assert.deepEqual(batch.skipped, ["TOTP_ELAMA_GLOBAL"]);
});

test("backward compatibility: env_totp works on legacy ordinary secret containing otpauth://totp/", async () => {
  const h = await boot();
  await h.call("env_save", {
    name: "TOTP_LEGACY",
    kind: "secret",
    value: "otpauth://totp/Legacy:user@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Legacy",
    service: "Legacy",
  });
  const res = JSON.parse(await h.tools.get("env_totp")!({ name: "TOTP_LEGACY" }, h.agentCtx()));
  assert.equal(res.found, true);
  assert.match(res.code, /^\d{6}$/);
  assert.equal(res.issuer, "Legacy");
});

test("env_request supports kind='totp' without leaking the TOTP secret", async () => {
  const secret = "JBSWY3DPEHPK3PXP";
  const h = await boot({
    formAnswer: () => ({
      outcome: "submitted",
      value: {
        entries: [
          {
            name: "TOTP_STRIPE",
            kind: "totp",
            access: { secret, issuer: "Stripe", account: "ops@example.com", algorithm: "SHA1", digits: 6, period: 30 },
            service: "Stripe",
          },
        ],
      },
    }),
  });

  const out = JSON.parse(
    await h.tools.get("env_request")!(
      { name: "TOTP_STRIPE", kind: "totp", service: "Stripe", purpose: "Need 2FA for Stripe dashboard" },
      h.agentCtx(),
    ),
  );
  assert.equal(out.success, true);
  assert.deepEqual(out.saved, ["TOTP_STRIPE"]);
  assert.doesNotMatch(JSON.stringify(out), new RegExp(secret));

  const described = h.forms[0].describeSubmission({
    entries: [{ name: "TOTP_STRIPE", kind: "totp", access: { secret } }],
  });
  assert.doesNotMatch(JSON.stringify(described), new RegExp(secret));

  const code = JSON.parse(await h.tools.get("env_totp")!({ name: "TOTP_STRIPE" }, h.agentCtx()));
  assert.equal(code.found, true);
  assert.match(code.code, /^\d{6}$/);
});
