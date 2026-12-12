import {
  type Frame,
  type Key,
  matchesShortcut,
  type Rect,
  text,
  truncate,
} from "tui";
import type { SlashCommandDef } from "../slash/commands.ts";

export function slashPaletteRows(matches: SlashCommandDef[]): number {
  if (matches.length === 0) return 0;
  return Math.min(8, matches.length);
}

export function drawSlashPalette(
  frame: Frame,
  rect: Rect,
  matches: SlashCommandDef[],
  selectedIndex: number,
): void {
  if (matches.length === 0 || rect.rows <= 0) return;
  const muted = frame.styles.style(frame.theme.muted);
  const accent = frame.styles.style(frame.theme.info);
  const primary = frame.styles.style(frame.theme.primary);
  const width = Math.max(1, rect.columns - 2);
  const visible = Math.min(rect.rows, matches.length);
  const selected = Math.max(0, Math.min(selectedIndex, matches.length - 1));
  let start = 0;
  if (selected >= visible) {
    start = selected - visible + 1;
  }

  for (let i = 0; i < visible; i++) {
    const cmd = matches[start + i];
    if (!cmd) continue;
    const y = rect.y + i;
    const active = start + i === selected;
    const marker = active ? "› " : "  ";
    const hint = cmd.argHint ? ` ${cmd.argHint}` : "";
    const src = cmd.source === "agent" ? " · agent" : "";
    const label = `${marker}/${cmd.name}${hint}`;
    const desc = `  ${cmd.description}${src}`;
    text(
      frame,
      rect.x + 1,
      y,
      truncate(label, Math.min(28, width)),
      active ? primary : accent,
    );
    if (width > 30) {
      text(
        frame,
        rect.x + 1 + Math.min(28, width),
        y,
        truncate(desc, Math.max(1, width - 28)),
        muted,
      );
    }
  }
}

export function handleSlashPaletteKey(
  key: Key,
  matchCount: number,
  selectedIndex: number,
  handlers: {
    onMove: (nextIndex: number) => void;
    onCompleteIntoDraft: () => void;
    onRunSelected: () => void;
    onCancel: () => void;
  },
): boolean {
  if (matchCount <= 0) return false;
  if (matchesShortcut(key, "escape")) {
    handlers.onCancel();
    return true;
  }
  if (matchesShortcut(key, "tab")) {
    handlers.onCompleteIntoDraft();
    return true;
  }
  if (matchesShortcut(key, "enter")) {
    handlers.onRunSelected();
    return true;
  }
  if (matchesShortcut(key, "up") || matchesShortcut(key, "ctrl+p")) {
    handlers.onMove(Math.max(0, selectedIndex - 1));
    return true;
  }
  if (matchesShortcut(key, "down") || matchesShortcut(key, "ctrl+n")) {
    handlers.onMove(Math.min(matchCount - 1, selectedIndex + 1));
    return true;
  }
  return false;
}

export function completeSlashDraft(
  draft: string,
  cmd: SlashCommandDef,
): string {
  const needsArgs = Boolean(cmd.argHint);
  return needsArgs ? `/${cmd.name} ` : `/${cmd.name}`;
}
