import { StdioJsonRpcTransport } from "./transport.ts";
import {
  ACP_METHODS,
  ACP_PROTOCOL_VERSION,
  type ParsedAvailableCommand,
  type ParsedConfigOption,
  type ParsedConfigSelectOption,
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
  supportsConfigOptions: boolean;
}

export interface AcpSessionResult {
  sessionId: string;
  configOptions: ParsedConfigOption[];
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

function summarizeRawOutput(rawOutput: unknown): string | undefined {
  if (rawOutput === undefined || rawOutput === null) {
    return undefined;
  }
  if (typeof rawOutput === "string") {
    const trimmed = rawOutput.trim();
    if (trimmed.length === 0) return undefined;
    return trimmed.length > 400 ? trimmed.slice(0, 397) + "..." : trimmed;
  }
  if (typeof rawOutput === "number" || typeof rawOutput === "boolean") {
    return String(rawOutput);
  }
  if (isRecord(rawOutput)) {
    const text =
      readString(rawOutput, "output") ??
      readString(rawOutput, "stdout") ??
      readString(rawOutput, "result") ??
      readString(rawOutput, "content");
    if (text) {
      const trimmed = text.trim();
      return trimmed.length > 400 ? trimmed.slice(0, 397) + "..." : trimmed;
    }
  }
  try {
    const text = JSON.stringify(rawOutput);
    return text.length > 200 ? text.slice(0, 197) + "..." : text;
  } catch {
    return undefined;
  }
}

function extractToolContentText(content: unknown): string | undefined {
  if (!Array.isArray(content)) {
    return undefined;
  }
  const parts: string[] = [];
  for (const item of content) {
    if (!isRecord(item)) continue;
    const type = readString(item, "type");
    if (type === "content") {
      const inner = item["content"];
      if (isRecord(inner) && readString(inner, "type") === "text") {
        const text = readString(inner, "text");
        if (text) parts.push(text);
      }
    } else if (type === "diff") {
      const path = readString(item, "path") ?? "file";
      const oldText = readString(item, "oldText") ?? "";
      const newText = readString(item, "newText") ?? "";
      const oldLines = oldText === "" ? 0 : oldText.split("\n").length;
      const newLines = newText === "" ? 0 : newText.split("\n").length;
      parts.push(`diff ${path} (~${oldLines}→${newLines} lines)`);
    } else if (type === "terminal") {
      const terminalId = readString(item, "terminalId") ?? "terminal";
      parts.push(`terminal:${terminalId}`);
    }
  }
  if (parts.length === 0) return undefined;
  const joined = parts.join("\n").trim();
  return joined.length > 800 ? joined.slice(0, 797) + "..." : joined;
}

function flattenSelectOptions(raw: unknown): ParsedConfigSelectOption[] {
  if (!Array.isArray(raw)) return [];
  const out: ParsedConfigSelectOption[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (Array.isArray(item["options"])) {
      for (const nested of item["options"]) {
        if (!isRecord(nested)) continue;
        const value = readString(nested, "value");
        const name = readString(nested, "name");
        if (value && name) {
          out.push({
            value,
            name,
            description: readString(nested, "description"),
          });
        }
      }
      continue;
    }
    const value = readString(item, "value");
    const name = readString(item, "name");
    if (value && name) {
      out.push({
        value,
        name,
        description: readString(item, "description"),
      });
    }
  }
  return out;
}

export function parseConfigOptions(raw: unknown): ParsedConfigOption[] {
  if (!Array.isArray(raw)) return [];
  const out: ParsedConfigOption[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = readString(item, "id");
    const name = readString(item, "name");
    if (!id || !name) continue;
    const typeRaw = readString(item, "type") ?? "select";
    const type =
      typeRaw === "select" || typeRaw === "boolean" ? typeRaw : "unknown";
    const currentValue = item["currentValue"];
    out.push({
      id,
      name,
      description: readString(item, "description"),
      category: readString(item, "category"),
      type,
      currentValue:
        typeof currentValue === "boolean" || typeof currentValue === "string"
          ? currentValue
          : String(currentValue ?? ""),
      options: flattenSelectOptions(item["options"]),
    });
  }
  return out;
}

function parseAvailableCommands(raw: unknown): ParsedAvailableCommand[] {
  if (!Array.isArray(raw)) return [];
  const out: ParsedAvailableCommand[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const name = readString(item, "name");
    const description = readString(item, "description");
    if (!name || !description) continue;
    let inputHint: string | undefined;
    const input = item["input"];
    if (isRecord(input)) {
      inputHint = readString(input, "hint");
    }
    out.push({ name, description, inputHint });
  }
  return out;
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
      contentText: extractToolContentText(raw["content"]),
      rawOutputSummary: summarizeRawOutput(raw["rawOutput"]),
    };
  }

  if (kind === "tool_call_update") {
    const toolCallId = readString(raw, "toolCallId");
    if (!toolCallId) {
      return null;
    }
    const hasLocations =
      raw["locations"] !== undefined && raw["locations"] !== null;
    const hasContent = raw["content"] !== undefined && raw["content"] !== null;
    const hasRawOutput =
      raw["rawOutput"] !== undefined && raw["rawOutput"] !== null;
    return {
      kind: "tool_call_update",
      toolCallId,
      title: readString(raw, "title"),
      toolKind: readString(raw, "kind"),
      status: readString(raw, "status"),
      locations: hasLocations ? readLocations(raw["locations"]) : undefined,
      contentText: hasContent
        ? extractToolContentText(raw["content"])
        : undefined,
      rawOutputSummary: hasRawOutput
        ? summarizeRawOutput(raw["rawOutput"])
        : undefined,
    };
  }

  if (kind === "session_info_update") {
    return {
      kind: "session_info_update",
      title: readString(raw, "title"),
    };
  }

  if (kind === "available_commands_update") {
    return {
      kind: "available_commands_update",
      availableCommands: parseAvailableCommands(raw["availableCommands"]),
    };
  }

  if (kind === "config_option_update") {
    return {
      kind: "config_option_update",
      configOptions: parseConfigOptions(raw["configOptions"]),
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
        clientCapabilities: {
          session: {
            configOptions: {
              boolean: {},
            },
          },
        },
        clientInfo: {
          name: "numen",
          version: "0.2.0",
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
    const supportsConfigOptions = Boolean(
      capabilities &&
      isRecord(capabilities["session"]) &&
      capabilities["session"]["configOptions"] !== undefined &&
      capabilities["session"]["configOptions"] !== null &&
      capabilities["session"]["configOptions"] !== false,
    );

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
      supportsConfigOptions,
    };
  }

  async authenticate(methodId: string, timeoutMs = 120_000): Promise<void> {
    await this.transport.request(
      ACP_METHODS.authenticate,
      { methodId },
      timeoutMs,
    );
  }

  async newSession(cwd: string, timeoutMs = 30_000): Promise<AcpSessionResult> {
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
    return {
      sessionId,
      configOptions: parseConfigOptions(raw["configOptions"]),
    };
  }

  async loadSession(
    sessionId: string,
    cwd: string,
    timeoutMs = 30_000,
  ): Promise<AcpSessionResult> {
    const raw = await this.transport.request(
      ACP_METHODS.sessionLoad,
      {
        sessionId,
        cwd,
        mcpServers: [],
      },
      timeoutMs,
    );
    return {
      sessionId,
      configOptions: isRecord(raw)
        ? parseConfigOptions(raw["configOptions"])
        : [],
    };
  }

  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string | boolean,
  ): Promise<ParsedConfigOption[]> {
    const params: Record<string, unknown> = {
      sessionId,
      configId,
      value,
    };
    if (typeof value === "boolean") {
      params["type"] = "boolean";
    }
    const raw = await this.transport.request(
      ACP_METHODS.sessionSetConfigOption,
      params,
    );
    if (!isRecord(raw)) {
      return [];
    }
    return parseConfigOptions(raw["configOptions"]);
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
