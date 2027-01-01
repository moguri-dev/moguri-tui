import { slashCommands, tuiSlashCommands } from "@moguri-dev/sdk";

export const tuiTabs = [
  { id: "session", label: "Current session", compact: "Chat", command: "/session" },
  { id: "sessions", label: "Sessions", compact: "Chats", command: "/sessions" },
  { id: "work-items", label: "Work items", compact: "Work", command: "/work-items" },
  { id: "code-requests", label: "Code requests", compact: "Code", command: "/code-requests" },
  { id: "my-work", label: "My Work", compact: "Inbox", command: "/my-work" },
  { id: "automations", label: "Automations", compact: "Auto", command: "F9" },
] as const;
export type TuiTab = typeof tuiTabs[number]["id"];
export interface TuiCommand { name: string; description: string; argument?: string }
const localCommands: readonly TuiCommand[] = tuiSlashCommands.map((entry) => entry.name === "connect" ?
  { ...entry, description: "List the model providers you can connect", argument: "[chatgpt|openrouter|copilot]" } : entry);
export const tuiCommands: readonly TuiCommand[] = [
  { name: "one-chat", description: "One place to write for every project: its tasks, projects and GitHub", argument: "[tasks|projects|github [TEXT]|on|off]" },
  { name: "computers", description: "Work on another paired computer, or open one of its chats", argument: "[NAME|here]" },
  ...localCommands,
  ...slashCommands.filter((entry) => !localCommands.some((local) => local.name === entry.name)),
];
export function tuiCommandSuggestions(text: string, commands: readonly TuiCommand[] = tuiCommands): readonly TuiCommand[] {
  if (!/^\/[a-z-]*$/.test(text)) return [];
  return commands.filter((entry) => entry.name.startsWith(text.slice(1))).slice(0, 6);
}
