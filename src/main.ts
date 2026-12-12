import { basename, resolve } from "node:path";
import { AcpClient, type AcpAuthMethod } from "./acp/client.ts";
import { JsonRpcError } from "./acp/transport.ts";
import type { RequestPermissionResponse } from "./acp/types.ts";
import {
  configFilePath,
  listAvailableAgents,
  resolveNamedAgent,
} from "./config/agents.ts";
import { Osc7501Reporter } from "./rex/osc7501.ts";
import { Osc7577Reporter } from "./rex/osc7577.ts";
import { bindOsc7501Status } from "./state/status.ts";
import { AppStore } from "./state/store.ts";
import { startChatApp } from "./ui/app.ts";

interface CliOptions {
  mode: "run" | "list" | "help";
  presetName?: string;
  presetExtraArgs: string[];
  displayName: string;
  agentCommand: string;
  agentArgs: string[];
  cwd: string;
  prompt?: string;
  resumeSessionId?: string;
  autoApprove: boolean;
}

function printUsage(): void {
  process.stderr.write(
    [
      "Usage:",
      "  numen [options] <agent> [-- <extra-args...>]",
      "  numen [options] -- <agent-cmd> [agent-args...]",
      "  numen list",
      "",
      "Built-in agents: claude, codex, agy, grok, amp, opencode, gemini",
      `Custom overrides: ${configFilePath()}`,
      "",
      "Options:",
      "  --prompt <text>    Send a single prompt in headless mode and exit",
      "  --cwd <dir>        Working directory for the ACP session (default: cwd)",
      "  --resume <id>      Resume an existing ACP session via session/load",
      "  --auto-approve     Auto-select the first allow option on permission requests",
      "  --list             List built-in and configured ACP agents",
      "  -h, --help         Show this help",
      "",
    ].join("\n"),
  );
}

function printAgentList(): void {
  const entries = listAvailableAgents();
  process.stdout.write("Available ACP agents:\n\n");
  for (const entry of entries) {
    const status = entry.installed ? "ready" : "missing";
    const aliasText =
      entry.aliases.length > 0 ? ` (${entry.aliases.join(", ")})` : "";
    process.stdout.write(
      `  ${entry.name.padEnd(10)} [${status.padEnd(7)}]  ${entry.commandLine}\n`,
    );
    process.stdout.write(`             ${entry.description}${aliasText}\n`);
  }
  process.stdout.write(`\nConfig file: ${configFilePath()}\n`);
}

function parseCli(argv: string[]): CliOptions {
  let cwd = process.cwd();
  let prompt: string | undefined;
  let resumeSessionId: string | undefined;
  let autoApprove = false;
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
    };
  }

  if (afterSep.length === 0) {
    throw new Error("Missing agent name or command after '--'");
  }

  const agentCommand = afterSep[0] ?? "";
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
  };
}

function buildResumeArgv(options: CliOptions, sessionId: string): string[] {
  const execPath = process.argv[0] ?? "numen";
  const argv: string[] = [
    execPath,
    "--resume",
    sessionId,
    "--cwd",
    options.cwd,
  ];
  if (options.autoApprove) {
    argv.push("--auto-approve");
  }
  if (options.presetName) {
    argv.push(options.presetName);
    if (options.presetExtraArgs.length > 0) {
      argv.push("--", ...options.presetExtraArgs);
    }
  } else {
    argv.push("--", options.agentCommand, ...options.agentArgs);
  }
  return argv;
}

