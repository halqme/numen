/**
 * Rex presence for numen. Inside a Rex terminal block, Rex sets REX_BLOCK.
 * Outside Rex, interactive/agent modes must exit.
 */

type EnvMap = Record<string, string | undefined>;

export function readRexBlock(env: EnvMap = process.env): string | undefined {
  const value = env["REX_BLOCK"];
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function allowOutsideRex(env: EnvMap = process.env): boolean {
  return env["NUMEN_ALLOW_OUTSIDE_REX"] === "1";
}

export type RexGateMode = "run" | "list" | "help" | "install";

/** Modes that work without Rex (no agent session). */
export function modeRequiresRex(mode: RexGateMode): boolean {
  return mode === "run";
}

export function assertRexForMode(
  mode: RexGateMode,
  env: EnvMap = process.env,
): { ok: true; blockId?: string } | { ok: false; message: string } {
  if (!modeRequiresRex(mode)) {
    return { ok: true, blockId: readRexBlock(env) };
  }
  if (allowOutsideRex(env)) {
    return { ok: true, blockId: readRexBlock(env) };
  }
  const blockId = readRexBlock(env);
  if (blockId) {
    return { ok: true, blockId };
  }
  return {
    ok: false,
    message:
      "numen only runs inside Rex (REX_BLOCK is unset).\n" +
      "Open a Rex terminal and run numen there, or run: numen install",
  };
}
