import { z } from "zod";
import { httpOperationSchema, type Policy } from "../../models/policy.js";

export const requestSchema = z.object({
  credential: z.string().trim().min(1),
  action: httpOperationSchema,
  query: z.string().trim().min(1).max(512).optional(),
}).strict();

type ReadAuthorized = (name: string, permits: (policy: Policy) => boolean) => Promise<{ value: string | null } | null>;
const denied = { ok: false, outcome: "denied", error: "Operation not permitted for this credential." } as const;
const failed = { ok: false, outcome: "failed", error: "Service request failed." } as const;
const limited = z.string().max(8192);

// Never forward headers, arbitrary upstream properties, or unparsed error messages.
const projections = {
  "github.profile": z.object({ login: limited, name: limited.nullable(), html_url: limited }),
  "openai.models": z.object({ data: z.array(z.object({ id: limited })).max(2000) }),
  "tavily.search": z.object({
    results: z.array(z.object({ title: limited, url: limited, content: limited })).max(10),
  }),
};
const endpoints = {
  "github.profile": "https://api.github.com/user",
  "openai.models": "https://api.openai.com/v1/models",
  "tavily.search": "https://api.tavily.com/search",
};

async function readJson(response: Response) {
  if (!response.ok || !response.body || !response.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    await response.body?.cancel();
    throw new Error("Unexpected response");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 512 * 1024) throw new Error("Response too large");
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    await reader.cancel();
  }
}

function reflectsKey(result: unknown, key: string) {
  const serialized = JSON.stringify(result);
  const bytes = Buffer.from(key);
  return [key, encodeURIComponent(key), bytes.toString("base64"), bytes.toString("base64url"), bytes.toString("hex")]
    .some(part => serialized.includes(part));
}

export async function broker(
  input: unknown, via: "cli" | "tool", read: ReadAuthorized,
  signal?: AbortSignal,
) {
  const checked = requestSchema.safeParse(input);
  if (!checked.success) return denied;
  const { credential, action, query } = checked.data;
  if ((action === "tavily.search") !== Boolean(query)) return denied;
  try {
    // Authorize the selected row before decryption, including on rejected CLI calls.
    const item = await read(credential, policy =>
      policy.operation === action &&
      (policy.mode === "protected" || (via === "tool" && policy.mode === "strict")),
    );
    const key = item?.value;
    if (!key || !/^[!-~]+$/.test(key) || key.includes('"') || key.includes("\\")) return denied;
    const timeout = AbortSignal.timeout(15_000);
    const response = await fetch(endpoints[action], {
      method: query ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${key}`,
        "User-Agent": "BB-Env-Catalog",
        Accept: "application/json",
        ...(query ? { "Content-Type": "application/json" } : {}),
      },
      body: query ? JSON.stringify({ query, max_results: 5 }) : undefined,
      redirect: "error",
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    const data = projections[action].parse(await readJson(response));
    if (reflectsKey(data, key)) return failed;
    return { ok: true, data } as const;
  } catch {
    return failed;
  }
}
