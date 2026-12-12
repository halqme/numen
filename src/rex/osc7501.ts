export type Osc7501State =
  "idle" | "working" | "done" | "blocked" | "error" | "clear";
export type Osc7501BlockedKind = "permission" | "question" | "auth";

export interface Osc7501Report {
  state: Osc7501State;
  kind?: Osc7501BlockedKind;
  app?: string;
  msg?: string;
  progress?: number;
}

const DEFAULT_APP = "numen";
const MAX_MSG_UTF8_BYTES = 1024;

/**
 * Strips control characters forbidden by OSC 7501 (U+0000-U+001F, U+007F, U+0080-U+009F)
 * and trims the result to a single line within byte limits.
 */
export function sanitizeOsc7501Text(
  input: string,
  maxBytes = MAX_MSG_UTF8_BYTES,
): string {
  let cleaned = "";
  let lastWasSpace = false;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d || code === 0x20) {
      if (!lastWasSpace && cleaned.length > 0) {
        cleaned += " ";
        lastWasSpace = true;
      }
      continue;
    }
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      continue;
    }
    cleaned += input[i];
    lastWasSpace = false;
  }
  const trimmed = cleaned.trim();
  const buf = Buffer.from(trimmed, "utf8");
  if (buf.length <= maxBytes) {
    return trimmed;
  }
  // Truncate conservatively by code units so we never cut mid UTF-8 sequence
  let out = trimmed;
  while (Buffer.byteLength(out, "utf8") > maxBytes - 3 && out.length > 0) {
    out = out.slice(0, Math.max(0, out.length - 8));
  }
  return out + "...";
}

export function formatOsc7501(report: Osc7501Report): string {
  const parts: string[] = [`state=${report.state}`];
  if (report.state !== "clear") {
    const app = report.app ?? DEFAULT_APP;
    parts.push(`app=${app}`);
  }
  if (report.state === "blocked" && report.kind) {
    parts.push(`kind=${report.kind}`);
  }
  if (
    (report.state === "working" || report.state === "blocked") &&
    report.progress !== undefined
  ) {
    const pct = Math.max(0, Math.min(100, Math.round(report.progress)));
    parts.push(`progress=${pct}`);
  }
  if (report.state !== "clear" && report.msg) {
    const sanitized = sanitizeOsc7501Text(report.msg);
    if (sanitized.length > 0) {
      const encoded = Buffer.from(sanitized, "utf8").toString("base64");
      parts.push(`msg=${encoded}`);
    }
  }
  return `\x1b]7501;${parts.join(":")}\x1b\\`;
}

export class Osc7501Reporter {
  private readonly writeFn: (seq: string) => void;
  private readonly app: string;
  private lastPayload = "";

  constructor(writeFn: (seq: string) => void, app = DEFAULT_APP) {
    this.writeFn = writeFn;
    this.app = app;
  }

  report(report: Osc7501Report): void {
    const payload = formatOsc7501({
      ...report,
      app: report.app ?? this.app,
    });
    if (payload === this.lastPayload) {
      return;
    }
    this.lastPayload = payload;
    this.writeFn(payload);
  }
}
