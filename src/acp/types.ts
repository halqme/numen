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
  sessionNew: "session/new",
  sessionLoad: "session/load",
  sessionPrompt: "session/prompt",
  sessionCancel: "session/cancel",
  sessionUpdate: "session/update",
  sessionRequestPermission: "session/request_permission",
} as const;

export type JsonRpcId = number | string;

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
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
    }
  | {
      kind: "tool_call_update";
      toolCallId: string;
      title?: string;
      toolKind?: string;
      status?: string;
      locations?: string[];
    }
  | { kind: "session_info_update"; title?: string }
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
