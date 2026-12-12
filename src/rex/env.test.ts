import assert from "node:assert/strict";
import {
  allowOutsideRex,
  assertRexForMode,
  modeRequiresRex,
  readRexBlock,
} from "./env.ts";

{
  assert.equal(readRexBlock({}), undefined);
  assert.equal(readRexBlock({ REX_BLOCK: "" }), undefined);
  assert.equal(readRexBlock({ REX_BLOCK: "  " }), undefined);
  assert.equal(readRexBlock({ REX_BLOCK: "block:abc" }), "block:abc");
}

{
  assert.equal(allowOutsideRex({}), false);
  assert.equal(allowOutsideRex({ NUMEN_ALLOW_OUTSIDE_REX: "1" }), true);
  assert.equal(allowOutsideRex({ NUMEN_ALLOW_OUTSIDE_REX: "0" }), false);
}

{
  assert.equal(modeRequiresRex("run"), true);
  assert.equal(modeRequiresRex("help"), false);
  assert.equal(modeRequiresRex("list"), false);
  assert.equal(modeRequiresRex("install"), false);
}

{
  const denied = assertRexForMode("run", {});
  assert.equal(denied.ok, false);
  if (!denied.ok) {
    assert.match(denied.message, /REX_BLOCK/);
  }

  const allowed = assertRexForMode("run", { REX_BLOCK: "block:1" });
  assert.equal(allowed.ok, true);
  if (allowed.ok) {
    assert.equal(allowed.blockId, "block:1");
  }

  const override = assertRexForMode("run", { NUMEN_ALLOW_OUTSIDE_REX: "1" });
  assert.equal(override.ok, true);

  const helpOk = assertRexForMode("help", {});
  assert.equal(helpOk.ok, true);

  const installOk = assertRexForMode("install", {});
  assert.equal(installOk.ok, true);
}

console.log("env.test.ts ok");
