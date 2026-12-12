type EnvMap = Record<string, string | undefined>;

export type RexBlockId = string & { readonly __brand: "RexBlockId" };

export type RexGateMode = "run" | "list" | "help" | "install";

export type RexGateResult =
  | { kind: "allowed"; blockId?: RexBlockId }
  | { kind: "denied"; message: string };

function isRexBlockId(value: string): value is RexBlockId {
  return value.length > 0 && value === value.trim();
}

export function readRexBlock(env: EnvMap = process.env): RexBlockId | undefined {
  const value = env["REX_BLOCK"];
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return isRexBlockId(trimmed) ? trimmed : undefined;
}

export function allowOutsideRex(env: EnvMap = process.env): boolean {
  return env["NUMEN_ALLOW_OUTSIDE_REX"] === "1";
}

export function modeRequiresRex(mode: RexGateMode): boolean {
  return mode === "run";
}

export function assertRexForMode(
  mode: RexGateMode,
  env: EnvMap = process.env,
): RexGateResult {
  if (!modeRequiresRex(mode)) {
    return { kind: "allowed", blockId: readRexBlock(env) };
  }
  if (allowOutsideRex(env)) {
    return { kind: "allowed", blockId: readRexBlock(env) };
  }
  const blockId = readRexBlock(env);
  if (blockId) {
    return { kind: "allowed", blockId };
  }
  return {
    kind: "denied",
    message:
      "numen only runs inside Rex (REX_BLOCK is unset).\n" +
      "Open a Rex terminal and run numen there, or run: numen install",
  };
}
