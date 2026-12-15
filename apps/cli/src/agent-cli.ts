import { createInterface } from "node:readline";
import { DraftEditor, PROTOCOL_VERSION, sessionTitle, type MoguriSdk, type Session, type Snapshot } from "@moguri-dev/sdk";
import { commandBuild } from "./build-info.ts";

/**
 * The agent-operable contract: `moguri agent-context` and `moguri sessions ...` print exactly one JSON document
 * (`attach` prints one per line), every document names its versioned schema, and exit codes are stable. The same
 * operations are MCP tools under `moguri agent-mcp`. None of them changes permissions, credentials, autonomy or
 * any other control: a session gets what the user set on their computer.
 */
export const AGENT_CONTRACT_VERSION = 1;
export const EXIT = { ok: 0, error: 1, usage: 2, notFound: 3, needsInput: 10, failed: 11, timeout: 12, stopped: 13 } as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];
export const SESSION_STATES = ["idle", "queued", "running", "needs-input", "finished", "failed", "stopped", "archived"] as const;
export type SessionState = (typeof SESSION_STATES)[number];
const SETTLED: readonly SessionState[] = ["needs-input", "finished", "failed", "stopped", "archived", "idle"];
const DEFAULT_RESULT_CHARS = 20_000, MAX_RESULT_CHARS = 200_000, DEFAULT_WAIT_SECONDS = 1800, MAX_WAIT_SECONDS = 24 * 3600;

export class AgentCliError extends Error {
  constructor(readonly code: string, message: string, readonly exit: ExitCode = EXIT.error) { super(message); }
}
const usage = (message: string) => new AgentCliError("usage", message, EXIT.usage);

export function sessionState(session: Session): SessionState {
  if (session.status === "archived" || session.archivedAt) return "archived";
  if (session.pendingQuestionId || session.pendingApproval || session.status === "waiting_input") return "needs-input";
  if (session.status === "running" || session.status === "stopping") return "running";
  if (session.status === "queued") return "queued";
  if (session.status === "completed") return "finished";
  if (session.status === "failed" || session.status === "partial") return "failed";
  return session.status === "stopped" ? "stopped" : "idle";
}

export const stateExit = (state: SessionState): ExitCode =>
  state === "needs-input" ? EXIT.needsInput : state === "failed" ? EXIT.failed : state === "stopped" ? EXIT.stopped : EXIT.ok;

const clip = (text: string, limit: number) => {
  const characters = Array.from(text);
  return characters.length > limit ? { text: characters.slice(0, limit).join(""), clipped: true } : { text, clipped: false };
};

export interface SessionView {
  id: string; projectId: string | null; title: string; state: SessionState; status: Session["status"]; kind: string; parentSessionId: string | null;
  workspace: { id: string; path: string; branch: string } | null; queued: number; prUrl: string | null; updatedAt: string;
  needs: { kind: "question"; questions: Array<{ id: string; question: string; choices: string[] }> } | { kind: "approval"; tool: string } | { kind: "input" } | null;
  error: string | null;
}

export function sessionView(session: Session, snapshot: Snapshot): SessionView {
  const workspace = session.workspaceId ? snapshot.managedWorkspaces.find((candidate) => candidate.id === session.workspaceId) : undefined;
  const state = sessionState(session);
  const questions = snapshot.questions.filter((question) => question.sessionId === session.id && question.status === "open");
  return {
    id: session.id, projectId: session.projectId, title: sessionTitle(session), state, status: session.status, kind: session.kind ?? "agent", parentSessionId: session.parentSessionId ?? null,
    workspace: workspace ? { id: workspace.id, path: workspace.path, branch: workspace.branch } : null, queued: session.queue.length, prUrl: session.prUrl ?? null, updatedAt: session.updatedAt,
    needs: state !== "needs-input" ? null : questions.length ? { kind: "question", questions: questions.map(({ id, question, choices }) => ({ id, question, choices })) }
      : session.pendingApproval ? { kind: "approval", tool: session.pendingApproval.call.name } : { kind: "input" },
    error: state === "failed" ? session.lastError ?? null : null,
  };
}

/** The last thing the assistant said: what a caller reads as the session's result. */
export function sessionResult(session: Session, limit = DEFAULT_RESULT_CHARS): { text: string; clipped: boolean; messageId: string } | null {
  const message = session.messages.findLast((candidate) => candidate.role === "assistant" && candidate.text.trim() !== "");
  return message ? { ...clip(message.text, limit), messageId: message.id } : null;
}

