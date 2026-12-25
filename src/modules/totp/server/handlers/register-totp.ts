/**
 * Registers the `env_totp` agent tool and exposes the shared TOTP issuance handler
 * reused by the BB RPC (`env_totp_code`) and the CLI (`bb env-catalog totp`).
 */
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { AccessPayload, CredentialKind } from "../../../../../kinds.js";
import { restricted, type Policy } from "../../../catalog/models/policy.js";
import {
  canIssueTotpCode,
  extractTotpAccess,
  generateTotpWithWait,
  type TotpChannel,
} from "../services/totp-service.js";

export type TotpCaller = {
  threadId?: string | null;
  projectId?: string | null;
  signal?: AbortSignal;
};

export type TotpLookupResult =
  | { status: "missing" }
  | { status: "denied"; name: string }
  | {
      status: "ok";
      name: string;
      kind: CredentialKind;
      value: string | null;
      access: AccessPayload | null;
      service?: string;
      description?: string;
    };

export type TotpIssueOutcome =
  | { ok: false; reason: "missing" | "denied" | "not_totp"; message: string }
  | {
      ok: true;
      name: string;
      code: string;
      remainingSeconds: number;
      period: number;
      digits: 6 | 8;
      expiresAtMs: number;
      issuer: string | null;
      account: string | null;
      service: string | null;
    };

export function registerTotp(
  bb: BbPluginApi,
  deps: {
    readForTotp: (name: string, permits: (policy: Policy) => boolean) => Promise<TotpLookupResult>;
    audit: (
      entry: { name: string; outcome: "used" | "denied"; via: "tool" | "cli"; purpose?: string | null },
      caller: TotpCaller,
    ) => void;
  },
) {
  async function issueCode(
    params: { name: string; waitIfLessThan?: number; purpose?: string | null },
    via: TotpChannel,
    caller: TotpCaller = {},
  ): Promise<TotpIssueOutcome> {
    const cleanName = params.name.trim();
    const record = await deps.readForTotp(cleanName, (policy) => canIssueTotpCode(policy, via));

    if (record.status === "missing") {
      return {
        ok: false,
        reason: "missing",
        message: `2FA entry '${cleanName}' not found in Env Catalog. Call 'env_list' with kind='totp' to see available 2FA accounts.`,
      };
    }

    if (record.status === "denied") {
      if (via !== "owner") {
        deps.audit({ name: record.name, outcome: "denied", via, purpose: params.purpose ?? "totp.code" }, caller);
      }
      return { ok: false, reason: "denied", message: restricted };
    }

    const totpAccess = extractTotpAccess(record);
    if (!totpAccess) {
      return {
        ok: false,
        reason: "not_totp",
        message: `Entry '${record.name}' is not a 2FA / TOTP entry.`,
      };
    }

    const generated = await generateTotpWithWait(totpAccess, params.waitIfLessThan ?? 0, caller.signal);
    if (via !== "owner") {
      deps.audit(
        { name: record.name, outcome: "used", via, purpose: params.purpose ?? "totp.code" },
        caller,
      );
    }

    return {
      ok: true,
      name: record.name,
      code: generated.code,
      remainingSeconds: generated.remainingSeconds,
      period: generated.period,
      digits: generated.digits,
      expiresAtMs: generated.expiresAtMs,
      issuer: totpAccess.issuer ?? null,
      account: totpAccess.account ?? null,
      service: record.service ?? totpAccess.issuer ?? null,
    };
  }

  bb.agents.registerTool({
    name: "env_totp",
    description:
      "Generate the current 6- or 8-digit 2FA (TOTP) one-time code for a stored 2FA entry without exposing the secret key. Never print the code in chat.",
    parameters: z.object({
      name: z.string().trim().min(1).describe("Exact name of the 2FA entry (e.g. TOTP_GITHUB, TOTP_ELAMA_GLOBAL)"),
      waitIfLessThan: z
        .number()
        .int()
        .min(0)
        .max(15)
        .optional()
        .describe("Optional seconds threshold (0–15): if fewer seconds remain in the current window, wait for a fresh code"),
      purpose: z
        .string()
        .optional()
        .describe("Optional, one short sentence: which login needs this 2FA code (written to the issuance journal)"),
    }),
    presentation: {
      label: {
        pending: "Generating 2FA code from Env Catalog",
        completed: "Generated 2FA code from Env Catalog",
      },
    },
    async execute({ name, waitIfLessThan, purpose }, ctx) {
      const res = await issueCode(
        { name, waitIfLessThan, purpose },
        "tool",
        { threadId: ctx?.threadId || process.env.BB_THREAD_ID, projectId: ctx?.projectId, signal: ctx?.signal },
      );
      if (!res.ok) {
        if (res.reason === "missing") {
          return JSON.stringify({ found: false, name, message: res.message });
        }
        if (res.reason === "denied") {
          return JSON.stringify({ found: true, restricted: true, message: res.message });
        }
        return JSON.stringify({ found: true, error: res.message });
      }
      return JSON.stringify({
        found: true,
        name: res.name,
        code: res.code,
        remainingSeconds: res.remainingSeconds,
        period: res.period,
        digits: res.digits,
        issuer: res.issuer,
        account: res.account,
        service: res.service,
      });
    },
  });

  return issueCode;
}
