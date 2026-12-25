import { z } from "zod";

export const modes = ["strict", "protected", "ordinary"] as const;
export type Mode = (typeof modes)[number];
export const httpOperations = ["tavily.search", "github.profile", "openai.models"] as const;
export const httpOperationSchema = z.enum(httpOperations);
export type HttpOperation = z.infer<typeof httpOperationSchema>;
export const totpOperations = ["totp.code"] as const;
export const operations = [...httpOperations, ...totpOperations] as const;
export const operationSchema = z.enum(operations);
export type Operation = z.infer<typeof operationSchema>;
export const policySchema = z.object({
  mode: z.enum(modes),
  operation: operationSchema.nullable(),
}).strict().refine(p => p.mode !== "ordinary" || p.operation === null);
export type Policy = z.infer<typeof policySchema>;
export const ordinary: Policy = { mode: "ordinary", operation: null };
export const vault: Policy = { mode: "strict", operation: null };

export const restricted = "Protected entry. Use its approved operation or unlock the catalog.";
export const lockRequired = "Keep the page lock enabled while protected entries exist.";

// The marker is outside the legacy base64 alphabet. Treat unrecognized versions as protected.
export const marker = "!ec";
export function header(policy: Policy): string {
  return policy.mode === "ordinary" ? "" : `!ec1:${policy.mode}:${policy.operation ?? "-"}:`;
}
export function splitEnvelope(value: string) {
  if (!value.startsWith(marker)) return { policy: ordinary, payload: value };
  const [version, mode, action, ...parts] = value.split(":");
  if (version !== "!ec1" || mode === "ordinary" || parts.length !== 3) throw new Error(restricted);
  const policy = policySchema.parse({ mode, operation: action === "-" ? null : action });
  return { policy, payload: parts.join(":") };
}