const text = { type: "string", minLength: 1 } as const, id = { type: "string", minLength: 1, maxLength: 128 } as const;
const nullable = (schema: object) => ({ anyOf: [schema, { type: "null" }] });
const object = (properties: Record<string, object>, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
const sessionSchema = object({
  id, projectId: nullable(id), title: { type: "string" }, state: { enum: SESSION_STATES }, status: { type: "string" }, kind: { type: "string" }, parentSessionId: nullable(id),
  workspace: nullable(object({ id, path: text, branch: text })), queued: { type: "integer", minimum: 0 }, prUrl: nullable(text), updatedAt: text,
  needs: nullable({ oneOf: [
    object({ kind: { const: "question" }, questions: { type: "array", items: object({ id, question: { type: "string" }, choices: { type: "array", items: { type: "string" } } }) } }),
    object({ kind: { const: "approval" }, tool: text }), object({ kind: { const: "input" } }),
  ] }),
  error: nullable({ type: "string" }),
});
const resultSchema = nullable(object({ text: { type: "string" }, clipped: { type: "boolean" }, messageId: id }));
const document = (name: string, properties: Record<string, object>) => object({ schema: { const: `moguri.${name}/v${AGENT_CONTRACT_VERSION}` }, ...properties });

/** Versioned JSON Schemas of every document these commands print. A breaking change gets a new version, never an edit. */
export const AGENT_SCHEMAS = {
  "agent-context": document("agent-context", {
    contract: { const: AGENT_CONTRACT_VERSION }, cli: object({ version: text, protocol: { type: "integer" } }), host: object({ platform: text }),
    profile: object({ id }), caller: object({ sessionId: nullable(id) }),
    projects: { type: "array", items: object({ id, name: { type: "string" }, path: text, readOnly: { type: "boolean" } }) },
    sessions: { type: "array", items: sessionSchema },
    commands: { type: "array", items: object({ name: text, usage: text, summary: text, output: text, mcpTool: nullable(text), input: { type: "object" } }) },
    exitCodes: { type: "object", additionalProperties: { type: "integer" } }, schemas: { type: "object" }, limits: { type: "array", items: text },
  }),
  "sessions.list": document("sessions.list", { sessions: { type: "array", items: sessionSchema } }),
  "sessions.create": document("sessions.create", { session: sessionSchema, sent: { type: "boolean" } }),
  "sessions.send": document("sessions.send", { session: sessionSchema, delivery: { enum: ["auto", "steer", "queue"] } }),
  "sessions.status": document("sessions.status", { session: sessionSchema, result: resultSchema }),
  "sessions.wait": document("sessions.wait", { session: sessionSchema, result: resultSchema, timedOut: { type: "boolean" } }),
  "sessions.event": document("sessions.event", {
    event: { enum: ["message", "state", "end"] }, sessionId: id, state: { enum: SESSION_STATES },
    message: nullable(object({ id, role: text, text: { type: "string" }, clipped: { type: "boolean" } })),
  }),
  error: document("error", { error: object({ code: text, message: text }) }),
} as const;
export type AgentSchemaName = keyof typeof AGENT_SCHEMAS;
const schemaId = (name: AgentSchemaName) => `moguri.${name}/v${AGENT_CONTRACT_VERSION}`;

const sessionInput = { session: { ...id, description: "Session ID" } };
export const AGENT_COMMANDS = [
  { name: "agent-context", usage: "moguri agent-context", output: "agent-context", mcpTool: "moguri_agent_context",
    summary: "This contract, the profile, its projects and its sessions.", input: object({}) },
  { name: "sessions ls", usage: "moguri sessions ls [--project ID] [--all] --json", output: "sessions.list", mcpTool: "moguri_sessions_ls",
    summary: "Sessions of the profile, newest first. Archived ones only with --all.", input: object({ project: id, all: { type: "boolean" } }, []) },
  { name: "sessions create", usage: "moguri sessions create [--project ID | --no-project] [--workspace-mode worktree|checkout] [PROMPT | -] --json", output: "sessions.create", mcpTool: "moguri_sessions_create",
    summary: "Start a session with the user's defaults; worktree mode gives the worker its own worktree. A prompt, if given, is sent at once.",
    input: object({ project: nullable(id), workspaceMode: { enum: ["worktree", "checkout"] }, prompt: text }, []) },
  { name: "sessions send", usage: "moguri sessions send --session ID [--delivery auto|steer|queue] PROMPT | - --json", output: "sessions.send", mcpTool: "moguri_sessions_send",
    summary: "Send a prompt: auto starts or queues, steer adds to the running turn, queue waits for it.",
    input: object({ ...sessionInput, prompt: text, delivery: { enum: ["auto", "steer", "queue"] } }, ["session", "prompt"]) },
  { name: "sessions wait", usage: "moguri sessions wait --session ID [--timeout SECONDS] [--max-chars N] --json", output: "sessions.wait", mcpTool: "moguri_sessions_wait",
    summary: "Block until the session finished (exit 0), failed (11), was stopped (13) or needs input (10); exit 12 on timeout.",
    input: object({ ...sessionInput, timeout: { type: "integer", minimum: 1, maximum: MAX_WAIT_SECONDS }, maxChars: { type: "integer", minimum: 1, maximum: MAX_RESULT_CHARS } }, ["session"]) },
  { name: "sessions status", usage: "moguri sessions status --session ID [--max-chars N] --json", output: "sessions.status", mcpTool: "moguri_sessions_status",
    summary: "The session's state now and its latest result, without waiting.", input: object({ ...sessionInput, maxChars: { type: "integer", minimum: 1, maximum: MAX_RESULT_CHARS } }, ["session"]) },
  { name: "sessions attach", usage: "moguri sessions attach --session ID [--timeout SECONDS] --json", output: "sessions.event", mcpTool: null,
    summary: "Stream the session as JSON lines (new messages and state changes) until it settles; exits like wait. CLI only.", input: object({ ...sessionInput, timeout: { type: "integer", minimum: 1, maximum: MAX_WAIT_SECONDS } }, ["session"]) },
] as const satisfies ReadonlyArray<{ name: string; usage: string; summary: string; output: AgentSchemaName; mcpTool: string | null; input: object }>;

export const AGENT_LIMITS = [
  "No command changes permissions, approvals, credentials, autonomy, Env, model, budget or any other setting.",
  "A new session gets the controls the user set on their computer; a session that needs approval or an answer waits for the user.",
  "Every action goes through the profile's own service and is recorded there like any other client's.",
] as const;

export interface AgentInput { session?: string; project?: string | null; all?: boolean; workspaceMode?: "worktree" | "checkout"; prompt?: string; delivery?: "auto" | "steer" | "queue"; timeout?: number; maxChars?: number }
export interface AgentOutput { document: Record<string, unknown>; exit: ExitCode }

const snapshotOf = (sdk: MoguriSdk): Snapshot => {
  const snapshot = sdk.getState().snapshot;
  if (!snapshot) throw new AgentCliError("disconnected", "Moguri has no state yet. Check that the service is running.");
  return snapshot;
};
const sessionOf = (sdk: MoguriSdk, sessionId: string | undefined): Session => {
  if (!sessionId) throw usage("Choose --session ID from `moguri sessions ls --json`.");
  const session = snapshotOf(sdk).sessions.find((candidate) => candidate.id === sessionId);
  if (!session) throw new AgentCliError("session_not_found", `No session ${sessionId} in this profile.`, EXIT.notFound);
  return session;
};
const bounded = (value: number | undefined, fallback: number, max: number, name: string): number => {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw usage(`${name} must be a whole number from 1 to ${max}.`);
  return value;
};

async function sendPrompt(sdk: MoguriSdk, session: Session, prompt: string, delivery: "auto" | "steer" | "queue"): Promise<void> {
  if (!prompt.trim()) throw usage("The prompt is empty.");
  if (session.draft.text || session.draft.attachments.length) throw new AgentCliError("draft_in_use", "This session has an unsent draft on another client. Nothing was sent, so the draft is not replaced.");
  const draft = new DraftEditor(sdk, session.id, session.draft);
  try { draft.edit(prompt); await draft.send(delivery); } finally { draft.dispose(); }
}

/** Resolves when the session settles or the time is up. A session that is idle because nothing was ever sent settles at once. */
function settle(sdk: MoguriSdk, sessionId: string, seconds: number, signal?: AbortSignal, observe?: (session: Session) => void): Promise<{ session: Session; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (action: () => void) => { if (done) return; done = true; clearTimeout(timer); unsubscribe(); signal?.removeEventListener("abort", aborted); action(); };
    const check = () => {
      let session: Session;
      try { session = sessionOf(sdk, sessionId); } catch (error) { finish(() => reject(error)); return; }
      observe?.(session);
      if (SETTLED.includes(sessionState(session))) finish(() => resolve({ session, timedOut: false }));
    };
    const aborted = () => finish(() => reject(new AgentCliError("cancelled", "The wait was cancelled. The session keeps running.")));
    const timer = setTimeout(() => finish(() => resolve({ session: sessionOf(sdk, sessionId), timedOut: true })), seconds * 1000);
    const unsubscribe = sdk.subscribe(check);
    signal?.addEventListener("abort", aborted, { once: true });
    check();
  });
}

