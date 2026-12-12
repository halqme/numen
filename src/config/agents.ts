import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { loadSettings } from "./settings.ts";

export interface AgentPreset {
  name: string;
  aliases: string[];
  description: string;
  /** Preferred native/local binary if present on PATH. */
  localBinary?: { command: string; args: string[] };
  /** Fallback command (e.g., npx adapter) when localBinary is not found. */
  command: string;
  args: string[];
}

export interface ResolvedAgent {
  displayName: string;
  command: string;
  args: string[];
  source: "preset" | "config" | "raw";
  installed: boolean;
}

export const BUILTIN_PRESETS: readonly AgentPreset[] = [
  {
    name: "claude",
    aliases: ["claude-code"],
    description: "Claude Code via @agentclientprotocol/claude-agent-acp",
    localBinary: { command: "claude-agent-acp", args: [] },
    command: "npx",
    args: [
      "-y",
      "--package=@agentclientprotocol/claude-agent-acp",
      "--",
      "claude-agent-acp",
    ],
  },
  {
    name: "codex",
    aliases: [],
    description: "OpenAI Codex via @agentclientprotocol/codex-acp",
    localBinary: { command: "codex-acp", args: [] },
    command: "npx",
    args: ["-y", "--package=@agentclientprotocol/codex-acp", "--", "codex-acp"],
  },
  {
    name: "agy",
    aliases: ["antigravity"],
    description: "Antigravity CLI (native ACP stdio server)",
    command: "agy",
    args: ["acp"],
  },
  {
    name: "grok",
    aliases: ["grok-build"],
    description: "Grok Build CLI (native ACP stdio server)",
    command: "grok",
    args: ["agent", "stdio"],
  },
  {
    name: "amp",
    aliases: [],
    description: "Amp via acp-amp bridge",
    localBinary: { command: "acp-amp", args: ["run"] },
    command: "npx",
    args: ["-y", "@superagenticai/acp-amp", "run"],
  },
  {
    name: "opencode",
    aliases: [],
    description: "OpenCode CLI (native ACP stdio server)",
    command: "opencode",
    args: ["acp"],
  },
  {
    name: "gemini",
    aliases: ["gemini-cli"],
    description: "Gemini CLI (ACP mode)",
    command: "gemini",
    args: ["--experimental-acp"],
  },
];

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findOnPath(binary: string): string | null {
  if (!binary) {
    return null;
  }
  if (binary.includes("/") || binary.includes("\\")) {
    return isExecutable(binary) ? binary : null;
  }
  const pathEnv = process.env["PATH"] ?? "";
  const dirs = pathEnv.split(delimiter);
  for (const dir of dirs) {
    if (!dir) continue;
    const candidate = join(dir, binary);
    if (isExecutable(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function configFilePath(): string {
  const xdg = process.env["XDG_CONFIG_HOME"];
  const base = xdg && xdg.length > 0 ? xdg : join(homedir(), ".config");
  return join(base, "numen", "config.json");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readCustomAgentsFromConfigFile(): Map<string, string[]> {
  const result = new Map<string, string[]>();
  const path = configFilePath();
  if (!existsSync(path)) {
    return result;
  }
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!isRecord(raw)) {
      return result;
    }
    const agents = raw["agents"];
    if (!isRecord(agents)) {
      return result;
    }
    for (const key of Object.keys(agents)) {
      const val = agents[key];
      if (Array.isArray(val) && val.length > 0) {
        const parts: string[] = [];
        let allStrings = true;
        for (const item of val) {
          if (typeof item === "string") {
            parts.push(item);
          } else {
            allStrings = false;
            break;
          }
        }
        if (allStrings && parts.length > 0) {
          result.set(key, parts);
        }
      }
    }
  } catch {
    return result;
  }
  return result;
}

export function loadCustomAgents(): Map<string, string[]> {
  const fromSettings = new Map<string, string[]>();
  const settings = loadSettings();
  if (settings.agents) {
    for (const [key, parts] of Object.entries(settings.agents)) {
      if (parts.length > 0) {
        fromSettings.set(key, parts);
      }
    }
  }
  if (fromSettings.size > 0) {
    return fromSettings;
  }
  return readCustomAgentsFromConfigFile();
}

function resolvePreset(
  preset: AgentPreset,
  extraArgs: string[],
): ResolvedAgent {
  if (preset.localBinary && findOnPath(preset.localBinary.command)) {
    return {
      displayName: preset.name,
      command: preset.localBinary.command,
      args: [...preset.localBinary.args, ...extraArgs],
      source: "preset",
      installed: true,
    };
  }
  return {
    displayName: preset.name,
    command: preset.command,
    args: [...preset.args, ...extraArgs],
    source: "preset",
    installed: findOnPath(preset.command) !== null,
  };
}

export function resolveNamedAgent(
  name: string,
  extraArgs: string[],
): ResolvedAgent | null {
  const normalized = name.toLowerCase();
  const custom = loadCustomAgents();
  const customCmd = custom.get(name) ?? custom.get(normalized);
  if (customCmd && customCmd.length > 0) {
    const command = customCmd[0] ?? "";
    return {
      displayName: name,
      command,
      args: [...customCmd.slice(1), ...extraArgs],
      source: "config",
      installed: findOnPath(command) !== null,
    };
  }

  for (const preset of BUILTIN_PRESETS) {
    if (preset.name === normalized || preset.aliases.includes(normalized)) {
      return resolvePreset(preset, extraArgs);
    }
  }
  return null;
}

export function listAvailableAgents(): Array<{
  name: string;
  aliases: string[];
  commandLine: string;
  installed: boolean;
  source: "preset" | "config";
  description: string;
}> {
  const custom = loadCustomAgents();
  const seen = new Set<string>();
  const entries: Array<{
    name: string;
    aliases: string[];
    commandLine: string;
    installed: boolean;
    source: "preset" | "config";
    description: string;
  }> = [];

  for (const preset of BUILTIN_PRESETS) {
    seen.add(preset.name);
    const override = custom.get(preset.name);
    if (override && override.length > 0) {
      const cmd = override[0] ?? "";
      entries.push({
        name: preset.name,
        aliases: preset.aliases,
        commandLine: override.join(" "),
        installed: findOnPath(cmd) !== null,
        source: "config",
        description: `${preset.description} (overridden in config)`,
      });
    } else {
      const resolved = resolvePreset(preset, []);
      entries.push({
        name: preset.name,
        aliases: preset.aliases,
        commandLine: [resolved.command, ...resolved.args].join(" "),
        installed: resolved.installed,
        source: "preset",
        description: preset.description,
      });
    }
  }

  for (const [name, cmd] of custom.entries()) {
    if (seen.has(name)) continue;
    const bin = cmd[0] ?? "";
    entries.push({
      name,
      aliases: [],
      commandLine: cmd.join(" "),
      installed: findOnPath(bin) !== null,
      source: "config",
      description: "Custom agent from config.json",
    });
  }

  return entries;
}
