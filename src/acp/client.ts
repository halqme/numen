import { StdioJsonRpcTransport } from "./transport.ts";
import {
  ACP_METHODS,
  ACP_PROTOCOL_VERSION,
  type ParsedPermissionOption,
  type ParsedPermissionRequest,
  type ParsedSessionUpdate,
  type RequestPermissionResponse,
} from "./types.ts";

export interface AcpClientCallbacks {
  onSessionUpdate?: (sessionId: string, update: ParsedSessionUpdate) => void;
  onPermissionRequest?: (
    request: ParsedPermissionRequest,
  ) => Promise<RequestPermissionResponse>;
  onStderr?: (chunk: string) => void;
  onExit?: (code: number | null, signal: string | null) => void;
  onError?: (error: Error) => void;
}

export interface AcpAuthMethod {
  id: string;
  name: string;
  description?: string;
}

export interface AcpInitializeResult {
  protocolVersion: number;
  agentName?: string;
  agentVersion?: string;
  canLoadSession: boolean;
  authMethods: AcpAuthMethod[];
}

export interface AcpPromptResult {
  stopReason: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(
  obj: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = obj[key];
  return typeof value === "string" ? value : undefined;
}

function readLocations(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const paths: string[] = [];
  for (const item of value) {
    if (isRecord(item)) {
      const path = readString(item, "path");
      if (path) {
        paths.push(path);
      }
    }
  }
  return paths;
}

function summarizeRawInput(rawInput: unknown): string | undefined {
  if (rawInput === undefined || rawInput === null) {
    return undefined;
  }
  if (typeof rawInput === "string") {
    return rawInput;
  }
  if (isRecord(rawInput)) {
    const command = readString(rawInput, "command");
    if (command) {
      return command;
    }
    const path =
      readString(rawInput, "path") ?? readString(rawInput, "file_path");
    if (path) {
      return path;
    }
  }
  try {
    const text = JSON.stringify(rawInput);
    return text.length > 200 ? text.slice(0, 197) + "..." : text;
  } catch {
    return undefined;
  }
}

function parseSessionUpdate(raw: unknown): ParsedSessionUpdate | null {
  if (!isRecord(raw)) {
    return null;
  }
  const kind = readString(raw, "sessionUpdate");
  if (!kind) {
    return null;
  }

  if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
    const content = raw["content"];
    if (isRecord(content) && readString(content, "type") === "text") {
      const text = readString(content, "text");
      if (text !== undefined) {
        return { kind, text };
      }
    }
    return { kind: "unknown", sessionUpdate: kind };
  }

  if (kind === "tool_call") {
    const toolCallId = readString(raw, "toolCallId");
    const title = readString(raw, "title");
    if (!toolCallId || !title) {
      return null;
    }
    return {
      kind: "tool_call",
      toolCallId,
      title,
      toolKind: readString(raw, "kind"),
      status: readString(raw, "status"),
      locations: readLocations(raw["locations"]),
    };
  }

  if (kind === "tool_call_update") {
    const toolCallId = readString(raw, "toolCallId");
    if (!toolCallId) {
      return null;
    }
    const hasLocations =
      raw["locations"] !== undefined && raw["locations"] !== null;
    return {
      kind: "tool_call_update",
      toolCallId,
      title: readString(raw, "title"),
      toolKind: readString(raw, "kind"),
      status: readString(raw, "status"),
      locations: hasLocations ? readLocations(raw["locations"]) : undefined,
    };
  }

  if (kind === "session_info_update") {
    return {
      kind: "session_info_update",
      title: readString(raw, "title"),
    };
  }

  return { kind: "unknown", sessionUpdate: kind };
}

function parsePermissionRequest(
  params: unknown,
): ParsedPermissionRequest | null {
  if (!isRecord(params)) {
    return null;
  }
  const sessionId = readString(params, "sessionId");
  const toolCall = params["toolCall"];
  const rawOptions = params["options"];
  if (!sessionId || !isRecord(toolCall) || !Array.isArray(rawOptions)) {
    return null;
  }

  const toolCallId = readString(toolCall, "toolCallId") ?? "";
  const title =
    readString(toolCall, "title") ??
    readString(toolCall, "name") ??
    "Permission requested";
  const options: ParsedPermissionOption[] = [];
  for (const item of rawOptions) {
    if (isRecord(item)) {
      const optionId = readString(item, "optionId");
      const name = readString(item, "name");
      const kind = readString(item, "kind") ?? "allow_once";
      if (optionId && name) {
        options.push({ optionId, name, kind });
      }
    }
  }

  return {
    sessionId,
    toolCallId,
    title,
    toolKind: readString(toolCall, "kind"),
    locations: readLocations(toolCall["locations"]),
    rawInputSummary: summarizeRawInput(toolCall["rawInput"]),
    options,
  };
}

