import type { HostView } from "@moguri-dev/sdk";
import { combinedSessions, sessionStatusLabel } from "@moguri-dev/sdk";

export interface ComputerRow { name: string; description: string; value: string }
export type ComputerChoice = { hostId: string | null; sessionId: string | null };

const STATE = { connected: "connected", connecting: "connecting", disconnected: "cannot be reached" } as const;

/** Every paired computer, then the chats of all of them: those waiting for you first. `current` is the computer this terminal works on. */
export function computerRows(views: readonly HostView[], current: string | null): ComputerRow[] {
  const choice = (hostId: string | null, sessionId: string | null) => JSON.stringify({ hostId, sessionId } satisfies ComputerChoice);
  const name = (host: HostView["host"]) => host?.name ?? "This computer";
  return [
    ...views.map(({ host, status, error }) => ({ name: `${(host?.id ?? null) === current ? "* " : "  "}${name(host)}: ${STATE[status]}`,
      description: host ? status === "disconnected" && error ? error : host.address : "Moguri on the computer this terminal runs on", value: choice(host?.id ?? null, null) })),
    ...combinedSessions(views).map(({ host, session, projectName, needsYou, live }) => ({ name: `${needsYou ? "! " : "  "}${session.title || "Untitled chat"}`,
      description: `${name(host)} / ${projectName ?? "No project"} / ${sessionStatusLabel(session.status).label}${live ? "" : " / last known"}`, value: choice(host?.id ?? null, session.id) })),
  ];
}
