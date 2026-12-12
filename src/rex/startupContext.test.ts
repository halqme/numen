import assert from "node:assert/strict";
import { readRexBlock } from "./env.ts";
import {
  buildRexStartupContext,
  wrapPromptWithRexContext,
} from "./startupContext.ts";

{
  const blockId = readRexBlock({ REX_BLOCK: "block:01abc" });
  assert.ok(blockId);
  const ctx = buildRexStartupContext(blockId);
  assert.match(ctx, /block:01abc/);
  assert.match(ctx, /Rex/);
  assert.match(ctx, /rex/);
}

{
  const ctx = "CTX";
  const first = wrapPromptWithRexContext({
    userText: "hello",
    context: ctx,
    alreadyInjected: false,
  });
  assert.equal(first.injected, true);
  assert.equal(first.text, "CTX\n\nhello");

  const second = wrapPromptWithRexContext({
    userText: "again",
    context: ctx,
    alreadyInjected: true,
  });
  assert.equal(second.injected, true);
  assert.equal(second.text, "again");

  const none = wrapPromptWithRexContext({
    userText: "plain",
    context: null,
    alreadyInjected: false,
  });
  assert.equal(none.injected, false);
  assert.equal(none.text, "plain");
}

console.log("startupContext.test.ts ok");
