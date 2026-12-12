import type { RexBlockId } from "./env.ts";

export function buildRexStartupContext(blockId: RexBlockId): string {
  return [
    "[numen/rex startup context]",
    `You are running inside Rex. Your terminal block id is: ${blockId}`,
    "Prefer the `rex` CLI for tabs, panes, send, capture, wait, and events.",
    "Act in this block unless the user names another session, tab, or pane.",
    "Do not spend turns discovering which pane you are in.",
  ].join("\n");
}

export function wrapPromptWithRexContext(params: {
  userText: string;
  context: string | null;
  alreadyInjected: boolean;
}): { text: string; injected: boolean } {
  if (!params.context || params.alreadyInjected) {
    return { text: params.userText, injected: params.alreadyInjected };
  }
  return {
    text: `${params.context}\n\n${params.userText}`,
    injected: true,
  };
}
