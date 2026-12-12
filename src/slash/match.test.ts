import assert from "node:assert/strict";
import { rankSlashMatches } from "./match.ts";

const cmds = [
  { name: "model", description: "Choose model" },
  { name: "effort", description: "Reasoning effort" },
  { name: "provider", description: "Choose provider" },
  { name: "help", description: "Show help" },
];

{
  const ranked = rankSlashMatches(
    cmds,
    "mdl",
    (c) => c.name,
    (c) => c.description,
  );
  assert.equal(ranked[0]?.item.name, "model");
}

{
  const ranked = rankSlashMatches(cmds, "model", (c) => c.name);
  assert.equal(ranked[0]?.score, 0);
  assert.equal(ranked[0]?.item.name, "model");
}

{
  const ranked = rankSlashMatches(cmds, "eff", (c) => c.name);
  assert.equal(ranked[0]?.item.name, "effort");
}

{
  const ranked = rankSlashMatches(cmds, "prov", (c) => c.name);
  assert.equal(ranked[0]?.item.name, "provider");
}

console.log("match.test.ts ok");
