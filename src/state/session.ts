import {
  AcpClient,
  type AcpAuthMethod,
  type AcpInitializeResult,
} from "../acp/client.ts";
import { JsonRpcError } from "../acp/transport.ts";
import type {
  ParsedPermissionRequest,
  RequestPermissionResponse,
} from "../acp/types.ts";
import { resolveNamedAgent } from "../config/agents.ts";
import type { RexBlockId } from "../rex/env.ts";
import { Osc7577Reporter } from "../rex/osc7577.ts";
import {
  buildRexStartupContext,
  wrapPromptWithRexContext,
} from "../rex/startupContext.ts";
import type { AppStore } from "./store.ts";

export type SessionId = string & { readonly __brand: "SessionId" };

export interface SessionAgentSpec {
  displayName: string;
  agentCommand: string;
  agentArgs: string[];
  cwd: string;
  resumeSessionId?: string;
  autoApprove: boolean;
  presetName?: string;
  presetExtraArgs: string[];
  rexBlockId?: RexBlockId;
}

export interface SessionControllerHooks {
  onAgentMessageChunk?: (text: string) => void;
  onToolCallLog?: (line: string) => void;
  onAgentStderr?: (chunk: string) => void;
}

type ConnectionState =
  | { kind: "disconnected" }
  | {
      kind: "connected";
      client: AcpClient;
      sessionId: SessionId;
      init: AcpInitializeResult;
      authMethods: AcpAuthMethod[];
    };

function isSessionId(value: string): value is SessionId {
  return value.length > 0;
}

export class SessionController {
  private readonly store: AppStore;
  private readonly hooks: SessionControllerHooks;
  private readonly osc7577: Osc7577Reporter;
  private agent: SessionAgentSpec;
  private connection: ConnectionState = { kind: "disconnected" };
  private pendingResolver:
    | ((response: RequestPermissionResponse) => void)
    | null = null;
  private shuttingDown = false;
  private rexContextInjected = false;
  private readonly rexStartupContext: string | null;

  constructor(params: {
    store: AppStore;
    agent: SessionAgentSpec;
    hooks?: SessionControllerHooks;
    osc7577?: Osc7577Reporter;
  }) {
    this.store = params.store;
    this.agent = {
      ...params.agent,
      presetExtraArgs: [...params.agent.presetExtraArgs],
    };
    this.hooks = params.hooks ?? {};
    this.osc7577 = params.osc7577 ?? new Osc7577Reporter();
    this.rexStartupContext = params.agent.rexBlockId
      ? buildRexStartupContext(params.agent.rexBlockId)
      : null;
  }

  get providerName(): string {
    return this.agent.presetName ?? this.agent.displayName;
  }

  get cwd(): string {
    return this.agent.cwd;
  }

  get connected(): boolean {
    return this.connection.kind === "connected";
  }

  async connect(): Promise<void> {
    this.closeClientOnly();
    this.rexContextInjected = false;

    let authMethods: AcpAuthMethod[] = [];
    const client = new AcpClient(
      this.agent.agentCommand,
      this.agent.agentArgs,
      this.agent.cwd,
      {
        onSessionUpdate: (_sid, update) => {
          if (update.kind === "agent_message_chunk") {
            this.hooks.onAgentMessageChunk?.(update.text);
          }
          if (update.kind === "tool_call") {
            const kindLabel = update.toolKind ? `[${update.toolKind}] ` : "";
            this.hooks.onToolCallLog?.(
              `[tool] ${kindLabel}${update.title}`,
            );
          }
          if (update.kind === "tool_call_update" && update.title) {
            const status = update.status ? ` (${update.status})` : "";
            this.hooks.onToolCallLog?.(`[tool] ${update.title}${status}`);
          }
          this.store.applySessionUpdate(update);
        },
        onPermissionRequest: (request) => this.handlePermission(request),
        onStderr: (chunk) => {
          this.store.pushDiagnostic(chunk);
          this.hooks.onAgentStderr?.(chunk);
        },
        onExit: (code, signal) => {
          if (!this.shuttingDown) {
            this.resolvePermission(null);
            this.store.setError(
              `Agent exited unexpectedly (code=${String(code)}, signal=${String(signal)})`,
            );
          }
        },
        onError: (err) => {
          if (!this.shuttingDown) {
            this.resolvePermission(null);
            this.applyConnectionError(err, authMethods);
          }
        },
      },
    );

    try {
      const init = await client.initialize();
      authMethods = init.authMethods;
      this.store.setAuthMethods(authMethods);

      const session =
        this.agent.resumeSessionId && init.canLoadSession
          ? await client.loadSession(
              this.agent.resumeSessionId,
              this.agent.cwd,
            )
          : await client.newSession(this.agent.cwd);

      if (!isSessionId(session.sessionId)) {
        throw new Error("session response missing sessionId");
      }

      this.connection = {
        kind: "connected",
        client,
        sessionId: session.sessionId,
        init,
        authMethods,
      };
      this.store.setConfigOptions(session.configOptions);
      this.store.setConnected(init.agentName, session.sessionId);
      this.osc7577.reportResume(
        buildResumeArgv({
          agent: this.agent,
          sessionId: session.sessionId,
        }),
        this.agent.cwd,
      );
    } catch (err) {
      client.close();
      this.connection = { kind: "disconnected" };
      if (!this.shuttingDown) {
        this.applyConnectionError(err, authMethods);
      }
      throw err;
    }
  }

