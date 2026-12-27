import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { createElement } from "react";
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot, flushSync } from "@opentui/react";
import { TuiApp } from "../apps/tui/src/App.tsx";
import { pullReviewFileRows, pullReviewNoteRows, pullReviewNoteText, pullReviewRows, pullReviewText, sendableNotes } from "../apps/tui/src/pull-review.ts";
import { pullRequestNumber, reviewProject } from "../apps/cli/src/review.ts";
import { REVIEW_LIMITS, isRecord, type ReviewNote, type ReviewNotesResponse, type ReviewPreview, type ReviewPullRequestDiffResponse, type ReviewPullRequestState, type ReviewResult, type ReviewRun, type Snapshot } from "@moguri-dev/sdk";
import { fixtureProvider, waitFor } from "./fixture.ts";
import { closeTui } from "./fixtures/tui-client.ts";
import { ciTime } from "./fixtures/time-scale.ts";
import { githubApplicationFixture } from "./github-workflows-fixture.ts";

const PULL = 11, REPO = "repos/generated-owner/fixture", MISSED = "Counts ignore undefined entries";
const REPLY: ReviewResult = { summary: "Generated review: one defect and one missing requirement.", requirements: [{ text: MISSED, status: "missing", evidence: "Nothing counts entries." }],
  findings: [{ path: "generated.ts", line: 1, endLine: 1, side: "new", severity: "issue", title: "Generated: wrong line", body: "Generated: the new line drops the total.", requirement: null, quote: "new generated line" }] };

/** The real service with a generated GitHub account and a generated reviewer. `hold` keeps the next reviews running. */
async function pullFixture() {
  const scenario = { hold: false, large: false }, reviews: Record<string, unknown>[] = [];
  const model = await fixtureProvider({ respond: (request) => {
    if (!JSON.stringify(request).includes("independent code reviewer")) return { text: "Generated chat reply." };
    reviews.push(request); return scenario.hold ? { hold: true } : { text: JSON.stringify(REPLY) };
  } });
  const patch = (lines: number) => `@@ -0,0 +1,${lines} @@\n${"+generated\n".repeat(lines).trimEnd()}`;
  const f = await githubApplicationFixture({ provider: model.provider, respond: (path) => path === `${REPO}/issues/7` ?
    { id: 107, number: 7, title: "Generated totals", body: `Acceptance criteria:\n- ${MISSED}`, state: "open", html_url: "https://github.com/generated-owner/fixture/issues/7", updated_at: "2026-01-01T00:00:00Z", user: { login: "generated-owner" } } :
    scenario.large && path.startsWith(`${REPO}/pulls/${PULL}/files?`) ? [{ filename: "generated.ts", status: "modified", patch: "@@ -1 +1 @@\n-old generated line\n+new generated line" }, { filename: "huge.ts", status: "added", patch: patch(60_000) }] : undefined });
  f.updatePull(PULL, { body: "Fixes #7" });
  const snapshot = () => f.service.controller.snapshot(), runs = () => snapshot().reviewRuns ?? [], notes = () => snapshot().reviewNotes ?? [];
  return { f, sdk: f.sdk, projectId: f.projectId, model, scenario, reviews, snapshot, runs, notes,
    setModel: async () => { const current = snapshot().settings; await f.sdk.settings.update({ ...current.values, review: { model: model.modelId } }, current.revision); },
    deleteChat: () => f.sdk.command({ type: "session.delete", sessionId: f.sessionId, confirm: true, expectedRevision: f.session().revision }),
    link: () => f.sdk.command({ type: "session.organize", sessionId: f.sessionId, expectedRevision: f.session().revision, changes: { prUrl: `https://github.com/generated-owner/fixture/pull/${PULL}` } }),
    chatModel: async () => { await f.sdk.sessions.configure(f.sessionId, { ...f.session().controls, modelId: model.modelId }, f.session().revision); await waitFor(() => f.session().controls.modelId === model.modelId); },
    readOnly: () => { assert.deepEqual(f.calls.filter((call) => call.method !== "GET" && call.path !== "graphql"), [], "nothing is written to GitHub"); assert.deepEqual(f.writes(), { issues: 0, pulls: 0 }); },
    close: async () => { await f.close(); await model.close(); } };
}