export function agentContext(sdk: MoguriSdk, env: NodeJS.ProcessEnv = process.env): Record<string, unknown> {
  const snapshot = snapshotOf(sdk);
  return {
    schema: schemaId("agent-context"), contract: AGENT_CONTRACT_VERSION, cli: { version: commandBuild().version, protocol: PROTOCOL_VERSION }, host: { platform: process.platform },
    profile: { id: snapshot.profileId }, caller: { sessionId: env.MOGURI_SESSION_ID || null },
    projects: snapshot.projects.map((project) => ({ id: project.id, name: project.name, path: project.path, readOnly: project.workspaceFolderId !== undefined })),
    sessions: listed(snapshot, {}), commands: AGENT_COMMANDS, exitCodes: EXIT, schemas: AGENT_SCHEMAS, limits: AGENT_LIMITS,
  };
}

function listed(snapshot: Snapshot, input: AgentInput): SessionView[] {
  return snapshot.sessions.filter((session) => (input.all || sessionState(session) !== "archived") && (!input.project || session.projectId === input.project))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)).map((session) => sessionView(session, snapshot));
}

export type AgentOperation = Exclude<(typeof AGENT_COMMANDS)[number]["name"], "sessions attach">;

/** One operation, shared by the CLI and the MCP tools. */
export async function agentOperation(sdk: MoguriSdk, name: AgentOperation, input: AgentInput, signal?: AbortSignal): Promise<AgentOutput> {
  const view = (session: Session) => sessionView(session, snapshotOf(sdk));
  switch (name) {
    case "agent-context": return { document: agentContext(sdk), exit: EXIT.ok };
    case "sessions ls": return { document: { schema: schemaId("sessions.list"), sessions: listed(snapshotOf(sdk), input) }, exit: EXIT.ok };
    case "sessions create": {
      const projectId = input.project ?? null;
      if (projectId && !snapshotOf(sdk).projects.some((project) => project.id === projectId)) throw new AgentCliError("project_not_found", `No project ${projectId} in this profile. See \`moguri agent-context\`.`, EXIT.notFound);
      if (input.workspaceMode && !projectId) throw usage("--workspace-mode needs --project ID.");
      const created = await sdk.sessions.create(projectId, undefined, undefined, undefined, input.workspaceMode);
      if (!created.id) throw new AgentCliError("create_unconfirmed", "Moguri did not return the new session's ID. Check `moguri sessions ls --json` before creating another.");
      if (input.prompt !== undefined) await sendPrompt(sdk, sessionOf(sdk, created.id), input.prompt, "auto");
      return { document: { schema: schemaId("sessions.create"), session: view(sessionOf(sdk, created.id)), sent: input.prompt !== undefined }, exit: EXIT.ok };
    }
    case "sessions send": {
      if (input.prompt === undefined) throw usage("Give the prompt as arguments, or `-` to read it from stdin.");
      const delivery = input.delivery ?? "auto";
      await sendPrompt(sdk, sessionOf(sdk, input.session), input.prompt, delivery);
      return { document: { schema: schemaId("sessions.send"), session: view(sessionOf(sdk, input.session)), delivery }, exit: EXIT.ok };
    }
    case "sessions status": {
      const session = sessionOf(sdk, input.session);
      return { document: { schema: schemaId("sessions.status"), session: view(session), result: sessionResult(session, bounded(input.maxChars, DEFAULT_RESULT_CHARS, MAX_RESULT_CHARS, "--max-chars")) }, exit: EXIT.ok };
    }
    case "sessions wait": {
      const limit = bounded(input.maxChars, DEFAULT_RESULT_CHARS, MAX_RESULT_CHARS, "--max-chars");
      const { session, timedOut } = await settle(sdk, sessionOf(sdk, input.session).id, bounded(input.timeout, DEFAULT_WAIT_SECONDS, MAX_WAIT_SECONDS, "--timeout"), signal);
      return { document: { schema: schemaId("sessions.wait"), session: view(session), result: sessionResult(session, limit), timedOut }, exit: timedOut ? EXIT.timeout : stateExit(sessionState(session)) };
    }
  }
}

