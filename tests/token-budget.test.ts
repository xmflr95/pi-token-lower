import assert from "node:assert/strict";
import { readFile, rm, stat } from "node:fs/promises";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { excerpt, TokenBudget, type ArchiveIO } from "../src/core.ts";
import extension, { status } from "../src/index.ts";

const long = "HEAD\n" + "汉🙂é\n".repeat(1600) + "\nTAIL";
const event = (text = long) => ({ toolName: "bash", isError: false, content: [{ type: "text", text }] });
const memoryIO = (): ArchiveIO => ({ createDirectory: async () => "/tmp/test-budget", write: async () => {} });

test("Unicode head/tail and notice together fit the hard UTF-8 cap", () => {
  for (const value of [long, "🙂".repeat(2000), "é".repeat(4000), "x".repeat(6001)]) {
    const result = excerpt(value, '/tmp/with "quote"/archive.txt')!;
    assert.ok(Buffer.byteLength(result) <= 6000);
    assert.ok(Buffer.byteLength(result) < Buffer.byteLength(value));
    assert.ok(!result.includes("�"));
    assert.match(result, /Incomplete excerpt: middle omitted, not a semantic summary/);
    assert.match(result, /line-based offset\/limit/);
    assert.match(result, /targeted search or bounded byte ranges/);
    assert.ok(result.includes(`${Buffer.byteLength(value)} UTF-8 bytes`));
    assert.ok(result.includes(JSON.stringify('/tmp/with "quote"/archive.txt')));
  }
  const result = excerpt(long, "/tmp/test.txt")!;
  assert.ok(result.startsWith("HEAD\n"));
  assert.ok(result.endsWith("\nTAIL"));
  assert.equal(excerpt(long, "x".repeat(7000)), undefined);
});

test("short, non-bash, errors, mixed/unknown blocks, off, and missing read remain unchanged", async () => {
  let writes = 0;
  const budget = new TokenBudget({ ...memoryIO(), write: async () => { writes++; } });
  const cases = [
    event("short"), event("x".repeat(6000)),
    ...["read", "edit", "write", "custom", "grep"].map((toolName) => ({ ...event(), toolName })),
    { ...event(), isError: true },
    { ...event(), content: [...event().content, { type: "image", data: "abc" }] },
    { ...event(), content: [...event().content, { type: "text", text: long }] },
    { ...event(), content: [{ type: "text", text: long, extra: true }] },
    { ...event(), content: [{ type: "future", text: long }] },
    { ...event(), content: [] },
    { ...event(), content: [{ type: "text", text: 5 }] },
  ];
  for (const candidate of cases) assert.equal(await budget.process(candidate, true), undefined);
  assert.equal(await budget.process(event(), false), undefined);
  budget.enabled = false;
  assert.equal(await budget.process(event(), true), undefined);
  assert.equal(writes, 0);
});