type Terminal = Awaited<ReturnType<typeof createTestRenderer>>;
const pane = (terminal: Terminal) => terminal.captureCharFrame().split("\n").map((line) => line.slice(line.indexOf("│") + 1)).join(" ").replace(/\s+/g, " ");
async function openTui(p: Awaited<ReturnType<typeof pullFixture>>) {
  const terminal = await createTestRenderer({ width: 150, height: 60, kittyKeyboard: true, exitOnCtrlC: false }), root = createRoot(terminal.renderer);
  const shows = async (text: string | RegExp) => {
    const deadline = Date.now() + ciTime(12_000);
    do { await new Promise((done) => setTimeout(done, 15)); await terminal.flush(); if (typeof text === "string" ? pane(terminal).includes(text) : text.test(pane(terminal))) return; } while (Date.now() < deadline);
    throw new Error(`The generated TUI never showed ${String(text)}:\n${terminal.captureCharFrame()}`);
  };
  flushSync(() => root.render(createElement(TuiApp, { client: p.sdk })));
  return { terminal, shows,
    type: async (text: string) => { await terminal.mockInput.typeText(text); terminal.mockInput.pressEnter(); },
    /** Moves to a row by its place in the list on screen and chooses it. */
    choose: async (id: string, name: string | RegExp) => {
      await shows(name);
      const select = terminal.renderer.root.findDescendantById(id) as unknown as { options: { name: string }[]; setSelectedIndex(index: number): void } | undefined;
      const index = select?.options.findIndex((option) => typeof name === "string" ? option.name.startsWith(name) : name.test(option.name)) ?? -1;
      assert.ok(select && index >= 0, `${id} offers ${String(name)}`);
      select.setSelectedIndex(index); await terminal.flush(); terminal.mockInput.pressEnter();
    },
    close: () => closeTui(root, terminal, p.sdk, () => p.close()) };
}

const at = "2026-01-05T10:00:00.000Z", head = "a".repeat(40), chat = (id: string) => ({ title: `Generated ${id}`, running: id === "busy" });
const target = { kind: "pull-request" as const, repository: "generated-owner/fixture", number: PULL, headSha: head };
const note = (change: Partial<ReviewNote> = {}): ReviewNote => ({ id: "generated-note", sessionId: null, projectId: "generated-project", target, path: "generated.ts", side: "new", line: 9, endLine: 9,
  anchor: { before: ["before"], text: ["generated  line"], after: ["after"] }, body: "Generated body", author: { kind: "review-agent", runId: "generated-run" }, requirement: null, severity: "issue", state: "open", sentMessageId: null, githubCommentId: null, createdAt: at, updatedAt: at, ...change });
const state = (change: Partial<ReviewPullRequestState> = {}): ReviewPullRequestState => ({ repository: "generated-owner/fixture", number: PULL, state: "open", draft: false, headSha: head, headRef: "generated-feature", baseRef: "main", fork: null, diagnostic: null,
  send: { sessionIds: [], reason: "Generated no-chat reason." }, ...change });
const run = (change: Partial<ReviewRun> = {}): ReviewRun => ({ id: "generated-run", sessionId: null, projectId: "generated-project", target, status: "running", modelId: "generated-model", providerId: null, inputDigest: "b".repeat(64),
  inputBytes: { diff: 1, files: 1, workItem: 0, rules: 0, total: 2 }, truncation: { omittedFiles: [], workItemBytes: null, rulesBytes: null }, result: null, findings: 0, dropped: 0, noteIds: [], usage: null, error: null, startedAt: at, finishedAt: null, ...change });

