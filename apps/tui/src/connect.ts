import { HOSTED_PROVIDERS, type HostedKeyProviderId, type HostedSignInProviderId, type Snapshot } from "@moguri-dev/sdk";

export type ConnectChoice = { kind: "copilot" } | { kind: "sign-in"; id: HostedSignInProviderId } | { kind: "key"; id: HostedKeyProviderId };
export interface ConnectRow { name: string; description: string; choice: ConnectChoice }

/** Providers whose key needs details that only the command line can take. */
export const KEY_DETAILS: Partial<Record<HostedKeyProviderId, string>> = {
  bedrock: "/api-key bedrock REGION",
  azure: "/api-key azure ENDPOINT DEPLOYMENT=MODEL",
};

/** Every provider a profile can connect, by name, with one row for each way to connect it. */
export function connectRows(provider: Snapshot["provider"] | undefined): ConnectRow[] {
  const mark = (connected: boolean) => connected ? " [connected]" : "";
  // `provider.status` covers every provider together, so each row reads its own catalogue entry.
  const entry = (id: string) => provider?.catalogue?.providers.find((candidate) => candidate.id === id);
  const rows: ConnectRow[] = [{ name: `GitHub Copilot: sign in${mark(entry("github-copilot")?.status === "connected")}`, choice: { kind: "copilot" },
    description: "Shows a GitHub address and a one-time code. Needs a Copilot subscription." }];
  for (const { id, name, methods } of HOSTED_PROVIDERS) {
    const credential = entry(id)?.account?.credential;
    for (const method of methods) {
      const connected = mark(credential === method);
      if (method === "oauth") rows.push({ name: `${name}: sign in${connected}`, description: "Shows a sign-in address to open in your browser.", choice: { kind: "sign-in", id: id as HostedSignInProviderId } });
      else {
        const key = id as HostedKeyProviderId, details = KEY_DETAILS[key];
        rows.push({ name: `${name}: API key${connected}`, description: details ? `Type ${details}, then paste the key.` : "Paste a key into a masked field.", choice: { kind: "key", id: key } });
      }
    }
  }
  return rows.sort((left, right) => left.name.localeCompare(right.name, "en"));
}
