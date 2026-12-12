import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bootLuaSource,
  ensureRequireInInitLua,
  installRexHooks,
  numenLuaSource,
} from "./install.ts";

{
  const src = numenLuaSource();
  assert.match(src, /resume\.trust\.numen/);
  assert.match(src, /numen\.open/);
  assert.match(src, /command = \{ "numen" \}/);
}

{
  const src = bootLuaSource();
  assert.match(src, /session_created/);
  assert.match(src, /numen/);
}

{
  const empty = ensureRequireInInitLua("");
  assert.match(empty, /numen:managed:begin/);
  assert.match(empty, /require\("numen"\)/);

  const withOther = ensureRequireInInitLua('rex.bind("cmd+d", "pane.split")\n');
  assert.match(withOther, /pane\.split/);
  assert.match(withOther, /require\("numen"\)/);

  const already = ensureRequireInInitLua('require("numen")\n');
  assert.equal(already, 'require("numen")\n');

  const managed = ensureRequireInInitLua(
    "-- numen:managed:begin\nrequire(\"old\")\n-- numen:managed:end\n",
  );
  assert.match(managed, /require\("numen"\)/);
  assert.doesNotMatch(managed, /require\("old"\)/);
}

{
  const root = mkdtempSync(join(tmpdir(), "numen-install-"));
  try {
    const paths = {
      rexConfigDir: join(root, "rex"),
      initLua: join(root, "rex", "init.lua"),
      numenLua: join(root, "rex", "numen.lua"),
      bootLua: join(root, "rex", "numen-boot.lua"),
    };
    const first = installRexHooks(paths);
    assert.equal(first.initCreated, true);
    assert.equal(first.wroteInitLua, true);
    assert.match(readFileSync(paths.numenLua, "utf8"), /resume\.trust\.numen/);
    assert.match(readFileSync(paths.bootLua, "utf8"), /session_created/);
    assert.match(readFileSync(paths.initLua, "utf8"), /require\("numen"\)/);

    const second = installRexHooks(paths);
    assert.equal(second.initCreated, false);
    assert.equal(second.wroteInitLua, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

console.log("install.test.ts ok");
