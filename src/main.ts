import { basename, resolve } from "node:path";
import {
  configFilePath,
  listAvailableAgents,
  resolveNamedAgent,
} from "./config/agents.ts";
import {
  loadSettings,
  resolveDefaultAgent,
  type NumenSettings,
} from "./config/settings.ts";
import { assertRexForMode } from "./rex/env.ts";
import { formatInstallReport, installRexHooks } from "./rex/install.ts";
import { dispatchSlash, type SlashContext } from "./slash/commands.ts";
import {
  agentSpecFromCli,
  SessionController,
} from "./state/session.ts";
import { bindOsc7501Status } from "./state/status.ts";
import { AppStore } from "./state/store.ts";
import { startChatApp } from "./ui/app.ts";

interface CliOptions {
  mode: "run" | "list" | "help" | "install";
  presetName?: string;
  presetExtraArgs: string[];
  displayName: string;
  agentCommand: string;
  agentArgs: string[];
  cwd: string;
  prompt?: string;
  resumeSessionId?: string;
  autoApprove: boolean;
  showThoughts: boolean;
  diagnosticsLimit: number;
  /** Set when running inside Rex; used for ACP startup-hook injection. */
  rexBlockId?: string;
}

function printUsage(): void {
  process.stderr.write(
    [
      "Usage:",
      "  numen [options] [<agent>] [-- <extra-args...>]",
      "  numen [options] -- <agent-cmd> [agent-args...]",
      "  numen list",
      "  numen install",
      "",
      "numen only runs inside Rex (requires REX_BLOCK), except list/help/install.",
      "With no agent name, uses defaultAgent / defaultProvider from config.",
      "Built-in agents: claude, codex, agy, grok, amp, opencode, gemini",
      `Config: ${configFilePath()}`,
      "",
      "Options:",
      "  --prompt <text>    Send a single prompt in headless mode and exit",
      "  --cwd <dir>        Working directory for the ACP session (default: cwd)",
      "  --resume <id>      Resume an existing ACP session via session/load",
      "  --auto-approve     Auto-select the first allow option on permission requests",
      "  --list             List built-in and configured ACP agents",
      "  --install          Inject numen into Rex (resume.trust, action, boot hook)",
      "  -h, --help         Show this help",
      "",
      "In the TUI, type / for slash commands (/help, /provider, /model, /skills, …).",
      "",
    ].join("\n"),
  );
}

function printAgentList(): void {
  const entries = listAvailableAgents();
  const settings = loadSettings();
  const defaultAgent = resolveDefaultAgent(settings);
  process.stdout.write("Available ACP agents:\n\n");
  for (const entry of entries) {
    const status = entry.installed ? "ready" : "missing";
    const aliasText =
      entry.aliases.length > 0 ? ` (${entry.aliases.join(", ")})` : "";
    const mark = entry.name === defaultAgent ? "*" : " ";
    process.stdout.write(
      ` ${mark}${entry.name.padEnd(10)} [${status.padEnd(7)}]  ${entry.commandLine}\n`,
    );
    process.stdout.write(`             ${entry.description}${aliasText}\n`);
  }
  process.stdout.write(
    `\nDefault: ${defaultAgent ?? "(none — set defaultAgent in config or pass an agent name)"}\n`,
  );
  process.stdout.write(`Config file: ${configFilePath()}\n`);
}