test("archives recover exact received bytes with private permissions; replacement preserves metadata", async () => {
  const budget = new TokenBudget();
  const original = { ...event(), details: { truncation: { original: true } }, usage: { input: 8 }, toolCallId: "t1" };
  const before = structuredClone(original);
  try {
    const result = await budget.process(original, true);
    assert.deepEqual(original, before);
    assert.deepEqual(Object.keys(result!), ["content"]);
    const merged = { ...original, ...result };
    assert.equal(merged.details, original.details);
    assert.equal(merged.usage, original.usage);
    assert.equal(merged.isError, false);
    const path = JSON.parse(result!.content[0]!.text.match(/archived at ("(?:[^"\\]|\\.)*")/)![1]!);
    assert.deepEqual(await readFile(path), Buffer.from(long));
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.equal((await stat(budget.archiveDir!)).mode & 0o777, 0o700);
    assert.equal(budget.stats.bytesRemoved, Buffer.byteLength(long) - Buffer.byteLength(result!.content[0]!.text));
  } finally {
    if (budget.archiveDir) await rm(budget.archiveDir, { recursive: true, force: true });
  }
});

test("archive failure fails open, releases reservation, and retries directory creation", async () => {
  let directories = 0;
  let writes = 0;
  const budget = new TokenBudget({
    createDirectory: async () => { if (++directories === 1) throw new Error("disk failure"); return "/tmp/test"; },
    write: async () => { if (++writes === 1) throw new Error("write failure"); },
  });
  assert.equal(await budget.process(event(), true), undefined);
  assert.equal(budget.archiveBytes, 0);
  assert.equal(await budget.process(event(), true), undefined);
  assert.equal(budget.archiveBytes, 0);
  assert.ok(await budget.process(event(), true));
  assert.equal(budget.stats.archiveFailures, 2);
  assert.equal(directories, 2);
});

test("concurrent reservations enforce disk cap before any async work", async () => {
  const size = Buffer.byteLength(long);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const paths: string[] = [];
  const budget = new TokenBudget({
    createDirectory: async () => { await gate; return "/tmp/test"; },
    write: async (path) => { paths.push(path); },
  }, { maxBytesPerOutput: size, maxArchiveBytes: 2 * size });
  const pending = [budget.process(event(), true), budget.process(event(), true), budget.process(event(), true)];
  assert.equal(budget.archiveBytes, 2 * size);
  assert.equal(budget.stats.budgetSkips, 1);
  release();
  const results = await Promise.all(pending);
  assert.equal(results.filter(Boolean).length, 2);
  assert.equal(new Set(paths).size, 2);
  assert.equal(budget.stats.clipped, 2);
  assert.equal(await budget.process(event(long + "x"), true), undefined);
  assert.equal(budget.stats.budgetSkips, 2);
});

test("an excerpt that cannot shrink never writes an archive and rolls back reservation", async () => {
  let writes = 0;
  const budget = new TokenBudget({ createDirectory: async () => "/" + "x".repeat(6500), write: async () => { writes++; } });
  assert.equal(await budget.process(event(), true), undefined);
  assert.equal(writes, 0);
  assert.equal(budget.archiveBytes, 0);
});

test("registered hook and commands honor switches without inserting model messages", async () => {
  const handlers = new Map<string, Function>();
  let command: { handler: (args: string, ctx: ExtensionContext) => Promise<void> } | undefined;
  let activeTools = ["bash"];
  const notices: string[] = [];
  const pi = {
    on: (name: string, handler: Function) => handlers.set(name, handler),
    registerCommand: (name: string, options: typeof command) => { assert.equal(name, "token-budget"); command = options; },
    getActiveTools: () => activeTools,
  } as unknown as ExtensionAPI;
  const ctx = {
    hasUI: true, ui: { notify: (message: string) => notices.push(message) },
    sessionManager: { getBranch: () => [] }, getContextUsage: () => undefined,
  } as unknown as ExtensionContext;
  extension(pi);
  assert.deepEqual([...handlers.keys()], ["tool_result"]);
  const hook = handlers.get("tool_result")!;
  assert.equal(await hook(event(), ctx), undefined);
  activeTools = ["bash", "read"];
  await command!.handler("off", ctx);
  assert.equal(await hook(event(), ctx), undefined);
  await command!.handler("on", ctx);
  const result = await hook(event(), ctx);
  assert.ok(result);
  await command!.handler("status", ctx);
  assert.match(notices.at(-1)!, /clipped 1/);
  assert.match(notices.at(-1)!, /Current context tokens: unknown/);
  const dir = notices.at(-1)!.match(/Archive directory: (.*); reserved\/stored bytes:/)![1]!;
  await rm(dir, { recursive: true, force: true });
  await command!.handler("invalid", ctx);
  assert.equal(notices.at(-1), "Usage: /token-budget [status|on|off]");
});

test("status sums only branch assistant provider usage and propagates missing usage as unknown", () => {
  const usage = { input: 10, output: 7, cacheRead: 60, cacheWrite: 30 };
  const entries: unknown[] = [
    { type: "message", message: { role: "assistant", usage } },
    { type: "message", message: { role: "user", usage } },
    { type: "compaction", usage },
  ];
  const ctx = {
    sessionManager: { getBranch: () => entries }, getContextUsage: () => ({ tokens: null }),
  } as unknown as ExtensionContext;
  assert.match(status(new TokenBudget(), ctx), /input 10, output 7, cacheRead 60, cacheWrite 30; cache hit 60.0%/);
  entries.push({ type: "message", message: { role: "assistant" } });
  assert.match(status(new TokenBudget(), ctx), /input unknown, output unknown, cacheRead unknown, cacheWrite unknown; cache hit unknown/);
});