  async switchProvider(name: string): Promise<boolean> {
    const resolved = resolveNamedAgent(name, []);
    if (!resolved) {
      this.store.pushNotice(`Unknown provider '${name}'`, "error");
      return false;
    }
    this.resolvePermission(null);
    this.osc7577.clear();
    this.closeClientOnly();
    this.agent = {
      ...this.agent,
      presetName: resolved.displayName,
      presetExtraArgs: [],
      displayName: resolved.displayName,
      agentCommand: resolved.command,
      agentArgs: resolved.args,
      resumeSessionId: undefined,
    };
    this.store.beginReconnect(resolved.displayName);
    this.rexContextInjected = false;
    try {
      await this.connect();
      return true;
    } catch {
      return false;
    }
  }

  async authenticate(methodId?: string): Promise<void> {
    let connection = this.connection;
    if (connection.kind !== "connected") {
      this.store.pushNotice("Not connected — retrying connection first", "info");
      this.store.beginReconnect(this.agent.displayName);
      try {
        await this.connect();
      } catch {
        return;
      }
      connection = this.connection;
      if (connection.kind !== "connected") return;
    }

    const { client, init, authMethods } = connection;
    const chosen =
      (methodId ? authMethods.find((m) => m.id === methodId) : undefined) ??
      authMethods[0];
    if (!chosen) {
      this.store.pushNotice(
        "No auth methods advertised by the agent. Fix credentials outside numen, then /login.",
        "error",
      );
      return;
    }

    this.store.pushNotice(`Authenticating via ${chosen.name}...`, "info");
    this.store.clearError();
    this.store.beginReconnect(this.agent.displayName);
    this.rexContextInjected = false;

    try {
      await client.authenticate(chosen.id);
      const next =
        this.agent.resumeSessionId && init.canLoadSession
          ? await client.loadSession(
              this.agent.resumeSessionId,
              this.agent.cwd,
            )
          : await client.newSession(this.agent.cwd);
      if (!isSessionId(next.sessionId)) {
        throw new Error("session response missing sessionId");
      }
      this.connection = {
        kind: "connected",
        client,
        sessionId: next.sessionId,
        init,
        authMethods,
      };
      this.store.setConfigOptions(next.configOptions);
      this.store.setConnected(init.agentName, next.sessionId);
      this.osc7577.reportResume(
        buildResumeArgv({
          agent: this.agent,
          sessionId: next.sessionId,
        }),
        this.agent.cwd,
      );
      this.store.pushNotice("Authenticated", "success");
    } catch (err) {
      this.applyConnectionError(err, authMethods);
    }
  }

