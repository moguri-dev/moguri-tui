import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { MoguriSdk, type Session } from "@moguri-dev/sdk";
import { AGENT_COMMANDS, AGENT_CONTRACT_VERSION, AGENT_SCHEMAS, EXIT, agentCli, agentMcpReply, agentOperation, serveAgentMcp, sessionResult, sessionState, stateExit, type AgentSchemaName } from "../apps/cli/src/agent-cli.ts";
import { setupFixture } from "./fixture.ts";

type Schema = { type?: string; const?: unknown; enum?: readonly unknown[]; anyOf?: Schema[]; oneOf?: Schema[]; properties?: Record<string, Schema>; required?: string[];
  additionalProperties?: boolean | Schema; items?: Schema; minimum?: number; minLength?: number; maxLength?: number };

/** The JSON Schema subset the contract uses. Returns the first mismatch, so a failing contract names its field. */
function mismatch(schema: Schema, value: unknown, path = "$"): string | null {
  if (schema.anyOf) return schema.anyOf.some((option) => !mismatch(option, value, path)) ? null : `${path}: no anyOf option matches`;
  if (schema.oneOf) return schema.oneOf.filter((option) => !mismatch(option, value, path)).length === 1 ? null : `${path}: not exactly one oneOf option matches`;
  if ("const" in schema) return value === schema.const ? null : `${path}: expected ${JSON.stringify(schema.const)}`;
  if (schema.enum) return schema.enum.includes(value) ? null : `${path}: ${JSON.stringify(value)} is not in the enum`;
  if (schema.type === "null") return value === null ? null : `${path}: expected null`;
  if (schema.type === "string") return typeof value === "string" && value.length >= (schema.minLength ?? 0) && value.length <= (schema.maxLength ?? Infinity) ? null : `${path}: expected a string within its length bounds`;
  if (schema.type === "boolean") return typeof value === "boolean" ? null : `${path}: expected a boolean`;
  if (schema.type === "integer") return Number.isSafeInteger(value) && (value as number) >= (schema.minimum ?? -Infinity) ? null : `${path}: expected an integer`;
  if (schema.type === "array") {
    if (!Array.isArray(value)) return `${path}: expected an array`;
    for (const [index, item] of value.entries()) { const failure = schema.items ? mismatch(schema.items, item, `${path}[${index}]`) : null; if (failure) return failure; }
    return null;
  }
  if (schema.type === "object") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return `${path}: expected an object`;
    const record = value as Record<string, unknown>;
    for (const key of schema.required ?? []) if (!Object.hasOwn(record, key)) return `${path}.${key}: missing`;
    for (const [key, entry] of Object.entries(record)) {
      const property = schema.properties?.[key];
      if (property) { const failure = mismatch(property, entry, `${path}.${key}`); if (failure) return failure; }
      else if (schema.additionalProperties === false) return `${path}.${key}: not in the schema`;
      else if (typeof schema.additionalProperties === "object") { const failure = mismatch(schema.additionalProperties, entry, `${path}.${key}`); if (failure) return failure; }
    }
    return null;
  }
  return null;
}
const conforms = (name: AgentSchemaName, document: unknown) => {
  assert.equal(mismatch(AGENT_SCHEMAS[name] as Schema, document), null);
  assert.equal((document as { schema: string }).schema, `moguri.${name}/v${AGENT_CONTRACT_VERSION}`);
};
const generatedSession = (change: Partial<Session>): Session => ({ status: "idle", archivedAt: null, pendingQuestionId: null, pendingApproval: null, messages: [], ...change }) as unknown as Session;

test("the contract's names, exit codes and schema versions are pinned", () => {
  assert.equal(AGENT_CONTRACT_VERSION, 1);
  assert.deepEqual(EXIT, { ok: 0, error: 1, usage: 2, notFound: 3, needsInput: 10, failed: 11, timeout: 12, stopped: 13 });
  assert.deepEqual(AGENT_COMMANDS.map((command) => command.name), ["agent-context", "sessions ls", "sessions create", "sessions send", "sessions wait", "sessions status", "sessions attach"]);
  assert.deepEqual(Object.keys(AGENT_SCHEMAS), ["agent-context", "sessions.list", "sessions.create", "sessions.send", "sessions.status", "sessions.wait", "sessions.event", "error"]);
  for (const command of AGENT_COMMANDS) assert.ok(Object.hasOwn(AGENT_SCHEMAS, command.output));
});

test("no command or tool takes a permission, credential, autonomy or other control input", () => {
  const inputs = new Set(AGENT_COMMANDS.flatMap((command) => Object.keys(command.input.properties)));
  assert.deepEqual([...inputs].sort(), ["all", "delivery", "maxChars", "project", "prompt", "session", "timeout", "workspaceMode"]);
});

