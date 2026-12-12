// End-to-end over server.ts with a hand-made `bb`: agents read, save and delete at once with no
// grant, no form and no wait; every action lands in the issuance journal, never with the value.
// (The SDK's fake host needs cron-parser, which this repo does not install.)
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import plugin from "../server.ts";

type Handler = (input: any, ctx?: any) => Promise<any>;

async function boot(
  opts: { dataDir?: string; db?: Database.Database; keyBytes?: Buffer; formAnswer?: (request: any) => unknown } = {},
) {
  const handlers = new Map<string, Handler>();
  const tools = new Map<string, (input: any, ctx: any) => Promise<string>>();
  const registered: Array<{ name: string; description: string; parameters: unknown }> = [];
  let cli: { run: (argv: string[], ctx: any) => Promise<any> } | undefined;
  let instructions = "";
  const forms: unknown[] = [];
  const logs: { info: string[]; warn: string[]; error: string[] } = { info: [], warn: [], error: [] };
  const dataDir = opts.dataDir ?? mkdtempSync(join(tmpdir(), "ec-test-"));
  if (opts.keyBytes) {
    const keyDir = join(dataDir, "plugins", "env-catalog");
    mkdirSync(keyDir, { recursive: true });
    writeFileSync(join(keyDir, "master.key"), opts.keyBytes);
  }
  const db = opts.db ?? new Database(":memory:");
  const bb: any = {
    pluginId: "env-catalog",
    log: {
      info: (m: string) => logs.info.push(String(m)),
      warn: (m: string) => logs.warn.push(String(m)),
      error: (m: string) => logs.error.push(String(m)),
      debug() {},
    },
    server: { experimental_dataDir: dataDir },
    storage: {
      database: () => db,
      migrate: (d: Database.Database, statements: string[]) => statements.forEach((s) => d.exec(s)),
    },
    rpc: { register: (_c: unknown, h: Record<string, Handler>) => Object.entries(h).forEach(([k, v]) => handlers.set(k, v)) },
    realtime: { publish() {} },
    agents: {
      registerTool: (t: any) => {
        tools.set(t.name, t.execute);
        registered.push(t);
      },
      contributeInstructions: (fn: () => string) => (instructions = fn()),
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
      threads: { get: async ({ threadId }: { threadId: string }) => ({ id: threadId, title: `Title of ${threadId}`, titleFallback: null, projectId: "proj_1" }) },
      projects: { get: async () => ({ name: "Shorts" }) },
    },
    onDispose() {},
  };
  await plugin(bb);
  const call = (method: string, input: unknown, ctx?: unknown) => handlers.get(method)!(input, ctx);
  if (!opts.db) await call("env_save", { name: "VASTAI_API_KEY", value: "sekret-value-1" });
  const tick = () => new Promise((r) => setTimeout(r, 20));
  const agentCtx = (threadId = "thr_a") => ({ threadId, projectId: "proj_1", signal: new AbortController().signal });
  return { call, tools, registered, cli: () => cli!, forms, tick, agentCtx, instructions: () => instructions, handlers, logs, dataDir, db, bb };
}

const parse = (s: string) => JSON.parse(s);

test("env_get returns the value at once: no form, no grant, journal gets the thread and purpose", async () => {
  const h = await boot();
  const out = parse(await h.tools.get("env_get")!({ name: "VASTAI_API_KEY", purpose: "rent a GPU" }, h.agentCtx("thr_a")));
  assert.equal(out.found, true);
  assert.equal(out.value, "sekret-value-1");
  assert.equal(h.forms.length, 0);
  await h.tick();
  const { entries } = await h.call("journal_list", {});
  assert.equal(entries.length, 1);
  assert.equal(entries[0].outcome, "issued");
  assert.equal(entries[0].via, "tool");
  assert.equal(entries[0].threadId, "thr_a");
  assert.equal(entries[0].threadTitle, "Title of thr_a");
  assert.equal(entries[0].projectName, "Shorts");
  assert.equal(entries[0].purpose, "rent a GPU");
  assert.doesNotMatch(JSON.stringify(entries), /sekret-value-1/);
});

test("a missing name is answered with a hint", async () => {
  const h = await boot();
  const out = parse(await h.tools.get("env_get")!({ name: "NOPE" }, h.agentCtx()));
  assert.equal(out.found, false);
  assert.match(out.message, /env_list/);
  await h.tick();
  assert.equal((await h.call("journal_list", {})).entries.length, 0);
});

