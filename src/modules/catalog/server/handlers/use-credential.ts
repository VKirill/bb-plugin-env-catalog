import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Operation } from "../../models/policy.js";
import { broker, requestSchema } from "../services/broker.js";

type Caller = { threadId?: string | null; projectId?: string | null; signal?: AbortSignal };

export function registerBroker(
  bb: BbPluginApi, read: Parameters<typeof broker>[2],
  audit: (name: string, action: Operation, via: "tool" | "cli", outcome: "used" | "denied" | "failed", caller: Caller) => void,
) {
  async function run(input: unknown, via: "tool" | "cli", caller: Caller) {
    const result = await broker(input, via, read, caller.signal);
    const parsed = requestSchema.safeParse(input);
    if (parsed.success) {
      audit(parsed.data.credential, parsed.data.action, via, result.ok ? "used" : result.outcome, caller);
    }
    return result.ok ? result : { ok: false, error: result.error } as const;
  }

  bb.agents.registerTool({
    name: "env_http",
    description: "Use a catalog credential without reading it. Use the exact action from env_list. Only tavily.search requires query.",
    parameters: requestSchema,
    async execute(input, ctx) {
      return JSON.stringify(await run(input, "tool", ctx));
    },
  });
  return (input: unknown, caller: Caller) => run(input, "cli", caller);
}
