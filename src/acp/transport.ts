import { type ChildProcess, spawn } from "node:child_process";
import type { JsonRpcErrorObject, JsonRpcId } from "./types.ts";

export class JsonRpcError extends Error {
  readonly code: number;
  readonly data: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(`JSON-RPC error ${code}: ${message}`);
    this.code = code;
    this.data = data;
  }
}

export interface TransportHandlers {
  onNotification?: (method: string, params: unknown) => void;
  onRequest?: (
    id: JsonRpcId,
    method: string,
    params: unknown,
  ) => Promise<unknown>;
  onStderr?: (chunk: string) => void;
  onExit?: (code: number | null, signal: string | null) => void;
  onProtocolError?: (error: Error) => void;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonRpcId(value: unknown): value is JsonRpcId {
  return typeof value === "number" || typeof value === "string";
}

export class StdioJsonRpcTransport {
  private readonly child: ChildProcess;
  private readonly handlers: TransportHandlers;
  private readonly pending = new Map<string, PendingRequest>();
  private nextId = 1;
  private buffer = "";
  private closed = false;

  constructor(
    command: string,
    args: string[],
    cwd: string,
    handlers: TransportHandlers,
  ) {
    this.handlers = handlers;
    this.child = spawn(command, args, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdout = this.child.stdout;
    const stderr = this.child.stderr;
    if (!stdout || !stderr || !this.child.stdin) {
      throw new Error("Failed to open stdio pipes for agent process");
    }

    stdout.on("data", (chunk: Buffer) => {
      this.onStdoutChunk(chunk.toString("utf8"));
    });

    stderr.on("data", (chunk: Buffer) => {
      if (this.handlers.onStderr) {
        this.handlers.onStderr(chunk.toString("utf8"));
      }
    });

    this.child.on("error", (err: Error) => {
      this.failAllPending(err);
      if (this.handlers.onProtocolError) {
        this.handlers.onProtocolError(err);
      }
    });

    this.child.on("close", (code: number | null, signal: string | null) => {
      this.closed = true;
      this.failAllPending(
        new Error(
          `Agent process exited (code=${String(code)}, signal=${String(signal)})`,
        ),
      );
      if (this.handlers.onExit) {
        this.handlers.onExit(code, signal);
      }
    });
  }

  request(
    method: string,
    params: unknown,
    timeoutMs?: number,
  ): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new Error("Transport is closed"));
    }
    const id = this.nextId++;
    const key = String(id);
    return new Promise<unknown>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (timeoutMs !== undefined && timeoutMs > 0) {
        timer = setTimeout(() => {
          if (this.pending.delete(key)) {
            reject(
              new Error(
                `ACP request '${method}' timed out after ${Math.round(timeoutMs / 1000)}s`,
              ),
            );
          }
        }, timeoutMs);
      }
      this.pending.set(key, {
        resolve: (value) => {
          if (timer !== undefined) clearTimeout(timer);
          resolve(value);
        },
        reject: (reason) => {
          if (timer !== undefined) clearTimeout(timer);
          reject(reason);
        },
      });
      this.writeMessage({
        jsonrpc: "2.0",
        id,
        method,
        params,
      });
    });
  }

  notify(method: string, params: unknown): void {
    if (this.closed) {
      return;
    }
    this.writeMessage({
      jsonrpc: "2.0",
      method,
      params,
    });
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    const stdin = this.child.stdin;
    if (stdin && stdin.writable) {
      stdin.end();
    }
    if (!this.child.killed) {
      this.child.kill("SIGTERM");
    }
  }

  private writeMessage(payload: Record<string, unknown>): void {
    const stdin = this.child.stdin;
    if (!stdin || !stdin.writable) {
      return;
    }
    stdin.write(JSON.stringify(payload) + "\n");
  }

  private onStdoutChunk(text: string): void {
    this.buffer += text;
    let newlineIndex = this.buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const rawLine = this.buffer.slice(0, newlineIndex).trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (rawLine.length > 0) {
        this.handleLine(rawLine);
      }
      newlineIndex = this.buffer.indexOf("\n");
    }
  }

  private handleLine(line: string): void {
    // Ignore non-JSON preamble/noise lines (e.g. npx banners) on stdout and route to diagnostics
    if (!line.startsWith("{")) {
      if (this.handlers.onStderr) {
        this.handlers.onStderr(line + "\n");
      }
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      if (this.handlers.onStderr) {
        this.handlers.onStderr(line + "\n");
      }
      return;
    }

    if (!isRecord(parsed)) {
      return;
    }

    const method = parsed["method"];
    const id = parsed["id"];

    // Response to an outbound request
    if (typeof method !== "string" && isJsonRpcId(id)) {
      const key = String(id);
      const entry = this.pending.get(key);
      if (!entry) {
        return;
      }
      this.pending.delete(key);

      const errVal = parsed["error"];
      if (isRecord(errVal)) {
        const code =
          typeof errVal["code"] === "number" ? errVal["code"] : -32000;
        const message =
          typeof errVal["message"] === "string"
            ? errVal["message"]
            : "Unknown error";
        const errObj: JsonRpcErrorObject = {
          code,
          message,
          data: errVal["data"],
        };
        entry.reject(
          new JsonRpcError(errObj.code, errObj.message, errObj.data),
        );
      } else {
        entry.resolve(parsed["result"]);
      }
      return;
    }

    // Inbound request from agent (has both method and id)
    if (typeof method === "string" && isJsonRpcId(id)) {
      this.handleInboundRequest(id, method, parsed["params"]);
      return;
    }

    // Inbound notification from agent (method only, no id)
    if (typeof method === "string") {
      if (this.handlers.onNotification) {
        this.handlers.onNotification(method, parsed["params"]);
      }
    }
  }

  private handleInboundRequest(
    id: JsonRpcId,
    method: string,
    params: unknown,
  ): void {
    const handler = this.handlers.onRequest;
    if (!handler) {
      this.writeMessage({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
      return;
    }

    handler(id, method, params).then(
      (result) => {
        this.writeMessage({
          jsonrpc: "2.0",
          id,
          result,
        });
      },
      (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        this.writeMessage({
          jsonrpc: "2.0",
          id,
          error: { code: -32000, message },
        });
      },
    );
  }

  private failAllPending(err: Error): void {
    for (const entry of this.pending.values()) {
      entry.reject(err);
    }
    this.pending.clear();
  }
}
