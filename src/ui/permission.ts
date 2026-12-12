import {
  type Frame,
  type Key,
  Listbox,
  type ListboxItem,
  matchesShortcut,
  type Rect,
  text,
  truncate,
} from "tui";
import type { ParsedPermissionRequest } from "../acp/types.ts";

export function permissionDetailLine(
  request: ParsedPermissionRequest,
): string | null {
  if (request.locations.length > 0) {
    const first = request.locations[0] ?? "";
    const more =
      request.locations.length > 1
        ? ` (+${request.locations.length - 1} more)`
        : "";
    return `path: ${first}${more}`;
  }
  if (request.rawInputSummary) {
    return request.rawInputSummary.replace(/\s+/g, " ").trim();
  }
  return null;
}

export function permissionBarRows(request: ParsedPermissionRequest): number {
  const detailRows = permissionDetailLine(request) ? 1 : 0;
  const optionRows = Math.min(4, Math.max(1, request.options.length));
  return 1 + detailRows + optionRows;
}

export function drawPermissionBar(
  frame: Frame,
  rect: Rect,
  request: ParsedPermissionRequest,
  onSelectOption: (optionId: string) => void,
): void {
  const warn = frame.styles.style(frame.theme.warning);
  const muted = frame.styles.style(frame.theme.muted);
  const width = Math.max(1, rect.columns - 2);

  let y = rect.y;
  const kindTag = request.toolKind ? `[${request.toolKind}] ` : "";
  text(
    frame,
    rect.x + 1,
    y,
    truncate(`! ${kindTag}${request.title}`, width),
    warn,
  );
  y += 1;

  const detail = permissionDetailLine(request);
  if (detail && y < rect.y + rect.rows) {
    text(frame, rect.x + 3, y, truncate(detail, Math.max(1, width - 2)), muted);
    y += 1;
  }

  const listRows = Math.max(1, rect.y + rect.rows - y);
  const items: ListboxItem[] = request.options.map((opt, idx) => ({
    value: opt.optionId,
    label: `${idx + 1}. ${opt.name}`,
  }));

  Listbox.Root(
    frame,
    {
      id: "permission",
      label: "Permission options",
      items,
      typeahead: false,
      onValueChange: (optionId) => {
        onSelectOption(optionId);
      },
    },
    (root) =>
      Listbox.Content(root, {
        x: rect.x + 1,
        y,
        columns: width,
        rows: listRows,
      }),
  );
}

export function handlePermissionKey(
  key: Key,
  request: ParsedPermissionRequest,
  onSelectOption: (optionId: string) => void,
  onCancel: () => void,
): boolean {
  if (matchesShortcut(key, "escape")) {
    onCancel();
    return true;
  }

  if (key.name === "char" && key.text.length === 1) {
    const ch = key.text;
    if (ch >= "1" && ch <= "9") {
      const idx = ch.charCodeAt(0) - "1".charCodeAt(0);
      const opt = request.options[idx];
      if (opt) {
        onSelectOption(opt.optionId);
        return true;
      }
    }
    if (ch === "y" || ch === "Y") {
      const allow =
        request.options.find((o) => o.kind === "allow_once") ??
        request.options.find((o) => o.kind === "allow_always");
      if (allow) {
        onSelectOption(allow.optionId);
        return true;
      }
    }
    if (ch === "n" || ch === "N") {
      const reject =
        request.options.find((o) => o.kind === "reject_once") ??
        request.options.find((o) => o.kind === "reject_always");
      if (reject) {
        onSelectOption(reject.optionId);
        return true;
      }
    }
  }

  return false;
}
