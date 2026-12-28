import type { UpdateStatus } from "@moguri-dev/sdk";
import type { UpdateCommand } from "../../cli/src/self-update.ts";

/** An update the user can act on. `manual` is set when this Moguri cannot replace itself and the user runs a command instead. */
export interface PendingUpdate { version: string; bundled: boolean; manual?: UpdateCommand }
export type UpdateChoice = "restart" | "copy" | "notes" | "hour" | "tomorrow" | "close";

/** What a TUI inside the Moguri app offers, from the app's own update status. */
export function bundledUpdate({ operation, manual }: Pick<UpdateStatus, "operation" | "manual">): PendingUpdate | null {
  if (manual) return { version: manual.version, bundled: true, manual };
  const version = operation?.status === "ready" ? operation.release?.manifest.version : undefined;
  return version ? { version, bundled: true } : null;
}
/** Waits until the app's running check has settled, so a download it is about to replace is not offered first. */
export async function settledUpdate(read: () => Promise<UpdateStatus>, active: () => boolean, wait = 1_000): Promise<UpdateStatus> {
  let status = await read();
  while (status.progress && active()) { await new Promise((resolve) => setTimeout(resolve, wait)); status = await read(); }
  return status;
}
const named = ({ version, bundled }: PendingUpdate): string => `Moguri ${bundled ? "" : "TUI "}${version}`;
export function updateNotice(update: PendingUpdate): string {
  if (update.manual) return `${named(update)} is available. Press F1 ${update.manual.command ? "for the command that updates it" : "to see how to get it"}, or snooze.`;
  return `${named(update)} is downloaded. Press F1 to restart${update.bundled ? " Moguri" : ""} and install it, or snooze.`;
}
export function updatePrompt(update: PendingUpdate): { title: string; detail: string; options: { name: string; value: UpdateChoice; description: string }[] } {
  const { manual, bundled } = update, later: { name: string; value: UpdateChoice; description: string }[] = [
    { name: "Snooze for 1 hour", value: "hour", description: "Ask again in an hour" },
    { name: "Snooze until tomorrow", value: "tomorrow", description: "Ask again tomorrow at 9:00" },
    { name: "Not now", value: "close", description: "Keep this prompt available on F1" },
  ];
  if (manual) return { title: `${named(update)} is available`, detail: [manual.reason, ...(manual.command ? [`Run: ${manual.command}`] : [])].join("\n"), options: [
    ...(manual.command ? [{ name: "Copy the command", value: "copy" as const, description: "Paste it in a terminal and run it yourself" }] : []),
    { name: "Open release notes", value: "notes", description: manual.releaseNotesUrl }, ...later] };
  return { title: `${named(update)} is downloaded`,
    detail: bundled ? "The Moguri app installs it and restarts. Running work in every profile stops; terminals stay open." : "Restarting installs it with your package manager and reopens this TUI. The shared service and agents keep running.",
    options: [{ name: bundled ? "Open Moguri to install and restart" : "Restart now", value: "restart", description: "Install the downloaded update now" }, ...later] };
}
