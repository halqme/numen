import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { configFilePath } from "./agents.ts";

export interface NumenSettings {
  /** Default agent preset when `numen` is run with no args. */
  defaultAgent?: string;
  /** Alias for defaultAgent (Fx-style wording). */
  defaultProvider?: string;
  autoApprove?: boolean;
  /** Show agent thought/reasoning chunks in the transcript. */
  showThoughts?: boolean;
  /** How many diagnostic lines to keep. */
  diagnosticsLimit?: number;
  /** Extra agent argv overrides keyed by name. */
  agents?: Record<string, string[]>;
}

const DEFAULTS: Required<
  Pick<NumenSettings, "showThoughts" | "diagnosticsLimit" | "autoApprove">
> = {
  showThoughts: true,
  diagnosticsLimit: 40,
  autoApprove: false,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function loadSettings(): NumenSettings {
  const path = configFilePath();
  if (!existsSync(path)) {
    return { ...DEFAULTS };
  }
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!isRecord(raw)) {
      return { ...DEFAULTS };
    }
    const settings: NumenSettings = { ...DEFAULTS };

    if (typeof raw["defaultAgent"] === "string") {
      settings.defaultAgent = raw["defaultAgent"];
    }
    if (typeof raw["defaultProvider"] === "string") {
      settings.defaultProvider = raw["defaultProvider"];
    }
    if (typeof raw["autoApprove"] === "boolean") {
      settings.autoApprove = raw["autoApprove"];
    }
    if (typeof raw["showThoughts"] === "boolean") {
      settings.showThoughts = raw["showThoughts"];
    }
    if (typeof raw["diagnosticsLimit"] === "number") {
      settings.diagnosticsLimit = Math.max(
        5,
        Math.min(200, Math.floor(raw["diagnosticsLimit"])),
      );
    }

    const agents = raw["agents"];
    if (isRecord(agents)) {
      const map: Record<string, string[]> = {};
      for (const key of Object.keys(agents)) {
        const val = agents[key];
        if (!Array.isArray(val) || val.length === 0) continue;
        const parts: string[] = [];
        let allStrings = true;
        for (const item of val) {
          if (typeof item !== "string") {
            allStrings = false;
            break;
          }
          parts.push(item);
        }
        if (allStrings) {
          map[key] = parts;
        }
      }
      if (Object.keys(map).length > 0) {
        settings.agents = map;
      }
    }

    return settings;
  } catch {
    return { ...DEFAULTS };
  }
}

export function resolveDefaultAgent(
  settings: NumenSettings,
): string | undefined {
  const name = settings.defaultAgent ?? settings.defaultProvider;
  if (!name || name.trim().length === 0) {
    return undefined;
  }
  return name.trim();
}

export function saveSettings(patch: Partial<NumenSettings>): NumenSettings {
  const current = loadSettings();
  const next: NumenSettings = {
    ...current,
    ...patch,
  };
  if (patch.agents) {
    next.agents = { ...(current.agents ?? {}), ...patch.agents };
  }

  const path = configFilePath();
  mkdirSync(dirname(path), { recursive: true });

  const out: Record<string, unknown> = {};
  if (next.defaultAgent) out["defaultAgent"] = next.defaultAgent;
  if (next.defaultProvider) out["defaultProvider"] = next.defaultProvider;
  if (next.autoApprove !== undefined) out["autoApprove"] = next.autoApprove;
  if (next.showThoughts !== undefined) out["showThoughts"] = next.showThoughts;
  if (next.diagnosticsLimit !== undefined) {
    out["diagnosticsLimit"] = next.diagnosticsLimit;
  }
  if (next.agents && Object.keys(next.agents).length > 0) {
    out["agents"] = next.agents;
  }

  writeFileSync(path, `${JSON.stringify(out, null, 2)}\n`, "utf8");
  return next;
}

export function settingsSummary(settings: NumenSettings): string[] {
  const defaultAgent = resolveDefaultAgent(settings) ?? "(none)";
  return [
    `config: ${configFilePath()}`,
    `defaultAgent: ${defaultAgent}`,
    `autoApprove: ${settings.autoApprove === true}`,
    `showThoughts: ${settings.showThoughts !== false}`,
    `diagnosticsLimit: ${settings.diagnosticsLimit ?? DEFAULTS.diagnosticsLimit}`,
  ];
}
