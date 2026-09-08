// Real Pi loader and event runner, isolated filesystem and a deliberately absent model.
// This is an offline integration check, not an inference-quality benchmark.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  discoverAndLoadExtensions,
  ExtensionRunner,
  loadSkillsFromDir,
  SessionManager,
  type ModelRegistry,
  type ToolResultEvent,
} from "@earendil-works/pi-coding-agent";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scratch = await mkdtemp(join(tmpdir(), "pi-budget-smoke-"));
const archiveDirs = new Set<string>();
try {
  const loaded = await discoverAndLoadExtensions([join(root, "src/index.ts")], scratch, scratch);
  assert.deepEqual(loaded.errors, []);
  assert.equal(loaded.extensions.length, 1);
  let activeTools = ["bash", "read"];
  loaded.runtime.getActiveTools = () => activeTools;
  const noProviders = new Proxy({} as ModelRegistry, {
    get() { throw new Error("Offline smoke must not access a provider"); },
  });
  const session = SessionManager.inMemory(scratch);
  const runner = new ExtensionRunner(loaded.extensions, loaded.runtime, scratch, session, noProviders);
  const errors: unknown[] = [];
  runner.onError((error) => errors.push(error));
  assert.equal(runner.getAllRegisteredTools().length, 0);
  assert.equal(runner.getRegisteredCommands().length, 1);
  assert.equal(runner.hasHandlers("context"), false);
  assert.equal(runner.hasHandlers("before_agent_start"), false);

  const samples = [
    { name: "ASCII log", text: "0123456789\n".repeat(4500) },
    { name: "Korean and emoji log", text: "빌드 확인 🙂 정상\n".repeat(1500) },
  ];
  const results = [];
  for (const sample of samples) {
    const event: ToolResultEvent = {
      type: "tool_result", toolName: "bash", toolCallId: sample.name,
      input: { command: "synthetic fixture; no command executed" },
      content: [{ type: "text", text: sample.text }], isError: false,
      details: { fullOutputPath: "/synthetic/upstream-log.txt" },
    };
    const before = structuredClone(event);
    const result = await runner.emitToolResult(event);
    assert.ok(result?.content?.[0]?.type === "text");
    const text = result.content[0].text;
    const match = text.match(/archived at ("(?:[^"\\]|\\.)*")/);
    assert.ok(match);
    const archivePath: string = JSON.parse(match[1]!);
    assert.ok(dirname(archivePath).includes("pi-token-budget-"));
    archiveDirs.add(dirname(archivePath));
    assert.deepEqual(await readFile(archivePath), Buffer.from(sample.text));
    assert.deepEqual(event, before);
    assert.equal(result.details, event.details);
    assert.equal(result.isError, false);
    assert.ok(Buffer.byteLength(text) <= 6000);
    assert.ok(!text.includes("�"));
    assert.equal(await runner.emitToolResult({ ...event, isError: true }), undefined);
    assert.equal(await runner.emitToolResult({ ...event, toolName: "read", details: undefined }), undefined);
    results.push({
      sample: sample.name,
      originalBytes: Buffer.byteLength(sample.text),
      returnedBytes: Buffer.byteLength(text),
      removedPercent: Number((100 * (1 - Buffer.byteLength(text) / Buffer.byteLength(sample.text))).toFixed(2)),
      recoveredExactly: true,
    });
  }
  activeTools = ["bash"];
  assert.equal(await runner.emitToolResult({
    type: "tool_result", toolName: "bash", toolCallId: "no-read", input: {},
    content: [{ type: "text", text: samples[0]!.text }], isError: false, details: undefined,
  }), undefined);
  assert.equal(session.getEntries().length, 0);
  assert.deepEqual(errors, []);
  const skills = loadSkillsFromDir({ dir: join(root, "skills"), source: "local" });
  assert.deepEqual(skills.diagnostics, []);
  assert.deepEqual(skills.skills.map((skill) => skill.name), ["token-frugal"]);
  console.log(JSON.stringify({
    piVersion: "0.85.1", loaderAndRunner: "passed", skillLoader: "passed",
    noModelCalls: true, measurement: "UTF-8 bytes; not billed tokens", results,
  }, null, 2));
} finally {
  for (const dir of archiveDirs) await rm(dir, { recursive: true, force: true });
  await rm(scratch, { recursive: true, force: true });
}