test("a session's state and exit code follow what the user would see", () => {
  assert.equal(sessionState(generatedSession({ status: "running" })), "running");
  assert.equal(sessionState(generatedSession({ status: "running", pendingQuestionId: "generated-question" })), "needs-input");
  assert.equal(sessionState(generatedSession({ status: "waiting_input" })), "needs-input");
  assert.equal(sessionState(generatedSession({ status: "completed" })), "finished");
  assert.equal(sessionState(generatedSession({ status: "partial" })), "failed");
  assert.equal(sessionState(generatedSession({ status: "completed", archivedAt: "2026-01-02T00:00:00.000Z" })), "archived");
  assert.deepEqual(["finished", "needs-input", "failed", "stopped"].map((state) => stateExit(state as "finished")), [0, 10, 11, 13]);
  const result = sessionResult(generatedSession({ messages: [
    { id: "generated-1", turnId: "t", role: "assistant", text: "Generated first answer.", timestamp: "" }, { id: "generated-2", turnId: "t", role: "tool", text: "generated tool output", timestamp: "" },
    { id: "generated-3", turnId: "t", role: "assistant", text: "Generated final answer.", timestamp: "" }, { id: "generated-4", turnId: "t", role: "assistant", text: " ", timestamp: "" },
  ] as Session["messages"] }), 9);
  assert.deepEqual(result, { text: "Generated", clipped: true, messageId: "generated-3" });
});

test("an agent creates a session, sends a prompt, waits for it and reads the result", async () => {
  const fixture = await setupFixture({ respond: () => ({ text: "Generated worker result." }) }), sdk = await new MoguriSdk(fixture.service.connection).ready();
  try {
    await fixture.configure();
    const context = (await agentOperation(sdk, "agent-context", {})).document;
    conforms("agent-context", JSON.parse(JSON.stringify(context)));
    const created = await agentOperation(sdk, "sessions create", {});
    conforms("sessions.create", created.document);
    assert.equal(created.document.sent, false);
    const listed = (await agentOperation(sdk, "sessions ls", {})).document;
    conforms("sessions.list", listed);
    assert.equal((listed.sessions as unknown[]).length, 2);
    await assert.rejects(() => agentOperation(sdk, "sessions create", { project: "generated-missing" }), { code: "project_not_found", exit: EXIT.notFound });
    await assert.rejects(() => agentOperation(sdk, "sessions status", { session: "generated-missing" }), { code: "session_not_found", exit: EXIT.notFound });

    const sent = await agentOperation(sdk, "sessions send", { session: fixture.sessionId, prompt: "Generated agent prompt." });
    conforms("sessions.send", sent.document);
    const waited = await agentOperation(sdk, "sessions wait", { session: fixture.sessionId, timeout: 30 });
    conforms("sessions.wait", waited.document);
    assert.equal(waited.exit, EXIT.ok);
    assert.equal((waited.document.session as { state: string }).state, "finished");
    assert.equal((waited.document.result as { text: string }).text, "Generated worker result.");
    assert.equal(fixture.requests.length, 1);
    const status = await agentOperation(sdk, "sessions status", { session: fixture.sessionId, maxChars: 9 });
    conforms("sessions.status", status.document);
    assert.deepEqual(status.document.result, { text: "Generated", clipped: true, messageId: (waited.document.result as { messageId: string }).messageId });
    assert.equal(fixture.session().controls.autonomy, "Manual");
  } finally { sdk.disconnect(); await fixture.close(); }
});

test("wait times out with exit 12 while the session still runs, and attach streams until it settles", async () => {
  const fixture = await setupFixture({ respond: () => ({ text: "Generated slow result.", hold: true }) }), sdk = await new MoguriSdk(fixture.service.connection).ready();
  try {
    await fixture.configure();
    await agentOperation(sdk, "sessions send", { session: fixture.sessionId, prompt: "Generated slow prompt." });
    const waited = await agentOperation(sdk, "sessions wait", { session: fixture.sessionId, timeout: 1 });
    assert.equal(waited.exit, EXIT.timeout); assert.equal(waited.document.timedOut, true);
    assert.equal((waited.document.session as { state: string }).state, "running");
    const lines: string[] = [];
    const attached = agentCli(sdk, "sessions", "attach", [], { session: fixture.sessionId, timeout: "30" }, (line) => lines.push(line));
    await sdk.command({ type: "session.stop", sessionId: fixture.sessionId });
    assert.equal(await attached, EXIT.stopped);
    const events = lines.map((line) => JSON.parse(line) as { event: string; state: string });
    for (const event of events) conforms("sessions.event", event);
    assert.deepEqual(events.at(-1), { ...events.at(-1), event: "end", state: "stopped" });
    assert.equal(events[0]?.event, "state");
  } finally { sdk.disconnect(); await fixture.close(); }
});

