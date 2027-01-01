import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createElement } from "react";
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot, flushSync } from "@opentui/react";
import type { GithubFeedItem, OneChatCard, OneChatView } from "@moguri-dev/sdk";
import { TuiApp } from "../apps/tui/src/App.tsx";
import { tuiCommandSuggestions } from "../apps/tui/src/commands.ts";
import { oneChatActionRows, oneChatCommandKind, oneChatGithubRows, oneChatProjectRows, oneChatTaskRows, oneChatTuiCommands } from "../apps/tui/src/one-chat.ts";
import { waitFor } from "./fixture.ts";
import { routedFixture } from "./fixtures/single-routing.ts";
import { ciTime } from "./fixtures/time-scale.ts";
import { closeTui, paneText, waitTuiFrame } from "./fixtures/tui-client.ts";

const card = (sessionId: string, state: OneChatCard["state"], reason: string | null = null): OneChatCard => ({ sessionId, projectId: "garden", title: `Generated ${sessionId}`, state, reason, reply: null, pullRequests: [], routedAt: "2030-01-01T10:00:00.000Z", updatedAt: "2030-01-01T10:00:00.000Z" });

test("tasks that need the user come first, and each list leads back to the chat", () => {
  const cards = [card("done", "done"), card("asks", "needs_you", "It asks a question."), card("fails", "failed", "Generated failure")];
  const view: OneChatView = { entries: [], waiting: [], cards, busy: false, projects: [{ projectId: "garden", name: "garden-notes", cards, state: "needs_you", updatedAt: "2030-01-01T10:00:00.000Z" }] };
  const rows = oneChatTaskRows(view, null, [{ id: "one", text: "Tidy the notes" }]);
  assert.deepEqual(rows.map((row) => row.name), ["! Generated asks", "x Generated fails", "  Generated done", "  Idea: Tidy the notes", "  Projects", "  GitHub", "  Return to the chat"]);
  assert.equal(rows[0]!.description, "Needs you / garden-notes / It asks a question.");
  assert.deepEqual(oneChatTaskRows(view, "other", []).map((row) => row.value), ["github", "return"]);
  assert.equal(oneChatProjectRows(view)[0]!.description, "Needs you / 3 tasks");
  assert.deepEqual([false, true].map((running) => oneChatActionRows(cards[0]!, running).some((row) => row.value === "stop")), [false, true]);
});

test("the GitHub list is searchable and names what could not be read", () => {
  const item = (number: number, title: string): GithubFeedItem => ({ kind: "vulnerability", projectId: "garden", repository: "sample/garden-notes", number, title, url: `https://github.com/sample/garden-notes/${number}`, author: null, severity: "high", updatedAt: "2030-01-01T10:00:00.000Z" });
  const screen = { view: "github" as const, text: "parser", items: [item(1, "Generated parser alert"), item(2, "Generated other alert")], problems: [{ projectId: "garden", list: "pulls" as const, message: "Generated outage." }] };
  assert.deepEqual(oneChatGithubRows(screen, () => "garden-notes").map((row) => row.name), ["Generated parser alert", "[not read] garden-notes: pull requests", "Return to the chat"]);
  assert.equal(oneChatGithubRows(screen, () => "garden-notes")[0]!.description, "garden-notes / sample/garden-notes#1 / security alert / high");
  assert.equal(oneChatGithubRows({ ...screen, items: [], problems: [] }, () => "").at(-1)!.description, "Nothing is open.");
});

test("work commands go to the project, screens and files stay here, and the rest is refused", () => {
  assert.deepEqual(["/review the plan", "/stop", "/attach-file /tmp/a.txt", "/sessions", "/one-chat tasks"].map(oneChatCommandKind), ["send", "send", "local", "local", "local"]);
  for (const text of ["/terminal", "/model other", "/steer now", "/spar"]) assert.throws(() => oneChatCommandKind(text), /Nothing was sent/);
  assert.deepEqual(tuiCommandSuggestions("/revi", oneChatTuiCommands).map((entry) => entry.name), ["review"]);
  assert.deepEqual(tuiCommandSuggestions("/mode", oneChatTuiCommands), []);
});

