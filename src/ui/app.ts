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
import { filterSlashCommands } from "../slash/commands.ts";
import {
  drawPermissionBar,
  handlePermissionKey,
  permissionBarRows,
} from "./permission.ts";
import {
  completeSlashDraft,
  drawSlashPalette,
  handleSlashPaletteKey,
  slashPaletteRows,
} from "./slash.ts";
import { buildTranscriptLines, type MarkdownRenderer } from "./transcript.ts";

const SPINNER = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

export interface ChatAppCallbacks {
  onSubmitPrompt: (text: string) => void;
  onResolvePermission: (optionId: string | null) => void;
  onAuthenticate: (methodId?: string) => void;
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
      const authBlocked =
        state.status === "blocked" && state.blockedKind === "auth";
      const slashHits = filterSlashCommands(store, state.draft);
      const slashRows = slashPaletteRows(slashHits);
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
        const model = state.configOptions.find((o) => o.category === "model");
        const modelBit = model ? ` · ${String(model.currentValue)}` : "";
        const leftHeader = `◆ ${state.agentName}${modelBit} · ${shortSession}`;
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

        text(
          frame,
          0,
          ruleY,
          "─".repeat(totalCols),
          pending || authBlocked ? warn : muted,
        );
      };

      if (pending) {
        const barRows = permissionBarRows(pending);
        const [header, transcript, rule, permArea, footer] = split(
          frame.rect,
          "rows",
          [1, -1, 1, barRows, 1],
        );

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
          placeholder: busy
            ? authBlocked
              ? "Auth blocked — /login or press a"
              : "Agent is running..."
            : "Send a message · / for commands",
          onValueChange: (value) => {
            store.setDraft(value);
          },
          onSubmit: (value) => {
            const trimmed = value.trim();
            if (!trimmed) {
              return;
            }
            if (
              slashHits.length > 0 &&
              trimmed.startsWith("/") &&
              !trimmed.includes(" ")
            ) {
              const selected =
                slashHits[
                  Math.min(store.state.slashSelectedIndex, slashHits.length - 1)
                ];
              if (selected) {
                if (selected.argHint) {
                  store.setDraft(completeSlashDraft(trimmed, selected));
                  return;
                }
                callbacks.onSubmitPrompt(`/${selected.name}`);
                return;
              }
            }
            if (busy && !trimmed.startsWith("/")) {
              return;
            }
            callbacks.onSubmitPrompt(trimmed);
          },
        },
        (root) => {
          const inputRows = Math.min(5, Math.max(1, root.api.rows(innerCols)));
          if (slashRows > 0) {
            const [header, transcript, rule, palette, input, footer] = split(
              frame.rect,
              "rows",
              [1, -1, 1, slashRows, inputRows, 1],
            );
            drawSlashPalette(
              frame,
              palette,
              slashHits,
              state.slashSelectedIndex,
            );
            text(
              frame,
              1,
              input.y,
              "❯",
              busy && !authBlocked ? muted : accent,
            );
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
            renderFooter(footer.y);
            return;
          }

          const [header, transcript, rule, input, footer] = split(
            frame.rect,
            "rows",
            [1, -1, 1, inputRows, 1],
          );
          text(frame, 1, input.y, "❯", busy && !authBlocked ? muted : accent);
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
          renderFooter(footer.y);

          function renderFooter(footerY: number): void {
            if (authBlocked) {
              text(
                frame,
                1,
                footerY,
                truncate(
                  "a or /login to authenticate · 1-9 pick method · ctrl+c quit",
                  Math.max(1, totalCols - 2),
                ),
                warn,
              );
              return;
            }
            if (slashRows > 0) {
              text(
                frame,
                1,
                footerY,
                truncate(
                  "↑/↓ select · tab/enter complete · esc clear · type to filter",
                  Math.max(1, totalCols - 2),
                ),
                accent,
              );
              return;
            }
            if (
              state.status === "working" ||
              state.status === "connecting"
            ) {
              const spin =
                SPINNER[Math.floor(now / 80) % SPINNER.length] ?? "⠋";
              const msg = state.statusMessage || "Working...";
              text(
                frame,
                1,
                footerY,
                truncate(
                  `${spin} ${msg} · esc cancel · / commands · ctrl+c quit`,
                  Math.max(1, totalCols - 2),
                ),
                accent,
              );
              return;
            }
            text(
              frame,
              1,
              footerY,
              truncate(
                "enter sends · / commands · shift+enter newline · ctrl+c quit",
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

      const authBlocked =
        store.state.status === "blocked" && store.state.blockedKind === "auth";
      if (authBlocked) {
        if (key.name === "char" && key.text.length === 1) {
          const ch = key.text;
          if (ch === "a" || ch === "A") {
            callbacks.onAuthenticate();
            return true;
          }
          if (ch >= "1" && ch <= "9") {
            const idx = ch.charCodeAt(0) - "1".charCodeAt(0);
            const method = store.state.authMethods[idx];
            if (method) {
              callbacks.onAuthenticate(method.id);
              return true;
            }
          }
        }
      }

      const slashHits = filterSlashCommands(store, store.state.draft);
      if (slashHits.length > 0) {
        const selected =
          slashHits[
            Math.min(store.state.slashSelectedIndex, slashHits.length - 1)
          ];
        const handled = handleSlashPaletteKey(
          key,
          slashHits.length,
          store.state.slashSelectedIndex,
          {
            onMove: (next) => store.setSlashSelectedIndex(next),
            onCompleteIntoDraft: () => {
              if (!selected) return;
              store.setDraft(completeSlashDraft(store.state.draft, selected));
            },
            onRunSelected: () => {
              if (!selected) return;
              if (selected.argHint) {
                store.setDraft(completeSlashDraft(store.state.draft, selected));
                return;
              }
              callbacks.onSubmitPrompt(`/${selected.name}`);
            },
            onCancel: () => store.setDraft(""),
          },
        );
        if (handled) {
          return true;
        }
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
    if (
      status === "working" ||
      status === "connecting" ||
      (status === "blocked" && store.state.blockedKind === "auth")
    ) {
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
