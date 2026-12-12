#!/usr/bin/env node
/**
 * Minimal ACP stdio agent for smoke tests.
 * Speaks newline-delimited JSON-RPC on stdout.
 */
import { createInterface } from "node:readline";

let nextNotify = 1;
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function notify(method, params) {
  send({ jsonrpc: "2.0", method, params });
}

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (typeof msg.method !== "string") return;
  const { id, method, params } = msg;

  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "fake-acp", version: "0.0.1" },
        agentCapabilities: {
          loadSession: false,
          session: { configOptions: {} },
        },
        authMethods: [],
      },
    });
    return;
  }

  if (method === "session/new") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        sessionId: "sess_fake",
        configOptions: [
          {
            id: "model",
            name: "Model",
            category: "model",
            type: "select",
            currentValue: "fake-1",
            options: [
              { value: "fake-1", name: "Fake One" },
              { value: "fake-2", name: "Fake Two" },
            ],
          },
          {
            id: "effort",
            name: "Effort",
            category: "thought_level",
            type: "select",
            currentValue: "low",
            options: [
              { value: "low", name: "Low" },
              { value: "high", name: "High" },
            ],
          },
        ],
      },
    });
    notify("session/update", {
      sessionId: "sess_fake",
      update: {
        sessionUpdate: "available_commands_update",
        availableCommands: [
          {
            name: "web",
            description: "Search the web",
            input: { hint: "query" },
          },
        ],
      },
    });
    return;
  }

  if (method === "session/set_config_option") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        configOptions: [
          {
            id: "model",
            name: "Model",
            category: "model",
            type: "select",
            currentValue: params.value,
            options: [
              { value: "fake-1", name: "Fake One" },
              { value: "fake-2", name: "Fake Two" },
            ],
          },
        ],
      },
    });
    return;
  }

  if (method === "session/prompt") {
    const sessionId = params.sessionId;
    notify("session/update", {
      sessionId,
      update: {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "pondering" },
      },
    });
    notify("session/update", {
      sessionId,
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "tc1",
        title: "list files",
        kind: "search",
        status: "completed",
        locations: [{ path: "/tmp" }],
        content: [
          {
            type: "content",
            content: { type: "text", text: "a.ts\nb.ts" },
          },
        ],
        rawOutput: { output: "a.ts\nb.ts" },
      },
    });
    notify("session/update", {
      sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "hello from fake\n" },
      },
    });
    send({
      jsonrpc: "2.0",
      id,
      result: { stopReason: "end_turn" },
    });
    return;
  }

  if (method === "session/cancel") {
    return;
  }

  if (id !== undefined) {
    send({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }
});
