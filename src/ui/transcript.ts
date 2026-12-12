import { createMarkdown, type Frame, type Line, wrap } from "tui";
import type { AppState, SystemNotice, ToolCallItem } from "../state/store.ts";

const SPINNER = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

export type MarkdownRenderer = ReturnType<typeof createMarkdown>;

function pushWrapped(
  lines: Line[],
  text: string,
  width: number,
  style: number,
  prefix = "",
  prefixStyle?: number,
): void {
  const prefixWidth = prefix.length;
  const inner = Math.max(8, width - prefixWidth);
  const wrapped = wrap(text, inner);
  if (wrapped.length === 0) {
    lines.push(
      prefix
        ? [
            { text: prefix, style: prefixStyle ?? style },
            { text: "", style },
          ]
        : [],
    );
    return;
  }
  wrapped.forEach((row, index) => {
    if (index === 0 && prefix) {
      lines.push([
        { text: prefix, style: prefixStyle ?? style },
        { text: row, style },
      ]);
    } else if (prefix) {
      lines.push([
        { text: " ".repeat(prefixWidth), style },
        { text: row, style },
      ]);
    } else {
      lines.push([{ text: row, style }]);
    }
  });
}

function toolResultLines(
  tool: ToolCallItem,
  width: number,
  muted: number,
): Line[] {
  const out: Line[] = [];
  const body = tool.contentText || tool.rawOutputSummary;
  if (!body) return out;
  const preview = body.includes("\n")
    ? body.split(/\r?\n/).slice(0, 8).join("\n")
    : body;
  const truncated =
    preview.length > 600 ? `${preview.slice(0, 597)}...` : preview;
  for (const row of truncated.split("\n")) {
    pushWrapped(out, row, width, muted, "    │ ");
  }
  return out;
}

function noticeLines(
  notice: SystemNotice,
  width: number,
  styles: { info: number; error: number; success: number; muted: number },
): Line[] {
  const style =
    notice.kind === "error"
      ? styles.error
      : notice.kind === "success"
        ? styles.success
        : styles.info;
  const lines: Line[] = [];
  const mark =
    notice.kind === "error" ? "!" : notice.kind === "success" ? "✓" : "·";
  const chunks = notice.text.split("\n");
  chunks.forEach((chunk, index) => {
    if (index === 0) {
      pushWrapped(lines, chunk, width, style, `${mark} `);
    } else {
      pushWrapped(lines, chunk, width, style, "  ");
    }
  });
  lines.push([]);
  return lines;
}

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
  const warn = frame.styles.style(theme.warning);
  const spin = SPINNER[Math.floor(now / 80) % SPINNER.length] ?? "⠋";
  const width = Math.max(10, columns);

  const lines: Line[] = [];

  if (state.turns.length === 0 && state.notices.length === 0) {
    if (state.status === "connecting") {
      lines.push([
        { text: `${spin} Connecting to ${state.agentName}...`, style: muted },
      ]);
      lines.push([
        {
          text: "  Live agent output appears below while connecting.",
          style: muted,
        },
      ]);
      const recent = state.diagnostics.slice(-12);
      if (recent.length > 0) {
        lines.push([]);
        lines.push([{ text: "  diagnostics:", style: muted }]);
        for (const diag of recent) {
          pushWrapped(lines, diag, width, muted, "    ");
        }
      }
    } else if (!state.errorMessage) {
      lines.push([
        {
          text: `Connected to ${state.agentName}. Type a prompt, or /help.`,
          style: muted,
        },
      ]);
      if (state.configOptions.length > 0) {
        const model = state.configOptions.find((o) => o.category === "model");
        const effort = state.configOptions.find(
          (o) => o.category === "thought_level",
        );
        const bits = [
          model ? `model ${String(model.currentValue)}` : null,
          effort ? `effort ${String(effort.currentValue)}` : null,
        ].filter(Boolean);
        if (bits.length > 0) {
          lines.push([{ text: `  ${bits.join(" · ")}`, style: muted }]);
        }
      }
    }
  }

  for (const notice of state.notices) {
    lines.push(
      ...noticeLines(notice, width, {
        info: accent,
        error: bad,
        success: good,
        muted,
      }),
    );
  }

  for (const turn of state.turns) {
    pushWrapped(lines, turn.prompt, width, bold, "❯ ", accent);
    lines.push([]);

    if (state.showThoughts && turn.thoughts.length > 0) {
      const thoughtBody = turn.streaming
        ? turn.thoughts
        : turn.thoughts.trimEnd();
      for (const row of thoughtBody.split("\n")) {
        pushWrapped(lines, row.length === 0 ? " " : row, width, muted, "  ▍ ");
      }
      lines.push([]);
    }

    for (const tool of turn.tools) {
      const done = tool.status === "completed";
      const failed = tool.status === "failed";
      const icon = done ? "✓ " : failed ? "✗ " : `${spin} `;
      const iconStyle = done ? good : failed ? bad : accent;
      const kindTag = tool.toolKind ? `[${tool.toolKind}] ` : "";
      const locSuffix =
        tool.locations.length > 0 ? `  ${tool.locations[0]}` : "";
      const titleLine = `${kindTag}${tool.title}${locSuffix}`;
      pushWrapped(lines, titleLine, width, bold, icon, iconStyle);
      if (done || failed || tool.contentText || tool.rawOutputSummary) {
        lines.push(...toolResultLines(tool, width, muted));
      }
    }

    if (turn.tools.length > 0 && (turn.reply.length > 0 || turn.streaming)) {
      lines.push([]);
    }

    if (turn.reply.length > 0) {
      const body = turn.streaming ? turn.reply + "▍" : turn.reply;
      lines.push(...md.lines(body, width));
    } else if (turn.streaming) {
      const label =
        turn.thoughts.length > 0 && state.showThoughts
          ? "Reasoning..."
          : turn.tools.length > 0
            ? "Working..."
            : "Thinking...";
      lines.push([{ text: `${spin} ${label}`, style: muted }]);
    }

    lines.push([]);
  }

  if (state.errorMessage) {
    pushWrapped(lines, state.errorMessage, width, bad, "✗ ", bad);
    if (state.blockedKind === "auth" && state.status === "blocked") {
      lines.push([]);
      lines.push([
        {
          text: "  Auth required. /login to retry, or press a / 1-9 when methods are listed.",
          style: warn,
        },
      ]);
      state.authMethods.forEach((method, index) => {
        pushWrapped(
          lines,
          `${index + 1}. ${method.name}${method.description ? ` — ${method.description}` : ""}`,
          width,
          muted,
          "     ",
        );
      });
    }
    const recent = state.diagnostics.slice(-8);
    if (recent.length > 0) {
      lines.push([]);
      lines.push([{ text: "  diagnostics:", style: muted }]);
      for (const diag of recent) {
        pushWrapped(lines, diag, width, muted, "    ");
      }
    }
    lines.push([]);
  }

  return lines;
}