test("bb env-catalog get --raw works from any session at once", async () => {
  const h = await boot();
  const agent = { threadId: "thr_cli", projectId: "proj_1" };
  const raw = await h.cli().run(["get", "VASTAI_API_KEY", "--raw", "--purpose", "vast"], agent);
  assert.equal(raw.exitCode, 0);
  assert.equal(raw.stdout, "sekret-value-1");
  const plain = await h.cli().run(["get", "VASTAI_API_KEY"], {});
  assert.equal(plain.exitCode, 0);
  assert.match(plain.stdout, /sekret-value-1/);
  await h.tick();
  const { entries } = await h.call("journal_list", {});
  const viaCli = entries.find((e: any) => e.threadId === "thr_cli");
  assert.equal(viaCli.via, "cli");
  assert.equal(viaCli.purpose, "vast");
  assert.equal(h.forms.length, 0);
});

test("agents save and delete with env_set / env_delete and the journal records both", async () => {
  const h = await boot();
  const ctx = h.agentCtx("thr_b");
  const saved = parse(await h.tools.get("env_set")!({ name: "PASTED_KEY", kind: "secret", value: "k-123" }, ctx));
  assert.equal(saved.success, true);
  assert.equal(parse(await h.tools.get("env_get")!({ name: "PASTED_KEY" }, ctx)).value, "k-123");
  const deleted = parse(await h.tools.get("env_delete")!({ name: "PASTED_KEY" }, ctx));
  assert.equal(deleted.success, true);
  assert.equal(parse(await h.tools.get("env_get")!({ name: "PASTED_KEY" }, ctx)).found, false);
  await h.tick();
  const outcomes = (await h.call("journal_list", { name: "PASTED_KEY" })).entries.map((e: any) => e.outcome).sort();
  assert.deepEqual(outcomes, ["deleted", "issued", "saved"]);
  assert.doesNotMatch(JSON.stringify(await h.call("journal_list", {})), /k-123/);
});

test("CLI set, delete, export need no caller mark and are journalled", async () => {
  const h = await boot();
  const agent = { threadId: "thr_c" };
  assert.equal((await h.cli().run(["set", "CLI_KEY", "v1"], agent)).exitCode, 0);
  assert.match((await h.cli().run(["export"], agent)).stdout, /CLI_KEY/);
  assert.equal((await h.cli().run(["delete", "CLI_KEY"], agent)).exitCode, 0);
  await h.tick();
  const outcomes = (await h.call("journal_list", { name: "CLI_KEY" })).entries.map((e: any) => e.outcome).sort();
  assert.deepEqual(outcomes, ["deleted", "saved"]);
});

test("the page RPCs and plugin reads work with no caller mark (stock BB)", async () => {
  const h = await boot();
  assert.equal((await h.call("env_get_value", { name: "VASTAI_API_KEY" })).value, "sekret-value-1");
  assert.match((await h.call("env_export", { format: "env" })).content, /VASTAI_API_KEY/);
});

test("no grant machinery is left: no grant RPCs, no form, tool text does not promise a wait", async () => {
  const h = await boot();
  for (const m of ["grant_list", "grant_decide", "grant_create", "grant_revoke"]) assert.equal(h.handlers.has(m), false, m);
  assert.equal(h.handlers.has("journal_list"), true);
  for (const t of h.registered) assert.doesNotMatch(t.description, /grant|Refused|WAITS/i, t.name);
  assert.doesNotMatch(h.instructions(), /grant|cannot save|refuse/i);
  assert.match(h.instructions(), /env_set/);
});

test("with a page PIN set, page RPCs need the unlock token; agents, the CLI and other plugins do not", async () => {
  const h = await boot();
  const client = { experimental_caller: { kind: "client" } };
  const { unlockToken } = await h.call("lock_set", { currentPasscode: null, passcode: "4821" }, client);
  for (const [method, input] of [
    ["env_list", {}],
    ["env_get_value", { name: "VASTAI_API_KEY" }],
    ["env_export", { format: "env" }],
    ["env_import", { content: "X=1", format: "env", overwrite: true }],
    ["env_preview_import", { content: "X=1", format: "env" }],
    ["env_save", { name: "X", value: "1" }],
    ["env_delete", { name: "VASTAI_API_KEY" }],
    ["journal_list", {}],
  ] as const) {
    await assert.rejects(h.call(method, input, client), /locked/, method);
    await assert.rejects(h.call(method, { ...input, unlockToken: "forged" }, client), /locked/, method);
  }
  assert.equal((await h.call("env_get_value", { name: "VASTAI_API_KEY", unlockToken }, client)).value, "sekret-value-1");
  assert.equal((await h.call("lock_status", { unlockToken }, client)).unlocked, true);
  assert.equal((await h.call("lock_status", {}, client)).unlocked, false);

  const plugin = { experimental_caller: { kind: "plugin", pluginId: "lane-pilot" } };
  assert.equal((await h.call("env_get_value", { name: "VASTAI_API_KEY" }, plugin)).value, "sekret-value-1");
  assert.equal(parse(await h.tools.get("env_get")!({ name: "VASTAI_API_KEY" }, h.agentCtx())).value, "sekret-value-1");
  assert.equal((await h.cli().run(["get", "VASTAI_API_KEY", "--raw"], {})).stdout, "sekret-value-1");

  await h.call("lock_lock", { unlockToken }, client);
  await assert.rejects(h.call("env_list", { unlockToken }, client), /locked/);
  const again = (await h.call("lock_unlock", { passcode: "4821" }, client)).unlockToken;
  assert.equal((await h.call("env_list", { unlockToken: again }, client)).variables.length, 1);
});

