import assert from "node:assert/strict";
import { JsonRpcError } from "../acp/transport.ts";
import {
  buildResumeArgv,
  formatConnectionError,
  isSessionId,
  type SessionAgentSpec,
  type SessionId,
} from "./session.ts";

function sessionId(value: string): SessionId {
  assert.ok(isSessionId(value));
  return value;
}

const baseAgent: SessionAgentSpec = {
  displayName: "claude",
  agentCommand: "claude-agent-acp",
  agentArgs: [],
  cwd: "/work",
  autoApprove: false,
  presetName: "claude",
  presetExtraArgs: [],
};

{
  const argv = buildResumeArgv({
    agent: baseAgent,
    sessionId: sessionId("sess-1"),
    execPath: "/bin/numen",
  });
  assert.deepEqual(argv, [
    "/bin/numen",
    "--resume",
    "sess-1",
    "--cwd",
    "/work",
    "claude",
  ]);
}

{
  const raw: SessionAgentSpec = {
    ...baseAgent,
    presetName: undefined,
    autoApprove: true,
    agentCommand: "npx",
    agentArgs: ["-y", "bridge"],
  };
  const argv = buildResumeArgv({
    agent: raw,
    sessionId: sessionId("abc"),
    execPath: "numen",
  });
  assert.deepEqual(argv, [
    "numen",
    "--resume",
    "abc",
    "--cwd",
    "/work",
    "--auto-approve",
    "--",
    "npx",
    "-y",
    "bridge",
  ]);
}

{
  const enoent = formatConnectionError({
    err: new Error("spawn ENOENT"),
    agentCommand: "missing",
    authMethods: [],
  });
  assert.equal(enoent.kind, "other");
  assert.match(enoent.message, /not found/);
}

{
  const auth = formatConnectionError({
    err: new JsonRpcError(-32000, "authentication required"),
    agentCommand: "claude-agent-acp",
    authMethods: [{ id: "browser", name: "Browser" }],
  });
  assert.equal(auth.kind, "auth");
  assert.match(auth.message, /Browser/);
}

console.log("session.test.ts ok");