function parseCli(argv: string[], settings: NumenSettings): CliOptions {
  let cwd = process.cwd();
  let prompt: string | undefined;
  let resumeSessionId: string | undefined;
  let autoApprove = settings.autoApprove === true;
  let presetName: string | undefined;
  let separatorIndex = -1;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--") {
      separatorIndex = i;
      break;
    }
    if (arg === "-h" || arg === "--help") {
      return {
        mode: "help",
        presetExtraArgs: [],
        displayName: "",
        agentCommand: "",
        agentArgs: [],
        cwd,
        autoApprove,
        showThoughts: settings.showThoughts !== false,
        diagnosticsLimit: settings.diagnosticsLimit ?? 40,
      };
    }
    if (arg === "--list" || (arg === "list" && !presetName && i === 0)) {
      return {
        mode: "list",
        presetExtraArgs: [],
        displayName: "",
        agentCommand: "",
        agentArgs: [],
        cwd,
        autoApprove,
        showThoughts: settings.showThoughts !== false,
        diagnosticsLimit: settings.diagnosticsLimit ?? 40,
      };
    }
    if (arg === "--install" || (arg === "install" && !presetName && i === 0)) {
      return {
        mode: "install",
        presetExtraArgs: [],
        displayName: "",
        agentCommand: "",
        agentArgs: [],
        cwd,
        autoApprove,
        showThoughts: settings.showThoughts !== false,
        diagnosticsLimit: settings.diagnosticsLimit ?? 40,
      };
    }
    if (arg === "--prompt" && i + 1 < argv.length) {
      prompt = argv[++i];
      continue;
    }
    if (arg === "--cwd" && i + 1 < argv.length) {
      cwd = resolve(argv[++i] ?? cwd);
      continue;
    }
    if (arg === "--resume" && i + 1 < argv.length) {
      resumeSessionId = argv[++i];
      continue;
    }
    if (arg === "--auto-approve") {
      autoApprove = true;
      continue;
    }
    if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    }
    if (!presetName) {
      presetName = arg;
      continue;
    }
    throw new Error(
      `Unexpected argument: ${arg} (pass extra agent flags after '--')`,
    );
  }

  const afterSep = separatorIndex === -1 ? [] : argv.slice(separatorIndex + 1);
  const defaults = {
    showThoughts: settings.showThoughts !== false,
    diagnosticsLimit: settings.diagnosticsLimit ?? 40,
  };

  if (!presetName && afterSep.length === 0) {
    const fallback = resolveDefaultAgent(settings);
    if (!fallback) {
      throw new Error(
        `Missing agent name. Set defaultAgent in ${configFilePath()}, or run 'numen <agent>' / 'numen -- <cmd>'.`,
      );
    }
    presetName = fallback;
  }

  if (presetName) {
    const resolved = resolveNamedAgent(presetName, afterSep);
    if (!resolved) {
      throw new Error(
        `Unknown agent preset '${presetName}'. Run 'numen list' or use 'numen -- <cmd> [args...]'.`,
      );
    }
    return {
      mode: "run",
      presetName,
      presetExtraArgs: afterSep,
      displayName: resolved.displayName,
      agentCommand: resolved.command,
      agentArgs: resolved.args,
      cwd,
      prompt,
      resumeSessionId,
      autoApprove,
      ...defaults,
    };
  }

  const agentCommand = afterSep[0];
  if (!agentCommand) {
    throw new Error("Missing agent name or command after '--'");
  }
  const agentArgs = afterSep.slice(1);
  return {
    mode: "run",
    presetExtraArgs: [],
    displayName: basename(agentCommand) || "agent",
    agentCommand,
    agentArgs,
    cwd,
    prompt,
    resumeSessionId,
    autoApprove,
    ...defaults,
  };
}

