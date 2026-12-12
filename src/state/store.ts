import type {
  ParsedAvailableCommand,
  ParsedConfigOption,
  ParsedPermissionRequest,
  ParsedSessionUpdate,
} from "../acp/types.ts";
import type { AcpAuthMethod } from "../acp/client.ts";

export type AgentStatus =
  | "connecting"
  | "idle"
  | "working"
  | "blocked"
  | "done"
  | "error";
export type BlockedKind = "permission" | "auth";

export interface ToolCallItem {
  toolCallId: string;
  title: string;
  toolKind?: string;
  status: string;
  locations: string[];
  contentText?: string;
  rawOutputSummary?: string;
}

export interface ChatTurn {
  prompt: string;
  thoughts: string;
  tools: ToolCallItem[];
  reply: string;
  streaming: boolean;
}

export interface SystemNotice {
  id: number;
  text: string;
  kind: "info" | "error" | "success";
}

export interface AppState {
  agentName: string;
  sessionId: string;
  status: AgentStatus;
  blockedKind: BlockedKind;
  statusMessage: string;
  turns: ChatTurn[];
  notices: SystemNotice[];
  draft: string;
  pendingPermission: ParsedPermissionRequest | null;
  authMethods: AcpAuthMethod[];
  errorMessage: string | null;
  diagnostics: string[];
  diagnosticsLimit: number;
  showThoughts: boolean;
  availableCommands: ParsedAvailableCommand[];
  configOptions: ParsedConfigOption[];
  slashSelectedIndex: number;
}

export type StoreListener = (state: AppState) => void;

export class AppStore {
  readonly state: AppState;
  private readonly listeners: StoreListener[] = [];
  private noticeSeq = 0;

  constructor(
    agentName: string,
    options?: { showThoughts?: boolean; diagnosticsLimit?: number },
  ) {
    this.state = {
      agentName,
      sessionId: "",
      status: "connecting",
      blockedKind: "permission",
      statusMessage: "Initializing agent",
      turns: [],
      notices: [],
      draft: "",
      pendingPermission: null,
      authMethods: [],
      errorMessage: null,
      diagnostics: [],
      diagnosticsLimit: options?.diagnosticsLimit ?? 40,
      showThoughts: options?.showThoughts !== false,
      availableCommands: [],
      configOptions: [],
      slashSelectedIndex: 0,
    };
  }

