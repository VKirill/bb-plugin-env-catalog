import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  defineRpcContract,
  type BbPluginApi,
  type ExperimentalPluginRpcHandlerContext,
  type ExperimentalPluginRpcHandlersWithContext,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  ENV_CATALOG_LOCK_CHANGED,
  ENV_REQUEST_RENDERER_ID,
  LOCK_KINDS,
  LOCK_LIMITS,
  envRequestResponseSchema,
} from "./contracts.js";
import {
  accessFromFlat,
  credentialKindSchema,
  maskAccess,
  packStoredValue,
  parseKind,
  publicAccessView,
  revealText,
  totpAccessSchema,
  unpackStoredValue,
  type CredentialKind,
} from "./kinds.js";
import { JOURNAL_MIGRATIONS, createJournalStore, type JournalInput } from "./lib/journal.js";
import { PAGE_LOCK_JOURNAL_NAME, UI_LOCK_MIGRATIONS, createUiLock, parseLockConfig } from "./lib/ui-lock.js";
import { header, lockRequired, marker, ordinary, policySchema, restricted, splitEnvelope, vault, type Policy } from "./src/modules/catalog/models/policy.js";
import { loadOrCreateMasterKey, registerBroker } from "./src/modules/catalog/index.js";
import { parseImport } from "./src/modules/transfer/models/import.js";
import { checkRequestSubmission } from "./src/modules/requests/index.js";
import { parseTotpInput, registerTotp, suggestTotpName, type TotpLookupResult } from "./src/modules/totp/index.js";

