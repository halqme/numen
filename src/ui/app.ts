import {
  createMarkdown,
  drawLines,
  type Frame,
  matchesShortcut,
  runApp,
  ScrollArea,
  split,
  Textarea,
  text,
  truncate,
} from "tui";
import type { AppStore } from "../state/store.ts";
import {
  drawPermissionBar,
  handlePermissionKey,
  permissionBarRows,
} from "./permission.ts";
import { buildTranscriptLines, type MarkdownRenderer } from "./transcript.ts";

const SPINNER = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

export interface ChatAppCallbacks {
  onSubmitPrompt: (text: string) => void;
  onResolvePermission: (optionId: string | null) => void;
  onCancel: () => void;
  onShutdown: () => void;
}

export interface ChatAppHandle {
  redraw: () => void;
  done: () => Promise<number>;
  stop: () => void;
}

export function startChatApp(
  store: AppStore,
  callbacks: ChatAppCallbacks,
): ChatAppHandle {
  let markdown: MarkdownRenderer | null = null;
  let hadPendingPermission = false;

  const app = runApp({
    view: (frame: Frame) => {
      markdown ??= createMarkdown(frame.styles, frame.theme);
      const md = markdown;
      const state = store.state;
      const now = Date.now();
      const totalCols = Math.max(10, frame.rect.columns);
      const innerCols = Math.max(8, totalCols - 4);

      const muted = frame.styles.style(frame.theme.muted);
      const accent = frame.styles.style(frame.theme.info);
      const good = frame.styles.style(frame.theme.success);
      const warn = frame.styles.style(frame.theme.warning);
      const bad = frame.styles.style(frame.theme.destructive);
      const primary = frame.styles.style(frame.theme.primary);

      const pending = state.pendingPermission;
      const busy =
        state.status === "connecting" ||
        state.status === "working" ||
        state.status === "blocked";

      const drawHeaderAndTranscript = (
        headerY: number,
        transcriptY: number,
        transcriptRows: number,
        ruleY: number,
      ): void => {
        const shortSession = state.sessionId
          ? state.sessionId.slice(0, 12)
          : "...";
        const leftHeader = `◆ ${state.agentName} · ${shortSession}`;
        text(
          frame,
          1,
          headerY,
          truncate(leftHeader, Math.max(1, totalCols - 14)),
          primary,
        );

        const statusLabel = state.status;
        const statusStyle =
          state.status === "working" || state.status === "connecting"
            ? accent
            : state.status === "blocked"
              ? warn
              : state.status === "done"
                ? good
                : state.status === "error"
                  ? bad
                  : muted;
        const statusX = Math.max(1, totalCols - statusLabel.length - 1);
        text(frame, statusX, headerY, statusLabel, statusStyle);

        const lines = buildTranscriptLines(
          frame,
          md,
          state,
          totalCols - 3,
          now,
        );
        ScrollArea.Root(
          frame,
          {
            id: "transcript",
            label: "Transcript",
            total: lines.length,
            stickToEnd: true,
          },
          (area) =>
            ScrollArea.Viewport(
              area,
              {
                x: 1,
                y: transcriptY,
                columns: Math.max(1, totalCols - 2),
                rows: Math.max(1, transcriptRows),
              },
              (viewport) =>
                drawLines(frame, viewport.rect, lines, viewport.api.offset()),
            ),
        );

        text(frame, 0, ruleY, "─".repeat(totalCols), pending ? warn : muted);
      };

      if (pending) {
        const barRows = permissionBarRows(pending);
        const [header, transcript, rule, permArea, footer] = split(
          frame.rect,
          "rows",
          [1, -1, 1, barRows, 1],
        );

        // Draw permission bar before ScrollArea so Listbox receives focus
        drawPermissionBar(frame, permArea, pending, (optionId) => {
          callbacks.onResolvePermission(optionId);
        });
        drawHeaderAndTranscript(
          header.y,
          transcript.y,
          transcript.rows,
          rule.y,
        );

        text(
          frame,
          1,
          footer.y,
          truncate(
            "↑/↓ + enter or 1-9 / y / n · esc cancel · ctrl+c quit",
            Math.max(1, totalCols - 2),
          ),
          warn,
        );
        return;
      }

      Textarea.Root(
        frame,
        {
          id: "message",
          label: "Message",
          value: state.draft,
          placeholder: busy ? "Agent is running..." : "Send a message",
          onValueChange: (value) => {
            store.setDraft(value);
          },
          onSubmit: (value) => {
            const trimmed = value.trim();
            if (!trimmed || busy) {
              return;
            }
            callbacks.onSubmitPrompt(trimmed);
          },
        },
        (root) => {
          const inputRows = Math.min(5, Math.max(1, root.api.rows(innerCols)));
          const [header, transcript, rule, input, footer] = split(
            frame.rect,
            "rows",
            [1, -1, 1, inputRows, 1],
          );

          // Input (drawn before ScrollArea so it receives initial focus)
          text(frame, 1, input.y, "❯", busy ? muted : accent);
          Textarea.Field(root, {
            x: 3,
            y: input.y,
            columns: Math.max(1, totalCols - 4),
            rows: inputRows,
          });

          drawHeaderAndTranscript(
            header.y,
            transcript.y,
            transcript.rows,
            rule.y,
          );

          if (state.status === "working" || state.status === "connecting") {
            const spin = SPINNER[Math.floor(now / 80) % SPINNER.length] ?? "⠋";
            const msg = state.statusMessage || "Working...";
            text(
              frame,
              1,
              footer.y,
              truncate(
                `${spin} ${msg} · esc cancel · ctrl+c quit`,
                Math.max(1, totalCols - 2),
              ),
              accent,
            );
          } else {
            text(
              frame,
              1,
              footer.y,
              truncate(
                "enter sends · shift+enter newline · ctrl+c quit",
                Math.max(1, totalCols - 2),
              ),
              muted,
            );
          }
        },
      );
    },
    keys: (key) => {
      const pending = store.state.pendingPermission;
      if (pending) {
        return handlePermissionKey(
          key,
          pending,
          (optionId) => callbacks.onResolvePermission(optionId),
          () => callbacks.onResolvePermission(null),
        );
      }
      store.markUserActivity();
      if (matchesShortcut(key, "escape") && store.state.status === "working") {
        callbacks.onCancel();
        return true;
      }
      return false;
    },
    onSignal: () => {
      callbacks.onShutdown();
    },
  });

  app.focus("message");

  const unsubscribe = store.subscribe((state) => {
    const hasPending = state.pendingPermission !== null;
    app.redraw();
    if (hasPending && !hadPendingPermission) {
      app.focus("permission");
    } else if (!hasPending && hadPendingPermission) {
      app.focus("message");
    }
    hadPendingPermission = hasPending;
  });

  const spinnerTimer = setInterval(() => {
    const status = store.state.status;
    if (status === "working" || status === "connecting") {
      app.redraw();
    }
  }, 100);

  const cleanup = (): void => {
    clearInterval(spinnerTimer);
    unsubscribe();
  };

  return {
    redraw: () => app.redraw(),
    done: async () => {
      try {
        return await app.done();
      } finally {
        cleanup();
      }
    },
    stop: () => {
      cleanup();
      app.stop();
    },
  };
}
