/**
 * run-timer — how long each agent run took
 *
 * Starts a clock on `agent_start` and shows a bold "Worked for 1m 12s"
 * widget below the editor, ticking once per second while the run is live.
 * On `agent_settled`, the final boundary after any retries, compaction, or
 * queued follow-ups, the line freezes Claude-style with the finish time:
 * "Worked for 1m 12s · done Dec 29, 3:46 PM". Aborted runs (Escape) get a
 * "(stopped)" suffix. The last line stays until the next run starts.
 *
 * `agent_start` also fires when a run is retried, so the start time is
 * only recorded when no run is being timed; the first start of a
 * sequence wins and later retries don't reset the clock.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

const WIDGET_KEY = "run-timer";

/** Format milliseconds as "1m 22s", or "8s" / "450ms" below a minute. */
function formatElapsed(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  if (totalSeconds > 0) return `${seconds}s`;
  return `${Math.max(0, Math.floor(ms))}ms`;
}

/** Clock time with the date, like "Dec 29, 3:46 PM". */
function formatClock(date: Date): string {
  const day = date.toLocaleDateString([], { month: "short", day: "numeric" });
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return `${day}, ${time}`;
}

export default function (pi: ExtensionAPI) {
  let runStartedAt: number | undefined;
  let ticker: ReturnType<typeof setInterval> | undefined;
  let currentText = "";

  // The widget sits below the editor, directly above the footer where the
  // context percentage lives. Re-setting it rebuilds the Text with the
  // current string; cheap enough to do once per second.
  function paint(ctx: ExtensionContext) {
    ctx.ui.setWidget(
      WIDGET_KEY,
      (_tui, theme) => new Text(theme.bold(currentText), 0, 0),
      { placement: "belowEditor" },
    );
  }

  function stopTicker() {
    if (ticker) clearInterval(ticker);
    ticker = undefined;
  }

  pi.on("agent_start", async (_event, ctx) => {
    if (!ctx.hasUI) return;
    // Retries re-fire agent_start; keep the earliest start of the sequence.
    if (runStartedAt === undefined) runStartedAt = Date.now();

    currentText = `Worked for ${formatElapsed(Date.now() - runStartedAt)}`;
    paint(ctx);
    stopTicker();
    ticker = setInterval(() => {
      if (runStartedAt === undefined) return;
      currentText = `Worked for ${formatElapsed(Date.now() - runStartedAt)}`;
      paint(ctx);
    }, 1000);
  });

  pi.on("agent_settled", async (event, ctx) => {
    if (!ctx.hasUI) return;
    stopTicker();
    if (runStartedAt === undefined) return;

    const elapsed = formatElapsed(Date.now() - runStartedAt);
    const suffix = event.aborted ? " (stopped)" : "";
    currentText = `Worked for ${elapsed} · done ${formatClock(new Date())}${suffix}`;
    paint(ctx);

    // Reset so the next run starts a fresh clock.
    runStartedAt = undefined;
  });

  pi.on("session_shutdown", async () => {
    stopTicker();
  });
}