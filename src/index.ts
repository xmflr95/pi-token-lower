import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { TokenBudget } from "./core.ts";

const usageKeys = ["input", "output", "cacheRead", "cacheWrite"] as const;

export function status(budget: TokenBudget, ctx: ExtensionContext): string {
  const totals: Record<(typeof usageKeys)[number], number | undefined> = {
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0,
  };
  for (const entry of ctx.sessionManager.getBranch()) {
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;
    for (const key of usageKeys) {
      const value = entry.message.usage?.[key];
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) totals[key] = undefined;
      else if (totals[key] !== undefined) totals[key] += value;
    }
  }
  const { input, cacheRead, cacheWrite } = totals;
  const denominator = input === undefined || cacheRead === undefined || cacheWrite === undefined
    ? undefined : input + cacheRead + cacheWrite;
  const cacheHit = denominator && cacheRead !== undefined ? `${(100 * cacheRead / denominator).toFixed(1)}%` : "unknown";
  const context = ctx.getContextUsage();
  const s = budget.stats;
  return [
    `Token budget: ${budget.enabled ? "on" : "off"} (switch applies for this extension lifetime).`,
    `Since extension load: processed ${s.processed} eligible bash outputs; clipped ${s.clipped}; bytes removed ${s.bytesRemoved}; archive failures ${s.archiveFailures}; budget skips ${s.budgetSkips}.`,
    `Archive directory: ${budget.archiveDir ?? "not created"}; reserved/stored bytes: ${budget.archiveBytes}. Archives are retained after exit.`,
    `Current branch assistant provider-reported tokens: ${usageKeys.map((key) => `${key} ${totals[key] ?? "unknown"}`).join(", ")}; cache hit ${cacheHit} (cacheRead / (input + cacheRead + cacheWrite)).`,
    `Current context tokens: ${context?.tokens ?? "unknown"}. Removed bytes are not an exact saved-token or cost measure.`,
  ].join("\n");
}

export default function tokenBudget(pi: ExtensionAPI): void {
  const budget = new TokenBudget();
  pi.on("tool_result", (event) => budget.process(event, pi.getActiveTools().includes("read")));
  pi.registerCommand("token-budget", {
    description: "Show token-budget status or turn bash output excerpts on/off",
    handler: async (args, ctx) => {
      const action = args.trim() || "status";
      let message: string;
      if (!["status", "on", "off"].includes(action)) message = "Usage: /token-budget [status|on|off]";
      else {
        if (action !== "status") budget.enabled = action === "on";
        message = status(budget, ctx);
      }
      if (ctx.hasUI) ctx.ui.notify(message, "info");
      else process.stderr.write(`${message}\n`);
    },
  });
}