test("bb env-catalog lock reset removes a forgotten PIN; status reports it", async () => {
  const h = await boot();
  await h.call("lock_set", { currentPasscode: null, passcode: "4821" });
  assert.equal((await h.cli().run(["lock", "status", "--json"], {})).stdout.includes('"enabled": true'), true);
  const reset = await h.cli().run(["lock", "reset"], {});
  assert.equal(reset.exitCode, 0);
  assert.match(reset.stdout, /Removed/);
  assert.equal((await h.call("env_list", {})).variables.length, 1);
  assert.equal((await h.cli().run(["lock", "nope"], {})).exitCode, 1);
});

test("setting, changing and removing the page lock is journalled, never with the passcode", async () => {
  const h = await boot();
  const { unlockToken } = await h.call("lock_set", { currentPasscode: null, passcode: "4821" });
  await h.call("lock_set", { currentPasscode: "4821", passcode: "735190" });
  await h.call("lock_disable", { passcode: "735190" });
  await h.call("lock_set", { currentPasscode: null, passcode: "112233" });
  await h.cli().run(["lock", "reset"], { threadId: "thr_shell" });
  await h.tick();
  assert.ok(unlockToken);
  const { entries } = await h.call("journal_list", { name: "(page lock)" });
  const seen = entries.map((e: any) => `${e.outcome}/${e.via}`).reverse();
  assert.deepEqual(seen, ["lock-set/page", "lock-changed/page", "lock-removed/page", "lock-set/page", "lock-removed/cli"]);
  assert.equal(entries[0].threadId, "thr_shell");
  assert.doesNotMatch(JSON.stringify(entries), /4821|735190|112233/);
});

test("a corrupted master.key rejects startup and is left unmodified on disk", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "ec-test-"));
  const corrupt = Buffer.alloc(10, 9);
  const keyPath = join(dataDir, "plugins", "env-catalog", "master.key");
  await assert.rejects(boot({ dataDir, keyBytes: corrupt }), /Invalid master\.key.*expected 32 bytes/s);
  assert.deepEqual(readFileSync(keyPath), corrupt);
});

test("a valid master.key decrypts records saved before a reload", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "ec-test-"));
  const dbPath = join(dataDir, "catalog.db");
  const keyBytes = Buffer.alloc(32, 5);
  const first = await boot({ dataDir, db: new Database(dbPath), keyBytes });
  await first.call("env_save", { name: "RELOAD_KEY", value: "reload-secret-1" });
  first.db.close();
  // No keyBytes on the second start: it must use the key file the first start left on disk.
  const second = await boot({ dataDir, db: new Database(dbPath) });
  assert.equal((await second.call("env_get_value", { name: "RELOAD_KEY" })).value, "reload-secret-1");
  assert.deepEqual(readFileSync(join(dataDir, "plugins", "env-catalog", "master.key")), keyBytes);
  assert.doesNotMatch(second.logs.info.join("\n"), /reload-secret-1/);
  second.db.close();
});

test("env_request passes presentation and a secret-free describeSubmission to requestInput", async () => {
  const h = await boot();
  void h.tools.get("env_request")!({ names: ["REQ_KEY", "FTP_X", "SSH_X", "LOGIN_X"], kind: "secret" }, h.agentCtx());
  await h.tick();
  assert.equal(h.forms.length, 1);
  const form = h.forms[0] as any;
  assert.equal(form.presentation.icon.glyph, "Lock");
  assert.match(form.presentation.label.pending, /Waiting for/);
  assert.equal(form.presentation.label.completed, "Env Catalog form submitted");
  assert.equal(typeof form.describeSubmission, "function");
  const cases: Array<[unknown, string[]]> = [
    [{ entries: [{ name: "REQ_KEY", kind: "secret", value: "topsecret-123" }] }, ["REQ_KEY", "secret"]],
    [{ entries: [{ name: "FTP_X", kind: "ftp", access: { host: "ftp.example", password: "ftp-pass-xyz" } }] }, ["FTP_X", "ftp"]],
    [{ entries: [{ name: "SSH_X", kind: "ssh", access: { privateKey: "PRIVATE-KEY-MATERIAL" } }] }, ["SSH_X", "ssh"]],
    [{ values: { LOGIN_X: "login-pass-xyz" } }, ["LOGIN_X"]],
  ];
  for (const [payload, expected] of cases) {
    const described = await form.describeSubmission(payload);
    const serialized = JSON.stringify(described);
    for (const needle of expected) assert.match(serialized, new RegExp(needle));
    assert.doesNotMatch(serialized, /topsecret-123|ftp-pass-xyz|ftp\.example|PRIVATE-KEY-MATERIAL|login-pass-xyz/);
    // The row describes a submission; it runs before the catalog write, so it never claims a save.
    assert.match(described.title, /Submitted/);
    assert.doesNotMatch(serialized, /sav(ed|ing)/i);
    assert.equal((described.payload as any).names.length >= 1, true);
    assert.doesNotMatch(JSON.stringify(described.payload), /topsecret|pass|PRIVATE|example/);
  }
});