test("pull request review rows name the state, the running review and why notes cannot be sent", () => {
  const notes = [note({ id: "resolved", state: "resolved" }), note()], sending = (value: ReviewPullRequestState) => pullReviewRows(notes, [], value, chat).filter((row) => /^(Send|Steer)/.test(row.name));
  const rows = pullReviewRows(notes, [run()], state(), chat);
  assert.deepEqual(rows.map((row) => row.value), ["preview", "files", "refresh", "stop", "send", "note:generated-note", "note:resolved", "return"]);
  assert.equal(rows[3]!.reason, undefined); assert.equal(rows[4]!.reason, "Generated no-chat reason.");
  assert.equal(rows[5]!.name, "[open] generated.ts:9 / issue");
  assert.match(pullReviewRows([], [], state(), chat)[3]!.reason!, /No review of this pull request is running/);
  assert.match(pullReviewRows([], [], state({ send: { sessionIds: ["idle"], reason: null } }), chat)[4]!.reason!, /no open note/);
  assert.deepEqual(sending(state({ send: { sessionIds: ["idle", "busy"], reason: null } })).map((row) => [row.name, row.value]),
    [["Send 1 open note to Generated idle", "queue:idle"], ["Send 1 open note to Generated busy", "queue:busy"], ["Steer Generated busy with 1 open note", "steer:busy"]]);
  const many = Array.from({ length: REVIEW_LIMITS.sendNotes + 3 }, (_, index) => note({ id: `generated-${index}` }));
  assert.equal(sendableNotes(many).length, REVIEW_LIMITS.sendNotes);
  assert.ok(pullReviewRows(many, [], state({ send: { sessionIds: ["idle"], reason: null } }), chat)[4]!.name.startsWith(`Send the first ${REVIEW_LIMITS.sendNotes} of ${many.length} open notes`));

  assert.deepEqual(pullReviewNoteRows(note(), state(), chat).map((row) => row.value), ["return", "resolve", "send", "remove"]);
  assert.deepEqual(pullReviewNoteRows(note({ state: "resolved" }), state(), chat).map((row) => row.value), ["return", "reopen", "remove"]);
  assert.match(pullReviewNoteText(note({ requirement: MISSED, state: "sent", sentSessionId: "idle" }), chat), /^Generated body\n\nRequirement: Counts.*\n\n {3}8 {2}before\n> {2}9 {2}generated {2}line\n {2}10 {2}after\n\nSent to Generated idle\.$/);
  const older = run({ id: "older", status: "finished", startedAt: "2026-01-04T10:00:00.000Z", target: { ...target, headSha: "c".repeat(40) }, result: { ...REPLY, summary: "Older summary" } });
  const text = pullReviewText(notes, [run(), older], state());
  assert.match(text, /^Notes: 1 open, 1 resolved\.\nReview generate by generated-model: running\nReview older .* \/ made before the newest commits\n\nOlder summary\nRequirements:\n {2}missing: Counts/);
  const files = pullReviewFileRows([{ path: "a.ts", status: "modified", bytes: 2048, binary: false, untracked: false, included: false }, { path: "b.png", status: "added", bytes: 100, binary: true, untracked: false, included: false }], ["a.ts"]);
  assert.deepEqual(files.map((row) => row.name), ["Preview a review of 1 picked file", "[x] a.ts", "[ ] b.png", "Return to the pull request"]);
  assert.match(files[0]!.description, /^2\.0 KiB of at most 512\.0 KiB/); assert.match(files[2]!.description, /no text diff/);
});

