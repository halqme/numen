import { createMarkdown, type Frame, type Line } from "tui";
import type { AppState } from "../state/store.ts";

const SPINNER = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

export type MarkdownRenderer = ReturnType<typeof createMarkdown>;

export function buildTranscriptLines(
  frame: Frame,
  md: MarkdownRenderer,
  state: AppState,
  columns: number,
  now: number,
): Line[] {
  const theme = frame.theme;
  const muted = frame.styles.style(theme.muted);
  const accent = frame.styles.style(theme.info);
  const good = frame.styles.style(theme.success);
  const bad = frame.styles.style(theme.destructive);
  const bold = frame.styles.style(theme.primary);
  const spin = SPINNER[Math.floor(now / 80) % SPINNER.length] ?? "⠋";
  const width = Math.max(10, columns);

  const lines: Line[] = [];

  if (state.turns.length === 0) {
    if (state.status === "connecting") {
      lines.push([
        { text: `${spin} Connecting to ${state.agentName}...`, style: muted },
      ]);
      const recent = state.diagnostics.slice(-3);
      for (const diag of recent) {
        lines.push([{ text: `  ${diag}`, style: muted }]);
      }
    } else if (!state.errorMessage) {
      lines.push([
        {
          text: `Connected to ${state.agentName}. Type a prompt below.`,
          style: muted,
        },
      ]);
    }
  }

  for (const turn of state.turns) {
    lines.push([
      { text: "❯ ", style: accent },
      { text: turn.prompt, style: bold },
    ]);
    lines.push([]);

    for (const tool of turn.tools) {
      const done = tool.status === "completed";
      const failed = tool.status === "failed";
      const icon = done ? "✓ " : failed ? "✗ " : `${spin} `;
      const iconStyle = done ? good : failed ? bad : accent;
      const kindTag = tool.toolKind ? `[${tool.toolKind}] ` : "";
      const locSuffix =
        tool.locations.length > 0 ? `  ${tool.locations[0]}` : "";
      lines.push([
        { text: icon, style: iconStyle },
        { text: kindTag, style: muted },
        { text: tool.title, style: bold },
        { text: locSuffix, style: muted },
      ]);
    }

    if (turn.tools.length > 0 && turn.reply.length > 0) {
      lines.push([]);
    }

    if (turn.reply.length > 0) {
      const body = turn.streaming ? turn.reply + "▍" : turn.reply;
      lines.push(...md.lines(body, width));
    } else if (turn.streaming) {
      lines.push([{ text: `${spin} Thinking...`, style: muted }]);
    }

    lines.push([]);
  }

  if (state.errorMessage) {
    lines.push([
      { text: "✗ ", style: bad },
      { text: state.errorMessage, style: bad },
    ]);
    const recent = state.diagnostics.slice(-5);
    if (recent.length > 0) {
      lines.push([]);
      for (const diag of recent) {
        lines.push([{ text: `  ${diag}`, style: muted }]);
      }
    }
    lines.push([]);
  }

  return lines;
}