async function runHeadless(options: CliOptions): Promise<void> {
  const store = new AppStore(options.displayName, {
    showThoughts: options.showThoughts,
    diagnosticsLimit: options.diagnosticsLimit,
  });
  const unbindOsc7501 = bindOsc7501Status(store);
  let streamNeedsNewline = false;

  const session = new SessionController(store, agentSpecFromCli(options), {
    onAgentMessageChunk: (text) => {
      process.stdout.write(text);
      streamNeedsNewline = !text.endsWith("\n");
    },
    onToolCallLog: (line) => {
      if (streamNeedsNewline) {
        process.stdout.write("\n");
        streamNeedsNewline = false;
      }
      process.stderr.write(`${line}\n`);
    },
    onAgentStderr: (chunk) => {
      process.stderr.write(`[agent] ${chunk}`);
    },
  });

  try {
    await session.connect();
    process.stderr.write(
      `[acp] session=${store.state.sessionId} agent=${store.state.agentName}\n`,
    );
    if (options.prompt !== undefined) {
      await session.prompt(options.prompt);
      if (streamNeedsNewline) {
        process.stdout.write("\n");
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (store.state.status !== "error" && store.state.status !== "blocked") {
      store.setError(message);
    }
    process.stderr.write(`[error] ${message}\n`);
    process.exitCode = 1;
  } finally {
    session.close();
    unbindOsc7501();
  }
}

async function runTui(options: CliOptions): Promise<void> {
  const store = new AppStore(options.displayName, {
    showThoughts: options.showThoughts,
    diagnosticsLimit: options.diagnosticsLimit,
  });
  const unbindOsc7501 = bindOsc7501Status(store);
  const session = new SessionController(store, agentSpecFromCli(options));
  let shuttingDown = false;

  const slashCtx = (): SlashContext => ({
    store,
    cwd: session.cwd,
    currentProvider: session.providerName,
    setConfigOption: (configId, value) =>
      session.setConfigOption(configId, value),
    switchProvider: (name) => session.switchProvider(name).then(() => undefined),
    authenticate: (methodId) => session.authenticate(methodId),
    quit: () => {
      shuttingDown = true;
      app.stop();
    },
    forwardPrompt: (text) => session.sendPrompt(text),
  });

  const app = startChatApp(store, {
    onSubmitPrompt: (text) => {
      void (async () => {
        if (text.startsWith("/")) {
          const result = await dispatchSlash(text, slashCtx());
          switch (result.kind) {
            case "handled":
              store.setDraft("");
              return;
            case "quit":
              shuttingDown = true;
              app.stop();
              return;
            case "forward":
              session.sendPrompt(result.text);
              return;
            default: {
              const _exhaustive: never = result;
              void _exhaustive;
              return;
            }
          }
        }
        session.sendPrompt(text);
      })();
    },
    onResolvePermission: (optionId) => {
      session.resolvePermission(optionId);
    },
    onAuthenticate: (methodId) => {
      void session.authenticate(methodId);
    },
    onCancel: () => {
      session.cancel();
    },
    onShutdown: () => {
      shuttingDown = true;
      session.close();
    },
  });

  void session.connect().catch(() => {
    /* connection errors already applied to store */
  });

  const exitCode = await app.done();
  shuttingDown = true;
  session.close();
  unbindOsc7501();
  if (exitCode !== 0 && exitCode !== 130) {
    process.exitCode = exitCode;
  }
  void shuttingDown;
}

function peekCliMode(argv: string[]): CliOptions["mode"] {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--") break;
    if (arg === "-h" || arg === "--help") return "help";
    if (arg === "--list" || (arg === "list" && i === 0)) return "list";
    if (arg === "--install" || (arg === "install" && i === 0)) return "install";
  }
  return "run";
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const earlyMode = peekCliMode(argv);

  // Fail closed outside Rex before agent resolution, so bare `numen` is clear.
  let rexBlockId: string | undefined;
  if (earlyMode === "run") {
    const gate = assertRexForMode("run");
    if (!gate.ok) {
      process.stderr.write(`${gate.message}\n`);
      process.exit(1);
      return;
    }
    rexBlockId = gate.blockId;
  }

  const settings = loadSettings();
  let options: CliOptions;
  try {
    options = parseCli(argv, settings);
  } catch (err) {
    process.stderr.write(
      `Error: ${err instanceof Error ? err.message : String(err)}\n\n`,
    );
    printUsage();
    process.exit(2);
    return;
  }
  if (options.mode === "help") {
    printUsage();
    return;
  }
  if (options.mode === "list") {
    printAgentList();
    return;
  }
  if (options.mode === "install") {
    const report = formatInstallReport(installRexHooks());
    process.stdout.write(report);
    return;
  }

  options = { ...options, rexBlockId };

  if (options.prompt !== undefined) {
    await runHeadless(options);
  } else {
    await runTui(options);
  }
}

main().catch((err: unknown) => {
  process.stderr.write(
    `Fatal: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