async function attach(sdk: MoguriSdk, input: AgentInput, write: (line: string) => void, signal?: AbortSignal): Promise<ExitCode> {
  const seen = new Set(sessionOf(sdk, input.session).messages.map((message) => message.id));
  let last: SessionState | null = null;
  const emit = (event: "message" | "state" | "end", session: Session, message: Session["messages"][number] | null = null) => write(JSON.stringify({
    schema: schemaId("sessions.event"), event, sessionId: session.id, state: sessionState(session),
    message: message ? { id: message.id, role: message.role, ...clip(message.text, DEFAULT_RESULT_CHARS) } : null,
  }));
  const { session, timedOut } = await settle(sdk, sessionOf(sdk, input.session).id, bounded(input.timeout, DEFAULT_WAIT_SECONDS, MAX_WAIT_SECONDS, "--timeout"), signal, (current) => {
    // A streaming assistant message grows in place, so it is reported once its turn moved on or the session settled.
    const state = sessionState(current), open = state === "running" ? current.messages.at(-1)?.id : undefined;
    for (const message of current.messages) if (!seen.has(message.id) && message.id !== open && message.role !== "tool" && message.text.trim()) { seen.add(message.id); emit("message", current, message); }
    if (state !== last) { last = state; emit("state", current); }
  });
  emit("end", session);
  return timedOut ? EXIT.timeout : stateExit(sessionState(session));
}

