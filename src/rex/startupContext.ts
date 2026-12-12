/**
 * ACP stand-in for Rex's agent startup hooks (`rex skill setup`).
 * Injected into the first prompt of each attached session, unconditionally
 * when REX_BLOCK is present.
 */

export function buildRexStartupContext(blockId: string): string {
  return [
    "[numen/rex startup context]",
    `You are running inside Rex. Your terminal block id is: ${blockId}`,
    "Prefer the `rex` CLI for tabs, panes, send, capture, wait, and events.",
    "Act in this block unless the user names another session, tab, or pane.",
    "Do not spend turns discovering which pane you are in.",
  ].join("\n");
}

export function wrapPromptWithRexContext(
  userText: string,
  context: string | null,
  alreadyInjected: boolean,
): { text: string; injected: boolean } {
  if (!context || alreadyInjected) {
    return { text: userText, injected: alreadyInjected };
  }
  return {
    text: `${context}\n\n${userText}`,
    injected: true,
  };
}