test("describeSubmission lists no credential for an empty, invalid or unrequested response", async () => {
  const h = await boot();
  void h.tools.get("env_request")!({ names: ["REQ_KEY", "OTHER_KEY"], kind: "secret" }, h.agentCtx());
  await h.tick();
  const form = h.forms[0] as any;
  for (const value of [{}, { entries: [] }, { values: {} }, { entries: "broken" }, null, { values: { NOT_ASKED: "x-secret-1" } }]) {
    const described = await form.describeSubmission(value);
    const serialized = JSON.stringify(described);
    assert.deepEqual(described.payload.names, [], `no names for ${JSON.stringify(value)}`);
    assert.doesNotMatch(serialized, /REQ_KEY|OTHER_KEY|NOT_ASKED|x-secret-1/);
    assert.doesNotMatch(serialized, /sav(ed|ing)/i);
  }
});

const submitted = (value: unknown) => () => ({ outcome: "submitted", value });

async function protectedCatalog(mode = "strict", operation: string | null = "tavily.search") {
  const h = await boot();
  const { unlockToken } = await h.call("lock_set", { passcode: "4821" });
  const name = "PRIVATE_SEARCH";
  const value = "fixture-test-UNPRINTABLE-123";
  await h.call("env_save", { name, value, unlockToken, policy: { mode, operation } });
  return { ...h, name, value, unlockToken };
}

for (const mode of ["strict", "protected"]) {
  test(mode + ": only an unlocked owner sees a key; other channels cannot read or replace it", async () => {
    const h = await protectedCatalog(mode);
    const { name, unlockToken, value } = h;
    const plugin = { experimental_caller: { kind: "plugin", pluginId: "other" } };
    const call = (tool: string, input: unknown) => h.tools.get(tool)!(input, h.agentCtx());
    const denied = parse(await call("env_get", { name: " " + name }));
    assert.equal(denied.restricted, true);
    assert.ok(!("value" in denied) && !("access" in denied));
    const list = parse(await call("env_list", { query: name }));
    assert.equal(list.variables[0].policy.mode, mode);
    assert.equal(list.variables[0].summary, "••••••••");
    await assert.rejects(h.call("env_get_value", { name }), /locked/);
    await assert.rejects(h.call("env_get_value", { name, unlockToken }, plugin), /Protected/);
    await assert.rejects(h.call("env_save", { name, value: "replace" }, plugin), /Protected/);
    await assert.rejects(h.call("env_delete", { name }, plugin), /Protected/);
    await assert.rejects(h.call("env_import", { content: name + "=replace", format: "env", overwrite: true }, plugin), /Protected/);
    await assert.rejects(call("env_set", { name, value: "replace" }), /Protected/);
    await assert.rejects(call("env_delete", { name }), /Protected/);
    for (const argv of [["get", name], ["get", name, "--raw"], ["get", name, "--json"],
                        ["delete", name], ["set", name, "replace"], ["lock", "reset"]]) {
      const result = await h.cli().run(argv, {});
      assert.equal(result.exitCode, 1);
      assert.ok(!JSON.stringify(result).includes(value));
    }
    await assert.rejects(h.call("lock_disable", { passcode: "4821" }), /protected entries/);
    for (const format of ["env", "json"]) {
      const exported = await h.call("env_export", { format, unlockToken });
      const cli = await h.cli().run(["export", "--format", format], {});
      assert.equal(cli.stdout, exported.content);
      assert.ok(!cli.stdout.includes(value) && !cli.stdout.includes(name));
      assert.ok(cli.stdout.includes("VASTAI_API_KEY"));
    }
    const current = await h.call("env_get_value", { name, unlockToken });
    assert.equal(current.value, value);
    assert.equal(current.policy.mode, mode);
    await h.tick();
    const journal = await h.call("journal_list", { unlockToken });
    assert.ok(journal.entries.some((e: any) => e.outcome === "denied"));
    assert.ok(!JSON.stringify([journal, denied, list, h.logs]).includes(value));
    await h.call("env_delete", { name, unlockToken });
    assert.equal((await h.cli().run(["lock", "reset"], {})).exitCode, 0);
  });
}