test("usage and lookup failures are JSON documents with their own exit codes", async () => {
  const fixture = await setupFixture(), sdk = await new MoguriSdk(fixture.service.connection).ready();
  try {
    const run = async (action: string | undefined, args: string[], values: Record<string, string | boolean>) => {
      const lines: string[] = [], exit = await agentCli(sdk, "sessions", action, args, values, (line) => lines.push(line));
      const document = JSON.parse(lines.join("\n")) as { error: { code: string } };
      conforms("error", document);
      return { exit, code: document.error.code };
    };
    assert.deepEqual(await run("approve", [], {}), { exit: EXIT.usage, code: "usage" });
    assert.deepEqual(await run("status", [], {}), { exit: EXIT.usage, code: "usage" });
    assert.deepEqual(await run("status", [], { session: "generated-missing" }), { exit: EXIT.notFound, code: "session_not_found" });
    assert.deepEqual(await run("wait", [], { session: fixture.sessionId, timeout: "soon" }), { exit: EXIT.usage, code: "usage" });
    assert.deepEqual(await run("create", [], { "workspace-mode": "worktree" }), { exit: EXIT.usage, code: "usage" });
    assert.deepEqual(await run("send", [], { session: fixture.sessionId }), { exit: EXIT.usage, code: "usage" });
  } finally { sdk.disconnect(); await fixture.close(); }
});

test("the actual CLI prints the contract and a session's status as JSON", async () => {
  const fixture = await setupFixture();
  const execute = (args: string[]) => promisify(execFile)(process.execPath, ["--import", "tsx", resolve("apps/cli/src/main.ts"), ...args],
    { env: { ...process.env, MOGURI_STATE_DIR: join(fixture.directory, "state"), MOGURI_SESSION_ID: "generated-caller" } });
  try {
    const context = JSON.parse((await execute(["agent-context"])).stdout);
    conforms("agent-context", context);
    assert.equal(context.caller.sessionId, "generated-caller");
    assert.deepEqual(context.sessions.map((session: { id: string }) => session.id), [fixture.sessionId]);
    const status = JSON.parse((await execute(["sessions", "status", "--session", fixture.sessionId, "--json"])).stdout);
    conforms("sessions.status", status);
    assert.equal(status.session.state, "idle"); assert.equal(status.result, null);
    const missing = await execute(["sessions", "status", "--session", "generated-missing", "--json"]).then(() => null, (error: { code: number; stdout: string }) => error);
    assert.equal(missing?.code, EXIT.notFound);
    conforms("error", JSON.parse(missing!.stdout));
  } finally { await fixture.close(); }
});

test("the MCP mirror lists the same operations and answers with the same documents", async () => {
  const fixture = await setupFixture(), sdk = await new MoguriSdk(fixture.service.connection).ready();
  try {
    const initialized = await agentMcpReply(sdk, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } });
    assert.equal((initialized!.result as { protocolVersion: string }).protocolVersion, "2025-03-26");
    assert.equal(await agentMcpReply(sdk, { jsonrpc: "2.0", method: "notifications/initialized" }), null);
    const tools = ((await agentMcpReply(sdk, { jsonrpc: "2.0", id: 2, method: "tools/list" }))!.result as { tools: Array<{ name: string }> }).tools;
    assert.deepEqual(tools.map((tool) => tool.name), ["moguri_agent_context", "moguri_sessions_ls", "moguri_sessions_create", "moguri_sessions_send", "moguri_sessions_wait", "moguri_sessions_status"]);
    const call = async (name: string, args: Record<string, unknown>) => (await agentMcpReply(sdk, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: args } }))!.result as
      { isError: boolean; structuredContent: Record<string, unknown>; content: Array<{ text: string }> };
    const status = await call("moguri_sessions_status", { session: fixture.sessionId });
    assert.equal(status.isError, false); assert.equal(status.structuredContent.exitCode, EXIT.ok);
    conforms("sessions.status", JSON.parse(status.content[0]!.text));
    const refused = await call("moguri_sessions_create", { controls: { autonomy: "Autopilot Max" } });
    assert.equal(refused.isError, true); assert.equal(refused.structuredContent.exitCode, EXIT.usage);
    assert.equal((await call("moguri_approve", {})).isError, true);
    assert.equal(sdk.getState().snapshot!.sessions.length, 1);

    const input = new PassThrough(), output = new PassThrough(), chunks: string[] = [];
    output.on("data", (chunk) => chunks.push(String(chunk)));
    const served = serveAgentMcp(sdk, input, output);
    input.end(`${JSON.stringify({ jsonrpc: "2.0", id: 9, method: "ping" })}\nnot json\n`);
    await served;
    assert.deepEqual(chunks.join("").trim().split("\n").map((line) => JSON.parse(line)).sort((a, b) => Number(a.id) - Number(b.id)),
      [{ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } }, { jsonrpc: "2.0", id: 9, result: {} }]);
  } finally { sdk.disconnect(); await fixture.close(); }
});
