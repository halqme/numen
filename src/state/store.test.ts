import assert from "node:assert/strict";
import { AppStore } from "./store.ts";

const store = new AppStore("claude", { showThoughts: true });

store.setConnected("claude-agent", "sess_1");
assert.equal(store.state.status, "idle");
assert.equal(store.state.sessionId, "sess_1");

store.startTurn("hello world that is quite long");
store.applySessionUpdate({ kind: "agent_thought_chunk", text: "thinking…" });
store.applySessionUpdate({ kind: "agent_message_chunk", text: "hi" });
store.applySessionUpdate({
  kind: "tool_call",
  toolCallId: "t1",
  title: "Read file",
  toolKind: "read",
  status: "completed",
  locations: ["/tmp/a.ts"],
  contentText: "export const x = 1",
  rawOutputSummary: undefined,
});
store.finishTurn("end_turn");

const turn = store.state.turns[0];
assert.ok(turn);
assert.equal(turn.thoughts, "thinking…");
assert.equal(turn.reply, "hi");
assert.equal(turn.tools[0]?.contentText, "export const x = 1");
assert.equal(store.state.status, "done");

store.pushDiagnostic("line one\nline two\n");
assert.ok(store.state.diagnostics.includes("line one"));
assert.ok(store.state.diagnostics.includes("line two"));

store.setAvailableCommands([
  { name: "web", description: "Search the web", inputHint: "query" },
]);
assert.equal(store.state.availableCommands.length, 1);

store.setAuthBlocked("auth required", [
  { id: "browser", name: "Browser login" },
]);
assert.equal(store.state.status, "blocked");
assert.equal(store.state.blockedKind, "auth");
assert.equal(store.state.authMethods[0]?.id, "browser");

console.log("store.test.ts ok");
