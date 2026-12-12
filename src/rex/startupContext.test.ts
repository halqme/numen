import assert from "node:assert/strict";
import {
  buildRexStartupContext,
  wrapPromptWithRexContext,
} from "./startupContext.ts";

{
  const ctx = buildRexStartupContext("block:01abc");
  assert.match(ctx, /block:01abc/);
  assert.match(ctx, /Rex/);
  assert.match(ctx, /rex/);
}

{
  const ctx = "CTX";
  const first = wrapPromptWithRexContext("hello", ctx, false);
  assert.equal(first.injected, true);
  assert.equal(first.text, "CTX\n\nhello");

  const second = wrapPromptWithRexContext("again", ctx, true);
  assert.equal(second.injected, true);
  assert.equal(second.text, "again");

  const none = wrapPromptWithRexContext("plain", null, false);
  assert.equal(none.injected, false);
  assert.equal(none.text, "plain");
}

console.log("startupContext.test.ts ok");