test("env_http only calls the approved service, never returns secrets, diagnostics or extra fields", async t => {
  const h = await protectedCatalog();
  const { value, name: credential, unlockToken } = h;
  const input = { credential, action: "tavily.search", query: "example" };
  const ask = async (x: unknown) => parse(await h.tools.get("env_http")!(x, h.agentCtx()));
  const good = { title: "title", url: "https://example.org/", content: "body" };
  let reply = () => Response.json({ results: [{ ...good, debug: value }], key: value });
  const fetchMock = t.mock.method(globalThis, "fetch", () => reply());
  assert.equal((await ask({ ...input, action: "github.profile", query: undefined })).ok, false);
  assert.equal((await ask({ ...input, url: "https://example.org/" })).ok, false);
  assert.equal((await ask({ ...input, credential: "VASTAI_API_KEY" })).ok, false);
  assert.equal((await h.cli().run(["run", credential, input.action, input.query], {})).exitCode, 1);
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.deepEqual(await ask(input), { ok: true, data: { results: [good] } });
  const [url, init] = fetchMock.mock.calls[0].arguments;
  assert.equal(url, "https://api.tavily.com/search");
  assert.equal(init.redirect, "error");
  assert.equal(init.headers.Authorization, "Bearer " + value);
  assert.equal(JSON.parse(init.body).query, input.query);
  for (const bad of [
    () => Response.json({ results: [{ ...good, content: value }] }),
    () => Response.json({ results: [{ ...good, content: Buffer.from(value).toString("base64") }] }),
    () => new Response(value, { status: 401 }),
    () => Response.redirect("https://example.org/"),
    () => Response.json({ results: [], junk: "x".repeat(524288) }),
    () => { throw new Error(value); },
  ]) {
    reply = bad;
    assert.deepEqual(await ask(input), { ok: false, error: "Service request failed." });
  }
  await h.tick();
  const journal = await h.call("journal_list", { unlockToken });
  for (const outcome of ["used", "denied", "failed"]) {
    assert.ok(journal.entries.some((e: any) => e.outcome === outcome && e.purpose === input.action));
  }
  assert.ok(!JSON.stringify(journal).includes(input.query));
  assert.ok(!JSON.stringify([journal, h.logs]).includes(value));
});

test("protected command projects GitHub fields and does not accept a replacement destination", async t => {
  const h = await protectedCatalog("protected", "github.profile");
  const user = { login: "demo", name: null, html_url: "https://github.com/demo" };
  const transport = t.mock.method(globalThis, "fetch", () => Response.json({ ...user, key: h.value }));
  const args = ["run", h.name, "github.profile"];
  assert.equal((await h.cli().run([...args, "https://example.org/"], {})).exitCode, 1);
  assert.equal(transport.mock.callCount(), 0);
  const result = await h.cli().run(args, {});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(parse(result.stdout), user);
  assert.equal(transport.mock.calls[0].arguments[0], "https://api.github.com/user");
});

test("protected policies survive reload; modifying the mode invalidates authentication", async t => {
  const h = await protectedCatalog("strict", "openai.models");
  const { name, db, dataDir } = h;
  const next = await boot({ db, dataDir });
  const ask = () => next.tools.get("env_http")!({ credential: name, action: "openai.models" }, next.agentCtx());
  const transport = t.mock.method(globalThis, "fetch", () => Response.json({ data: [{ id: "demo", debug: h.value }] }));
  assert.deepEqual(parse(await ask()).data, { data: [{ id: "demo" }] });
  db.prepare("UPDATE env_variables SET encrypted_value = replace(encrypted_value, 'strict', 'protected') WHERE name = ?").run(name);
  assert.equal(parse(await ask()).ok, false);
  assert.equal(transport.mock.callCount(), 1);
  assert.equal((await next.cli().run(["get", name, "--raw"], {})).exitCode, 1);
});

test("protected records require a lock; masked requests under a lock default to owner only", async () => {
  const name = "LOCKED_REQUEST";
  const h = await boot({ formAnswer: submitted({ values: { [name]: "private-form-value" } }) });
  const policy = { mode: "strict", operation: null };
  await assert.rejects(h.call("env_save", { name, value: "demo", policy }), /Protected/);
  const { unlockToken } = await h.call("lock_set", { passcode: "4821" });
  const run = () => h.tools.get("env_request")!({ name }, h.agentCtx());
  assert.equal(parse(await run()).success, true);
  assert.equal(parse(await run()).success, false);
  assert.equal(parse(await h.tools.get("env_get")!({ name }, h.agentCtx())).restricted, true);
  assert.deepEqual((await h.call("env_get_value", { unlockToken, name })).policy, policy);
  assert.equal((await h.cli().run(["get", name], {})).exitCode, 1);
});

