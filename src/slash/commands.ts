import {
  BUILTIN_PRESETS,
  listAvailableAgents,
  resolveNamedAgent,
} from "../config/agents.ts";
import {
  discoverAgentsMd,
  discoverPlugins,
  discoverSkills,
  formatContextReport,
  readSkillBody,
} from "../config/context.ts";
import {
  loadSettings,
  resolveDefaultAgent,
  saveSettings,
  settingsSummary,
} from "../config/settings.ts";
import type { ParsedConfigOption } from "../acp/types.ts";
import type { AppStore } from "../state/store.ts";
import { rankSlashMatches, STRONG_SLASH_MATCH_MAX } from "./match.ts";

export type SlashSource = "local" | "agent";

export interface SlashCommandDef {
  name: string;
  aliases?: string[];
  description: string;
  category: string;
  source: SlashSource;
  /** Hint shown after the command name in the palette. */
  argHint?: string;
}

export interface SlashContext {
  store: AppStore;
  cwd: string;
  currentProvider: string;
  setConfigOption: (configId: string, value: string | boolean) => Promise<void>;
  switchProvider: (name: string) => Promise<void>;
  authenticate: (methodId?: string) => Promise<void>;
  quit: () => void;
  /** When a local command wants the text forwarded as a normal agent prompt. */
  forwardPrompt: (text: string) => void;
}

export type SlashResult =
  { kind: "handled" } | { kind: "forward"; text: string } | { kind: "quit" };

const LOCAL_COMMANDS = [
  {
    name: "help",
    aliases: ["?"],
    description: "Show slash commands",
    category: "session",
    source: "local",
  },
  {
    name: "clear",
    aliases: ["new"],
    description: "Clear the local transcript",
    category: "session",
    source: "local",
  },
  {
    name: "status",
    description: "Show session, model, and provider status",
    category: "session",
    source: "local",
  },
  {
    name: "quit",
    aliases: ["exit", "q"],
    description: "Exit numen",
    category: "session",
    source: "local",
  },
  {
    name: "provider",
    aliases: ["agent"],
    description: "Switch ACP provider/agent (saved as default)",
    category: "runtime",
    source: "local",
    argHint: "[name]",
  },
  {
    name: "model",
    description: "Choose model via ACP session config",
    category: "runtime",
    source: "local",
    argHint: "[id-or-query]",
  },
  {
    name: "effort",
    aliases: ["think", "reasoning"],
    description: "Choose reasoning / thought level",
    category: "runtime",
    source: "local",
    argHint: "[level]",
  },
  {
    name: "settings",
    description: "Show or update numen settings",
    category: "runtime",
    source: "local",
    argHint: "[key] [value]",
  },
  {
    name: "login",
    aliases: ["auth"],
    description: "Retry authentication with the agent",
    category: "runtime",
    source: "local",
    argHint: "[method-id]",
  },
  {
    name: "diagnostics",
    aliases: ["diag"],
    description: "Show recent agent stderr / connection diagnostics",
    category: "inspect",
    source: "local",
  },
  {
    name: "skills",
    description: "Browse local Agent Skills (Fx-compatible paths)",
    category: "context",
    source: "local",
    argHint: "[list|show|use] [name]",
  },
  {
    name: "plugins",
    description: "List discovered agent plugins",
    category: "context",
    source: "local",
  },
  {
    name: "agents",
    aliases: ["agentsmd"],
    description: "Show AGENTS.md discovery for this workspace",
    category: "context",
    source: "local",
  },
  {
    name: "context",
    description: "Summary of AGENTS.md, skills, and plugins",
    category: "context",
    source: "local",
  },
  {
    name: "commands",
    description: "List agent-advertised slash commands",
    category: "inspect",
    source: "local",
  },
] as const satisfies readonly SlashCommandDef[];

type LocalCommandName = (typeof LOCAL_COMMANDS)[number]["name"];

export function localSlashCommands(): SlashCommandDef[] {
  return LOCAL_COMMANDS.map((cmd) => ({ ...cmd }));
}