async function stdinText(): Promise<string> {
  if (process.stdin.isTTY) throw usage("`-` reads the prompt from stdin; pipe it in.");
  let value = "";
  for await (const chunk of process.stdin) { value += String(chunk); if (value.length > 1_000_000) throw usage("The prompt on stdin is larger than 1 MB."); }
  return value;
}

export interface AgentCliValues { session?: string; project?: string; "no-project"?: boolean; "workspace-mode"?: string; all?: boolean; timeout?: string; "max-chars"?: string; delivery?: string }
const errorDocument = (error: unknown): AgentOutput => {
  const known = error instanceof AgentCliError, code = known ? error.code : error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "failed";
  return { document: { schema: schemaId("error"), error: { code, message: error instanceof Error ? error.message : "The Moguri command failed." } }, exit: known ? error.exit : EXIT.error };
};
const whole = (value: string | undefined, name: string): number | undefined => {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw usage(`${name} must be a whole number.`);
  return Number(value);
};

export const isAgentCommand = (group: string): boolean => group === "agent-context" || group === "sessions";

/** Runs one agent command, prints its JSON and returns the exit code. Failures are JSON too, on stdout, with a non-zero exit. */
export async function agentCli(connection: MoguriSdk | Promise<MoguriSdk>, group: string, action: string | undefined, args: string[], values: AgentCliValues, write: (line: string) => void = console.log): Promise<ExitCode> {
  try {
    const name = group === "agent-context" ? "agent-context" : `sessions ${action ?? ""}`;
    if (group === "agent-context" && (action || args.length)) throw usage("agent-context takes no arguments.");
    if (!AGENT_COMMANDS.some((command) => command.name === name)) throw usage("Use sessions create|send|wait|status|ls|attach. `moguri agent-context` prints the whole contract.");
    if (values["workspace-mode"] !== undefined && values["workspace-mode"] !== "worktree" && values["workspace-mode"] !== "checkout") throw usage("--workspace-mode is worktree or checkout.");
    if (values.delivery !== undefined && !["auto", "steer", "queue"].includes(values.delivery)) throw usage("--delivery is auto, steer or queue.");
    if (values.project && values["no-project"]) throw usage("Choose --project ID or --no-project, not both.");
    const takesPrompt = name === "sessions create" || name === "sessions send";
    if (!takesPrompt && args.length) throw usage(`${name} takes no positional arguments.`);
    const prompt = !takesPrompt || !args.length ? undefined : args.length === 1 && args[0] === "-" ? await stdinText() : args.join(" ");
    const input: AgentInput = {
      ...(values.session ? { session: values.session } : {}), ...(values.project ? { project: values.project } : {}), ...(values.all ? { all: true } : {}),
      ...(values["workspace-mode"] ? { workspaceMode: values["workspace-mode"] as "worktree" | "checkout" } : {}), ...(prompt !== undefined ? { prompt } : {}),
      ...(values.delivery ? { delivery: values.delivery as "auto" | "steer" | "queue" } : {}),
      ...(values.timeout !== undefined ? { timeout: whole(values.timeout, "--timeout") } : {}), ...(values["max-chars"] !== undefined ? { maxChars: whole(values["max-chars"], "--max-chars") } : {}),
    };
    const sdk = await connection;
    const stop = new AbortController(), interrupt = () => stop.abort();
    process.once("SIGINT", interrupt);
    try {
      if (name === "sessions attach") return await attach(sdk, input, write, stop.signal);
      const { document, exit } = await agentOperation(sdk, name as AgentOperation, input, stop.signal);
      write(JSON.stringify(document, null, 2));
      return exit;
    } finally { process.off("SIGINT", interrupt); }
  } catch (error) {
    const { document, exit } = errorDocument(error);
    write(JSON.stringify(document, null, 2));
    return exit;
  }
}

