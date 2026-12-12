import assert from "node:assert/strict";
import { AppStore } from "../state/store.ts";
import { dispatchSlash, filterSlashCommands } from "./commands.ts";

const store = new AppStore("claude");
store.setConnected("claude", "sess");

const calls = {
  forwarded: [] as string[],
  switched: [] as string[],
  config: [] as Array<{ id: string; value: string | boolean }>,
  auth: [] as Array<string | undefined>,
  quit: 0,
};

const ctx = {
  store,
  cwd: process.cwd(),
  currentProvider: "claude",
  setConfigOption: async (configId: string, value: string | boolean) => {
    calls.config.push({ id: configId, value });
    store.setConfigOptions([
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: String(value),
        options: [
          { value: "fast", name: "Fast" },
          { value: "smart", name: "Smart" },
        ],
      },
      {
        id: "effort",
        name: "Effort",
        category: "thought_level",
        type: "select",
        currentValue: "high",
        options: [
          { value: "low", name: "Low" },
          { value: "high", name: "High" },
        ],
      },
    ]);
  },
  switchProvider: async (name: string) => {
    calls.switched.push(name);
  },
  authenticate: async (methodId?: string) => {
    calls.auth.push(methodId);
  },
  quit: () => {
    calls.quit += 1;
  },
  forwardPrompt: (text: string) => {
    calls.forwarded.push(text);
  },
};

{
  const ranked = filterSlashCommands(store, "/mdl");
  assert.ok(ranked.some((c) => c.name === "model"));
}

{
  const result = await dispatchSlash("/help", ctx);
  assert.equal(result.kind, "handled");
  assert.ok(store.state.notices.some((n) => n.text.includes("Slash commands")));
}

{
  store.setConfigOptions([
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: "fast",
      options: [
        { value: "fast", name: "Fast" },
        { value: "smart", name: "Smart" },
      ],
    },
  ]);
  const result = await dispatchSlash("/model smart", ctx);
  assert.equal(result.kind, "handled");
  assert.deepEqual(calls.config.at(-1), { id: "model", value: "smart" });
}

{
  store.setAvailableCommands([
    { name: "web", description: "Search", inputHint: "query" },
  ]);
  const result = await dispatchSlash("/web cats", ctx);
  assert.equal(result.kind, "forward");
  if (result.kind === "forward") {
    assert.equal(result.text, "/web cats");
  }
}

{
  const result = await dispatchSlash("/quit", ctx);
  assert.equal(result.kind, "quit");
}

console.log("commands.test.ts ok");
