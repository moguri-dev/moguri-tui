import { EXTERNAL_LIMITS, externalSessionTitle, externalStatusLine, harnessAccountLabel, sortExternalSessions, waitingExternalApprovals } from "@moguri-dev/sdk";
import { claudeUpdateRefusal, type ClaudeCodeStatus } from "../../cli/src/claude-code.ts";
import type { AccountUsageRow, ExternalActionAvailability, ExternalActionName, ExternalApproval, ExternalSession, ExternalSnapshot, LimitAlternatives, ReviewPreview } from "@moguri-dev/sdk";

/** One row of a dialog. `reason` says why choosing it does nothing. */
export interface SteeringRow { name: string; description: string; value: string; reason?: string }

const clip = (text: string, length: number) => text.length > length ? `${text.slice(0, length - 3)}...` : text;
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

export function externalRows(external: ExternalSnapshot | undefined, enabled: boolean): SteeringRow[] {
  if (!enabled) return [{ name: "Turn on watching", value: "on", description: "Lists Claude Code sessions started outside Moguri. While off, no process is started and nothing listens." }];
  const sessions = sortExternalSessions(external?.sessions ?? []), title = (id: string) => { const session = sessions.find((entry) => entry.id === id); return session ? externalSessionTitle(session) : id; };
  return [
    ...waitingExternalApprovals({ external }).map((approval) => ({ name: `[?] ${approval.questions ? "Claude Code asks you" : `${approval.tool} asks permission`} / ${title(approval.externalSessionId)}`, value: `approval:${approval.id}`,
      description: `${clip(approval.preview ?? "No preview", 160)} / request ${approval.id} / Claude Code asks in its own terminal after ${approval.expiresAt}` })),
    ...sessions.map((session) => ({ name: `${externalSessionTitle(session)} / ${externalStatusLine(session)}`, value: `session:${session.id}`,
      description: [session.shortId ?? session.id, session.background ? "background" : "terminal", session.cwd, ...(session.notes.length ? [`${plural(session.notes.length, "note")} queued`] : []),
        ...(session.adoptedSessionId ? ["taken over"] : []), ...(session.summary ? [clip(session.summary, 120)] : [])].join(" / ") })),
    { name: "Refresh the list", value: "refresh", description: "Lists Claude Code's sessions now instead of at the next poll" },
    { name: "Watcher, listener and hook status", value: "status", description: "The hook in your Claude Code settings is changed only with /external hook install or /external hook remove" },
    { name: "Turn off watching", value: "off", description: "Stops the watcher and the listener and takes Moguri's hook out of your Claude Code settings" },
  ];
}

/** The answers to one request. One question with one answer offers its options; anything else is written on the command line. */
export function externalRequestRows(approval: ExternalApproval): SteeringRow[] {
  const back = { name: "Return without answering", value: "return", description: "Claude Code asks in its own terminal when the wait ends" }, { questions } = approval;
  if (!questions) return [back,
    { name: "Allow this one request", value: "allow", description: "Answers only the hook call that asked. No rule is remembered." },
    { name: "Deny this one request", value: "deny", description: "Claude Code is told the request was denied" }];
  const only = questions.length === 1 && !questions[0]!.multiSelect ? questions[0]! : null;
  return [back,
    ...(only?.options ?? []).map((option, index) => ({ name: option.label, value: `choice:${index}`, description: option.description ?? "Sends this answer" })),
    { name: only ? "Write your own answer" : "Write your answers", value: "write", description: `Fills the command line: option numbers with commas, or your own words${questions.length > 1 ? ", with ; between the questions" : ""}` },
    { name: "Don't answer", value: "deny", description: "Claude Code is told that you decline" }];
}
/** The questions with their numbered options, as the command line takes them. */
export const externalQuestionText = (approval: ExternalApproval): string => (approval.questions ?? []).map((question, index, all) => [`${all.length > 1 ? `${index + 1}. ` : ""}${question.question}${question.multiSelect ? " (choose any)" : ""}`,
  ...(all.length > 1 || question.multiSelect ? question.options.map((option, choice) => `   ${choice + 1}) ${option.label}${option.description ? `: ${option.description}` : ""}`) : [])].join("\n")).join("\n");

const ACTIONS: readonly { action: ExternalActionName; value: string; name: string; description: string }[] = [
  { action: "note", value: "note", name: "Queue a note", description: `Claude reads it when the session next stops or takes a prompt. Fills the command line; at most ${EXTERNAL_LIMITS.notes} wait.` },
  { action: "prompt", value: "prompt", name: "Send a prompt", description: "Continues this background session with a new prompt. Fills the command line." },
  { action: "stop", value: "stop", name: "Stop this background session", description: "Runs Claude Code's own stop for it" },
  { action: "adopt", value: "adopt", name: "Take over in a new Moguri chat", description: "Continues a copy on the Claude Agent harness. The external session's history is untouched." },
];