test("a project is named by its ID or unique name, and a wrong number or name reads nothing", () => {
  const snapshot = { projects: [{ id: "one", name: "Fixture" }, { id: "two", name: "Twin" }, { id: "three", name: "twin" }] } as unknown as Snapshot;
  assert.deepEqual([reviewProject(snapshot, "one"), reviewProject(snapshot, "fixture"), pullRequestNumber("#12")], ["one", "one", 12]);
  assert.throws(() => reviewProject(snapshot, "twin"), /Several projects.*Twin \(two\), twin \(three\)/);
  assert.throws(() => reviewProject(snapshot, "absent"), /No project has the ID or name absent\. Projects: Fixture \(one\)/);
  for (const text of ["0", "abc", "1.5", undefined]) assert.throws(() => pullRequestNumber(text), /Give a pull request number/);
});

test("/review-notes pr reviews a pull request without any chat after its cost is confirmed, and its notes are settled and stopped runs shown", { timeout: ciTime(90_000) }, async () => {
  const p = await pullFixture(); await p.deleteChat();
  const { shows, choose, type, terminal, close } = await openTui(p), menu = "tui-pull-review";
  try {
    await shows("What are we working on?");
    await type("/review-notes pr 11"); await shows("Use /review-notes pr PROJECT NUMBER with the project's name or ID");
    for (let index = 0; index < 24; index++) terminal.mockInput.pressBackspace();
    await type("/review-notes pr checkout 11");
    await shows(/generated-owner\/fixture #11: draft at [a-f0-9]{8} .*No review notes yet\. No review has run yet\./);
    await choose(menu, "Preview a review of the whole change");
    await shows("Review this pull request / confirm what is sent and its cost");
    assert.match(pane(terminal), /Checked against: Generated totals\..*Do not start.*needs a review model/);
    await choose("tui-review-run", "Start the review"); await shows("Choose a review model first. Nothing was sent.");
    await p.setModel();
    await choose("tui-review-run", "Read the preview again"); await shows("Start the review with this input and cost");
    assert.match(pane(terminal), /1 request, about \d+ tokens, (about \$|cost unknown)/);
    assert.equal(p.reviews.length, 0, "a preview calls no model"); assert.equal(p.runs().length, 0);

    await choose("tui-review-run", "Start the review with this input and cost");
    await shows("1 finding"); await shows("missing: Counts ignore undefined entries (Nothing counts entries.)");
    assert.equal(p.reviews.length, 1);
    await choose(menu, "Send 2 open notes to a chat [unavailable]"); await shows("No chat owns the branch generated-feature");
    await choose(menu, "[open] generated.ts:1 / issue"); await shows("Generated: the new line drops the total.");
    assert.match(pane(terminal), /> 1 new generated line/);
    await choose("tui-pull-review-note", "Resolve"); await shows("[resolved] generated.ts:1");
    await choose(menu, "[resolved] generated.ts:1"); await choose("tui-pull-review-note", "Reopen"); await shows("[open] generated.ts:1");
    await choose(menu, "[open] generated.ts:1"); await choose("tui-pull-review-note", "Remove"); await shows("Removed the note on generated.ts:1");
    await waitFor(() => p.notes().length === 1);

    p.scenario.hold = true;
    await choose(menu, "Preview a review of the whole change"); await choose("tui-review-run", "Start the review with this input and cost");
    await waitFor(() => p.reviews.length === 2, ciTime(20_000)); await shows(/by \S+: running/);
    await choose(menu, "Stop the running review"); await shows(/by \S+: stopped/);
    assert.deepEqual(p.runs().map((entry) => [entry.status, entry.sessionId, entry.projectId]).sort(), [["finished", null, p.projectId], ["stopped", null, p.projectId]]);
    p.readOnly();
  } finally { await close(); }
});

test("the TUI offers files when a change is over the limit, shows refusals and sends notes to the pull request's chat", { timeout: ciTime(90_000) }, async () => {
  const p = await pullFixture(); p.scenario.large = true; await p.setModel(); await p.link();
  const { shows, choose, type, terminal, close } = await openTui(p), menu = "tui-pull-review", original = p.f.workItem(PULL)!.head!.sha;
  try {
    await shows("Write a prompt"); await type("/review-notes pr 11");
    await choose(menu, "Preview a review of the whole change");
    await shows("Files of pull request #11"); await shows("512 KiB"); assert.equal(p.reviews.length, 0);
    await choose("tui-pull-review-files", "Preview a review of the picked files"); await shows("Pick at least one file first");
    await choose("tui-pull-review-files", "[ ] generated.ts"); await choose("tui-pull-review-files", "Preview a review of 1 picked file");
    await shows("Left out or not sent in full: huge.ts.");
    p.f.changeHead("b".repeat(40));
    await choose("tui-review-run", "Start the review with this input and cost"); await shows(/new commits|moved|newer/i);
    assert.equal(p.reviews.length, 0, "a moved pull request is refused, not reviewed");
    p.f.changeHead(original);
    await choose("tui-review-run", "Read the preview again"); await shows("Review this pull request"); await terminal.flush();
    await choose("tui-review-run", "Start the review with this input and cost"); await shows("[open] generated.ts:1 / issue");
    assert.match(JSON.stringify(p.reviews[0]), /huge\.ts/);

    await choose(menu, "[open] generated.ts:1"); await choose("tui-pull-review-note", "Send only this note to"); await shows("explicitly select an available model");
    assert.equal(p.notes().some((entry) => entry.state === "sent"), false, "a refused send leaves the note open"); await p.chatModel();
    await choose("tui-pull-review-note", "Send only this note to"); await shows("[sent] generated.ts:1");
    await waitFor(() => p.f.session().messages.some((message) => message.role === "user" && message.text.startsWith("Review notes on your change (1):")) || p.f.session().queue.some((item) => item.text.startsWith("Review notes on your change (1):")), ciTime(20_000));
    p.f.closePull(PULL);
    await choose(menu, "Read the pull request again"); await shows("generated-owner/fixture #11: closed");
    await choose(menu, "Preview a review of the whole change"); await shows("is closed, so it is not reviewed");
    assert.equal(p.reviews.length, 1); p.readOnly();
  } finally { await close(); }
});

test("the compiled CLI reviews a pull request without a chat with JSON output, explicit cost confirmation and failing exit codes", { timeout: ciTime(120_000) }, async () => {
  const p = await pullFixture(), project = ["--project", p.projectId];
  const execute = (args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>((done) => {
    execFile(process.execPath, [resolve("dist/cli.mjs"), "review", ...args], { env: { ...process.env, MOGURI_STATE_DIR: p.f.stateDir }, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => done({ code: error ? Number(error.code) : 0, stdout, stderr }));
  });
  const json = async <T>(args: string[]) => { const result = await execute(args); assert.equal(result.code, 0, result.stderr); return { value: JSON.parse(result.stdout) as T, stderr: result.stderr }; };
  const refused = async (args: string[], reason: RegExp) => { const result = await execute(args); assert.equal(result.code, 1); assert.match(result.stderr, reason); assert.equal(result.stdout, ""); };
  try {
    await p.setModel(); await p.deleteChat();
    await refused(["preview", "11"], /Choose --project/); await refused(["preview", "eleven", ...project], /Give a pull request number/); await refused(["preview", "11", "--project", "absent"], /No project has the ID or name absent/);
    await refused(["preview", "11", ...project, "--session", "generated-chat"], /not to a chat/); await refused(["unknown", "11", ...project], /Use review show/);
    const preview = await json<ReviewPreview>(["preview", "11", "--project", "checkout"]), { inputDigest } = preview.value;
    assert.deepEqual([preview.value.pullRequest?.state, preview.value.workItems?.map((item) => item.title)], ["open", ["Generated totals"]]);
    assert.ok(preview.stderr.includes(`moguri review start 11 --project ${p.projectId} --digest ${inputDigest} --confirm-cost`));
    await refused(["start", "11", ...project, "--digest", inputDigest], /paid model call.*No model was called/); await refused(["start", "11", ...project, "--confirm-cost"], /--digest/);
    await refused(["start", "11", ...project, "--digest", "0".repeat(64), "--confirm-cost"], /changed/i);
    assert.equal(p.reviews.length, 0, "no refusal calls a model");

    const started = await json<{ id: string }>(["start", "11", ...project, "--digest", inputDigest, "--confirm-cost"]);
    await waitFor(() => p.runs().find((entry) => entry.id === started.value.id)?.status === "finished", ciTime(20_000));
    const shown = await json<ReviewNotesResponse>(["show", "11", ...project]), found = shown.value.notes.find((entry) => entry.path === "generated.ts")!;
    assert.deepEqual([found.line, found.sessionId, found.projectId, found.state], [1, null, p.projectId, "open"]);
    assert.match(shown.stderr, /generated-owner\/fixture #11: draft at .*\nReview .* 1 finding.*\nNo chat owns the branch generated-feature/);
    await refused(["send", "11", ...project], /No chat owns the branch generated-feature/);
    await json(["resolve", "11", found.id, ...project]); assert.equal(p.notes().find((entry) => entry.id === found.id)!.state, "resolved");
    await json(["reopen", "11", found.id, ...project]); assert.equal(p.notes().find((entry) => entry.id === found.id)!.state, "open");
    await refused(["remove", "11", found.id, ...project], /--confirm-remove/); await json(["remove", "11", found.id, ...project, "--confirm-remove"]);
    assert.ok(!p.notes().some((entry) => entry.id === found.id)); await refused(["resolve", "11", found.id, ...project], /note/i);

    p.scenario.large = true; await refused(["preview", "11", ...project], /512 KiB.*moguri review diff 11/s);
    const diff = await json<ReviewPullRequestDiffResponse>(["diff", "11", ...project]); assert.deepEqual([diff.value.overLimit, diff.value.files.map((file) => file.path)], [true, ["generated.ts", "huge.ts"]]);
    const picked = await json<ReviewPreview>(["preview", "11", "generated.ts", ...project]); assert.deepEqual(picked.value.truncation.omittedFiles, ["huge.ts"]);
    p.scenario.hold = true;
    const held = await json<{ id: string }>(["start", "11", "generated.ts", ...project, "--digest", picked.value.inputDigest, "--confirm-cost"]);
    await waitFor(() => p.reviews.length === 2, ciTime(20_000)); await json(["stop", held.value.id]);
    await waitFor(() => p.runs().find((entry) => entry.id === held.value.id)?.status === "stopped");
    p.f.closePull(PULL); await refused(["preview", "11", "generated.ts", ...project], /is closed, so it is not reviewed/);
    assert.equal((await json<ReviewNotesResponse>(["show", "11", ...project])).value.pullRequest?.state, "closed", "its notes stay readable");
    p.readOnly();
  } finally { await p.close(); }
});

test("the compiled CLI sends notes to the chat of the pull request", { timeout: ciTime(60_000) }, async () => {
  const p = await pullFixture();
  try {
    await p.setModel(); await p.link(); await p.chatModel();
    const { sdk, projectId } = p, started = await sdk.review.pullRequest.start(projectId, PULL, await sdk.review.pullRequest.preview(projectId, PULL));
    await waitFor(() => p.runs().find((entry) => entry.id === started.id)?.status === "finished", ciTime(20_000));
    const result = await new Promise<string>((done, fail) => execFile(process.execPath, [resolve("dist/cli.mjs"), "review", "send", String(PULL), "--project", projectId, "--session", p.f.sessionId],
      { env: { ...process.env, MOGURI_STATE_DIR: p.f.stateDir } }, (error, stdout) => error ? fail(error) : done(stdout)));
    assert.ok(isRecord(JSON.parse(result))); assert.deepEqual(p.notes().map((entry) => [entry.state, entry.sentSessionId]), [["sent", p.f.sessionId], ["sent", p.f.sessionId]]);
    p.readOnly();
  } finally { await p.close(); }
});