export class AcpClient {
  private readonly transport: StdioJsonRpcTransport;
  private readonly callbacks: AcpClientCallbacks;

  constructor(
    command: string,
    args: string[],
    cwd: string,
    callbacks: AcpClientCallbacks,
  ) {
    this.callbacks = callbacks;
    this.transport = new StdioJsonRpcTransport(command, args, cwd, {
      onNotification: (method, params) =>
        this.handleNotification(method, params),
      onRequest: (_id, method, params) => this.handleRequest(method, params),
      onStderr: callbacks.onStderr,
      onExit: callbacks.onExit,
      onProtocolError: callbacks.onError,
    });
  }

  async initialize(timeoutMs = 45_000): Promise<AcpInitializeResult> {
    const raw = await this.transport.request(
      ACP_METHODS.initialize,
      {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: {
          name: "numen",
          version: "0.1.0",
        },
      },
      timeoutMs,
    );

    if (!isRecord(raw)) {
      throw new Error("Invalid initialize response");
    }
    const version = raw["protocolVersion"];
    const protocolVersion =
      typeof version === "number" ? version : ACP_PROTOCOL_VERSION;
    const agentInfo = isRecord(raw["agentInfo"]) ? raw["agentInfo"] : undefined;
    const capabilities = isRecord(raw["agentCapabilities"])
      ? raw["agentCapabilities"]
      : undefined;
    const canLoadSession = capabilities
      ? capabilities["loadSession"] === true
      : false;

    const authMethods: AcpAuthMethod[] = [];
    const rawAuth = raw["authMethods"];
    if (Array.isArray(rawAuth)) {
      for (const item of rawAuth) {
        if (isRecord(item)) {
          const id = readString(item, "id");
          const name = readString(item, "name");
          if (id && name) {
            authMethods.push({
              id,
              name,
              description: readString(item, "description"),
            });
          }
        }
      }
    }

    return {
      protocolVersion,
      agentName: agentInfo ? readString(agentInfo, "name") : undefined,
      agentVersion: agentInfo ? readString(agentInfo, "version") : undefined,
      canLoadSession,
      authMethods,
    };
  }

  async newSession(cwd: string, timeoutMs = 30_000): Promise<string> {
    const raw = await this.transport.request(
      ACP_METHODS.sessionNew,
      {
        cwd,
        mcpServers: [],
      },
      timeoutMs,
    );
    if (!isRecord(raw)) {
      throw new Error("Invalid session/new response");
    }
    const sessionId = readString(raw, "sessionId");
    if (!sessionId) {
      throw new Error("session/new response missing sessionId");
    }
    return sessionId;
  }

  async loadSession(
    sessionId: string,
    cwd: string,
    timeoutMs = 30_000,
  ): Promise<void> {
    await this.transport.request(
      ACP_METHODS.sessionLoad,
      {
        sessionId,
        cwd,
        mcpServers: [],
      },
      timeoutMs,
    );
  }

  async prompt(sessionId: string, text: string): Promise<AcpPromptResult> {
    const raw = await this.transport.request(ACP_METHODS.sessionPrompt, {
      sessionId,
      prompt: [{ type: "text", text }],
    });
    if (!isRecord(raw)) {
      return { stopReason: "end_turn" };
    }
    return {
      stopReason: readString(raw, "stopReason") ?? "end_turn",
    };
  }

  cancel(sessionId: string): void {
    this.transport.notify(ACP_METHODS.sessionCancel, { sessionId });
  }

  close(): void {
    this.transport.close();
  }

  private handleNotification(method: string, params: unknown): void {
    if (
      method !== ACP_METHODS.sessionUpdate ||
      !this.callbacks.onSessionUpdate
    ) {
      return;
    }
    if (!isRecord(params)) {
      return;
    }
    const sessionId = readString(params, "sessionId");
    const update = parseSessionUpdate(params["update"]);
    if (sessionId && update) {
      this.callbacks.onSessionUpdate(sessionId, update);
    }
  }

  private async handleRequest(
    method: string,
    params: unknown,
  ): Promise<unknown> {
    if (method === ACP_METHODS.sessionRequestPermission) {
      const parsed = parsePermissionRequest(params);
      if (!parsed) {
        return { outcome: { outcome: "cancelled" } };
      }
      if (this.callbacks.onPermissionRequest) {
        return await this.callbacks.onPermissionRequest(parsed);
      }
      return { outcome: { outcome: "cancelled" } };
    }
    throw new Error(`Unsupported client method: ${method}`);
  }
}