  subscribe(listener: StoreListener): () => void {
    this.listeners.push(listener);
    return () => {
      const idx = this.listeners.indexOf(listener);
      if (idx !== -1) {
        this.listeners.splice(idx, 1);
      }
    };
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  setAuthMethods(methods: AcpAuthMethod[]): void {
    this.state.authMethods = methods;
    this.emit();
  }

  setShowThoughts(value: boolean): void {
    this.state.showThoughts = value;
    this.emit();
  }

  setConfigOptions(options: ParsedConfigOption[]): void {
    this.state.configOptions = options;
    this.emit();
  }

  setAvailableCommands(commands: ParsedAvailableCommand[]): void {
    this.state.availableCommands = commands;
    this.emit();
  }

  setConnected(agentName: string | undefined, sessionId: string): void {
    if (agentName) {
      this.state.agentName = agentName;
    }
    this.state.sessionId = sessionId;
    this.state.status = "idle";
    this.state.statusMessage = "";
    this.state.errorMessage = null;
    this.state.pendingPermission = null;
    this.emit();
  }

  beginReconnect(agentName: string): void {
    this.state.agentName = agentName;
    this.state.sessionId = "";
    this.state.status = "connecting";
    this.state.statusMessage = `Switching to ${agentName}...`;
    this.state.errorMessage = null;
    this.state.pendingPermission = null;
    this.state.availableCommands = [];
    this.state.configOptions = [];
    this.state.authMethods = [];
    this.emit();
  }

  setDraft(value: string): void {
    const prevSlash = this.state.draft.startsWith("/");
    this.state.draft = value;
    if (!value.startsWith("/")) {
      this.state.slashSelectedIndex = 0;
    } else if (!prevSlash) {
      this.state.slashSelectedIndex = 0;
    }
    if (this.state.status === "done") {
      this.state.status = "idle";
      this.state.statusMessage = "";
    }
    this.emit();
  }

  setSlashSelectedIndex(index: number): void {
    this.state.slashSelectedIndex = Math.max(0, index);
    this.emit();
  }

  markUserActivity(): void {
    if (this.state.status === "done") {
      this.state.status = "idle";
      this.state.statusMessage = "";
      this.emit();
    }
  }

  pushNotice(text: string, kind: SystemNotice["kind"] = "info"): void {
    this.noticeSeq += 1;
    this.state.notices.push({ id: this.noticeSeq, text, kind });
    if (this.state.notices.length > 40) {
      this.state.notices.shift();
    }
    this.emit();
  }

  clearTranscript(): void {
    this.state.turns = [];
    this.state.notices = [];
    this.state.errorMessage = null;
    if (this.state.status === "done" || this.state.status === "error") {
      this.state.status = "idle";
      this.state.statusMessage = "";
    }
    this.emit();
  }

  startTurn(prompt: string): void {
    this.state.turns.push({
      prompt,
      thoughts: "",
      tools: [],
      reply: "",
      streaming: true,
    });
    this.state.draft = "";
    this.state.slashSelectedIndex = 0;
    this.state.status = "working";
    this.state.statusMessage = "Thinking...";
    this.state.errorMessage = null;
    this.emit();
  }

  applySessionUpdate(update: ParsedSessionUpdate): void {
    const current = this.currentTurn();
    if (update.kind === "agent_message_chunk") {
      if (current) {
        current.reply += update.text;
      }
      if (
        this.state.status === "working" &&
        this.state.statusMessage === "Thinking..."
      ) {
        this.state.statusMessage = "Responding...";
      }
      this.emit();
      return;
    }

    if (update.kind === "agent_thought_chunk") {
      if (current) {
        current.thoughts += update.text;
      }
      if (
        this.state.status === "working" &&
        (this.state.statusMessage === "Thinking..." ||
          this.state.statusMessage === "")
      ) {
        this.state.statusMessage = "Reasoning...";
      }
      this.emit();
      return;
    }

    if (update.kind === "tool_call") {
      if (current) {
        const existing = current.tools.find(
          (t) => t.toolCallId === update.toolCallId,
        );
        if (existing) {
          existing.title = update.title;
          if (update.toolKind) existing.toolKind = update.toolKind;
          if (update.status) existing.status = update.status;
          if (update.locations.length > 0) {
            existing.locations = update.locations;
          }
          if (update.contentText) existing.contentText = update.contentText;
          if (update.rawOutputSummary) {
            existing.rawOutputSummary = update.rawOutputSummary;
          }
        } else {
          current.tools.push({
            toolCallId: update.toolCallId,
            title: update.title,
            toolKind: update.toolKind,
            status: update.status ?? "in_progress",
            locations: update.locations,
            contentText: update.contentText,
            rawOutputSummary: update.rawOutputSummary,
          });
        }
      }
      this.state.status = "working";
      this.state.statusMessage = update.title;
      this.emit();
      return;
    }

    if (update.kind === "tool_call_update") {
      if (current) {
        const existing = current.tools.find(
          (t) => t.toolCallId === update.toolCallId,
        );
        if (existing) {
          if (update.title) existing.title = update.title;
          if (update.toolKind) existing.toolKind = update.toolKind;
          if (update.status) existing.status = update.status;
          if (update.locations) existing.locations = update.locations;
          if (update.contentText !== undefined) {
            existing.contentText = update.contentText;
          }
          if (update.rawOutputSummary !== undefined) {
            existing.rawOutputSummary = update.rawOutputSummary;
          }
        } else if (update.title) {
          current.tools.push({
            toolCallId: update.toolCallId,
            title: update.title,
            toolKind: update.toolKind,
            status: update.status ?? "in_progress",
            locations: update.locations ?? [],
            contentText: update.contentText,
            rawOutputSummary: update.rawOutputSummary,
          });
        }
      }
      if (update.status === "in_progress" && update.title) {
        this.state.status = "working";
        this.state.statusMessage = update.title;
      }
      this.emit();
      return;
    }

    if (update.kind === "available_commands_update") {
      this.state.availableCommands = update.availableCommands;
      this.emit();
      return;
    }

    if (update.kind === "config_option_update") {
      this.state.configOptions = update.configOptions;
      this.emit();
      return;
    }

    if (update.kind === "session_info_update" && update.title) {
      this.state.statusMessage = update.title;
      this.emit();
    }
  }

  finishTurn(stopReason: string): void {
    const current = this.currentTurn();
    if (current) {
      current.streaming = false;
    }
    this.state.pendingPermission = null;
    if (stopReason === "cancelled") {
      this.state.status = "idle";
      this.state.statusMessage = "";
    } else {
      const summary = current ? firstNonEmptyLine(current.reply) : "";
      this.state.status = "done";
      this.state.statusMessage = summary || `Done (${stopReason})`;
    }
    this.emit();
  }

  setBlocked(request: ParsedPermissionRequest): void {
    this.state.pendingPermission = request;
    this.state.blockedKind = "permission";
    this.state.status = "blocked";
    this.state.statusMessage = request.title;
    this.emit();
  }

  setAuthBlocked(message: string, methods?: AcpAuthMethod[]): void {
    this.state.pendingPermission = null;
    this.state.blockedKind = "auth";
    this.state.status = "blocked";
    this.state.statusMessage = message;
    this.state.errorMessage = message;
    if (methods) {
      this.state.authMethods = methods;
    }
    this.emit();
  }

  pushDiagnostic(chunk: string): void {
    const rawLines = chunk.split(/\r?\n/);
    let changed = false;
    for (const raw of rawLines) {
      const line = raw.trim();
      if (line.length === 0) continue;
      this.state.diagnostics.push(line);
      while (this.state.diagnostics.length > this.state.diagnosticsLimit) {
        this.state.diagnostics.shift();
      }
      changed = true;
    }
    if (changed) {
      // Always emit so connecting/idle views can show live agent stderr.
      this.emit();
    }
  }

  clearBlocked(nextMessage?: string): void {
    this.state.pendingPermission = null;
    this.state.status = "working";
    this.state.statusMessage = nextMessage ?? "Working...";
    this.emit();
  }

  setCancelled(): void {
    const current = this.currentTurn();
    if (current) {
      current.streaming = false;
    }
    this.state.pendingPermission = null;
    this.state.status = "idle";
    this.state.statusMessage = "";
    this.emit();
  }

  setError(message: string): void {
    const current = this.currentTurn();
    if (current) {
      current.streaming = false;
    }
    this.state.pendingPermission = null;
    this.state.status = "error";
    this.state.statusMessage = message;
    this.state.errorMessage = message;
    this.emit();
  }

  clearError(): void {
    this.state.errorMessage = null;
    if (this.state.status === "error") {
      this.state.status = this.state.sessionId ? "idle" : "connecting";
      this.state.statusMessage = "";
    }
    this.emit();
  }

  configByCategory(category: string): ParsedConfigOption | undefined {
    return this.state.configOptions.find((opt) => opt.category === category);
  }

  private currentTurn(): ChatTurn | undefined {
    if (this.state.turns.length === 0) {
      return undefined;
    }
    return this.state.turns[this.state.turns.length - 1];
  }
}

function firstNonEmptyLine(text: string): string {
  const lines = text.split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return "";
}