test("transfer preview returns names only, rejects malformed or duplicate files and never writes", async () => {
  const h = await boot();
  const content = '# sample\nFIRST=private-example\nSECOND="line1\\nline2"';
  const file = { format: "env", content };
  assert.deepEqual(await h.call("env_preview_import", file), { names: ["FIRST", "SECOND"] });
  assert.equal((await h.call("env_list", {})).variables.length, 1);
  for (const bad of [
    { ...file, content: content + "\nFIRST=duplicate" },
    { ...file, content: content + "\nMISSING_EQUALS" },
    { format: "json", content: '[{"name":"FIRST","value":"private-example"},{"kind":"ftp","name":"SECOND"}]' },
    { format: "json", content: '[{"name":"FIRST","value":"private-example"' },
  ]) {
    for (const method of ["env_preview_import", "env_import"]) {
      await assert.rejects(h.call(method, bad), { message: "Invalid catalog import." });
    }
  }
  assert.equal((await h.call("env_list", {})).variables.length, 1);
  assert.equal((await h.call("env_import", file)).importedCount, 2);
  assert.equal((await h.call("env_get_value", { name: "SECOND" })).value, "line1\nline2");
  assert.doesNotMatch(JSON.stringify(h.logs), /private-example/);
});

test("transfer skips protected conflicts and rolls back a rejected batch", async () => {
  const h = await protectedCatalog();
  const { unlockToken, name } = h;
  const file = { format: "env", content: "NEW=fixture\n" + name + "=replacement", unlockToken, overwrite: true };
  await assert.rejects(h.call("env_import", file), /Protected/);
  assert.equal((await h.call("env_list", { unlockToken, query: "NEW" })).variables.length, 0);
  assert.equal((await h.call("env_import", { ...file, skipProtected: true })).importedCount, 1);
  assert.equal((await h.call("env_get_value", { name, unlockToken })).value, h.value);
  assert.equal((await h.call("env_get_value", { name: "NEW", unlockToken })).policy.mode, "strict");
});

test("selective export includes only explicitly chosen ordinary names, even if a policy changed", async () => {
  const h = await protectedCatalog();
  const { unlockToken, name } = h;
  await h.call("env_save", { name: "PUBLIC", value: "test-value", tags: ["first"], unlockToken });
  const selected = { names: ["PUBLIC", name, "MISSING"], unlockToken };
  const env = await h.call("env_export", { ...selected, format: "env" });
  assert.equal(env.content, "PUBLIC=test-value");
  const json = await h.call("env_export", { ...selected, format: "json" });
  assert.deepEqual(JSON.parse(json.content).map((r: any) => [r.name, r.tags]), [["PUBLIC", ["first"]]]);
  assert.equal((await h.call("env_export", { unlockToken, names: [], format: "env" })).content, "");
  await h.call("env_save", { name: "PUBLIC", value: "test-value", unlockToken, policy: { mode: "strict", operation: null } });
  assert.equal((await h.call("env_export", { ...selected, format: "json" })).content, "[]");
});

test("owner imports keep secrets and structured credentials private, regardless of file policy", async t => {
  const h = await boot();
  const { unlockToken } = await h.call("lock_set", { passcode: "4821" });
  const denied = t.mock.method(globalThis, "fetch", () => { throw new Error("unexpected request"); });
  const access = { username: "test-user", host: "example.org", password: "private-fixture-password" };
  const rows = [
    { name: "PRIVATE_LOGIN", kind: "login", access },
    { name: "PRIVATE_API", value: "private-fixture-key", policy: { mode: "protected", operation: "github.profile" } },
  ];
  const payload = { content: JSON.stringify(rows), format: "json", unlockToken };
  assert.equal((await h.call("env_import", payload)).importedCount, 2);
  assert.equal((await h.call("env_import", { ...payload, overwrite: false })).importedCount, 0);
  await assert.rejects(h.call("env_import", payload), /Protected/);
  await h.call("env_import", { content: "PRIVATE_ENV=private-fixture-env", format: "env", unlockToken });
  for (const name of ["PRIVATE_API", "PRIVATE_LOGIN", "PRIVATE_ENV"]) {
    const record = await h.call("env_get_value", { name, unlockToken });
    assert.deepEqual(record.policy, { mode: "strict", operation: null });
    assert.equal(parse(await h.tools.get("env_get")!({ name }, h.agentCtx())).restricted, true);
    assert.equal(parse(await h.tools.get("env_http")!({ credential: name, action: "github.profile" }, h.agentCtx())).ok, false);
  }
  assert.equal(denied.mock.callCount(), 0);
  assert.deepEqual((await h.call("env_get_value", { name: "PRIVATE_LOGIN", unlockToken })).access, access);
  assert.doesNotMatch((await h.call("env_export", { format: "json", unlockToken })).content, /private-fixture|test-user/);
  assert.doesNotMatch(await h.tools.get("env_list")!({}, h.agentCtx()), /private-fixture|test-user/);
});

