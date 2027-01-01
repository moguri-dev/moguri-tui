import { arrangeGithubFeed, ONE_CHAT_COMMANDS, oneChatCommandProblem, oneChatCommands, tuiSlashCommands, type GithubFeedItem, type GithubFeedProblem, type OneChatCard, type OneChatCardState, type OneChatView } from "@moguri-dev/sdk";
import { tuiCommands } from "./commands.ts";
import type { SteeringRow } from "./steering.ts";

/** The list shown over the one chat. The chat itself is the feed session's transcript. */
export type OneChatScreen = { view: "tasks"; projectId: string | null } | { view: "projects" } | { view: "github"; text: string; items: GithubFeedItem[]; problems: GithubFeedProblem[] } | { view: "task" | "reply"; sessionId: string };

const ONE_CHAT_STATES: Record<OneChatCardState, string> = { working: "Working", waiting: "Waiting", needs_you: "Needs you", done: "Done", failed: "Failed", stopped: "Stopped" };
const line = (text: string) => text.replace(/\s+/g, " ").trim();
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const mark = (state: OneChatCardState) => state === "needs_you" ? "! " : state === "failed" ? "x " : "  ";

// What the terminal itself does with files and screens. Everything else would run inside the chat that only routes.
const LOCAL = new Set([...tuiSlashCommands.map(({ name }) => name).filter((name) => !["steer", "interrupt", "resume", "stop"].includes(name)),
  "one-chat", "computers", "hosts", "phone", "settings", "theme", "help", "profiles", "profile", "commands", "my-work", "updates", "usage", "about", "attach-file", "attach-document", "attach-image", "attach-folder", "attach-github", "attach-session",
  "attached", "detach", "documents", "document-read", "document-cancel"]);
/** "send" goes to the chosen project with the message, "local" is this terminal's own; anything else throws why it cannot be used. */
export function oneChatCommandKind(text: string): "send" | "local" {
  const name = /^\/(\S*)/.exec(text)?.[1] ?? "";
  if (LOCAL.has(name) && !ONE_CHAT_COMMANDS.includes(name)) return "local";
  const problem = oneChatCommandProblem(text);
  if (problem) throw new Error(problem);
  return "send";
}
export const oneChatTuiCommands = [...oneChatCommands(), ...tuiCommands.filter(({ name }) => LOCAL.has(name) && !ONE_CHAT_COMMANDS.includes(name))];

export function oneChatPullText(card: OneChatCard): string[] {
  return card.pullRequests.map(({ repo, number, state, checks }) => `${repo}#${number}: ${state === "unknown" ? "not read yet" : state}${checks?.failed ? `, ${plural(checks.failed, "failed check")}` : checks?.running ? ", checks running" : checks?.total ? ", checks passed" : ""}`);
}
export const oneChatCardLine = (card: OneChatCard, project: string) => [ONE_CHAT_STATES[card.state], project, ...(card.reason ? [line(card.reason)] : [])].join(" / ");

const ORDER: OneChatCardState[] = ["needs_you", "failed", "working", "waiting", "stopped", "done"];
/** The tasks, those that need the user first, then where else to go. */
export function oneChatTaskRows(view: OneChatView, projectId: string | null, ideas: readonly { id: string; text: string }[]): SteeringRow[] {
  const name = (id: string) => view.projects.find((project) => project.projectId === id)?.name ?? "Removed project";
  const cards = view.cards.filter((card) => !projectId || card.projectId === projectId).sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  return [
    ...cards.map((card) => ({ name: `${mark(card.state)}${line(card.title)}`, value: `task:${card.sessionId}`, description: `${oneChatCardLine(card, name(card.projectId))}${card.reply ? ` / ${line(card.reply).slice(0, 160)}` : ""}` })),
    ...(projectId ? [] : ideas.map((idea) => ({ name: `  Idea: ${line(idea.text)}`, value: `idea:${idea.text}`, description: "Writes it in the box. Nothing starts until you send it." }))),
    ...(projectId ? [] : [{ name: "  Projects", value: "projects", description: view.projects.length ? `${plural(view.projects.length, "project")} with tasks` : "A project appears here once you ask for something in it." }]),
    { name: "  GitHub", value: "github", description: "Open pull requests, dependency updates and security alerts of your projects" },
    { name: "  Return to the chat", value: "return", description: "Changes nothing" },
  ];
}
export function oneChatProjectRows(view: OneChatView): SteeringRow[] {
  return [...view.projects.map((project) => ({ name: `${mark(project.state)}${line(project.name)}`, value: `project:${project.projectId}`, description: `${ONE_CHAT_STATES[project.state]} / ${plural(project.cards.length, "task")}` })),
    { name: "  Return to the chat", value: "return", description: view.projects.length ? "Changes nothing" : "No project has a task yet." }];
}
export function oneChatActionRows(card: OneChatCard, running: boolean): SteeringRow[] {
  return [
    { name: "Reply", value: "reply", description: "Goes straight to this task, without looking for a project" },
    { name: "Open its chat", value: "open", description: card.state === "needs_you" ? "Answer its question or approval there. /one-chat comes back." : "The whole conversation. /one-chat comes back." },
    { name: "Wrong project", value: "wrong", description: `${running ? "Stops it and starts" : "Starts"} a message that says where it belongs` },
    ...(running ? [{ name: "Stop", value: "stop", description: "Stops this task only" }] : []),
    { name: "Return to the tasks", value: "tasks", description: "Changes nothing" },
  ];
}
export function oneChatGithubRows(screen: Extract<OneChatScreen, { view: "github" }>, project: (id: string) => string): SteeringRow[] {
  const items = arrangeGithubFeed(screen.items, { group: "project", sort: "newest", text: screen.text }).flatMap((group) => group.items);
  const kind = { pull: "pull request", dependency: "dependency update", vulnerability: "security alert" } as const;
  return [
    ...items.map((item) => ({ name: line(item.title), value: `item:${item.url}`, description: [project(item.projectId), `${item.repository}#${item.number}`, kind[item.kind], ...(item.severity ? [item.severity] : []), ...(item.draft ? ["draft"] : []), ...(item.author ? [item.author] : [])].join(" / ") })),
    ...screen.problems.map((problem) => ({ name: `[not read] ${project(problem.projectId)}: ${problem.list === "pulls" ? "pull requests" : "security alerts"}`, value: "problem", description: line(problem.message), reason: line(problem.message) })),
    { name: "Return to the chat", value: "return", description: items.length ? "Changes nothing" : screen.items.length ? "Nothing matches." : screen.problems.length ? "Nothing else is open." : "Nothing is open." },
  ];
}
