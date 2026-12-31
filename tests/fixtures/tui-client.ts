import { flushSync, type createRoot } from "@opentui/react";
import type { createTestRenderer } from "@opentui/core/testing";
import type { MoguriSdk } from "@moguri-dev/sdk";
import { ciTime } from "./time-scale.ts";

/** The main pane as one line: without the sidebar left of the first vertical rule, and with wrapped lines and box borders folded. */
export const paneText = (terminal: Awaited<ReturnType<typeof createTestRenderer>>): string =>
  terminal.captureCharFrame().split("\n").map((line) => line.slice(line.indexOf("│") + 1)).join(" ").replace(/[\s│]+/g, " ");

export async function waitTuiFrame(terminal: Awaited<ReturnType<typeof createTestRenderer>>, text: string) {
  const deadline = Date.now() + ciTime(8000);
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 15));
    await terminal.flush();
    if (terminal.captureCharFrame().includes(text)) return;
  }
  throw new Error(`The generated TUI did not display ${JSON.stringify(text)} before the deadline.`);
}

export async function closeTui(root: ReturnType<typeof createRoot>, terminal: Awaited<ReturnType<typeof createTestRenderer>>, sdk: MoguriSdk, close: () => Promise<unknown>) {
  try {
    flushSync(() => root.unmount());
    await sdk.commands.detachAll();
  } finally {
    sdk.disconnect();
    try { await terminal.dispose(); } finally { await close(); }
  }
}
