import { activeReviewRun, REVIEW_LIMITS, reviewNoteLocation, reviewOutdated, reviewRunLine } from "@moguri-dev/sdk";
import { newestReviewRuns } from "../../cli/src/review.ts";
import type { SteeringRow } from "./steering.ts";
import type { ReviewDiffEntry, ReviewNote, ReviewPullRequestState, ReviewRun } from "@moguri-dev/sdk";

/** The pull request the review screens are on. Notes and runs are read live from the shared snapshot, never kept here. */
export interface PullReview {
  projectId: string; number: number; state: ReviewPullRequestState;
  /** Every changed file with its size, once the file list was opened, and the files picked in it. */
  files: ReviewDiffEntry[]; picked: string[];
  /** What the shown preview covers: the picked files, or undefined for the whole change. */
  paths?: string[]; noteId: string | null;
}

const kib = (bytes: number) => `${(bytes / 1024).toFixed(1)} KiB`;
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const line = (text: string) => text.replace(/\s+/g, " ").trim();

/** Its runs, newest first, and what the last finished one found. */
export function pullReviewText(notes: readonly ReviewNote[], runs: readonly ReviewRun[], state: ReviewPullRequestState): string {
  const newest = newestReviewRuns(runs), result = newest.find((run) => run.result)?.result;
  const states = (["open", "sent", "outdated", "resolved"] as const).flatMap((value) => { const count = notes.filter((note) => note.state === value).length; return count ? [`${count} ${value}`] : []; });
  return [notes.length ? `Notes: ${states.join(", ")}.` : "No review notes yet.",
    ...(newest.length ? newest.map((run) => `${reviewRunLine(run)}${reviewOutdated(run, state.headSha) ? " / made before the newest commits" : ""}`) : ["No review has run yet."]),
    ...(result ? ["", result.summary, ...(result.requirements.length ? ["Requirements:", ...result.requirements.map((entry) => `  ${entry.status}: ${line(entry.text)}${entry.evidence ? ` (${line(entry.evidence)})` : ""}`)] : [])] : [])].join("\n");
}

/** One row per chat that may receive the notes, or one that says why there is none. */
export function pullReviewSendRows(noteIds: readonly string[], what: string, state: ReviewPullRequestState, chat: (sessionId: string) => { title: string; running: boolean }): SteeringRow[] {
  const none = noteIds.length ? state.send.sessionIds.length ? null : state.send.reason ?? "No chat can receive these notes." : "There is no open note to send.";
  if (none) return [{ name: `Send ${what} to a chat [unavailable]`, value: "send", description: none, reason: none }];
  return state.send.sessionIds.flatMap((sessionId) => {
    const { title, running } = chat(sessionId);
    return [{ name: `Send ${what} to ${title}`, value: `queue:${sessionId}`, description: "One prompt through that chat's queue; its agent then works on it" },
      ...(running ? [{ name: `Steer ${title} with ${what}`, value: `steer:${sessionId}`, description: "Reaches its running turn at the next step" }] : [])];
  });
}
/** The notes one send carries: at most what one prompt may hold. */
export const sendableNotes = (notes: readonly ReviewNote[]): string[] => notes.filter((note) => note.state === "open").slice(0, REVIEW_LIMITS.sendNotes).map((note) => note.id);

export function pullReviewRows(notes: readonly ReviewNote[], runs: readonly ReviewRun[], state: ReviewPullRequestState, chat: Parameters<typeof pullReviewSendRows>[3]): SteeringRow[] {
  const open = notes.filter((note) => note.state === "open").length, sending = sendableNotes(notes).length, idle = "No review of this pull request is running.";
  const order = { open: 0, outdated: 1, sent: 2, resolved: 3 } as const;
  return [
    { name: "Preview a review of the whole change", value: "preview", description: "Shows what is sent, the work items it is checked against, its model and cost. No model call." },
    { name: "Pick files to review", value: "files", description: "Lists every changed file with its size, for a change over the limit or a narrower review" },
    { name: "Read the pull request again", value: "refresh", description: "Reads its state and newest commit from GitHub and marks older notes outdated" },
    runs.some(activeReviewRun) ? { name: "Stop the running review", value: "stop", description: "Its findings so far are not recorded" } : { name: "Stop the running review [none is running]", value: "stop", description: idle, reason: idle },
    ...pullReviewSendRows(sendableNotes(notes), sending < open ? `the first ${sending} of ${open} open notes` : open ? plural(open, "open note") : "open notes", state, chat),
    ...[...notes].sort((a, b) => order[a.state] - order[b.state] || Number(a.path === null) - Number(b.path === null) || (a.path ?? "").localeCompare(b.path ?? "") || a.line - b.line || a.id.localeCompare(b.id))
      .map((note) => ({ name: `[${note.state}] ${reviewNoteLocation(note)}${note.severity ? ` / ${note.severity}` : ""}`, value: `note:${note.id}`, description: line(note.body) })),
    { name: "Return", value: "return", description: "Changes nothing. A running review goes on." },
  ];
}

/** A note in full, with the lines it was written on. */
export function pullReviewNoteText(note: ReviewNote, chat: Parameters<typeof pullReviewSendRows>[3]): string {
  const first = note.line - note.anchor.before.length, last = note.line + note.anchor.text.length + note.anchor.after.length - 1, width = String(last).length;
  const lines = [...note.anchor.before, ...note.anchor.text, ...note.anchor.after].map((text, index) => {
    const number = first + index;
    return `${number >= note.line && number <= note.endLine ? ">" : " "} ${String(number).padStart(width)}  ${text}`;
  });
  return [note.body, ...(note.requirement ? ["", `Requirement: ${note.requirement}`] : []), ...(note.path !== null && lines.length ? ["", ...lines] : []),
    ...(note.state === "outdated" ? ["", "Outdated: the pull request has newer commits than the one this note was written on."] : []),
    ...(note.sentSessionId ? ["", `Sent to ${chat(note.sentSessionId).title}.`] : [])].join("\n");
}
export function pullReviewNoteRows(note: ReviewNote, state: ReviewPullRequestState, chat: Parameters<typeof pullReviewSendRows>[3]): SteeringRow[] {
  return [
    { name: "Return to the pull request", value: "return", description: "Changes nothing" },
    note.state === "resolved" ? { name: "Reopen", value: "reopen", description: "Makes this note open again" } : { name: "Resolve", value: "resolve", description: "Keeps the note and never sends it. You can reopen it." },
    ...(note.state === "open" ? pullReviewSendRows([note.id], "only this note", state, chat) : []),
    { name: "Remove", value: "remove", description: "Deletes this note for good" },
  ];
}

export function pullReviewFileRows(files: readonly ReviewDiffEntry[], picked: readonly string[]): SteeringRow[] {
  const bytes = files.filter((file) => picked.includes(file.path)).reduce((total, file) => total + file.bytes, 0);
  return [
    { name: `Preview a review of ${picked.length ? plural(picked.length, "picked file") : "the picked files [none picked]"}`, value: "preview", description: `${kib(bytes)} of at most ${kib(REVIEW_LIMITS.diffBytes)} of diff` },
    ...files.map((file) => ({ name: `${picked.includes(file.path) ? "[x]" : "[ ]"} ${file.path}`, value: `file:${file.path}`, description: `${file.status} / ${kib(file.bytes)}${file.binary ? " / GitHub shows no text diff, so its change cannot be reviewed" : ""}` })),
    { name: "Return to the pull request", value: "return", description: "Starts nothing" },
  ];
}
