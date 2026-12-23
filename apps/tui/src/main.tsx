/** @jsxImportSource @opentui/react */
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { createElement } from "react";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { connectMoguri } from "@moguri-dev/sdk/node";
import type { MoguriSdk } from "@moguri-dev/sdk";
import { TuiApp } from "./App.tsx";
import { createNativeActions } from "./native.ts";
import { spawn } from "node:child_process";
import { applyUpdate } from "../../cli/src/self-update.ts";

const { values } = parseArgs({ options: { project: { type: "string" }, profile: { type: "string" }, help: { type: "boolean" } } });
if (values.help) {
  console.log("Moguri TUI\n\nnpm start -- [--project /path/to/project] [--profile ID]\n\nEnter sends; Shift+Enter inserts a newline. Cmd/Ctrl+Enter holds; Shift+Cmd/Ctrl+Enter sends now.\nClick the chat, session, work, code or automation tabs. Tab focuses navigation;\nLeft closes and Right opens the sidebar there, never while editing the prompt.\nF2 or /details inspects full retained messages and tool output. PgUp/PgDn scroll history;\nF3 or click latest resumes following new output. These controls never send the draft.\n/help lists commands; Tab or click completes without executing.\n/connect signs in, /open PATH opens a project, /models selects a model,\n/profiles switches profiles and /theme lists shared palettes.\nexit, /exit or Ctrl+C save drafts and leave this TUI; /quit and Ctrl+Q remain available.\nThe shared service/agents keep running. /stop stops the turn; pending editors and owned saves retain their cancellation guards.\n/otlp status, review INPUT_JSON or apply REVIEW_JSON confirm-reviewed controls opt-in metadata export for this profile without a chat.\nOther slash text joins the service queue. Only unheld /stop, /approve and /yolo are live turn controls.\nService-capable commands can finish after this client closes; UI-only actions need an actual compatible view.\nThe desktop and TUI share the same private local service.");
} else {
  let client: MoguriSdk | undefined;
  try {
    client = await connectMoguri({ profileId: values.profile ?? process.env.MOGURI_PROFILE_ID });
    let initialSessionId: string | undefined;
    if (values.project) {
      const deadline = Date.now() + 5000;
      while (client.getState().status !== "connected" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
      const project = await client.command({ type: "project.add", path: resolve(values.project) });
      const existing = client.getState().snapshot?.sessions.find((session) => session.projectId === project.id && session.status !== "archived");
      initialSessionId = existing?.id ?? (await client.command({ type: "session.create", projectId: project.id! })).id;
    }
    const renderer = await createCliRenderer({ exitOnCtrlC: false, useMouse: true });
    // Restarting into a downloaded update runs after the TUI has quit and restored the terminal, so the package
    // manager's output stays visible; the new TUI then takes over this terminal with the same arguments.
    const restart = () => setImmediate(() => void (async () => {
      try {
        console.log("Installing the downloaded Moguri TUI update...");
        console.log(`Installed ${await applyUpdate()}. Restarting.`);
        const child = spawn(process.execPath, process.argv.slice(1), { stdio: "inherit" });
        child.on("exit", (code) => { process.exitCode = code ?? 1; });
      } catch (error) {
        console.error(`The update was not installed: ${error instanceof Error ? error.message : "unknown error"} Run moguri update apply to retry.`);
        process.exitCode = 1;
      }
    })());
    // A session without a display copies through the terminal itself, in the renderer's own output order.
    const native = createNativeActions(process.stdout.isTTY ? { terminalClipboard: (text) => renderer.copyToClipboardOSC52(text) } : {});
    createRoot(renderer).render(createElement(TuiApp, { client, initialSessionId, native, restart }));
  } catch (error) {
    client?.disconnect();
    console.error(error instanceof Error ? error.message : "Moguri TUI could not start.");
    process.exitCode = 1;
  }
}