  async prompt(text: string): Promise<{ stopReason: string }> {
    if (this.connection.kind !== "connected") {
      this.store.pushNotice("Not connected yet", "error");
      throw new Error("Not connected");
    }
    const { client, sessionId } = this.connection;
    const wrapped = wrapPromptWithRexContext({
      userText: text,
      context: this.rexStartupContext,
      alreadyInjected: this.rexContextInjected,
    });
    this.rexContextInjected = wrapped.injected;
    this.store.startTurn(text);
    try {
      const result = await client.prompt(sessionId, wrapped.text);
      this.store.finishTurn(result.stopReason);
      return result;
    } catch (err) {
      if (!this.shuttingDown) {
        this.store.setError(err instanceof Error ? err.message : String(err));
      }
      throw err;
    }
  }

  sendPrompt(text: string): void {
    void this.prompt(text).catch(() => undefined);
  }

  async setConfigOption(
    configId: string,
    value: string | boolean,
  ): Promise<void> {
    if (this.connection.kind !== "connected") {
      this.store.pushNotice("Not connected", "error");
      return;
    }
    const next = await this.connection.client.setConfigOption(
      this.connection.sessionId,
      configId,
      value,
    );
    this.store.setConfigOptions(next);
  }

  cancel(): void {
    this.resolvePermission(null);
    if (this.connection.kind === "connected") {
      this.connection.client.cancel(this.connection.sessionId);
      this.store.setCancelled();
    }
  }

  resolvePermission(optionId: string | null): void {
    const resolver = this.pendingResolver;
    if (!resolver) {
      return;
    }
    this.pendingResolver = null;
    const title = this.store.state.pendingPermission?.title ?? "Working...";
    this.store.clearBlocked(optionId ? title : "Cancelled permission");
    if (optionId) {
      resolver({ outcome: { outcome: "selected", optionId } });
    } else {
      resolver({ outcome: { outcome: "cancelled" } });
    }
  }

  close(): void {
    this.shuttingDown = true;
    this.resolvePermission(null);
    this.osc7577.clear();
    this.closeClientOnly();
  }

  private closeClientOnly(): void {
    if (this.connection.kind === "connected") {
      this.connection.client.close();
    }
    this.connection = { kind: "disconnected" };
  }

  private async handlePermission(
    request: ParsedPermissionRequest,
  ): Promise<RequestPermissionResponse> {
    if (this.agent.autoApprove) {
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
      this.pendingResolver = resolvePromise;
      this.store.setBlocked(request);
    });
  }

  private applyConnectionError(err: unknown, authMethods: AcpAuthMethod[]): void {
    const formatted = formatConnectionError({
      err,
      agentCommand: this.agent.agentCommand,
      authMethods,
    });
    if (formatted.kind === "auth") {
      this.store.setAuthBlocked(formatted.message, authMethods);
    } else {
      this.store.setError(formatted.message);
    }
  }
}

export function buildResumeArgv(params: {
  agent: SessionAgentSpec;
  sessionId: SessionId | string;
  execPath?: string;
}): string[] {
  const execPath = params.execPath ?? process.argv[0] ?? "numen";
  const { agent, sessionId } = params;
  const argv: string[] = [
    execPath,
    "--resume",
    sessionId,
    "--cwd",
    agent.cwd,
  ];
  if (agent.autoApprove) {
    argv.push("--auto-approve");
  }
  if (agent.presetName) {
    argv.push(agent.presetName);
    if (agent.presetExtraArgs.length > 0) {
      argv.push("--", ...agent.presetExtraArgs);
    }
  } else {
    argv.push("--", agent.agentCommand, ...agent.agentArgs);
  }
  return argv;
}

export function formatConnectionError(params: {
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

export function agentSpecFromCli(options: {
  displayName: string;
  agentCommand: string;
  agentArgs: string[];
  cwd: string;
  resumeSessionId?: string;
  autoApprove: boolean;
  presetName?: string;
  presetExtraArgs: string[];
  rexBlockId?: RexBlockId;
}): SessionAgentSpec {
  return {
    displayName: options.displayName,
    agentCommand: options.agentCommand,
    agentArgs: options.agentArgs,
    cwd: options.cwd,
    resumeSessionId: options.resumeSessionId,
    autoApprove: options.autoApprove,
    presetName: options.presetName,
    presetExtraArgs: options.presetExtraArgs,
    rexBlockId: options.rexBlockId,
  };
}