export function externalActionRows(session: ExternalSession, actions: Record<ExternalActionName, ExternalActionAvailability> | null, followed = false): SteeringRow[] {
  return [
    ...ACTIONS.map(({ action, value, name, description }) => {
      const state = actions?.[action];
      return state?.available ? { name, value, description } : { name: `${name} [unavailable]`, value, description: state?.reason ?? "This session is no longer listed.", reason: state?.reason ?? "This session is no longer listed." };
    }),
    ...session.notes.map((note) => ({ name: `Withdraw queued note: ${clip(note.text.replace(/\s+/g, " "), 60)}`, value: `withdraw:${note.id}`, description: `Queued ${note.queuedAt}. Claude has not read it yet.` })),
    followed ? { name: "Stop following", value: "unfollow", description: "Your paired phones are no longer notified about this session" }
      : { name: "Follow", value: "follow", description: "Notifies your paired phones when this session needs you, finishes or fails" },
    { name: "Show details and recent activity", value: "show", description: "The same text as /external show" },
    { name: "Return", value: "return", description: "Changes nothing" },
  ];
}

const SIGN_IN = { signed_in: "signed in", signed_out: "signed out", checking: "checking sign-in", unknown: "sign-in unknown" } as const;

export function accountRows(rows: readonly AccountUsageRow[], multiple: (harness: AccountUsageRow["harness"]) => string | null): SteeringRow[] {
  return [
    ...rows.map((row) => {
      const account = row.account, single = multiple(row.harness);
      return { name: `${account.active ? "* " : "  "}${row.name} / ${harnessAccountLabel(account)}`, value: `use:${JSON.stringify([row.harness, account.id])}`,
        description: [`  ${account.id}`, SIGN_IN[account.signedIn], row.summary, ...(account.signIn ? [`sign in with ${account.signIn.variable}='${account.signIn.directory}' ${account.signIn.command}`] : []),
          ...(account.diagnostic ? [account.diagnostic] : [])].join(" / "),
        ...(account.active ? { reason: `${row.name} already uses ${account.label} for new turns.` } : single ? { reason: single } : {}) };
    }),
    { name: "  Read sign-in states again", value: "refresh", description: "  Asks each agent for its sign-in state. No model call." },
  ];
}

export function limitAlternativeRows(alternatives: LimitAlternatives | null): SteeringRow[] {
  if (!alternatives) return [];
  const offered = alternatives.models.filter((model) => model.offered).length;
  return [
    ...alternatives.accounts.map((account) => ({ name: `  Continue on account ${account.label}${account.offered ? "" : " [not offered]"}`, value: `account:${account.accountId}`,
      description: account.offered ? `Selects ${account.label} for new turns of this agent and continues this chat on it` : account.reason ?? "This account cannot continue the chat.",
      ...(account.offered ? {} : { reason: account.reason ?? "This account cannot continue the chat." }) })),
    ...(alternatives.models.length ? [{ name: "  Continue on another model", value: "model", description: `${offered} of ${plural(alternatives.models.length, "model")} offered; the others say why not` }] : []),
  ];
}

export function claudeCodeRows(status: ClaudeCodeStatus): SteeringRow[] {
  const { installation, automaticUpdates } = status, reason = claudeUpdateRefusal(status), running = installation?.update.running === true;
  return [
    { name: running ? "Updating Claude Code..." : `Update Claude Code${installation?.outdated && installation.latest ? ` to ${installation.latest}` : ""}${reason ? " [unavailable]" : ""}`, value: "update",
      description: reason ?? `Runs ${installation?.update.command ?? "its own updater"}. Refused while a Claude session runs.`, ...(reason ? { reason } : {}) },
    { name: `Automatic updates: ${automaticUpdates ? "on" : "off"}`, value: "auto",
      description: automaticUpdates ? "Enter turns them off" : "Enter turns them on: Moguri then updates an outdated Claude Code while no Claude session runs" },
    { name: "Read the version and models again", value: "refresh", description: "Refreshes the model providers. No model call." },
  ];
}

/** A review can start only with a model; every other gap narrows it and is in the preview's text. */
export const reviewStartRefusal = (preview: ReviewPreview): string | null => preview.modelId && !preview.missing.includes("model") ? null : "Choose a review model first. Nothing was sent.";
