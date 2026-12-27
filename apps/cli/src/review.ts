import { stripVTControlCharacters } from "node:util";
import { ClientError, reviewPreviewSummary, reviewPullRequestLine, reviewRunLine, type MoguriSdk, type ReviewPreview, type ReviewRun, type Snapshot } from "@moguri-dev/sdk";

export function pullRequestNumber(text: string | undefined): number {
  const number = /^#?([1-9]\d{0,14})$/.exec(text ?? "")?.[1];
  if (!number) throw new ClientError("review_command", `Give a pull request number such as 12${text ? `, not ${text}` : ""}. Nothing was read.`);
  return Number(number);
}
/** The project with this exact ID, or the only one with this name. */
export function reviewProject(snapshot: Snapshot | null | undefined, named: string): string {
  const projects = snapshot?.projects ?? [], exact = projects.find((project) => project.id === named);
  if (exact) return exact.id;
  const matches = projects.filter((project) => project.name.toLowerCase() === named.toLowerCase());
  if (matches.length === 1) return matches[0]!.id;
  const list = (matches.length ? matches : projects).slice(0, 20).map((project) => `${project.name} (${project.id})`).join(", ");
  throw new ClientError("review_command", matches.length ? `Several projects are named ${named}: ${list}. Use the ID. Nothing was read.` :
    `No project has the ID or name ${named}. ${list ? `Projects: ${list}.` : "This profile has no projects."} Nothing was read.`);
}
export const newestReviewRuns = (runs: readonly ReviewRun[]): ReviewRun[] => [...runs].sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id));

/** GitHub text can carry terminal control sequences; none reaches the user's terminal. */
const report = (lines: string[]) => console.error(stripVTControlCharacters(lines.join("\n")).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ""));

const usage = "Use review show|diff|preview|start|resolve|reopen|remove|send PR --project ID, or review stop RUN_ID. moguri --help lists their options.";
const quote = (value: string) => /^[\w./:@#-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

/** `moguri review ...`: JSON on stdout for scripts, the readable summary on stderr. Only `start` calls a model, and only with --digest and --confirm-cost. */
export async function reviewCommand(sdk: MoguriSdk, action: string | undefined, args: readonly string[], options: {
  project?: string; session?: string; digest?: string; delivery?: string; "confirm-cost"?: boolean; "confirm-remove"?: boolean;
}): Promise<unknown> {
  const api = sdk.review.pullRequest, [first, ...rest] = args;
  if (action === "stop" && first && !rest.length) return sdk.review.stop(first);
  if (!action || !["show", "diff", "preview", "start", "resolve", "reopen", "remove", "send"].includes(action)) throw new ClientError("review_command", usage);
  if (!options.project) throw new ClientError("review_command", "Choose --project ID or its name. Nothing was read.");
  if (options.session && action !== "send") throw new ClientError("review_command", "These reviews belong to a pull request, not to a chat; --session only names the chat of review send. For a chat's own change use moguri slash '/review-notes run' --session ID.");
  const number = pullRequestNumber(first), projectId = reviewProject(sdk.getState().snapshot, options.project), paths = rest.length ? rest : undefined;
  const picking = async <T>(read: () => Promise<T>): Promise<T> => {
    try { return await read(); }
    catch (error) {
      if (!(error instanceof ClientError) || error.code !== "review_diff_limit") throw error;
      throw new ClientError(error.code, `${error.message} moguri review diff ${number} --project ${projectId} lists every file with its size; name the files after the number.`);
    }
  };
  if (action === "show" && !rest.length) {
    const listed = await api.list(projectId, number), state = listed.pullRequest;
    report([...(state ? [reviewPullRequestLine(state)] : []), ...newestReviewRuns(listed.runs).map(reviewRunLine), ...(state?.send.reason ? [state.send.reason] : [])]);
    return listed;
  }
  if (action === "diff") return picking(() => api.diff(projectId, number, paths));
  if (action === "preview") {
    const preview = await picking(() => api.preview(projectId, number, paths));
    report([reviewPreviewSummary(preview), preview.modelId ? `No model was called. To start exactly this review:\nmoguri review start ${[String(number), ...(paths ?? [])].map(quote).join(" ")} --project ${projectId} --digest ${preview.inputDigest} --confirm-cost` :
      "Nothing can start until a review model is chosen."]);
    return preview;
  }
  if (action === "start") {
    if (!options.digest || !options["confirm-cost"]) throw new ClientError("review_confirm", "A review is a paid model call. Read moguri review preview first, then pass its --digest SHA and --confirm-cost. No model was called.");
    // The service compares the confirmed digest with the current input; this preview only supplies the current head.
    const { target } = await picking(() => api.preview(projectId, number, paths)), confirmed: Pick<ReviewPreview, "target" | "inputDigest"> = { target, inputDigest: options.digest };
    return api.start(projectId, number, confirmed, paths);
  }
  if (action === "send") {
    if (options.delivery !== undefined && options.delivery !== "queue" && options.delivery !== "steer") throw new ClientError("review_command", "Use --delivery queue or --delivery steer. Nothing was sent.");
    return api.send(projectId, number, { ...(options.session ? { sessionId: options.session } : {}), ...(rest.length ? { noteIds: rest } : {}), ...(options.delivery ? { delivery: options.delivery } : {}) });
  }
  const noteId = rest[0];
  if (!noteId || rest.length !== 1) throw new ClientError("review_command", action === "show" ? usage : `Use review ${action} PR NOTE_ID --project ID with one note ID from review show.`);
  if (action !== "remove") return api.resolve(projectId, number, noteId, action === "resolve");
  if (!options["confirm-remove"]) throw new ClientError("review_confirm", "Removing a note deletes it for good. Pass --confirm-remove, or use review resolve to keep it.");
  return api.remove(projectId, number, noteId);
}