async function runHeadless(options: CliOptions): Promise<void> {
  const osc = new Osc7501Reporter((seq) => {
    process.stdout.write(seq);
  });

  let lastAssistantText = "";
  let streamNeedsNewline = false;

  const client = new AcpClient(
    options.agentCommand,
    options.agentArgs,
    options.cwd,
    {
      onSessionUpdate: (_sessionId, update) => {
        if (update.kind === "agent_message_chunk") {
          lastAssistantText += update.text;
          process.stdout.write(update.text);
          streamNeedsNewline = !update.text.endsWith("\n");
          return;
        }
        if (update.kind === "tool_call") {
          if (streamNeedsNewline) {
            process.stdout.write("\n");
            streamNeedsNewline = false;
          }
          const kindLabel = update.toolKind ? `[${update.toolKind}] ` : "";
          process.stderr.write(`[tool] ${kindLabel}${update.title}\n`);
          osc.report({ state: "working", msg: update.title });
          return;
        }
        if (update.kind === "tool_call_update") {
          const status = update.status ? ` (${update.status})` : "";
          if (update.title) {
            process.stderr.write(`[tool] ${update.title}${status}\n`);
            if (update.status === "in_progress") {
              osc.report({ state: "working", msg: update.title });
            }
          }
        }
      },
      onPermissionRequest: async (request) => {
        osc.report({
          state: "blocked",
          kind: "permission",
          msg: request.title,
        });
        process.stderr.write(`[permission] ${request.title}\n`);
        if (options.autoApprove) {
          const allow = request.options.find(
            (o) => o.kind === "allow_once" || o.kind === "allow_always",
          );
          osc.report({ state: "working", msg: request.title });
          if (allow) {
            return {
              outcome: { outcome: "selected", optionId: allow.optionId },
            };
          }
        }
        osc.report({ state: "working", msg: "Cancelled permission" });
        return { outcome: { outcome: "cancelled" } };
      },
      onStderr: (chunk) => {
        process.stderr.write(`[agent] ${chunk}`);
      },
      onError: (err) => {
        osc.report({ state: "error", msg: err.message });
        process.stderr.write(`[error] ${err.message}\n`);
      },
    },
  );

  try {
    osc.report({ state: "working", msg: "Initializing agent" });
    const init = await client.initialize();
    process.stderr.write(
      `[acp] connected protocol=v${init.protocolVersion} agent=${init.agentName ?? "unknown"}\n`,
    );

    let sessionId: string;
    if (options.resumeSessionId && init.canLoadSession) {
      await client.loadSession(options.resumeSessionId, options.cwd);
      sessionId = options.resumeSessionId;
    } else {
      sessionId = await client.newSession(options.cwd);
    }
    process.stderr.write(`[acp] session=${sessionId}\n`);
    osc.report({ state: "idle" });

    if (options.prompt !== undefined) {
      lastAssistantText = "";
      osc.report({ state: "working", msg: "Thinking..." });
      const result = await client.prompt(sessionId, options.prompt);
      if (streamNeedsNewline) {
        process.stdout.write("\n");
        streamNeedsNewline = false;
      }
      const summary = lastAssistantText.trim() || `Done (${result.stopReason})`;
      osc.report({ state: "done", msg: summary });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    osc.report({ state: "error", msg: message });
    process.stderr.write(`[error] ${message}\n`);
    process.exitCode = 1;
  } finally {
    client.close();
  }
}

function formatConnectionError(
  err: unknown,
  agentCommand: string,
  authMethods: AcpAuthMethod[],
): { isAuth: boolean; message: string } {
  const rawMessage = err instanceof Error ? err.message : String(err);
  if (rawMessage.includes("ENOENT")) {
    return {
      isAuth: false,
      message: `Command not found: ${agentCommand} (run 'numen list' to check available agents)`,
    };
  }
  const isAuthError =
    (err instanceof JsonRpcError &&
      err.code === -32000 &&
      /auth/i.test(rawMessage)) ||
    /authentication required/i.test(rawMessage);
  if (isAuthError) {
    const methodsSummary =
      authMethods.length > 0
        ? ` — available auth: ${authMethods.map((m) => m.name).join(", ")}`
        : "";
    return {
      isAuth: true,
      message: `${rawMessage}${methodsSummary}`,
    };
  }
  return { isAuth: false, message: rawMessage };
}

async function runTui(options: CliOptions): Promise<void> {
  const store = new AppStore(options.displayName);
  const unbindOsc7501 = bindOsc7501Status(store);
  const osc7577 = new Osc7577Reporter();
  let sessionId = "";
  let shuttingDown = false;
  let authMethods: AcpAuthMethod[] = [];
  let pendingResolver: ((response: RequestPermissionResponse) => void) | null =
    null;

  const resolvePendingPermission = (optionId: string | null): void => {
    const resolver = pendingResolver;
    if (!resolver) {
      return;
    }
    pendingResolver = null;
    const title = store.state.pendingPermission?.title ?? "Working...";
    store.clearBlocked(optionId ? title : "Cancelled permission");
    if (optionId) {
      resolver({ outcome: { outcome: "selected", optionId } });
    } else {
      resolver({ outcome: { outcome: "cancelled" } });
    }
  };

  const client = new AcpClient(
    options.agentCommand,
    options.agentArgs,
    options.cwd,
    {
      onSessionUpdate: (_sid, update) => {
        store.applySessionUpdate(update);
      },
      onPermissionRequest: async (request) => {
        if (options.autoApprove) {
          const allow = request.options.find(
            (o) => o.kind === "allow_once" || o.kind === "allow_always",
          );
          if (allow) {
            return {
              outcome: { outcome: "selected", optionId: allow.optionId },
            };
          }
          return { outcome: { outcome: "cancelled" } };
        }
        return await new Promise<RequestPermissionResponse>(
          (resolvePromise) => {
            pendingResolver = resolvePromise;
            store.setBlocked(request);
          },
        );
      },
      onStderr: (chunk) => {
        store.pushDiagnostic(chunk);
      },
      onExit: (code, signal) => {
        if (!shuttingDown) {
          resolvePendingPermission(null);
          store.setError(
            `Agent exited unexpectedly (code=${String(code)}, signal=${String(signal)})`,
          );
        }
      },
      onError: (err) => {
        if (!shuttingDown) {
          resolvePendingPermission(null);
          const formatted = formatConnectionError(
            err,
            options.agentCommand,
            authMethods,
          );
          if (formatted.isAuth) {
            store.setAuthBlocked(formatted.message);
          } else {
            store.setError(formatted.message);
          }
        }
      },
    },
  );

  const app = startChatApp(store, {
    onSubmitPrompt: (text) => {
      if (!sessionId) {
        return;
      }
      store.startTurn(text);
      client.prompt(sessionId, text).then(
        (result) => {
          store.finishTurn(result.stopReason);
        },
        (err: unknown) => {
          if (!shuttingDown) {
            store.setError(err instanceof Error ? err.message : String(err));
          }
        },
      );
    },
    onResolvePermission: (optionId) => {
      resolvePendingPermission(optionId);
    },
    onCancel: () => {
      if (sessionId) {
        resolvePendingPermission(null);
        client.cancel(sessionId);
        store.setCancelled();
      }
    },
    onShutdown: () => {
      shuttingDown = true;
      resolvePendingPermission(null);
      osc7577.clear();
      client.close();
    },
  });

  // Connect in background so the TUI renders immediately
  client
    .initialize()
    .then(async (init) => {
      authMethods = init.authMethods;
      if (options.resumeSessionId && init.canLoadSession) {
        await client.loadSession(options.resumeSessionId, options.cwd);
        sessionId = options.resumeSessionId;
      } else {
        sessionId = await client.newSession(options.cwd);
      }
      store.setConnected(init.agentName, sessionId);
      osc7577.reportResume(buildResumeArgv(options, sessionId), options.cwd);
    })
    .catch((err: unknown) => {
      if (!shuttingDown) {
        const formatted = formatConnectionError(
          err,
          options.agentCommand,
          authMethods,
        );
        if (formatted.isAuth) {
          store.setAuthBlocked(formatted.message);
        } else {
          store.setError(formatted.message);
        }
      }
    });

  const exitCode = await app.done();
  shuttingDown = true;
  resolvePendingPermission(null);
  osc7577.clear();
  unbindOsc7501();
  client.close();
  if (exitCode !== 0 && exitCode !== 130) {
    process.exitCode = exitCode;
  }
}

async function main(): Promise<void> {
  let options: CliOptions;
  try {
    options = parseCli(process.argv.slice(2));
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
