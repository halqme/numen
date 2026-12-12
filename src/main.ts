import { basename, resolve } from "node:path";
import {
  AcpClient,
  type AcpAuthMethod,
  type AcpInitializeResult,
} from "./acp/client.ts";
import { JsonRpcError } from "./acp/transport.ts";
import type {
  ParsedPermissionRequest,
  RequestPermissionResponse,
} from "./acp/types.ts";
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
import { Osc7501Reporter } from "./rex/osc7501.ts";
import { Osc7577Reporter } from "./rex/osc7577.ts";
import {
  buildRexStartupContext,
  wrapPromptWithRexContext,
} from "./rex/startupContext.ts";
import { dispatchSlash, type SlashContext } from "./slash/commands.ts";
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

function formatConnectionError(params: {
  err: unknown;
  agentCommand: string;
  authMethods: AcpAuthMethod[];
}): { kind: "auth" | "other"; message: string } {
  const rawMessage =
    params.err instanceof Error ? params.err.message : String(params.err);
  if (rawMessage.includes("ENOENT")) {
    return {
      kind: "other",
      message: `Command not found: ${params.agentCommand} (run 'numen list' to check available agents)`,
    };
  }
  const isAuthError =
    (params.err instanceof JsonRpcError &&
      params.err.code === -32000 &&
      /auth/i.test(rawMessage)) ||
    /authentication required/i.test(rawMessage);
  if (isAuthError) {
    const methodsSummary =
      params.authMethods.length > 0
        ? ` — available auth: ${params.authMethods.map((m) => m.name).join(", ")}`
        : "";
    return {
      kind: "auth",
      message: `${rawMessage}${methodsSummary}`,
    };
  }
  return { kind: "other", message: rawMessage };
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
      const session = await client.newSession(options.cwd);
      sessionId = session.sessionId;
    }
    process.stderr.write(`[acp] session=${sessionId}\n`);
    osc.report({ state: "idle" });

    if (options.prompt !== undefined) {
      lastAssistantText = "";
      osc.report({ state: "working", msg: "Thinking..." });
      const rexContext = options.rexBlockId
        ? buildRexStartupContext(options.rexBlockId)
        : null;
      const wrapped = wrapPromptWithRexContext(
        options.prompt,
        rexContext,
        false,
      );
      const result = await client.prompt(sessionId, wrapped.text);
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

type SessionHandle = {
  client: AcpClient;
  sessionId: string;
  authMethods: AcpAuthMethod[];
  init: AcpInitializeResult;
};

function closeSessionHandle(handle: SessionHandle | null): void {
  if (!handle) {
    return;
  }
  handle.client.close();
}

async function connectAgent(params: {
  options: CliOptions;
  store: AppStore;
  onPermission: (
    request: ParsedPermissionRequest,
  ) => Promise<RequestPermissionResponse>;
  shuttingDown: () => boolean;
  resolvePendingPermission: (optionId: string | null) => void;
}): Promise<SessionHandle> {
  const { options, store } = params;
  let authMethods: AcpAuthMethod[] = [];

  const client = new AcpClient(
    options.agentCommand,
    options.agentArgs,
    options.cwd,
    {
      onSessionUpdate: (_sid, update) => {
        store.applySessionUpdate(update);
      },
      onPermissionRequest: params.onPermission,
      onStderr: (chunk) => {
        store.pushDiagnostic(chunk);
      },
      onExit: (code, signal) => {
        if (!params.shuttingDown()) {
          params.resolvePendingPermission(null);
          store.setError(
            `Agent exited unexpectedly (code=${String(code)}, signal=${String(signal)})`,
          );
        }
      },
      onError: (err) => {
        if (!params.shuttingDown()) {
          params.resolvePendingPermission(null);
          const formatted = formatConnectionError({
            err,
            agentCommand: options.agentCommand,
            authMethods,
          });
          if (formatted.kind === "auth") {
            store.setAuthBlocked(formatted.message, authMethods);
          } else {
            store.setError(formatted.message);
          }
        }
      },
    },
  );

  const init = await client.initialize();
  authMethods = init.authMethods;
  store.setAuthMethods(authMethods);

  let session;
  if (options.resumeSessionId && init.canLoadSession) {
    session = await client.loadSession(options.resumeSessionId, options.cwd);
  } else {
    session = await client.newSession(options.cwd);
  }

  store.setConfigOptions(session.configOptions);
  store.setConnected(init.agentName, session.sessionId);

  return {
    client,
    sessionId: session.sessionId,
    authMethods,
    init,
  };
}

async function runTui(initialOptions: CliOptions): Promise<void> {
  let options = initialOptions;
  const store = new AppStore(options.displayName, {
    showThoughts: options.showThoughts,
    diagnosticsLimit: options.diagnosticsLimit,
  });
  const unbindOsc7501 = bindOsc7501Status(store);
  const osc7577 = new Osc7577Reporter();
  let shuttingDown = false;
  let session: SessionHandle | null = null;
  let pendingResolver: ((response: RequestPermissionResponse) => void) | null =
    null;
  let providerName = options.presetName ?? options.displayName;
  let rexContextInjected = false;
  const rexStartupContext = options.rexBlockId
    ? buildRexStartupContext(options.rexBlockId)
    : null;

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

  const onPermission = async (
    request: ParsedPermissionRequest,
  ): Promise<RequestPermissionResponse> => {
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
    return await new Promise<RequestPermissionResponse>((resolvePromise) => {
      pendingResolver = resolvePromise;
      store.setBlocked(request);
    });
  };

  const attachSession = async (): Promise<void> => {
    try {
      session = await connectAgent({
        options,
        store,
        onPermission,
        shuttingDown: () => shuttingDown,
        resolvePendingPermission,
      });
      osc7577.reportResume(
        buildResumeArgv(options, session.sessionId),
        options.cwd,
      );
    } catch (err) {
      if (shuttingDown) return;
      const formatted = formatConnectionError({
        err,
        agentCommand: options.agentCommand,
        authMethods: session?.authMethods ?? store.state.authMethods,
      });
      if (formatted.kind === "auth") {
        store.setAuthBlocked(formatted.message, store.state.authMethods);
      } else {
        store.setError(formatted.message);
      }
    }
  };

  const switchProvider = async (name: string): Promise<void> => {
    const resolved = resolveNamedAgent(name, []);
    if (!resolved) {
      store.pushNotice(`Unknown provider '${name}'`, "error");
      return;
    }
    resolvePendingPermission(null);
    osc7577.clear();
    closeSessionHandle(session);
    session = null;
    providerName = resolved.displayName;
    options = {
      ...options,
      presetName: resolved.displayName,
      presetExtraArgs: [],
      displayName: resolved.displayName,
      agentCommand: resolved.command,
      agentArgs: resolved.args,
      resumeSessionId: undefined,
    };
    store.beginReconnect(resolved.displayName);
    rexContextInjected = false;
    await attachSession();
  };

  const authenticate = async (methodId?: string): Promise<void> => {
    if (!session) {
      store.pushNotice("Not connected — retrying connection first", "info");
      store.beginReconnect(options.displayName);
      await attachSession();
      if (!session) return;
    }
    const methods = session.authMethods;
    const chosen =
      (methodId ? methods.find((m) => m.id === methodId) : undefined) ??
      methods[0];
    if (!chosen) {
      store.pushNotice(
        "No auth methods advertised by the agent. Fix credentials outside numen, then /login.",
        "error",
      );
      return;
    }
    store.pushNotice(`Authenticating via ${chosen.name}...`, "info");
    store.clearError();
    store.beginReconnect(options.displayName);
    rexContextInjected = false;
    try {
      await session.client.authenticate(chosen.id);
      const next =
        options.resumeSessionId && session.init.canLoadSession
          ? await session.client.loadSession(
              options.resumeSessionId,
              options.cwd,
            )
          : await session.client.newSession(options.cwd);
      session = {
        ...session,
        sessionId: next.sessionId,
      };
      store.setConfigOptions(next.configOptions);
      store.setConnected(session.init.agentName, next.sessionId);
      osc7577.reportResume(
        buildResumeArgv(options, next.sessionId),
        options.cwd,
      );
      store.pushNotice("Authenticated", "success");
    } catch (err) {
      const formatted = formatConnectionError({
        err,
        agentCommand: options.agentCommand,
        authMethods: methods,
      });
      store.setAuthBlocked(formatted.message, methods);
    }
  };

  const sendPrompt = (text: string): void => {
    if (!session) {
      store.pushNotice("Not connected yet", "error");
      return;
    }
    const active = session;
    const wrapped = wrapPromptWithRexContext(
      text,
      rexStartupContext,
      rexContextInjected,
    );
    rexContextInjected = wrapped.injected;
    store.startTurn(text);
    active.client.prompt(active.sessionId, wrapped.text).then(
      (result) => {
        store.finishTurn(result.stopReason);
      },
      (err: unknown) => {
        if (!shuttingDown) {
          store.setError(err instanceof Error ? err.message : String(err));
        }
      },
    );
  };

  const slashCtx = (): SlashContext => ({
    store,
    cwd: options.cwd,
    currentProvider: providerName,
    setConfigOption: async (configId, value) => {
      if (!session) {
        store.pushNotice("Not connected", "error");
        return;
      }
      const next = await session.client.setConfigOption(
        session.sessionId,
        configId,
        value,
      );
      store.setConfigOptions(next);
    },
    switchProvider,
    authenticate,
    quit: () => {
      shuttingDown = true;
      app.stop();
    },
    forwardPrompt: sendPrompt,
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
              sendPrompt(result.text);
              return;
            default: {
              const _exhaustive: never = result;
              void _exhaustive;
              return;
            }
          }
        }
        sendPrompt(text);
      })();
    },
    onResolvePermission: (optionId) => {
      resolvePendingPermission(optionId);
    },
    onAuthenticate: (methodId) => {
      void authenticate(methodId);
    },
    onCancel: () => {
      if (session) {
        resolvePendingPermission(null);
        session.client.cancel(session.sessionId);
        store.setCancelled();
      }
    },
    onShutdown: () => {
      shuttingDown = true;
      resolvePendingPermission(null);
      osc7577.clear();
      closeSessionHandle(session);
    },
  });

  void attachSession();

  const exitCode = await app.done();
  shuttingDown = true;
  resolvePendingPermission(null);
  osc7577.clear();
  unbindOsc7501();
  closeSessionHandle(session);
  if (exitCode !== 0 && exitCode !== 130) {
    process.exitCode = exitCode;
  }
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