export function allSlashCommands(store: AppStore): SlashCommandDef[] {
  const cmds = localSlashCommands();
  const seen = new Set(cmds.flatMap((c) => [c.name, ...(c.aliases ?? [])]));
  for (const agentCmd of store.state.availableCommands) {
    if (seen.has(agentCmd.name)) continue;
    cmds.push({
      name: agentCmd.name,
      description: agentCmd.description,
      category: "agent",
      source: "agent",
      argHint: agentCmd.inputHint,
    });
  }
  return cmds;
}

function slashPaletteQuery(draft: string): string | null {
  if (!draft.startsWith("/")) return null;
  const body = draft.slice(1);
  if (/\s/.test(body)) return null;
  return body;
}

export function filterSlashCommands(
  store: AppStore,
  draft: string,
): SlashCommandDef[] {
  const query = slashPaletteQuery(draft);
  if (query === null) return [];
  const ranked = rankSlashMatches(
    allSlashCommands(store),
    query,
    (c) => c.name,
    (c) => `${c.description} ${(c.aliases ?? []).join(" ")}`,
  );
  return ranked.map((r) => r.item);
}

function findLocalCommandByNameOrAlias(
  head: string,
): (typeof LOCAL_COMMANDS)[number] | undefined {
  return LOCAL_COMMANDS.find(
    (c) =>
      c.name === head ||
      ("aliases" in c &&
        c.aliases?.some((a) => a.toLowerCase() === head) === true),
  );
}

function resolveFuzzyLocalCommand(
  head: string,
): (typeof LOCAL_COMMANDS)[number] | undefined {
  const fuzzy = rankSlashMatches(
    LOCAL_COMMANDS,
    head,
    (c) => c.name,
    (c) => ("aliases" in c ? (c.aliases ?? []).join(" ") : ""),
  );
  const top = fuzzy[0];
  if (!top) return undefined;
  if (fuzzy.length === 1 || top.score <= STRONG_SLASH_MATCH_MAX) {
    return top.item;
  }
  return undefined;
}

function findConfigOption(
  options: ParsedConfigOption[],
  category: string,
): ParsedConfigOption | undefined {
  return (
    options.find((o) => o.category === category) ??
    options.find((o) => o.id === category || o.name.toLowerCase() === category)
  );
}

function formatConfigOption(opt: ParsedConfigOption): string[] {
  const lines = [
    `${opt.name} (${opt.id})${opt.category ? ` [${opt.category}]` : ""}`,
  ];
  if (opt.description) lines.push(`  ${opt.description}`);
  lines.push(`  current: ${String(opt.currentValue)}`);
  if (opt.type === "select") {
    for (const choice of opt.options) {
      const mark = choice.value === opt.currentValue ? "*" : " ";
      const desc = choice.description ? ` — ${choice.description}` : "";
      lines.push(`  ${mark} ${choice.value}  ${choice.name}${desc}`);
    }
  }
  return lines;
}

async function setSelectByQuery(
  ctx: SlashContext,
  opt: ParsedConfigOption,
  query: string,
): Promise<boolean> {
  if (opt.type !== "select") {
    ctx.store.pushNotice(`${opt.name} is not a select option`, "error");
    return false;
  }
  const ranked = rankSlashMatches(
    opt.options,
    query,
    (o) => o.name,
    (o) => `${o.value} ${o.description ?? ""}`,
  );
  const exact = opt.options.find(
    (o) =>
      o.value.toLowerCase() === query.toLowerCase() ||
      o.name.toLowerCase() === query.toLowerCase(),
  );
  const pick = exact ?? ranked[0]?.item;
  if (!pick) {
    ctx.store.pushNotice(`No match for '${query}' in ${opt.name}`, "error");
    return false;
  }
  await ctx.setConfigOption(opt.id, pick.value);
  ctx.store.pushNotice(`${opt.name} → ${pick.name} (${pick.value})`, "success");
  return true;
}

