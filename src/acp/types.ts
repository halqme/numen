import type {
  CancelNotification,
  InitializeRequest,
  InitializeResponse,
  LoadSessionRequest,
  NewSessionRequest,
  NewSessionResponse,
  PermissionOption,
  PermissionOptionKind,
  PromptRequest,
  PromptResponse,
  RequestPermissionOutcome,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionNotification,
  SessionUpdate,
  StopReason,
  ToolCall,
  ToolCallStatus,
  ToolCallUpdate,
  ToolKind,
} from "@agentclientprotocol/sdk";

export type {
  CancelNotification,
  InitializeRequest,
  InitializeResponse,
  LoadSessionRequest,
  NewSessionRequest,
  NewSessionResponse,
  PermissionOption,
  PermissionOptionKind,
  PromptRequest,
  PromptResponse,
  RequestPermissionOutcome,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionNotification,
  SessionUpdate,
  StopReason,
  ToolCall,
  ToolCallStatus,
  ToolCallUpdate,
  ToolKind,
};

export const ACP_PROTOCOL_VERSION = 1;

export const ACP_METHODS = {
  initialize: "initialize",
  authenticate: "authenticate",
  sessionNew: "session/new",
  sessionLoad: "session/load",
  sessionPrompt: "session/prompt",
  sessionCancel: "session/cancel",
  sessionSetConfigOption: "session/set_config_option",
  sessionSetMode: "session/set_mode",
  sessionUpdate: "session/update",
  sessionRequestPermission: "session/request_permission",
} as const;

export type JsonRpcId = number | string;

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface ParsedConfigSelectOption {
  value: string;
  name: string;
  description?: string;
}

export interface ParsedConfigOption {
  id: string;
  name: string;
  description?: string;
  category?: string;
  type: "select" | "boolean" | "unknown";
  currentValue: string | boolean;
  options: ParsedConfigSelectOption[];
}

export interface ParsedAvailableCommand {
  name: string;
  description: string;
  inputHint?: string;
}

export type ParsedSessionUpdate =
  | { kind: "agent_message_chunk"; text: string }
  | { kind: "agent_thought_chunk"; text: string }
  | {
      kind: "tool_call";
      toolCallId: string;
      title: string;
      toolKind?: string;
      status?: string;
      locations: string[];
      contentText?: string;
      rawOutputSummary?: string;
    }
  | {
      kind: "tool_call_update";
      toolCallId: string;
      title?: string;
      toolKind?: string;
      status?: string;
      locations?: string[];
      contentText?: string;
      rawOutputSummary?: string;
    }
  | { kind: "session_info_update"; title?: string }
  | {
      kind: "available_commands_update";
      availableCommands: ParsedAvailableCommand[];
    }
  | {
      kind: "config_option_update";
      configOptions: ParsedConfigOption[];
    }
  | { kind: "unknown"; sessionUpdate: string };

export interface ParsedPermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

export interface ParsedPermissionRequest {
  sessionId: string;
  toolCallId: string;
  title: string;
  toolKind?: string;
  locations: string[];
  rawInputSummary?: string;
  options: ParsedPermissionOption[];
}