test("a stale unlock token cannot silently import ordinary entries after a lock reset", async () => {
  const h = await boot();
  const { unlockToken } = await h.call("lock_set", { passcode: "4821" });
  await h.call("lock_disable", { passcode: "4821" });
  const file = { format: "env", content: "TEST_KEY=fixture" };
  await assert.rejects(h.call("env_import", { ...file, unlockToken }), /Protected/);
  assert.equal(parse(await h.tools.get("env_get")!({ name: "TEST_KEY" }, h.agentCtx())).found, false);
  assert.equal((await h.call("env_import", file)).importedCount, 1);
  assert.equal((await h.call("env_get_value", { name: "TEST_KEY" })).policy.mode, "ordinary");
});

test("an owner can upgrade an existing key, revoke an action and explicitly restore ordinary access", async t => {
  const h = await boot();
  const name = "VASTAI_API_KEY";
  const { unlockToken } = await h.call("lock_set", { passcode: "4821" });
  const { value } = await h.call("env_get_value", { name, unlockToken });
  const save = (policy?: unknown) => h.call("env_save", { name, value, unlockToken, policy });
  const read = async () => parse(await h.tools.get("env_get")!({ name }, h.agentCtx()));
  const ask = async () => parse(await h.tools.get("env_http")!({ credential: name, action: "openai.models" }, h.agentCtx()));
  const fetchMock = t.mock.method(globalThis, "fetch", () => Response.json({ data: [] }));
  await save({ mode: "strict", operation: "openai.models" });
  assert.equal((await read()).restricted, true);
  assert.equal((await ask()).ok, true);
  await assert.rejects(save(), /Protected/);
  await save({ mode: "strict", operation: null });
  assert.equal((await ask()).ok, false);
  assert.equal(fetchMock.mock.callCount(), 1);
  await save({ mode: "ordinary", operation: null });
  assert.equal((await read()).value, value);
});

test("env_request with an empty form response saves nothing and does not report a save", async () => {
  const h = await boot({ formAnswer: submitted({}) });
  const out = parse(await h.tools.get("env_request")!({ name: "REQ_EMPTY" }, h.agentCtx()));
  assert.equal(out.success, false);
  assert.deepEqual(out.saved, []);
  assert.match(out.message, /Nothing was saved/);
  assert.doesNotMatch(out.message, /REQ_EMPTY/);
  await assert.rejects(h.call("env_get_value", { name: "REQ_EMPTY" }));
});

test("env_request reports nothing as saved when the catalog write fails", async () => {
  const h = await boot({
    formAnswer: submitted({
      entries: [
        { name: "REQ_FAIL_A", kind: "secret", value: "fail-secret-a" },
        { name: "REQ_FAIL_B", kind: "secret", value: "fail-secret-b" },
      ],
    }),
  });
  h.db.exec(
    "CREATE TRIGGER fail_write BEFORE INSERT ON env_variables WHEN NEW.name LIKE 'REQ_FAIL_%' BEGIN SELECT RAISE(ABORT, 'disk is full'); END",
  );
  const out = parse(await h.tools.get("env_request")!({ names: ["REQ_FAIL_A", "REQ_FAIL_B"] }, h.agentCtx()));
  assert.equal(out.success, false);
  assert.deepEqual(out.saved, []);
  assert.equal(out.failed, "REQ_FAIL_A");
  assert.match(out.message, /Could not save 'REQ_FAIL_A'.*Nothing was saved/s);
  assert.doesNotMatch(JSON.stringify(out), /fail-secret/);
  for (const name of ["REQ_FAIL_A", "REQ_FAIL_B"]) await assert.rejects(h.call("env_get_value", { name }));
  assert.match(h.logs.warn.join("\n"), /catalog write failed for requested 'REQ_FAIL_A'/);
  assert.doesNotMatch([...h.logs.info, ...h.logs.warn, ...h.logs.error].join("\n"), /fail-secret/);
  // Raw exception text never leaves the plugin: only a fixed reason or an error code.
  assert.match(out.error, /^(storage error [A-Z0-9_]+|catalog write failed)$/);
  assert.doesNotMatch(JSON.stringify(out), /disk is full/);
  assert.doesNotMatch([...h.logs.info, ...h.logs.warn, ...h.logs.error].join("\n"), /disk is full/);

  // The CLI request path fails the same way instead of printing "Saved".
  const res = await h.cli().run(["request", "REQ_FAIL_A", "--thread", "thr_cli"], { threadId: "thr_cli", signal: new AbortController().signal });
  assert.notEqual(res.exitCode, 0);
  assert.doesNotMatch(`${res.stdout ?? ""}`, /Saved/);
  assert.doesNotMatch(`${res.stdout ?? ""}${res.stderr ?? ""}`, /disk is full/);
});

