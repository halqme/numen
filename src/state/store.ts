import type {
  ParsedPermissionRequest,
  ParsedSessionUpdate,
} from "../acp/types.ts";

export type AgentStatus =
  "connecting" | "idle" | "working" | "blocked" | "done" | "error";
export type BlockedKind = "permission" | "auth";

export interface ToolCallItem {
  toolCallId: string;
  title: string;
  toolKind?: string;
  status: string;
  locations: string[];
}

export interface ChatTurn {
  prompt: string;
  tools: ToolCallItem[];
  reply: string;
  streaming: boolean;
}

export interface AppState {
  agentName: string;
  sessionId: string;
  status: AgentStatus;
  blockedKind: BlockedKind;
  statusMessage: string;
  turns: ChatTurn[];
  draft: string;
  pendingPermission: ParsedPermissionRequest | null;
  errorMessage: string | null;
  diagnostics: string[];
}

export type StoreListener = (state: AppState) => void;

export class AppStore {
  readonly state: AppState;
  private readonly listeners: StoreListener[] = [];

  constructor(agentName: string) {
    this.state = {
      agentName,
      sessionId: "",
      status: "connecting",
      blockedKind: "permission",
      statusMessage: "Initializing agent",
      turns: [],
      draft: "",
      pendingPermission: null,
      errorMessage: null,
      diagnostics: [],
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

  setConnected(agentName: string | undefined, sessionId: string): void {
    if (agentName) {
      this.state.agentName = agentName;
    }
    this.state.sessionId = sessionId;
    this.state.status = "idle";
    this.state.statusMessage = "";
    this.emit();
  }

  setDraft(value: string): void {
    this.state.draft = value;
    if (this.state.status === "done") {
      this.state.status = "idle";
      this.state.statusMessage = "";
    }
    this.emit();
  }

  markUserActivity(): void {
    if (this.state.status === "done") {
      this.state.status = "idle";
      this.state.statusMessage = "";
      this.emit();
    }
  }

  startTurn(prompt: string): void {
    this.state.turns.push({
      prompt,
      tools: [],
      reply: "",
      streaming: true,
    });
    this.state.draft = "";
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

    if (update.kind === "tool_call") {
      if (current) {
        const existing = current.tools.find(
          (t) => t.toolCallId === update.toolCallId,
        );
        if (existing) {
          existing.title = update.title;
          if (update.toolKind) existing.toolKind = update.toolKind;
          if (update.status) existing.status = update.status;
          if (update.locations.length > 0)
            existing.locations = update.locations;
        } else {
          current.tools.push({
            toolCallId: update.toolCallId,
            title: update.title,
            toolKind: update.toolKind,
            status: update.status ?? "in_progress",
            locations: update.locations,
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
        } else if (update.title) {
          current.tools.push({
            toolCallId: update.toolCallId,
            title: update.title,
            toolKind: update.toolKind,
            status: update.status ?? "in_progress",
            locations: update.locations ?? [],
          });
        }
      }
      if (update.status === "in_progress" && update.title) {
        this.state.status = "working";
        this.state.statusMessage = update.title;
      }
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

  setAuthBlocked(message: string): void {
    this.state.pendingPermission = null;
    this.state.blockedKind = "auth";
    this.state.status = "blocked";
    this.state.statusMessage = message;
    this.state.errorMessage = message;
    this.emit();
  }

  pushDiagnostic(chunk: string): void {
    const rawLines = chunk.split(/\r?\n/);
    let changed = false;
    for (const raw of rawLines) {
      const line = raw.trim();
      if (line.length === 0) continue;
      this.state.diagnostics.push(line);
      if (this.state.diagnostics.length > 10) {
        this.state.diagnostics.shift();
      }
      changed = true;
    }
    if (
      changed &&
      (this.state.status === "connecting" || this.state.status === "error")
    ) {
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
