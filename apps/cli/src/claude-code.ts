import { ClientError, claudeUpdateNotice, CLAUDE_AGENT_PROVIDER_ID, type ClaudeInstallation, type ClaudeUpdateResult, type MoguriSdk, type Snapshot } from "@moguri-dev/sdk";

export const CLAUDE_UPDATE_UNLISTED = "claude_update_unlisted";
/** Longer than the service lets an updater run, so its own result arrives first. */
const UPDATE_WAIT_MS = 30 * 60_000;

/** What the profile knows about the installed Claude Code. `diagnostic` is the provider's own line, such as why none was found. */
export interface ClaudeCodeStatus { installation: ClaudeInstallation | null; automaticUpdates: boolean; diagnostic: string | null; checking: boolean }
export function claudeCodeStatus(snapshot: Snapshot | null | undefined): ClaudeCodeStatus {
  const provider = snapshot?.provider.catalogue?.providers.find((entry) => entry.id === CLAUDE_AGENT_PROVIDER_ID);
  return { installation: provider?.installation ?? null, automaticUpdates: snapshot?.settings.values.claudeAgent?.autoUpdate === true, diagnostic: provider?.diagnostic ?? null, checking: provider?.status === "connecting" };
}

/** Why no update is started, or null. The service checks again, and it alone knows whether a Claude session runs. */
export function claudeUpdateRefusal({ installation, diagnostic }: ClaudeCodeStatus): string | null {
  if (!installation) return `${diagnostic ?? "No installed Claude Code is known. Claude Agent is off or not checked yet; claudeAgent.enabled in the shared settings turns it on."} Nothing was updated.`;
  const { version, latest, channel, outdated, update } = installation;
  if (update.running) return `Claude Code ${version} is already being updated.`;
  if (!update.available) return [update.reason ?? "Moguri cannot update this Claude Code.", ...(update.command ? [`Run it yourself: ${update.command}`] : [])].join(" ");
  if (latest && !outdated) return `Claude Code ${version} is already the newest version of the ${channel} channel. Nothing was updated.`;
  return null;
}

export function claudeUpdateOutcome(result: ClaudeUpdateResult): string {
  const automatic = result.automatic ? " Automatic updates are on, so Moguri did this by itself." : "";
  if (result.outcome === "updated") return `Claude Code was updated from ${result.from} to ${result.to}.${automatic}`;
  if (result.outcome === "current") return `The updater found nothing newer; Claude Code is still ${result.to}.${automatic}`;
  return `Updating Claude Code ${result.from} failed.${automatic} ${result.error ?? "The updater gave no reason."}`;
}

export function claudeCodeSummary(status: ClaudeCodeStatus): string {
  const { installation } = status;
  if (!installation) return status.diagnostic ?? "Claude Agent is off or not checked yet, so no installed Claude Code is known. claudeAgent.enabled in the shared settings turns it on.";
  const { version, latest, channel, outdated, update } = installation;
  return [
    `Installed: Claude Code ${version}${update.running ? " (being updated)" : outdated ? " (outdated)" : ""}`,
    `Newest: ${latest ? `${latest} (${channel} channel)` : "not known. It is read from Anthropic's release page after each refresh."}`,
    ...(update.available ? [] : [`Moguri cannot run the update: ${update.reason ?? "no reason was given."}`, ...(update.command ? [`Run it yourself: ${update.command}`] : [])]),
    installation.models === "reported" ? "Models: the list this Claude Code reports." : `Models: only the model families. ${installation.modelsDiagnostic ?? "The list could not be read."}`,
    ...(update.last ? [`Last update (${update.last.at}): ${claudeUpdateOutcome(update.last)}`] : []),
  ].join("\n");
}

/** Starts the update and waits for its result and the model list read after it. Leaving early does not stop the updater. */
async function updateAndWait(sdk: MoguriSdk, confirmNoSessions: boolean): Promise<ClaudeUpdateResult> {
  const status = () => claudeCodeStatus(sdk.getState().snapshot), refusal = claudeUpdateRefusal(status());
  if (refusal) throw new ClientError("claude_update_refused", refusal);
  const before = status().installation?.update.last?.at;
  try { await sdk.models.updateClaude(confirmNoSessions ? { confirmNoSessions: true } : {}); }
  catch (error) {
    if (error instanceof ClientError && error.code === CLAUDE_UPDATE_UNLISTED) throw new ClientError(error.code, `${error.message} Then run: moguri models claude update --confirm-no-sessions`);
    throw error;
  }
  console.error("Updating Claude Code. Ctrl+C ends this wait only; the update continues.");
  return new Promise((resolve, reject) => {
    const finish = (action: () => void) => { clearTimeout(timer); unsubscribe(); action(); };
    const check = () => {
      const { installation, checking } = status(), last = installation?.update.last;
      if (last && last.at !== before && !installation.update.running && !checking) finish(() => resolve(last));
    };
    const timer = setTimeout(() => finish(() => reject(new ClientError("claude_update_wait", "The update has not reported a result yet. moguri models claude shows it once it has."))), UPDATE_WAIT_MS);
    const unsubscribe = sdk.subscribe(check);
    check();
  });
}

/** `moguri models claude [update | auto on|off]`. */
export async function claudeCodeCommand(sdk: MoguriSdk, args: readonly string[], confirmNoSessions: boolean): Promise<unknown> {
  const report = () => { const { installation, automaticUpdates, diagnostic } = claudeCodeStatus(sdk.getState().snapshot); return { installation, automaticUpdates, notice: claudeUpdateNotice(installation), diagnostic }; };
  const [action, value] = args;
  if (!action) return report();
  if (action === "auto" && (value === "on" || value === "off") && args.length === 2) { await sdk.models.setClaudeAutoUpdate(value === "on"); return report(); }
  if (action === "update" && args.length === 1) {
    const result = await updateAndWait(sdk, confirmNoSessions);
    if (result.outcome === "failed") throw new ClientError("claude_update_failed", claudeUpdateOutcome(result));
    return report();
  }
  throw new ClientError("claude_code_command", "Use models claude, models claude update [--confirm-no-sessions] or models claude auto on|off.");
}