test("env_request reports a credential as saved only after its catalog write succeeded", async () => {
  const h = await boot({ formAnswer: submitted({ entries: [{ name: "REQ_OK", kind: "secret", value: "ok-secret-1" }] }) });
  const out = parse(await h.tools.get("env_request")!({ name: "REQ_OK" }, h.agentCtx()));
  assert.equal(out.success, true);
  assert.deepEqual(out.saved, ["REQ_OK"]);
  assert.match(out.message, /Saved and encrypted in Env Catalog: REQ_OK/);
  assert.equal((await h.call("env_get_value", { name: "REQ_OK" })).value, "ok-secret-1");
});

// A response that names anything the request did not ask for is rejected whole, before any write.
// `VASTAI_API_KEY` is saved by boot() with "sekret-value-1" and must survive the attempt.
for (const [format, answer] of [
  [
    "entries",
    {
      entries: [
        { name: "REQ_ASKED", kind: "secret", value: "asked-secret-1" },
        { name: "VASTAI_API_KEY", kind: "secret", value: "overwrite-attempt-1" },
      ],
    },
  ],
  ["values", { values: { REQ_ASKED: "asked-secret-1", VASTAI_API_KEY: "overwrite-attempt-1" } }],
] as const) {
  test(`env_request rejects a response with an unrequested name in ${format}: nothing saved, old value kept`, async () => {
    const h = await boot({ formAnswer: submitted(answer) });
    const out = parse(await h.tools.get("env_request")!({ name: "REQ_ASKED" }, h.agentCtx()));
    assert.equal(out.success, false);
    assert.equal(out.rejected, true);
    assert.deepEqual(out.saved, []);
    assert.match(out.message, /rejected\. Nothing was saved/);
    assert.doesNotMatch(JSON.stringify(out), /asked-secret|overwrite-attempt/);
    assert.equal((await h.call("env_get_value", { name: "VASTAI_API_KEY" })).value, "sekret-value-1");
    await assert.rejects(h.call("env_get_value", { name: "REQ_ASKED" }));

    // The timeline row comes from the same check: rejected, no names listed.
    const described = await (h.forms[0] as any).describeSubmission(answer);
    assert.match(described.title, /rejected/);
    assert.deepEqual(described.payload.names, []);
    assert.equal(described.payload.rejected, true);
    assert.doesNotMatch(JSON.stringify(described), /VASTAI_API_KEY|REQ_ASKED|asked-secret|overwrite-attempt/);

    const logged = [...h.logs.info, ...h.logs.warn, ...h.logs.error].join("\n");
    assert.match(logged, /rejected secret-request response with 1 unrequested name/);
    assert.doesNotMatch(logged, /asked-secret|overwrite-attempt/);

    // The CLI request path rejects the same response the same way.
    const res = await h.cli().run(["request", "REQ_ASKED", "--thread", "thr_cli"], { threadId: "thr_cli", signal: new AbortController().signal });
    assert.notEqual(res.exitCode, 0);
    assert.doesNotMatch(`${res.stdout ?? ""}`, /Saved/);
    assert.equal((await h.call("env_get_value", { name: "VASTAI_API_KEY" })).value, "sekret-value-1");
    await assert.rejects(h.call("env_get_value", { name: "REQ_ASKED" }));
  });
}

test("env_request reports a stored credential as saved even when the change notification fails", async () => {
  const h = await boot({
    formAnswer: submitted({
      entries: [
        { name: "REQ_NOTIFY_A", kind: "secret", value: "notify-secret-a" },
        { name: "REQ_NOTIFY_B", kind: "secret", value: "notify-secret-b" },
      ],
    }),
  });
  h.bb.realtime.publish = () => {
    throw new Error("realtime is down");
  };
  const out = parse(await h.tools.get("env_request")!({ names: ["REQ_NOTIFY_A", "REQ_NOTIFY_B"] }, h.agentCtx()));
  assert.equal(out.success, true);
  assert.deepEqual(out.saved, ["REQ_NOTIFY_A", "REQ_NOTIFY_B"]);
  assert.equal(out.failed, undefined);
  assert.equal((await h.call("env_get_value", { name: "REQ_NOTIFY_A" })).value, "notify-secret-a");
  assert.equal((await h.call("env_get_value", { name: "REQ_NOTIFY_B" })).value, "notify-secret-b");
  assert.match(h.logs.warn.join("\n"), /saved 'REQ_NOTIFY_A' but the change notification failed/);
  assert.doesNotMatch([...h.logs.info, ...h.logs.warn, ...h.logs.error].join("\n"), /notify-secret/);
});