const MCP_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const mcpTools = AGENT_COMMANDS.filter((command) => command.mcpTool !== null).map((command) => ({
  name: command.mcpTool, description: `${command.summary} Same as \`${command.usage}\`.`, inputSchema: command.input,
  annotations: { readOnlyHint: command.name !== "sessions create" && command.name !== "sessions send", destructiveHint: false },
}));

/** Answers one MCP JSON-RPC message, or null for a notification. Exported for contract tests. */
export async function agentMcpReply(sdk: MoguriSdk, message: unknown): Promise<Record<string, unknown> | null> {
  const request = typeof message === "object" && message !== null ? message as { id?: unknown; method?: unknown; params?: Record<string, unknown> } : {};
  if (request.id === undefined || request.id === null) return null;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: request.id, result });
  switch (request.method) {
    case "initialize": {
      const asked = request.params?.protocolVersion;
      return reply({ protocolVersion: typeof asked === "string" && MCP_PROTOCOLS.includes(asked) ? asked : MCP_PROTOCOLS[0], capabilities: { tools: {} },
        serverInfo: { name: "moguri-sessions", version: commandBuild().version }, instructions: AGENT_LIMITS.join(" ") });
    }
    case "ping": return reply({});
    case "tools/list": return reply({ tools: mcpTools });
    case "tools/call": {
      const command = AGENT_COMMANDS.find((candidate) => candidate.mcpTool !== null && candidate.mcpTool === request.params?.name);
      let output: AgentOutput;
      try {
        if (!command) throw usage("Unknown tool. Settings, approvals and credentials are not tools.");
        const input = request.params?.arguments ?? {};
        if (typeof input !== "object" || input === null || Array.isArray(input)) throw usage("Tool arguments must be an object.");
        const allowed: object = command.input.properties, extra = Object.keys(input).filter((key) => !Object.hasOwn(allowed, key));
        if (extra.length) throw usage(`Unknown argument ${extra.join(", ")}. This tool takes: ${Object.keys(allowed).join(", ") || "nothing"}.`);
        output = await agentOperation(sdk, command.name as AgentOperation, input as AgentInput);
      } catch (error) { output = errorDocument(error); }
      const failed = output.document.schema === schemaId("error");
      return reply({ content: [{ type: "text", text: JSON.stringify(output.document) }], structuredContent: { ...output.document, exitCode: output.exit }, isError: failed });
    }
    default: return { jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "Method not found." } };
  }
}

/** `moguri agent-mcp`: the same operations as MCP tools over stdio (newline-delimited JSON-RPC). */
export async function serveAgentMcp(sdk: MoguriSdk, input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): Promise<void> {
  const lines = createInterface({ input, crlfDelay: Infinity }), pending = new Set<Promise<void>>();
  for await (const line of lines) {
    if (!line.trim()) continue;
    let message: unknown;
    try { message = JSON.parse(line); }
    catch { output.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } })}\n`); continue; }
    // A long wait must not hold up a status call that arrives after it.
    const task: Promise<void> = agentMcpReply(sdk, message).then((reply) => { if (reply) output.write(`${JSON.stringify(reply)}\n`); },
      (error: unknown) => console.error("An MCP request failed.", error)).finally(() => pending.delete(task));
    pending.add(task);
  }
  await Promise.all(pending);
}