test("/one-chat sends a file and a command to the right project, answers its task and corrects it", { timeout: ciTime(120_000) }, async () => {
  const fixture = await routedFixture({ configured: false, legacy: false, toolInput: true }), { sdk } = fixture;
  const path = join(fixture.directory, "generated-app"), note = join(fixture.directory, "generated-note.txt"); mkdirSync(path);
  writeFileSync(join(path, "package.json"), JSON.stringify({ name: "generated-app", description: "A generated mobile app" })); writeFileSync(note, "Generated plan\n");
  for (const args of [["init", "-q", "-b", "main"], ["add", "."], ["-c", "user.name=Generated", "-c", "user.email=generated@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "Generated"]]) execFileSync("git", ["-C", path, ...args]);
  await sdk.projects.add(path); await sdk.refresh();
  let routes: unknown[] | null = [{ action: "start", project: "generated-app", title: "Review the plan", task: "Review the attached plan." }];
  const answer = (request: Record<string, any>) => {
    const text = JSON.stringify(request.messages);
    if (request.tools?.some((tool: any) => tool.function?.name === "route_work") && request.messages.at(-1).role !== "tool" && routes) { const args = { routes }; routes = null; return { tool: { name: "route_work", args } }; }
    return { text: /complexity/.test(text) && !request.tools ? JSON.stringify({ pattern: "single", modelId: fixture.modelId, complexity: "simple", confidence: 0.95, reason: "Generated" }) : text.includes("moguri-single-chat") ? "Generated: the plan is fine." : "Generated handover." };
  };
  fixture.options.respond = answer as never; fixture.solverOptions.respond = answer as never;
  const terminal = await createTestRenderer({ width: 140, height: 50, kittyKeyboard: true, exitOnCtrlC: false }), root = createRoot(terminal.renderer);
  const type = async (text: string) => { await terminal.mockInput.typeText(text); terminal.mockInput.pressEnter(); };
  const now = () => fixture.service.controller.snapshot(), session = (id: string) => now().sessions.find((value) => value.id === id)!;
  try {
    flushSync(() => root.render(createElement(TuiApp, { client: sdk, initialSessionId: sdk.getState().snapshot!.sessions[0]!.id })));
    await waitTuiFrame(terminal, "Write a prompt...");
    await type("/one-chat"); await waitTuiFrame(terminal, "One chat is off.");
    await type("/one-chat on"); await waitTuiFrame(terminal, "What should get done?");
    await waitTuiFrame(terminal, "Ask for anything, in any project...");
    const feed = now().oneChat.sessionId!;

    await type("/terminal"); await waitTuiFrame(terminal, "/terminal does not work in one chat.");
    assert.equal(session(feed).messages.length, 0);
    for (let step = 0; step < "/terminal".length; step++) terminal.mockInput.pressBackspace();
    await type(`/attach-file ${note}`); await waitFor(() => session(feed).draft.attachments.length === 1, 30_000);
    await waitFor(() => !session(feed).queue.length && !session(feed).turnId); await waitTuiFrame(terminal, "generated-note.txt");
    await type("/review the plan in my mobile app");
    await waitFor(() => { const task = now().oneChat.tasks[0]; return task && session(task.sessionId).status === "completed" && !session(feed).turnId; }, 60_000);
    const task = session(now().oneChat.tasks[0]!.sessionId), sent = task.messages.find((message) => message.role === "user")!;
    assert.match(sent.text, /Review the attached plan/); assert.equal(sent.attachments?.length, 1);
    await waitTuiFrame(terminal, "Generated: the plan is fine.");
    assert.match(paneText(terminal), /\/review the plan in my mobile app Attached: \S*generated-note\.txt/);
    assert.match(paneText(terminal), /Review the plan Done \/ generated-app/);

    await type("/one-chat tasks"); await waitTuiFrame(terminal, "One chat / Tasks"); terminal.mockInput.pressEnter();
    await waitTuiFrame(terminal, "Wrong project"); terminal.mockInput.pressEnter();
    await waitTuiFrame(terminal, "Write a reply..."); await type("Check the dates too");
    await waitFor(() => session(task.id).messages.filter((message) => message.role === "user").length === 2, 30_000);
    await waitTuiFrame(terminal, "Sent to Review the plan."); await waitFor(() => !session(task.id).turnId, 30_000);
    assert.equal(now().oneChat.tasks[0]!.itemIds.length, 1, "a reply is not routed");

    await type("/one-chat tasks"); await waitTuiFrame(terminal, "One chat / Tasks"); terminal.mockInput.pressEnter();
    await waitTuiFrame(terminal, "Wrong project"); terminal.mockInput.pressArrow("down"); terminal.mockInput.pressArrow("down"); terminal.mockInput.pressEnter();
    await waitTuiFrame(terminal, "was the wrong project. The right one is");
    assert.equal(now().oneChat.tasks.length, 1);
  } finally { await closeTui(root, terminal, sdk, () => fixture.close()); }
});