export async function dispatchSlash(
  raw: string,
  ctx: SlashContext,
): Promise<SlashResult> {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) {
    return { kind: "forward", text: trimmed };
  }

  const without = trimmed.slice(1).trim();
  if (without.length === 0) {
    ctx.store.pushNotice("Type a command after /. Try /help", "info");
    return { kind: "handled" };
  }

  const parts = without.split(/\s+/);
  const head = (parts[0] ?? "").toLowerCase();
  const args = parts.slice(1);
  const argText = without.slice(head.length).trim();

  const local = findLocalCommandByNameOrAlias(head);
  if (local) {
    return await runLocalCommand(local.name, args, argText, ctx);
  }

  const agentCmd = ctx.store.state.availableCommands.find(
    (c) => c.name.toLowerCase() === head,
  );
  if (agentCmd) {
    return { kind: "forward", text: trimmed };
  }

  const fuzzyLocal = resolveFuzzyLocalCommand(head);
  if (fuzzyLocal) {
    return await runLocalCommand(fuzzyLocal.name, args, argText, ctx);
  }

  ctx.store.pushNotice(
    `Unknown command /${head}. Try /help or /commands.`,
    "error",
  );
  return { kind: "handled" };
}

async function runLocalCommand(
  name: LocalCommandName,
  args: string[],
  argText: string,
  ctx: SlashContext,
): Promise<SlashResult> {
  switch (name) {
    case "help": {
      const lines = ["Slash commands (Fx-inspired):", ""];
      const cmds = allSlashCommands(ctx.store);
      let category = "";
      for (const cmd of cmds) {
        if (cmd.category !== category) {
          category = cmd.category;
          lines.push(`${category}:`);
        }
        const alias =
          cmd.aliases && cmd.aliases.length > 0
            ? ` (${cmd.aliases.map((a) => `/${a}`).join(", ")})`
            : "";
        const hint = cmd.argHint ? ` ${cmd.argHint}` : "";
        const src = cmd.source === "agent" ? " [agent]" : "";
        lines.push(`  /${cmd.name}${hint}${alias}${src}`);
        lines.push(`    ${cmd.description}`);
      }
      ctx.store.pushNotice(lines.join("\n"), "info");
      return { kind: "handled" };
    }
    case "clear": {
      ctx.store.clearTranscript();
      ctx.store.pushNotice("Transcript cleared", "success");
      return { kind: "handled" };
    }
    case "quit":
      return { kind: "quit" };
    case "status": {
      const s = ctx.store.state;
      const model = findConfigOption(s.configOptions, "model");
      const effort = findConfigOption(s.configOptions, "thought_level");
      const lines = [
        `provider: ${ctx.currentProvider} (${s.agentName})`,
        `session: ${s.sessionId || "(none)"}`,
        `status: ${s.status}${s.statusMessage ? ` — ${s.statusMessage}` : ""}`,
        `model: ${
          model
            ? `${String(model.currentValue)} (${model.name})`
            : "(agent did not advertise configOptions.model)"
        }`,
        `effort: ${
          effort
            ? `${String(effort.currentValue)} (${effort.name})`
            : "(not advertised)"
        }`,
        `agent commands: ${s.availableCommands.length}`,
        `showThoughts: ${s.showThoughts}`,
      ];
      ctx.store.pushNotice(lines.join("\n"), "info");
      return { kind: "handled" };
    }
    case "diagnostics": {
      const diags = ctx.store.state.diagnostics;
      if (diags.length === 0) {
        ctx.store.pushNotice("No diagnostics yet", "info");
      } else {
        ctx.store.pushNotice(
          [
            "Recent diagnostics:",
            ...diags.slice(-20).map((d) => `  ${d}`),
          ].join("\n"),
          "info",
        );
      }
      return { kind: "handled" };
    }
    case "commands": {
      const cmds = ctx.store.state.availableCommands;
      if (cmds.length === 0) {
        ctx.store.pushNotice(
          "Agent has not advertised availableCommands yet",
          "info",
        );
      } else {
        const lines = ["Agent commands:", ""];
        for (const cmd of cmds) {
          const hint = cmd.inputHint ? ` <${cmd.inputHint}>` : "";
          lines.push(`  /${cmd.name}${hint}`);
          lines.push(`    ${cmd.description}`);
        }
        ctx.store.pushNotice(lines.join("\n"), "info");
      }
      return { kind: "handled" };
    }
    case "provider": {
      if (args.length === 0) {
        const entries = listAvailableAgents();
        const lines = [
          `current: ${ctx.currentProvider}`,
          `default: ${resolveDefaultAgent(loadSettings()) ?? "(none)"}`,
          "",
          "providers:",
        ];
        for (const entry of entries) {
          const mark = entry.name === ctx.currentProvider ? "*" : " ";
          lines.push(
            `  ${mark} ${entry.name.padEnd(10)} [${entry.installed ? "ready" : "missing"}]  ${entry.description}`,
          );
        }
        lines.push("", "Usage: /provider <name>");
        ctx.store.pushNotice(lines.join("\n"), "info");
        return { kind: "handled" };
      }
      const name = args[0] ?? "";
      const resolved = resolveNamedAgent(name, []);
      if (!resolved) {
        ctx.store.pushNotice(
          `Unknown provider '${name}'. Try /provider`,
          "error",
        );
        return { kind: "handled" };
      }
      saveSettings({ defaultAgent: resolved.displayName });
      ctx.store.pushNotice(
        `Switching provider → ${resolved.displayName} (saved as default)`,
        "info",
      );
      await ctx.switchProvider(resolved.displayName);
      return { kind: "handled" };
    }
    case "model": {
      const opt = findConfigOption(ctx.store.state.configOptions, "model");
      if (!opt) {
        ctx.store.pushNotice(
          "This agent did not advertise a model config option. Use an agent slash command if available (/commands).",
          "error",
        );
        return { kind: "handled" };
      }
      if (!argText) {
        ctx.store.pushNotice(formatConfigOption(opt).join("\n"), "info");
        return { kind: "handled" };
      }
      await setSelectByQuery(ctx, opt, argText);
      return { kind: "handled" };
    }
    case "effort": {
      const opt =
        findConfigOption(ctx.store.state.configOptions, "thought_level") ??
        findConfigOption(ctx.store.state.configOptions, "reasoning") ??
        ctx.store.state.configOptions.find((o) =>
          /thought|reason|effort/i.test(
            `${o.id} ${o.name} ${o.category ?? ""}`,
          ),
        );
      if (!opt) {
        ctx.store.pushNotice(
          "This agent did not advertise a thought/reasoning config option.",
          "error",
        );
        return { kind: "handled" };
      }
      if (!argText) {
        ctx.store.pushNotice(formatConfigOption(opt).join("\n"), "info");
        return { kind: "handled" };
      }
      await setSelectByQuery(ctx, opt, argText);
      return { kind: "handled" };
    }
    case "settings": {
      if (args.length === 0) {
        ctx.store.pushNotice(
          settingsSummary(loadSettings()).join("\n"),
          "info",
        );
        return { kind: "handled" };
      }
      const key = (args[0] ?? "").toLowerCase();
      const value = args.slice(1).join(" ");
      if (key === "showthoughts" || key === "show-thoughts") {
        const on =
          value === ""
            ? !ctx.store.state.showThoughts
            : !/^(0|false|off|no)$/i.test(value);
        saveSettings({ showThoughts: on });
        ctx.store.setShowThoughts(on);
        ctx.store.pushNotice(`showThoughts → ${on}`, "success");
        return { kind: "handled" };
      }
      if (key === "autoapprove" || key === "auto-approve") {
        const on = !/^(0|false|off|no)$/i.test(value || "true");
        saveSettings({ autoApprove: on });
        ctx.store.pushNotice(
          `autoApprove → ${on} (applies on next launch)`,
          "success",
        );
        return { kind: "handled" };
      }
      if (key === "default" || key === "defaultagent" || key === "provider") {
        if (!value) {
          ctx.store.pushNotice("Usage: /settings default <agent>", "error");
          return { kind: "handled" };
        }
        if (
          !resolveNamedAgent(value, []) &&
          !BUILTIN_PRESETS.some((p) => p.name === value)
        ) {
          ctx.store.pushNotice(`Unknown agent '${value}'`, "error");
          return { kind: "handled" };
        }
        saveSettings({ defaultAgent: value });
        ctx.store.pushNotice(`defaultAgent → ${value}`, "success");
        return { kind: "handled" };
      }
      ctx.store.pushNotice(
        "Usage: /settings [showThoughts|autoApprove|default] [value]",
        "error",
      );
      return { kind: "handled" };
    }
    case "login": {
      await ctx.authenticate(args[0]);
      return { kind: "handled" };
    }
    case "skills": {
      const sub = (args[0] ?? "list").toLowerCase();
      const skills = discoverSkills(ctx.cwd);
      if (sub === "list" || sub === "ls") {
        if (skills.length === 0) {
          ctx.store.pushNotice(
            "No skills found. Create ~/.fx/skills/<name>/SKILL.md or .agents/skills/…",
            "info",
          );
        } else {
          const lines = [`Skills (${skills.length}):`, ""];
          for (const skill of skills) {
            lines.push(`  ${skill.name}  ← ${skill.source}`);
            lines.push(`    ${skill.description}`);
          }
          lines.push(
            "",
            "Use: /skills show <name> · /skills use <name> [prompt]",
          );
          ctx.store.pushNotice(lines.join("\n"), "info");
        }
        return { kind: "handled" };
      }
      if (sub === "show" || sub === "use") {
        const skillName = args[1];
        if (!skillName) {
          ctx.store.pushNotice(`Usage: /skills ${sub} <name>`, "error");
          return { kind: "handled" };
        }
        const ranked = rankSlashMatches(
          skills,
          skillName,
          (s) => s.name,
          (s) => s.description,
        );
        const skill = ranked[0]?.item;
        if (!skill) {
          ctx.store.pushNotice(`Skill not found: ${skillName}`, "error");
          return { kind: "handled" };
        }
        const body = readSkillBody(skill);
        if (!body) {
          ctx.store.pushNotice(`Could not read ${skill.path}`, "error");
          return { kind: "handled" };
        }
        if (sub === "show") {
          const preview =
            body.length > 2500 ? `${body.slice(0, 2500)}\n…` : body;
          ctx.store.pushNotice(
            [`# ${skill.name}`, skill.path, "", preview].join("\n"),
            "info",
          );
          return { kind: "handled" };
        }
        const rest = args.slice(2).join(" ").trim();
        const prompt = [
          `Use the skill "${skill.name}" for this request.`,
          "",
          "<skill>",
          body.trim(),
          "</skill>",
          "",
          rest || "Follow the skill instructions.",
        ].join("\n");
        ctx.store.pushNotice(
          `Injecting skill ${skill.name} into prompt`,
          "info",
        );
        return { kind: "forward", text: prompt };
      }
      ctx.store.pushNotice("Usage: /skills [list|show|use] [name]", "error");
      return { kind: "handled" };
    }
    case "plugins": {
      const plugins = discoverPlugins(ctx.cwd);
      if (plugins.length === 0) {
        ctx.store.pushNotice(
          "No plugins found in known plugin directories",
          "info",
        );
      } else {
        const lines = [`Plugins (${plugins.length}):`, ""];
        for (const plugin of plugins) {
          lines.push(`  ${plugin.name}  ← ${plugin.source}`);
          lines.push(`    ${plugin.path}`);
        }
        ctx.store.pushNotice(lines.join("\n"), "info");
      }
      return { kind: "handled" };
    }
    case "agents": {
      const files = discoverAgentsMd(ctx.cwd);
      if (files.length === 0) {
        ctx.store.pushNotice(
          "No AGENTS.md found. Add one at the project root (Fx-compatible).",
          "info",
        );
      } else {
        const lines = ["AGENTS.md:", ""];
        for (const file of files) {
          lines.push(`  [${file.scope}] ${file.path} (${file.bytes}B)`);
          lines.push(`    ${file.preview}`);
        }
        lines.push(
          "",
          "Note: most ACP agents load AGENTS.md themselves; numen surfaces discovery for /context.",
        );
        ctx.store.pushNotice(lines.join("\n"), "info");
      }
      return { kind: "handled" };
    }
    case "context": {
      ctx.store.pushNotice(formatContextReport(ctx.cwd).join("\n"), "info");
      return { kind: "handled" };
    }
    default: {
      const _exhaustive: never = name;
      return _exhaustive;
    }
  }
}