export interface EnvRecord {
  policy: Policy;
  name: string;
  kind: CredentialKind;
  value: string | null;
  access: ReturnType<typeof unpackStoredValue>["access"];
  stored: string;
  description?: string;
  service?: string;
  tags?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface EnvSummary {
  policy: Policy;
  name: string;
  kind: CredentialKind;
  maskedValue: string;
  description?: string | null;
  service?: string | null;
  tags?: string[] | null;
  createdAt: string;
  updatedAt: string;
}

const summarySchema = z.object({
  policy: policySchema,
  name: z.string(),
  kind: credentialKindSchema,
  maskedValue: z.string(),
  description: z.string().nullable().optional(),
  service: z.string().nullable().optional(),
  tags: z.array(z.string()).nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const accessSchema = z.record(z.string(), z.unknown()).nullable().optional();

const journalEntrySchema = z.object({
  id: z.number(),
  at: z.string(),
  name: z.string(),
  outcome: z.string(),
  via: z.string().nullable(),
  threadId: z.string().nullable(),
  threadTitle: z.string().nullable(),
  projectId: z.string().nullable(),
  projectName: z.string().nullable(),
  purpose: z.string().nullable(),
});

/** Page session from lock_unlock; absent while no PIN is set. */
const unlockToken = z.string().nullable().optional();

export const rpcContract = defineRpcContract({
  env_list: {
    input: z.object({
      unlockToken,
      query: z.string().nullable().optional(),
      kind: credentialKindSchema.nullable().optional(),
    }),
    output: z.object({
      variables: z.array(summarySchema),
    }),
  },
  env_get_value: {
    input: z.object({
      unlockToken,
      name: z.string(),
    }),
    output: z.object({
      name: z.string(),
      kind: credentialKindSchema,
      value: z.string().nullable(),
      access: z.unknown().nullable(),
      reveal: z.string(),
      policy: policySchema,
      description: z.string().nullable().optional(),
      service: z.string().nullable().optional(),
      tags: z.array(z.string()).nullable().optional(),
    }),
  },
  env_save: {
    input: z.object({
      unlockToken,
      name: z.string().trim().min(1),
      kind: credentialKindSchema.nullable().optional(),
      value: z.string().nullable().optional(),
      access: accessSchema,
      policy: policySchema.optional(),
      description: z.string().nullable().optional(),
      service: z.string().nullable().optional(),
      tags: z.array(z.string()).nullable().optional(),
    }),
    output: z.object({
      success: z.boolean(),
      name: z.string(),
    }),
  },
  env_totp_code: {
    input: z.object({
      unlockToken,
      name: z.string().trim().min(1),
    }),
    output: z.object({
      name: z.string(),
      code: z.string(),
      remainingSeconds: z.number(),
      period: z.number(),
      digits: z.number(),
      expiresAtMs: z.number(),
      issuer: z.string().nullable(),
      account: z.string().nullable(),
      service: z.string().nullable(),
    }),
  },
  env_save_totp_batch: {
    input: z.object({
      unlockToken,
      entries: z
        .array(
          z.object({
            name: z.string().trim().min(1),
            access: totpAccessSchema,
            service: z.string().nullable().optional(),
            description: z.string().nullable().optional(),
            tags: z.array(z.string()).nullable().optional(),
          }),
        )
        .min(1)
        .max(200),
      policy: policySchema.optional(),
      overwrite: z.boolean().default(false),
    }),
    output: z.object({
      saved: z.array(z.string()),
      skipped: z.array(z.string()),
    }),
  },
  env_delete: {
    input: z.object({
      unlockToken,
      name: z.string(),
    }),
    output: z.object({
      success: z.boolean(),
    }),
  },
  env_export: {
    input: z.object({
      unlockToken,
      format: z.enum(["env", "json"]),
      names: z.array(z.string()).optional(),
    }),
    output: z.object({
      content: z.string(),
    }),
  },
  env_preview_import: {
    input: z.object({ unlockToken, content: z.string(), format: z.enum(["env", "json"]) }),
    output: z.object({ names: z.array(z.string()) }),
  },
  env_import: {
    input: z.object({
      unlockToken,
      content: z.string(),
      format: z.enum(["env", "json"]),
      overwrite: z.boolean().default(true),
      skipProtected: z.boolean().optional(),
    }),
    output: z.object({
      importedCount: z.number(),
    }),
  },
  // Issuance journal: who read, saved or deleted what (never the value).
  journal_list: {
    input: z.object({
      unlockToken,
      limit: z.number().int().min(1).max(1000).nullable().optional(),
      name: z.string().nullable().optional(),
    }),
    output: z.object({ entries: z.array(journalEntrySchema) }),
  },
  // Optional PIN or password for this page (lib/ui-lock.ts).
  lock_status: {
    input: z.object({ unlockToken }),
    output: z.object({
      enabled: z.boolean(),
      unlocked: z.boolean(),
      retryAfterMs: z.number(),
      kind: z.enum(LOCK_KINDS),
      newKind: z.enum(LOCK_KINDS),
      autoLockMs: z.number(),
    }),
  },
  lock_unlock: {
    input: z.object({ passcode: z.string() }),
    output: z.object({ unlockToken: z.string() }),
  },
  lock_lock: {
    input: z.object({ unlockToken }),
    output: z.object({ success: z.boolean() }),
  },
  lock_set: {
    input: z.object({ currentPasscode: z.string().nullable(), passcode: z.string() }),
    output: z.object({ unlockToken: z.string() }),
  },
  lock_disable: {
    input: z.object({ passcode: z.string() }),
    output: z.object({ success: z.boolean() }),
  },
});

export const ENV_CATALOG_CHANGED = "env-catalog:changed";

function intRange(limit: { min: number; max: number }) {
  return z.number().int().min(limit.min).max(limit.max);
}

function inferService(name: string, kind?: CredentialKind): string | undefined {
  const upper = name.toUpperCase();
  if (upper.includes("OPENAI")) return "OpenAI";
  if (upper.includes("DEEPSEEK")) return "DeepSeek";
  if (upper.includes("FAL")) return "fal.ai";
  if (upper.includes("GH_") || upper.includes("GITHUB")) return "GitHub";
  if (upper.includes("GROQ")) return "Groq";
  if (upper.includes("KIE")) return "Kie.ai";
  if (upper.includes("MUTAGEN")) return "Mutagen";
  if (upper.includes("TG_") || upper.includes("TELEGRAM")) return "Telegram";
  if (upper.includes("XMLSTOCK")) return "xmlstock";
  if (upper.includes("GEMINI") || upper.includes("GOOGLE")) return "Google Gemini";
  if (upper.includes("ALPHAXIV")) return "alphaXiv";
  if (upper.includes("TAVILY")) return "Tavily";
  if (kind === "ftp" || upper.includes("FTP") || upper.includes("SFTP")) return "FTP";
  if (kind === "ssh" || upper.includes("SSH")) return "SSH";
  if (upper.includes("OVH")) return "OVH";
  return undefined;
}

export default async function plugin(bb: BbPluginApi) {
  bb.log.info("Starting Env Catalog plugin");

  // Setup encryption master key in plugin directory
  const dataDir =
    bb.server.experimental_dataDir ??
    join(process.env.HOME ?? "~", ".bb");
  const pluginStorageDir = join(dataDir, "plugins", "env-catalog");
  mkdirSync(pluginStorageDir, { recursive: true });

  const keyPath = join(pluginStorageDir, "master.key");
  let masterKey: Buffer;
  try {
    masterKey = loadOrCreateMasterKey(keyPath, bb.log);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    bb.log.error(`[master-key] Startup aborted because master.key could not be loaded: ${message}`);
    throw err;
  }
  bb.log.info(`Env Catalog storage ready at ${pluginStorageDir} (master.key initialized)`);

  function encrypt(plainText: string, policy: Policy, name: string): string {
    const prefix = header(policy);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", masterKey, iv);
    if (prefix) cipher.setAAD(Buffer.from(prefix + name));
    let encrypted = cipher.update(plainText, "utf8", "base64");
    encrypted += cipher.final("base64");
    const tag = cipher.getAuthTag();
    return `${prefix}${iv.toString("base64")}:${tag.toString("base64")}:${encrypted}`;
  }

  function decrypt(encryptedPayload: string, name: string): string {
    const { policy, payload } = splitEnvelope(encryptedPayload);
    const prefix = header(policy);
    const parts = payload.split(":");
    if (parts.length !== 3) throw new Error("Invalid encrypted catalog entry.");
    const [ivB64, tagB64, cipherText] = parts;
    const iv = Buffer.from(ivB64, "base64");
    const tag = Buffer.from(tagB64, "base64");
    const decipher = createDecipheriv("aes-256-gcm", masterKey, iv);
    if (prefix) decipher.setAAD(Buffer.from(prefix + name));
    decipher.setAuthTag(tag);
    let decrypted = decipher.update(cipherText, "base64", "utf8");
    decrypted += decipher.final("utf8");
    return decrypted;
  }

  // Database initialization
  const db = bb.storage.database();
  bb.storage.migrate(db, [
    `CREATE TABLE IF NOT EXISTS env_variables (
      name TEXT PRIMARY KEY,
      encrypted_value TEXT NOT NULL,
      description TEXT,
      service TEXT,
      tags TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );`,
    `CREATE INDEX IF NOT EXISTS idx_env_service ON env_variables(service);`,
    ...JOURNAL_MIGRATIONS,
    ...UI_LOCK_MIGRATIONS,
  ]);
  const journal = createJournalStore(db);
  const lockSettings = bb.settings.define({
    lockType: {
      type: "select",
      label: "Page lock: PIN or password",
      description:
        "Kind of the next PIN or password you set on the Env Catalog page: pin (digits only) or password (any characters). A PIN that is already set keeps its kind until you change it.",
      options: [...LOCK_KINDS],
      experimental_optionLabels: { pin: "PIN (digits)", password: "Password" },
      default: "pin",
    },
    autoLockMinutes: {
      type: "number",
      label: "Page lock: lock after idle minutes",
      description: `The page locks after this many minutes without input (${LOCK_LIMITS.autoLockMinutes.min} to ${LOCK_LIMITS.autoLockMinutes.max}).`,
      default: LOCK_LIMITS.autoLockMinutes.default,
      experimental_schema: intRange(LOCK_LIMITS.autoLockMinutes),
    },
    maxAttempts: {
      type: "number",
      label: "Page lock: wrong attempts before lockout",
      description: `${LOCK_LIMITS.maxAttempts.min} to ${LOCK_LIMITS.maxAttempts.max}.`,
      default: LOCK_LIMITS.maxAttempts.default,
      experimental_schema: intRange(LOCK_LIMITS.maxAttempts),
    },
    lockoutMinutes: {
      type: "number",
      label: "Page lock: first lockout minutes",
      description: `${LOCK_LIMITS.lockoutMinutes.min} to ${LOCK_LIMITS.lockoutMinutes.max}. The lockout doubles after each further wrong attempt, to at most 60 minutes.`,
      default: LOCK_LIMITS.lockoutMinutes.default,
      experimental_schema: intRange(LOCK_LIMITS.lockoutMinutes),
    },
  });
  let lockConfig = parseLockConfig(await lockSettings.get());
  function isProtected(name: string): boolean {
    return !!db.prepare("SELECT 1 FROM env_variables WHERE name = ? AND encrypted_value GLOB ?")
      .get(name.trim(), marker + "*");
  }

  const uiLock = createUiLock(db, () => lockConfig, Date.now, () => {
    if (db.prepare("SELECT 1 FROM env_variables WHERE encrypted_value GLOB ? LIMIT 1").get(marker + "*")) {
      throw new Error(lockRequired);
    }
  });

  const columns = db
    .prepare("PRAGMA table_info(env_variables)")
    .all() as Array<{ name: string }>;
  if (!columns.some((c) => c.name === "kind")) {
    db.exec(
      `ALTER TABLE env_variables ADD COLUMN kind TEXT NOT NULL DEFAULT 'secret';`,
    );
  }

  interface DbRow {
    name: string;
    encrypted_value: string;
    description: string | null;
    service: string | null;
    tags: string | null;
    kind: string | null;
    created_at: string;
    updated_at: string;
  }

  function parseTags(raw: string | null): string[] | undefined {
    if (!raw) return undefined;
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }

  async function listSummaries(
    searchQuery?: string | null,
    kindFilter?: CredentialKind | null,
  ): Promise<EnvSummary[]> {
    let rows: DbRow[];
    if (searchQuery && searchQuery.trim().length > 0) {
      const pattern = `%${searchQuery.trim().toLowerCase()}%`;
      const stmt = db.prepare<[string, string, string, string], DbRow>(
        `SELECT * FROM env_variables 
         WHERE LOWER(name) LIKE ? OR LOWER(service) LIKE ? OR LOWER(description) LIKE ? OR LOWER(kind) LIKE ?
         ORDER BY name ASC`
      );
      rows = stmt.all(pattern, pattern, pattern, pattern);
    } else {
      const stmt = db.prepare<[], DbRow>(
        `SELECT * FROM env_variables ORDER BY name ASC`
      );
      rows = stmt.all();
    }

    return rows
      .map((row) => {
        const storedKind = parseKind(row.kind);
        let decrypted = "";
        let policy = vault;
        try {
          policy = splitEnvelope(row.encrypted_value).policy;
          if (policy.mode === "ordinary") decrypted = decrypt(row.encrypted_value, row.name);
        } catch {
          // A damaged record must never fall back to a visible value.
        }
        return {
          name: row.name,
          kind: storedKind,
          policy,
          maskedValue: decrypted ? maskAccess(storedKind, decrypted) : "••••••••",
          description: row.description ?? null,
          service: row.service ?? null,
          tags: parseTags(row.tags) ?? null,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        };
      })
      .filter((row) => (kindFilter ? row.kind === kindFilter : true));
  }

  async function getVariable(
    name: string,
    access: "ordinary" | "owner" | ((policy: Policy) => boolean) = "ordinary",
  ): Promise<EnvRecord | null> {
    const stmt = db.prepare<[string], DbRow>(
      `SELECT * FROM env_variables WHERE name = ?`
    );
    const row = stmt.get(name.trim());
    if (!row) return null;

    const { policy } = splitEnvelope(row.encrypted_value);
    if (typeof access === "function") {
      if (!access(policy) || row.kind !== "secret") return null;
    } else if (access !== "owner" && policy.mode !== "ordinary") {
      throw new Error(restricted);
    }
    const stored = decrypt(row.encrypted_value, row.name);
    const unpacked = unpackStoredValue(parseKind(row.kind), stored);
    return {
      name: row.name,
      policy,
      kind: unpacked.kind,
      value: unpacked.value,
      access: unpacked.access,
      stored,
      description: row.description ?? undefined,
      service: row.service ?? undefined,
      tags: parseTags(row.tags),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  type SaveVariableParams = {
    policy?: Policy;
    name: string;
    kind?: CredentialKind | null;
    value?: string | null;
    access?: unknown;
    description?: string | null;
    service?: string | null;
    tags?: string[] | null;
  };

  /** Encrypt and upsert one row. No realtime notification: callers decide how to notify. */
  function writeVariableRow(params: SaveVariableParams, owner = false): { name: string; kind: CredentialKind } {
    const now = new Date().toISOString();
    const cleanName = params.name.trim();
    const kind = parseKind(params.kind ?? "secret");
    const packed = packStoredValue(kind, params.value ?? undefined, params.access);
    const policy = policySchema.parse(params.policy ?? ordinary);
    if (isProtected(cleanName) && (!owner || !params.policy)) throw new Error(restricted);
    if (policy.mode !== "ordinary" && (!uiLock.status(null).enabled || (!owner && policy.operation !== null))) {
      throw new Error(restricted);
    }
    if (policy.operation) {
      if (kind === "secret" && policy.operation === "totp.code") throw new Error(restricted);
      if (kind === "totp" && policy.operation !== "totp.code") throw new Error(restricted);
      if (kind !== "secret" && kind !== "totp") throw new Error(restricted);
    }
    const encrypted = encrypt(packed, policy, cleanName);
    const tagsJson = params.tags ? JSON.stringify(params.tags) : null;
    const totpIssuer =
      kind === "totp" && params.access && typeof params.access === "object" && "issuer" in params.access
        ? typeof (params.access as { issuer?: unknown }).issuer === "string"
          ? (params.access as { issuer: string }).issuer.trim() || undefined
          : undefined
        : undefined;

    const existing = db
      .prepare<[string], { created_at: string }>(
        `SELECT created_at FROM env_variables WHERE name = ?`
      )
      .get(cleanName);

    const createdAt = existing ? existing.created_at : now;

    const stmt = db.prepare(
      `INSERT OR REPLACE INTO env_variables 
       (name, encrypted_value, description, service, tags, kind, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );

    stmt.run(
      cleanName,
      encrypted,
      params.description?.trim() || null,
      params.service?.trim() || totpIssuer || inferService(cleanName, kind) || null,
      tagsJson,
      kind,
      createdAt,
      now
    );
    return { name: cleanName, kind };
  }

  async function saveVariable(params: SaveVariableParams, owner = false): Promise<void> {
    const { name, kind } = writeVariableRow(params, owner);
    bb.realtime.publish(ENV_CATALOG_CHANGED, { name, action: "save", kind });
  }

  async function deleteVariable(name: string, owner = false): Promise<boolean> {
    if (!owner && isProtected(name)) throw new Error(restricted);
    const cleanName = name.trim();
    const stmt = db.prepare(`DELETE FROM env_variables WHERE name = ?`);
    const info = stmt.run(cleanName);
    const deleted = info.changes > 0;
    if (deleted) {
      bb.realtime.publish(ENV_CATALOG_CHANGED, { name: cleanName, action: "delete" });
    }
    return deleted;
  }

  async function exportAll(format: "env" | "json", names?: string[]): Promise<string> {
    const selected = names && new Set(names);
    const stmt = db.prepare<[], DbRow>(
      `SELECT * FROM env_variables ORDER BY name ASC`
    );
    const rows = stmt.all();
    const records = rows.filter(r =>
      !r.encrypted_value.startsWith(marker) && (!selected || selected.has(r.name))
    ).map((r) => {
      const stored = decrypt(r.encrypted_value, r.name);
      const unpacked = unpackStoredValue(parseKind(r.kind), stored);
      return {
        name: r.name,
        kind: unpacked.kind,
        value: unpacked.value,
        access: unpacked.access,
        description: r.description ?? undefined,
        tags: parseTags(r.tags) ?? undefined,
        service: r.service ?? undefined,
      };
    });

    if (format === "json") {
      return JSON.stringify(records, null, 2);
    }

    const lines: string[] = [];
    for (const r of records) {
      if (r.description || r.kind !== "secret") {
        lines.push(
          `# ${r.description ?? r.kind}${r.service ? ` (${r.service})` : ""} [${r.kind}]`,
        );
      }
      const raw =
        r.kind === "secret"
          ? (r.value ?? "")
          : JSON.stringify({ v: 1, kind: r.kind, access: r.access });
      const escaped =
        raw.includes(" ") || raw.includes("\n") || raw.includes('"')
          ? JSON.stringify(raw)
          : raw;
      lines.push(`${r.name}=${escaped}`);
    }
    return lines.join("\n");
  }

  function importContent(content: string, format: "env" | "json", overwrite = true, policy: Policy = ordinary, skipProtected = false) {
    const rows = parseImport(content, format);
    const exists = db.prepare("SELECT 1 FROM env_variables WHERE name = ?");
    const count = db.transaction(() => {
      let written = 0;
      for (const row of rows) {
        if ((!overwrite && exists.get(row.name)) || (skipProtected && isProtected(row.name))) continue;
        writeVariableRow({ ...row, policy });
        written++;
      }
      return written;
    })();
    if (count) bb.realtime.publish(ENV_CATALOG_CHANGED, { action: "import", count });
    return count;
  }

  // Journal metadata never includes credentials, broker queries or response bodies.
  interface ThreadInfo {
    title: string | null;
    projectId: string | null;
    projectName: string | null;
  }

  async function threadInfo(threadId: string, knownProjectId?: string | null): Promise<ThreadInfo> {
    const info: ThreadInfo = { title: null, projectId: knownProjectId ?? null, projectName: null };
    try {
      const thread = await bb.sdk.threads.get({ threadId, signal: AbortSignal.timeout(3000) });
      info.title = thread.title ?? thread.titleFallback ?? null;
      info.projectId = info.projectId ?? thread.projectId ?? null;
    } catch (err) {
      bb.log.warn(`journal: thread lookup failed for ${threadId}: ${String(err)}`);
    }
    if (info.projectId) {
      try {
        const project = (await bb.sdk.projects.get({
          projectId: info.projectId,
          signal: AbortSignal.timeout(3000),
        })) as { name?: string | null };
        info.projectName = project.name ?? null;
      } catch {
        // The id alone is enough.
      }
    }
    return info;
  }

  /** Written in the background so the value is returned at once; a journal failure never blocks. */
  function recordAccess(
    entry: Pick<JournalInput, "name" | "outcome" | "via" | "purpose">,
    who: { threadId?: string | null; projectId?: string | null },
  ): void {
    void (async () => {
      const info = who.threadId ? await threadInfo(who.threadId, who.projectId) : null;
      journal.addJournal({
        ...entry,
        threadId: who.threadId ?? null,
        threadTitle: info?.title ?? null,
        projectId: info?.projectId ?? who.projectId ?? null,
        projectName: info?.projectName ?? null,
      });
      bb.realtime.publish("env-catalog:journal-changed", {});
    })().catch((err: unknown) => bb.log.warn(`journal: write failed: ${String(err)}`));
  }

  /**
   * Page RPCs need an unlock token once a PIN is set. Other plugins (callRpc, verified by the host)
   * pass: they read credentials the way agents and the CLI do.
   */
  function gate(token: string | null | undefined, context?: ExperimentalPluginRpcHandlerContext): void {
    if (context?.experimental_caller?.kind === "plugin") return;
    uiLock.requireUnlocked(token ?? null);
  }

  function ownerSession(token: string | null | undefined, context?: ExperimentalPluginRpcHandlerContext) {
    if (!token || context?.experimental_caller?.kind === "plugin") return false;
    const status = uiLock.status(token);
    return status.enabled && status.unlocked;
  }

  const lockChanged = () => bb.realtime.publish(ENV_CATALOG_LOCK_CHANGED, {});
  lockSettings.onChange((next) => {
    lockConfig = parseLockConfig(next);
    lockChanged();
  });

  async function readForTotp(name: string, permits: (policy: Policy) => boolean): Promise<TotpLookupResult> {
    const stmt = db.prepare<[string], DbRow>(`SELECT * FROM env_variables WHERE name = ?`);
    const row = stmt.get(name.trim());
    if (!row) return { status: "missing" };
    const { policy } = splitEnvelope(row.encrypted_value);
    if (!permits(policy)) return { status: "denied", name: row.name };
    const stored = decrypt(row.encrypted_value, row.name);
    const unpacked = unpackStoredValue(parseKind(row.kind), stored);
    return {
      status: "ok",
      name: row.name,
      kind: unpacked.kind,
      value: unpacked.value,
      access: unpacked.access,
      service: row.service ?? undefined,
      description: row.description ?? undefined,
    };
  }

  const issueTotpCode = registerTotp(bb, {
    readForTotp,
    audit: (entry, caller) => recordAccess(entry, caller),
  });

  // Register RPC Handlers for Frontend UI
  const handlers: ExperimentalPluginRpcHandlersWithContext<typeof rpcContract> = {
    env_list: async ({ unlockToken, query, kind }, context) => {
      gate(unlockToken, context);
      return { variables: await listSummaries(query, kind) };
    },
    env_get_value: async ({ unlockToken, name }, context) => {
      gate(unlockToken, context);
      const record = await getVariable(name, ownerSession(unlockToken, context) ? "owner" : "ordinary");
      if (!record) {
        throw new Error(`Secret '${name}' not found.`);
      }
      return {
        name: record.name,
        kind: record.kind,
        value: record.value,
        access: record.access,
        reveal: revealText(record.kind, record.stored),
        policy: record.policy,
        description: record.description ?? null,
        service: record.service ?? null,
        tags: record.tags ?? null,
      };
    },
    env_save: async ({ unlockToken, ...params }, context) => {
      gate(unlockToken, context);
      const owner = ownerSession(unlockToken, context);
      if (params.policy && params.policy.mode !== "ordinary" && !owner) throw new Error(restricted);
      await saveVariable(params, owner);
      return { success: true, name: params.name.trim() };
    },
    env_totp_code: async ({ unlockToken, name }, context) => {
      gate(unlockToken, context);
      const via = ownerSession(unlockToken, context) ? "owner" : "cli";
      const res = await issueTotpCode({ name }, via, {});
      if (!res.ok) throw new Error(res.message);
      return {
        name: res.name,
        code: res.code,
        remainingSeconds: res.remainingSeconds,
        period: res.period,
        digits: res.digits,
        expiresAtMs: res.expiresAtMs,
        issuer: res.issuer,
        account: res.account,
        service: res.service,
      };
    },
    env_save_totp_batch: async ({ unlockToken, entries, policy, overwrite }, context) => {
      gate(unlockToken, context);
      const owner = ownerSession(unlockToken, context);
      const resolvedPolicy = policySchema.parse(policy ?? (owner ? vault : ordinary));
      if (resolvedPolicy.mode !== "ordinary" && !owner) throw new Error(restricted);
      const exists = db.prepare("SELECT 1 FROM env_variables WHERE name = ?");
      const saved: string[] = [];
      const skipped: string[] = [];
      db.transaction(() => {
        for (const entry of entries) {
          const cleanName = entry.name.trim();
          if (!overwrite && exists.get(cleanName)) {
            skipped.push(cleanName);
            continue;
          }
          if (!owner && isProtected(cleanName)) {
            skipped.push(cleanName);
            continue;
          }
          writeVariableRow(
            {
              name: cleanName,
              kind: "totp",
              access: entry.access,
              policy: resolvedPolicy,
              service: entry.service ?? entry.access.issuer ?? null,
              description: entry.description ?? null,
              tags: entry.tags ?? null,
            },
            owner,
          );
          saved.push(cleanName);
        }
      })();
      if (saved.length > 0) {
        bb.realtime.publish(ENV_CATALOG_CHANGED, { action: "import", count: saved.length });
      }
      return { saved, skipped };
    },
    env_delete: async ({ unlockToken, name }, context) => {
      gate(unlockToken, context);
      const success = await deleteVariable(name, ownerSession(unlockToken, context));
      return { success };
    },
    env_export: async ({ unlockToken, format, names }, context) => {
      gate(unlockToken, context);
      return { content: await exportAll(format, names) };
    },
    env_preview_import: async ({ unlockToken, content, format }, context) => {
      gate(unlockToken, context);
      return { names: parseImport(content, format).map(row => row.name) };
    },
    env_import: async ({ unlockToken, content, format, overwrite, skipProtected }, context) => {
      gate(unlockToken, context);
      // Only a live page session can import owner-only entries. Never trust a policy in the file.
      const owner = ownerSession(unlockToken, context);
      if (unlockToken && !owner) throw new Error(restricted);
      const policy = owner ? vault : ordinary;
      return { importedCount: importContent(content, format, overwrite, policy, skipProtected) };
    },
    journal_list: async ({ unlockToken, limit, name }, context) => {
      gate(unlockToken, context);
      return { entries: journal.listJournal(limit ?? 200, name) };
    },
    lock_status: async ({ unlockToken }) => uiLock.status(unlockToken ?? null),
    lock_unlock: async ({ passcode }) => ({ unlockToken: await uiLock.unlock(passcode) }),
    lock_lock: async ({ unlockToken }) => {
      uiLock.lock(unlockToken ?? null);
      return { success: true };
    },
    lock_set: async ({ currentPasscode, passcode }) => {
      const wasEnabled = uiLock.status(null).enabled;
      const token = await uiLock.setPasscode(currentPasscode, passcode);
      recordAccess({ name: PAGE_LOCK_JOURNAL_NAME, outcome: wasEnabled ? "lock-changed" : "lock-set", via: "page" }, {});
      lockChanged();
      return { unlockToken: token };
    },
    lock_disable: async ({ passcode }) => {
      await uiLock.disable(passcode);
      recordAccess({ name: PAGE_LOCK_JOURNAL_NAME, outcome: "lock-removed", via: "page" }, {});
      lockChanged();
      return { success: true };
    },
  };
  bb.rpc.register(rpcContract, handlers);
  bb.log.info("Env Catalog RPC handlers registered");

  const runCredential = registerBroker(bb, getVariable, (name, action, via, outcome, caller) => {
    recordAccess({ name, via, outcome, purpose: action }, caller);
  });

  // Register Agent Tools
  bb.agents.registerTool({
    name: "env_get",
    description:
      "Read an ordinary credential. Restricted entries do not reveal values. Prefer env_http when an operation is available.",
    parameters: z.object({
      name: z.string().describe("Exact name of the variable (e.g. OPENAI_API_KEY, TAVILY_API_KEY)"),
      purpose: z
        .string()
        .optional()
        .describe("Optional, one short sentence: what you need it for (written to the issuance journal)"),
    }),
    presentation: {
      label: {
        pending: "Reading secret from Env Catalog",
        completed: "Read secret from Env Catalog",
      },
    },
    async execute({ name, purpose }, ctx) {
      if (isProtected(name)) {
        recordAccess({ name, outcome: "denied", via: "tool" }, ctx);
        return JSON.stringify({ found: true, restricted: true, message: restricted });
      }
      const item = await getVariable(name);
      if (!item) {
        return JSON.stringify({
          found: false,
          name,
          message: `Variable '${name}' is not found in Env Catalog. Call 'env_list' to see available keys.`,
        });
      }
      if (item.kind === "totp") {
        recordAccess(
          { name: item.name, outcome: "denied", via: "tool", purpose: purpose ?? "totp raw secret blocked" },
          { threadId: ctx?.threadId || process.env.BB_THREAD_ID, projectId: ctx?.projectId },
        );
        return JSON.stringify({
          found: true,
          name: item.name,
          kind: item.kind,
          secretOmitted: true,
          access: publicAccessView(item.access),
          description: item.description,
          service: item.service,
          message: "TOTP secrets are never returned to agents. Call 'env_totp' to get the current one-time code.",
        });
      }
      recordAccess(
        { name: item.name, outcome: "issued", via: "tool", purpose },
        { threadId: ctx?.threadId || process.env.BB_THREAD_ID, projectId: ctx?.projectId },
      );
      return JSON.stringify({
        found: true,
        name: item.name,
        kind: item.kind,
        value: item.value,
        access: item.access,
        description: item.description,
        service: item.service,
      });
    },
  });

  bb.agents.registerTool({
    name: "env_list",
    description:
      "List credential names in Env Catalog (API keys, FTP, SSH, logins). Values are omitted. Filter with query or kind.",
    parameters: z.object({
      query: z.string().optional().describe("Optional filter by name, service, kind, or description"),
      kind: credentialKindSchema
        .optional()
        .describe("Optional type filter: secret, ftp, ssh, login, or totp"),
    }),
    presentation: {
      label: {
        pending: "Listing keys in Env Catalog",
        completed: "Listed keys in Env Catalog",
      },
    },
    async execute({ query, kind }) {
      const summaries = await listSummaries(query, kind);
      return JSON.stringify({
        count: summaries.length,
        variables: summaries.map((s) => ({
          name: s.name,
          kind: s.kind,
          service: s.service,
          description: s.description,
          policy: s.policy,
          summary: s.maskedValue,
          tags: s.tags,
          updatedAt: s.updatedAt,
        })),
      });
    },
  });

  bb.agents.registerTool({
    name: "env_set",
    description:
      "Store or update a credential in Env Catalog: API key (kind=secret), FTP/FTPS/SFTP, SSH host+private key, site login, or 2FA/TOTP authenticator entry. Available to every enrolled machine.",
    parameters: z.object({
      name: z.string().describe("Stable name (e.g. OPENAI_API_KEY, OVH_SSH, FTP_OHMYSEO, TOTP_GITHUB)"),
      kind: credentialKindSchema
        .optional()
        .describe("secret (default), ftp, ssh, login, or totp"),
      value: z
        .string()
        .optional()
        .describe("Secret string when kind is secret (API key, token, PEM as a single value)"),
      description: z.string().optional().describe("Short note"),
      service: z.string().optional().describe("Service label (OpenAI, OVH, Beget…)"),
      tags: z.array(z.string()).optional(),
      protocol: z.enum(["ftp", "ftps", "sftp"]).optional().describe("FTP kind: protocol"),
      host: z.string().optional().describe("FTP/SSH/login host"),
      port: z.number().optional().describe("Port; default 21 for FTP, 22 for SSH/SFTP"),
      username: z.string().optional(),
      password: z.string().optional().describe("FTP or login password"),
      privateKey: z.string().optional().describe("SSH private key PEM / OpenSSH text"),
      passphrase: z.string().optional().describe("Optional passphrase for the SSH key"),
      fingerprint: z.string().optional().describe("Optional SHA-256 host key fingerprint"),
      root: z.string().optional().describe("FTP remote root path"),
      url: z.string().optional().describe("Login panel URL"),
      uri: z.string().optional().describe("TOTP kind: otpauth://totp/... URL"),
      secret: z.string().optional().describe("TOTP kind: Base32 secret key (alternative to uri)"),
      issuer: z.string().optional().describe("TOTP kind: service / issuer label"),
      account: z.string().optional().describe("TOTP kind: account email or username"),
      algorithm: z.enum(["SHA1", "SHA256", "SHA512"]).optional().describe("TOTP kind: HMAC algorithm (default SHA1)"),
      digits: z.number().optional().describe("TOTP kind: 6 (default) or 8"),
      period: z.number().optional().describe("TOTP kind: window in seconds (default 30)"),
    }),
    presentation: {
      label: {
        pending: "Saving secret to Env Catalog",
        completed: "Saved secret to Env Catalog",
      },
    },
    async execute(
      {
        name,
        kind,
        value,
        description,
        service,
        tags,
        protocol,
        host,
        port,
        username,
        password,
        privateKey,
        passphrase,
        fingerprint,
        root,
        url,
        uri,
        secret,
        issuer,
        account,
        algorithm,
        digits,
        period,
      },
      ctx,
    ) {
      const resolved = parseKind(kind ?? "secret");
      const access =
        resolved === "secret"
          ? undefined
          : accessFromFlat(resolved, {
              protocol,
              host,
              port,
              username,
              password,
              privateKey,
              passphrase,
              fingerprint,
              root,
              url,
              uri,
              secret,
              issuer,
              account,
              algorithm,
              digits,
              period,
            });
      await saveVariable({
        name,
        kind: resolved,
        value,
        access,
        description,
        service,
        tags,
      });
      recordAccess(
        { name: name.trim(), outcome: "saved", via: "tool" },
        { threadId: ctx?.threadId || process.env.BB_THREAD_ID, projectId: ctx?.projectId },
      );
      return JSON.stringify({
        success: true,
        name: name.trim(),
        kind: resolved,
        message: `Saved '${name.trim()}' (${resolved}) in Env Catalog.`,
      });
    },
  });

  bb.agents.registerTool({
    name: "env_delete",
    description: "Delete an environment variable from the Env Catalog.",
    parameters: z.object({
      name: z.string().describe("Variable name to delete"),
    }),
    presentation: {
      label: {
        pending: "Deleting secret from Env Catalog",
        completed: "Deleted secret from Env Catalog",
      },
    },
    async execute({ name }, ctx) {
      const deleted = await deleteVariable(name);
      if (deleted) {
        recordAccess(
          { name: name.trim(), outcome: "deleted", via: "tool" },
          { threadId: ctx?.threadId || process.env.BB_THREAD_ID, projectId: ctx?.projectId },
        );
      }
      return JSON.stringify({
        success: deleted,
        name,
        message: deleted
          ? `Deleted '${name}' from Env Catalog.`
          : `Variable '${name}' not found.`,
      });
    },
  });

  async function requestSecretsFromUser(options: {
    threadId: string;
    fields: Array<{
      name: string;
      kind?: CredentialKind | null;
      description?: string | null;
      service?: string | null;
    }>;
    purpose?: string | null;
    signal?: AbortSignal;
  }): Promise<
    | { outcome: "submitted"; payload: import("./contracts.js").EnvRequestResponse & { protectedByDefault: boolean } }
    | { outcome: "cancelled"; reason: string }
  > {
    const title =
      options.fields.length === 1
        ? `Add ${options.fields[0].name} to Env Catalog`
        : `Add secrets to Env Catalog (${options.fields.length} variables)`;

    const protectedByDefault = uiLock.status(null).enabled;
    const result = await bb.ui.requestInput(
      {
        threadId: options.threadId,
        rendererId: ENV_REQUEST_RENDERER_ID,
        title,
        presentation: {
          label: {
            pending: `Waiting for ${options.fields.length} credential${options.fields.length === 1 ? "" : "s"}`,
            // No count: this fallback is shown even when the form came back empty or rejected.
            completed: "Env Catalog form submitted",
          },
          icon: { glyph: "Lock" },
        },
        // Runs when the form is submitted, BEFORE the catalog write. It describes the submission
        // only; whether anything was stored is reported by env_request / the CLI after the write.
        describeSubmission: (value) => {
          try {
            const parsed = envRequestResponseSchema.safeParse(value);
            if (!parsed.success) {
              return {
                title: "Env Catalog form submitted",
                detail: "The form response could not be read. Values are not shown.",
                payload: { names: [], kinds: {}, rejected: false },
              };
            }
            // Same check as persistRequestPayload: an unrequested name rejects the whole response,
            // so the row never shows less than what the catalog would store.
            const check = checkRequestSubmission(parsed.data, options.fields.map((f) => f.name));
            if (!check.ok) {
              return {
                title: "Env Catalog form rejected",
                detail:
                  "The response named a credential this request did not ask for. Nothing from it will be stored. Values are not shown.",
                payload: { names: [], kinds: {}, rejected: true },
              };
            }
            const names = check.names;
            if (names.length === 0) {
              return {
                title: "Env Catalog form submitted empty",
                detail: "No requested credentials were filled in. Values are not shown.",
                payload: { names: [], kinds: {}, rejected: false },
              };
            }
            const label = names.map((n) => `${n.name} (${n.kind})`).join(", ");
            return {
              title:
                names.length === 1
                  ? `Submitted ${names[0].name} to Env Catalog`
                  : `Submitted ${names.length} credentials to Env Catalog`,
              detail: `Form submitted with: ${label}. Values are not shown.`,
              payload: { names: names.map((n) => n.name), kinds: Object.fromEntries(names.map((n) => [n.name, n.kind])), rejected: false },
            };
          } catch (err) {
            bb.log.warn(
              `Env Catalog: could not describe secret-request submission (${options.fields.length} field(s)): ${err instanceof Error ? err.message : String(err)}`,
            );
            return { title: "Submitted to Env Catalog", detail: "Credentials were submitted. Values are not shown." };
          }
        },
        payload: {
          purpose: options.purpose ?? null,
          protectedByDefault,
          fields: options.fields.map((f) => ({
            name: f.name,
            kind: parseKind(f.kind ?? "secret"),
            description: f.description ?? null,
            service: f.service ?? inferService(f.name, parseKind(f.kind ?? "secret")) ?? null,
          })),
        },
      },
      { signal: options.signal }
    );

    if (result.outcome === "cancelled") {
      return { outcome: "cancelled", reason: result.reason };
    }

    const parsed = envRequestResponseSchema.safeParse(result.value);
    if (!parsed.success) {
      throw new Error("Invalid response received from secret input form.");
    }
    bb.log.info(
      `Env Catalog secret request submitted (${parsed.data.entries?.length ?? Object.keys(parsed.data.values ?? {}).length} credential(s); names only, values never logged)`,
    );

    return { outcome: "submitted", payload: { ...parsed.data, protectedByDefault } };
  }

  /**
   * Map a catalog write error to text that is safe for the journal, agent output and CLI output.
   * Only fixed validation phrases from kinds.ts and an error code are kept; any other exception
   * text (which could echo submitted data) is replaced by a generic reason.
   */
  function safeWriteFailureReason(err: unknown): string {
    const message = err instanceof Error ? err.message : "";
    const known = [
      /^Secret value cannot be empty$/,
      /^Secret value cannot exceed \d+ bytes$/,
      /^Credential cannot exceed \d+ bytes$/,
      /^Login needs a URL or host$/,
      /^TOTP secret /,
      /^HOTP /,
      /^Only otpauth:\/\/totp\//,
    ];
    if (known.some((re) => re.test(message))) return message;
    const invalidFields = /^(Invalid (?:FTP|SSH|login|TOTP) fields)/.exec(message);
    if (invalidFields) return invalidFields[1];
    const code = (err as { code?: unknown } | null)?.code;
    if (typeof code === "string" && /^[A-Z0-9_]{1,64}$/.test(code)) return `storage error ${code}`;
    return "catalog write failed";
  }

  type PersistResult = {
    saved: string[];
    failed: { name: string; error: string } | null;
    /** Set when the response named something the request did not ask for; nothing was written. */
    rejected: { unrequested: number } | null;
  };

  async function persistRequestPayload(
    payload: import("./contracts.js").EnvRequestResponse & { protectedByDefault: boolean },
    fields: Array<{ name: string; kind?: CredentialKind | null; description?: string | null; service?: string | null }>,
  ): Promise<PersistResult> {
    // Check every submitted name before the first write, with the same function the timeline
    // row uses. One unrequested name rejects the whole response and nothing is written.
    const check = checkRequestSubmission(payload, fields.map((f) => f.name));
    if (!check.ok) {
      bb.log.warn(
        `Env Catalog: rejected secret-request response with ${check.unrequested.length} unrequested name(s); nothing written (values never logged)`,
      );
      return { saved: [], failed: null, rejected: { unrequested: check.unrequested.length } };
    }

    // A name is reported as saved only after its catalog write succeeded; the first failed
    // write stops the batch, and the names after it are neither written nor reported.
    const writes: SaveVariableParams[] = [];
    if (payload.entries && payload.entries.length > 0) {
      for (const entry of payload.entries) {
        const fieldMeta = fields.find((f) => f.name === entry.name);
        writes.push({
          name: entry.name,
          kind: parseKind(entry.kind ?? fieldMeta?.kind ?? "secret"),
          value: entry.value,
          access: entry.access,
          description: entry.description ?? fieldMeta?.description ?? undefined,
          service: entry.service ?? fieldMeta?.service ?? undefined,
        });
      }
    } else {
      for (const [key, val] of Object.entries(payload.values ?? {})) {
        const fieldMeta = fields.find((f) => f.name === key);
        writes.push({
          name: key,
          kind: "secret",
          value: val,
          description: fieldMeta?.description ?? undefined,
          service: fieldMeta?.service ?? undefined,
        });
      }
    }
    const saved: string[] = [];
    for (const write of writes) {
      let written: { name: string; kind: CredentialKind };
      try {
        written = writeVariableRow({ ...write, policy: payload.protectedByDefault || uiLock.status(null).enabled ? vault : ordinary });
      } catch (err) {
        // Never pass the raw exception text on: return and log only a known safe reason.
        const reason = safeWriteFailureReason(err);
        bb.log.warn(
          `Env Catalog: catalog write failed for requested '${write.name}' after ${saved.length} saved (values never logged): ${reason}`,
        );
        return { saved, failed: { name: write.name, error: reason }, rejected: null };
      }
      // The row is stored, so it counts as saved whatever happens to the notification below.
      saved.push(written.name);
      try {
        bb.realtime.publish(ENV_CATALOG_CHANGED, { name: written.name, action: "save", kind: written.kind });
      } catch (err) {
        bb.log.warn(
          `Env Catalog: saved '${written.name}' but the change notification failed; open pages show it after a reload: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    bb.log.info(
      `Env Catalog: saved ${saved.length} requested credential(s) after catalog write: ${saved.join(", ") || "(none)"}`,
    );
    return { saved, failed: null, rejected: null };
  }

  /** Agent/CLI text for a finished request; "saved" only for names whose write succeeded. */
  function describePersistResult(result: PersistResult): {
    success: boolean;
    message: string;
  } {
    if (result.rejected) {
      return {
        success: false,
        message:
          "The form response named a credential this request did not ask for, so the whole response was rejected. Nothing was saved.",
      };
    }
    const savedPart =
      result.saved.length > 0 ? `Saved and encrypted in Env Catalog: ${result.saved.join(", ")}.` : "Nothing was saved.";
    if (result.failed) {
      return {
        success: false,
        message: `Could not save '${result.failed.name}' to Env Catalog (${result.failed.error}). ${savedPart}`,
      };
    }
    if (result.saved.length === 0) {
      return { success: false, message: "The form was submitted without any credentials. Nothing was saved." };
    }
    return {
      success: true,
      message: `${savedPart} The values are preserved for future use and never disclosed in chat history.`,
    };
  }

  bb.agents.registerTool({
    name: "env_request",
    description:
      "Securely prompt the user for credentials (API key, FTP, SSH key, or login) via a masked in-app form. Use whenever access is missing from Env Catalog instead of asking in chat. Values are encrypted and never appear in the transcript.",
    parameters: z.object({
      name: z
        .string()
        .optional()
        .describe(
          "Variable name to request (e.g. OPENAI_API_KEY). If requesting multiple, use 'names' or comma-separated names."
        ),
      names: z
        .array(z.string())
        .optional()
        .describe(
          "List of variable names if requesting multiple at once (e.g. ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY'])"
        ),
      purpose: z
        .string()
        .optional()
        .describe(
          "Short reason why this API key is needed (shown to the user in the prompt dialog)"
        ),
      description: z
        .string()
        .optional()
        .describe("Short description of what the key is"),
      kind: credentialKindSchema
        .optional()
        .describe("secret (default), ftp, ssh, login, or totp — selects the form fields shown to the user"),
      service: z
        .string()
        .optional()
        .describe("Service label (OpenAI, OVH, Beget…)"),
    }),
    presentation: {
      label: {
        pending: "Requesting secret from user via secure form",
        completed: "Requested secret from user via secure form",
      },
    },
    async execute(params, ctx) {
      const targetThreadId = ctx.threadId || process.env.BB_THREAD_ID;
      if (!targetThreadId) {
        return JSON.stringify({
          success: false,
          error: "Cannot request secrets without an active thread context.",
        });
      }

      const rawNames: string[] = [];
      if (params.names && Array.isArray(params.names) && params.names.length > 0) {
        for (const n of params.names) {
          if (typeof n === "string" && n.trim()) rawNames.push(n.trim());
        }
      } else if (params.name && params.name.trim()) {
        const split = params.name.split(",").map((s) => s.trim()).filter(Boolean);
        rawNames.push(...split);
      }

      if (rawNames.length === 0) {
        return JSON.stringify({
          success: false,
          error: "Specify at least one variable name to request (e.g. name: 'OPENAI_API_KEY').",
        });
      }

      const fields = rawNames.map((name) => ({
        name,
        kind: parseKind(params.kind ?? "secret"),
        description: params.description ?? null,
        service: params.service ?? inferService(name, parseKind(params.kind ?? "secret")) ?? null,
      }));

      const promptResult = await requestSecretsFromUser({
        threadId: targetThreadId,
        fields,
        purpose: params.purpose ?? null,
        signal: ctx.signal,
      });

      if (promptResult.outcome === "cancelled") {
        return JSON.stringify({
          success: false,
          cancelled: true,
          reason: promptResult.reason,
          message: `The user dismissed or cancelled the secret input form (${promptResult.reason}). Proceed with available alternatives or ask how to proceed.`,
        });
      }

      const persisted = await persistRequestPayload(promptResult.payload, fields);
      const outcome = describePersistResult(persisted);

      return JSON.stringify({
        success: outcome.success,
        saved: persisted.saved,
        ...(persisted.failed ? { failed: persisted.failed.name, error: persisted.failed.error } : {}),
        ...(persisted.rejected ? { rejected: true } : {}),
        message: outcome.message,
      });
    },
  });

  // Dynamic Instructions for Agents
  bb.agents.contributeInstructions(() => {
    return "Env Catalog: env_list shows names and policy. For 2FA/TOTP codes use env_totp (or bb env-catalog totp <NAME> --wait-if-lt 6 --raw in shell scripts) — TOTP secrets are never exposed to agents; never print 2FA codes in chat. For restricted API keys use env_http with credential and the exact approved action; only tavily.search accepts query. A null operation on a restricted entry means owner-only. Never ask to bypass restrictions. env_get and CLI get expose ordinary values: avoid printing them, returning them to the model or writing them to files. Use env_request for missing credentials (including kind='totp'), never ask for keys in chat. Use env_set only for ordinary entries. Access is journalled.";
  });

  // CLI Command Registration
  const usage = [
    "Env Catalog CLI",
    "",
    "Usage:",
    "  bb env-catalog list [--query <text>] [--kind secret|ftp|ssh|login|totp] [--json]",
    "  bb env-catalog get <NAME> [--raw] [--purpose <text>]",
    "  bb env-catalog totp <NAME> [--wait-if-lt <sec>] [--raw] [--json] [--purpose <text>]",
    "  bb env-catalog import-totp <otpauth://...|otpauth-migration://...> [--name <NAME>] [--overwrite] [--json]",
    "  bb env-catalog run <NAME> <ACTION> [QUERY]",
    "  bb env-catalog set <NAME> <VALUE> [--desc <text>] [--service <text>]",
    "  bb env-catalog set <NAME> --kind ftp --host <h> --user <u> --password <p> [--protocol ftp|ftps|sftp] [--port <n>] [--root <path>] [--fingerprint <hex>]",
    "  bb env-catalog set <NAME> --kind ssh --host <h> --user <u> --private-key <pem> [--port 22] [--passphrase <p>] [--fingerprint <hex>]",
    "  bb env-catalog set <NAME> --kind login --user <u> --password <p> [--url <url>] [--host <h>]",
    "  bb env-catalog set <NAME> --kind totp (--uri <otpauth://...> | --secret <base32>) [--issuer <name>] [--account <acc>] [--algorithm SHA1|SHA256|SHA512] [--digits 6|8] [--period 30]",
    "  bb env-catalog request <NAME...> [--kind secret|ftp|ssh|login|totp] [--purpose <text>] [--describe <NAME> <text>] [--service <text>]",
    "  bb env-catalog delete <NAME>",
    "  bb env-catalog export [--format env|json]",
    "  bb env-catalog lock status|reset",
  ].join("\n");

  function parseCliRequest(args: string[]): {
    names: string[];
    purpose: string | null;
    descriptions: Map<string, string>;
    services: Map<string, string>;
    defaultService: string | null;
    threadId: string | null;
    kind: CredentialKind;
  } {
    const names: string[] = [];
    const descriptions = new Map<string, string>();
    const services = new Map<string, string>();
    let defaultService: string | null = null;
    let purpose: string | null = null;
    let threadId: string | null = null;
    let kind: CredentialKind = "secret";

    for (let i = 0; i < args.length; i++) {
      const token = args[i] ?? "";
      if (!token.startsWith("--")) {
        names.push(token.trim());
        continue;
      }
      if (token === "--kind") {
        i++;
        kind = parseKind(args[i]?.trim());
        continue;
      }
      if (token === "--thread") {
        i++;
        threadId = args[i]?.trim() ?? null;
        continue;
      }
      if (token === "--purpose") {
        i++;
        purpose = args[i]?.trim() ?? null;
        continue;
      }
      if (token === "--service") {
        i++;
        const next1 = args[i]?.trim();
        const next2 = args[i + 1]?.trim();
        if (next1 && next2 && !next2.startsWith("--")) {
          services.set(next1, next2);
          i++;
        } else if (next1) {
          defaultService = next1;
        }
        continue;
      }
      if (token === "--describe") {
        const varName = args[++i]?.trim();
        const desc = args[++i]?.trim();
        if (varName && desc) {
          descriptions.set(varName, desc);
        }
        continue;
      }
    }

    return { names, purpose, descriptions, services, defaultService, threadId, kind };
  }

  bb.cli.register({
    name: "env-catalog",
    summary: "Manage encrypted API keys, FTP, SSH, and logins in Env Catalog",
    commands: [
      {
        name: "list",
        summary: "List stored environment variables",
        usage: "bb env-catalog list [--query <text>] [--kind secret|ftp|ssh|login|totp] [--json]",
      },
      {
        name: "get",
        summary: "Read an ordinary entry (recorded in the journal)",
        usage: "bb env-catalog get <NAME> [--raw] [--purpose <text>]",
      },
      {
        name: "totp",
        summary: "Generate a current 2FA (TOTP) code without exposing the secret key",
        usage: "bb env-catalog totp <NAME> [--wait-if-lt <sec>] [--raw] [--json] [--purpose <text>]",
      },
      {
        name: "import-totp",
        summary: "Import 2FA accounts from an otpauth:// or Google Authenticator migration URI",
        usage: "bb env-catalog import-totp <URI> [--name <NAME>] [--overwrite] [--json]",
      },
      {
        name: "run",
        summary: "Run an approved protected-mode command without printing its key",
        usage: "bb env-catalog run <NAME> <ACTION> [QUERY]",
      },
      {
        name: "set",
        summary: "Store or update a secret",
        usage:
          "bb env-catalog set <NAME> <VALUE> | --kind ftp|ssh|login|totp …",
      },
      {
        name: "request",
        summary: "Securely request secrets from user via masked form in thread",
        usage:
          "bb env-catalog request <NAME...> [--kind secret|ftp|ssh|login|totp] [--purpose <text>]",
      },
      {
        name: "delete",
        summary: "Delete a secret",
        usage: "bb env-catalog delete <NAME>",
      },
      {
        name: "export",
        summary: "Export ordinary entries only as .env or JSON",
        usage: "bb env-catalog export [--format env|json]",
      },
      {
        name: "lock",
        summary: "Show or remove the PIN or password of the Env Catalog page (set it on the page)",
        usage: "bb env-catalog lock status|reset",
      },
    ],
    async run(argv, ctx) {
      const json = argv.includes("--json");
      const raw = argv.includes("--raw");
      const filtered = argv.filter((a) => a !== "--json" && a !== "--raw");
      const [command, ...args] = filtered;

      const reply = (data: unknown, text: string) => ({
        exitCode: 0,
        stdout: json ? JSON.stringify(data, null, 2) : text,
      });

      const error = (msg: string) => ({
        exitCode: 1,
        stderr: msg,
      });

      // A shell inside an agent session carries a thread id; the journal records it.
      const who = { threadId: ctx.threadId || process.env.BB_THREAD_ID, projectId: ctx.projectId };

      switch (command) {
        case undefined:
        case "help":
        case "--help":
          return { exitCode: 0, stdout: usage };

        case "list": {
          let q: string | undefined;
          const qIdx = args.indexOf("--query");
          if (qIdx !== -1 && args[qIdx + 1]) {
            q = args[qIdx + 1];
          }
          let kindFilter: CredentialKind | undefined;
          const kIdx = args.indexOf("--kind");
          if (kIdx !== -1 && args[kIdx + 1]) {
            kindFilter = parseKind(args[kIdx + 1]);
          }
          const items = await listSummaries(q, kindFilter);
          if (json) {
            return reply(items, "");
          }
          if (items.length === 0) {
            return reply([], "No credentials found.");
          }
          const table = items
            .map(
              (it) =>
                `${it.name.padEnd(28)} ${it.kind.padEnd(7)} ${it.policy.mode.padEnd(10)} ${it.maskedValue.padEnd(24)} ${
                  it.service ? `[${it.service}] ` : ""
                }${it.description || ""}`
            )
            .join("\n");
          return reply(items, table);
        }

        case "run": {
          if (args.length < 2 || args.length > 3) return error("Usage: bb env-catalog run <NAME> <ACTION> [QUERY]");
          const [credential, action, query] = args;
          const result = await runCredential({ credential, action, query }, who);
          return result.ok ? reply(result.data, JSON.stringify(result.data)) : error(result.error);
        }

        case "totp": {
          const name = args[0];
          if (!name) return error("2FA entry name required: bb env-catalog totp <NAME> [--wait-if-lt <sec>] [--raw] [--json]");
          const take = (flag: string) => {
            const idx = args.indexOf(flag);
            return idx !== -1 && args[idx + 1] ? args[idx + 1] : undefined;
          };
          const waitRaw = take("--wait-if-lt");
          const waitIfLessThan = waitRaw !== undefined ? Number(waitRaw) : 0;
          if (Number.isNaN(waitIfLessThan) || waitIfLessThan < 0) {
            return error("--wait-if-lt must be a non-negative number of seconds.");
          }
          const purpose = take("--purpose") ?? null;
          const res = await issueTotpCode({ name, waitIfLessThan, purpose }, "cli", { ...who, signal: ctx.signal });
          if (!res.ok) return error(res.message);
          if (raw) {
            return { exitCode: 0, stdout: res.code };
          }
          return reply(
            {
              name: res.name,
              code: res.code,
              remainingSeconds: res.remainingSeconds,
              period: res.period,
              digits: res.digits,
              issuer: res.issuer,
              account: res.account,
              service: res.service,
            },
            `${res.code} (${res.remainingSeconds}s left, ${res.name})`,
          );
        }

        case "import-totp": {
          const uri = args[0]?.startsWith("--") ? undefined : args[0];
          if (!uri) {
            return error("URI required: bb env-catalog import-totp <otpauth://... | otpauth-migration://...> [--name <NAME>] [--overwrite]");
          }
          const take = (flag: string) => {
            const idx = args.indexOf(flag);
            return idx !== -1 && args[idx + 1] ? args[idx + 1] : undefined;
          };
          const customName = take("--name");
          const overwrite = args.includes("--overwrite");
          let parsed: ReturnType<typeof parseTotpInput>;
          try {
            parsed = parseTotpInput(uri);
          } catch (err) {
            return error(err instanceof Error ? err.message : String(err));
          }
          const existingNames = new Set(
            db.prepare<[], { name: string }>("SELECT name FROM env_variables").all().map((r) => r.name.toUpperCase()),
          );
          const taken = new Set<string>(overwrite ? [] : existingNames);
          const saved: Array<{ name: string; service: string | null; issuer: string | null; account: string | null }> = [];
          const skipped: string[] = [];
          try {
            db.transaction(() => {
              for (const acc of parsed.accounts) {
                const name =
                  customName && parsed.accounts.length === 1
                    ? customName.trim()
                    : suggestTotpName(acc.issuer, acc.account, taken);
                taken.add(name.toUpperCase());
                if (!overwrite && existingNames.has(name.toUpperCase())) {
                  skipped.push(name);
                  continue;
                }
                if (isProtected(name)) {
                  skipped.push(name);
                  continue;
                }
                const service = acc.issuer || null;
                const desc = [acc.issuer, acc.account].filter(Boolean).join(" / ") || null;
                writeVariableRow({
                  name,
                  kind: "totp",
                  access: {
                    secret: acc.secret,
                    issuer: acc.issuer || undefined,
                    account: acc.account || undefined,
                    algorithm: acc.algorithm,
                    digits: acc.digits,
                    period: acc.period,
                  },
                  service,
                  description: desc,
                });
                saved.push({ name, service, issuer: acc.issuer || null, account: acc.account || null });
              }
            })();
          } catch (err) {
            return error(err instanceof Error ? err.message : String(err));
          }
          if (saved.length > 0) {
            bb.realtime.publish(ENV_CATALOG_CHANGED, { action: "import", count: saved.length });
            for (const item of saved) {
              recordAccess({ name: item.name, outcome: "saved", via: "cli" }, who);
            }
          }
          const lines = saved.map(
            (s) => `${s.name}${s.service ? ` [${s.service}]` : ""}${s.account ? ` (${s.account})` : ""}`,
          );
          return reply(
            { imported: saved.length, skipped: skipped.length, skippedHotp: parsed.skippedHotp, accounts: saved },
            saved.length > 0
              ? `Imported ${saved.length} 2FA account${saved.length === 1 ? "" : "s"}:\n${lines.join("\n")}`
              : "No 2FA accounts imported.",
          );
        }

        case "get": {
          const name = args[0];
          if (!name) return error("Variable name required: bb env-catalog get <NAME>");
          if (isProtected(name)) {
            recordAccess({ name, outcome: "denied", via: "cli" }, who);
            return error(restricted);
          }
          const item = await getVariable(name);
          if (!item) return error(`Variable '${name}' not found.`);
          if (item.kind === "totp") {
            recordAccess({ name: item.name, outcome: "denied", via: "cli", purpose: "totp raw secret blocked" }, who);
            return error(`TOTP secrets are not printed by 'get'. Run 'bb env-catalog totp ${item.name}' to get the current code.`);
          }
          const pIdx = args.indexOf("--purpose");
          recordAccess(
            { name: item.name, outcome: "issued", via: "cli", purpose: pIdx !== -1 ? (args[pIdx + 1] ?? null) : null },
            who,
          );
          const printable =
            item.kind === "secret" ? (item.value ?? "") : JSON.stringify(item.access, null, 2);
          if (raw) {
            return { exitCode: 0, stdout: printable };
          }
          return reply(item, `${item.name} (${item.kind})\n${printable}`);
        }

        case "set": {
          const name = args[0];
          if (!name) {
            return error("Name required: bb env-catalog set <NAME> …");
          }
          if (isProtected(name)) return error(restricted);
          const take = (flag: string) => {
            const idx = args.indexOf(flag);
            return idx !== -1 && args[idx + 1] ? args[idx + 1] : undefined;
          };
          const kind = parseKind(take("--kind") ?? "secret");
          const description = take("--desc");
          const service = take("--service");
          if (kind === "secret") {
            const value = args[1]?.startsWith("--") ? undefined : args[1];
            if (value === undefined) {
              return error("Name and value required: bb env-catalog set <NAME> <VALUE>");
            }
            await saveVariable({ name, kind, value, description, service });
          } else {
            try {
              const access = accessFromFlat(kind, {
                protocol: take("--protocol"),
                host: take("--host"),
                port: take("--port") ? Number(take("--port")) : undefined,
                username: take("--user") ?? take("--username"),
                password: take("--password"),
                privateKey: take("--private-key"),
                passphrase: take("--passphrase"),
                fingerprint: take("--fingerprint"),
                root: take("--root"),
                url: take("--url"),
                uri: take("--uri"),
                secret: take("--secret"),
                issuer: take("--issuer"),
                account: take("--account"),
                algorithm: take("--algorithm"),
                digits: take("--digits") ? Number(take("--digits")) : undefined,
                period: take("--period") ? Number(take("--period")) : undefined,
              });
              await saveVariable({ name, kind, access, description, service });
            } catch (err) {
              return error(err instanceof Error ? err.message : String(err));
            }
          }
          recordAccess({ name, outcome: "saved", via: "cli" }, who);
          return reply({ success: true, name, kind }, `Saved '${name}' (${kind}) to Env Catalog.`);
        }

        case "request": {
          const { names, purpose, descriptions, services, defaultService, threadId, kind } =
            parseCliRequest(args);
          const targetThreadId = threadId || ctx.threadId || process.env.BB_THREAD_ID;
          if (!targetThreadId) {
            return error(
              "bb env-catalog request must be run from an active BB thread where the secure form can be displayed, or specify --thread <id>."
            );
          }
          if (names.length === 0) {
            return error(
              "Specify at least one variable name: bb env-catalog request <NAME...> [--purpose <text>]"
            );
          }

          const fields = names.map((name) => ({
            name,
            kind,
            description: descriptions.get(name) ?? null,
            service:
              services.get(name) ?? defaultService ?? inferService(name, kind) ?? null,
          }));

          const promptResult = await requestSecretsFromUser({
            threadId: targetThreadId,
            fields,
            purpose,
            signal: ctx.signal,
          });

          if (promptResult.outcome === "cancelled") {
            return error(`Secret request cancelled (${promptResult.reason}).`);
          }

          const persisted = await persistRequestPayload(promptResult.payload, fields);
          if (persisted.failed || persisted.saved.length === 0) {
            return error(describePersistResult(persisted).message);
          }

          return reply(
            { success: true, saved: persisted.saved },
            `Saved ${persisted.saved.length} secret${persisted.saved.length === 1 ? "" : "s"} to Env Catalog: ${persisted.saved.join(", ")}.\n`
          );
        }

        case "delete": {
          const name = args[0];
          if (!name) return error("Variable name required: bb env-catalog delete <NAME>");
          if (isProtected(name)) return error(restricted);
          const deleted = await deleteVariable(name);
          if (!deleted) return error(`Variable '${name}' not found.`);
          recordAccess({ name, outcome: "deleted", via: "cli" }, who);
          return reply({ success: true, name }, `Deleted '${name}' from Env Catalog.`);
        }

        case "export": {
          let fmt: "env" | "json" = "env";
          const fmtIdx = args.indexOf("--format");
          if (fmtIdx !== -1 && args[fmtIdx + 1] === "json") {
            fmt = "json";
          }
          const content = await exportAll(fmt);
          return { exitCode: 0, stdout: content };
        }

        case "lock": {
          const action = args[0] ?? "status";
          if (action === "status") {
            const { enabled } = uiLock.status(null);
            return reply({ enabled }, enabled ? "The Env Catalog page needs a PIN or password." : "The Env Catalog page has no PIN or password.");
          }
          if (action === "reset") {
            let removed: boolean;
            try {
              removed = uiLock.reset();
            } catch (cause) {
              if (cause instanceof Error && cause.message === lockRequired) return error(lockRequired);
              throw cause;
            }
            if (removed) {
              recordAccess({ name: PAGE_LOCK_JOURNAL_NAME, outcome: "lock-removed", via: "cli" }, who);
              lockChanged();
            }
            return reply(
              { success: true, removed },
              removed ? "Removed the PIN or password of the Env Catalog page." : "The Env Catalog page has no PIN or password.",
            );
          }
          return error("Usage: bb env-catalog lock status|reset");
        }

      }

      return { exitCode: 1, stderr: usage };
    },
  });

  bb.onDispose(() => {
    bb.log.info("Env Catalog disposed");
  });
}
