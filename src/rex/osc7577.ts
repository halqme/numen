import { createHash } from "node:crypto";
import { isAbsolute, resolve } from "node:path";

function encodeBase64(value: string): string {
  return Buffer.from(value, "utf8").toString("base64");
}

function signOsc7577Body(body: string, token: string): string {
  return createHash("sha256").update(`${body}:${token}`).digest("hex");
}

/**
 * Normalizes argv[0] for OSC 7577: relative paths (e.g. "./numen") are rejected by
 * compliant terminals, so resolve any path containing a slash to an absolute path.
 */
export function normalizeExecutableForOsc7577(execArg: string): string {
  if (!execArg) {
    return "numen";
  }
  if (isAbsolute(execArg)) {
    return execArg;
  }
  if (execArg.includes("/") || execArg.includes("\\")) {
    return resolve(execArg);
  }
  return execArg;
}

export function formatOsc7577Resume(
  argv: string[],
  cwd: string,
  token: string,
  pid = process.pid,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const normalizedArgv = argv.slice();
  if (normalizedArgv.length > 0) {
    normalizedArgv[0] = normalizeExecutableForOsc7577(
      normalizedArgv[0] ?? "numen",
    );
  }
  const encodedArgv = normalizedArgv.map(encodeBase64).join(",");
  const encodedCwd = encodeBase64(resolve(cwd));
  const body = `pid=${pid}:time=${nowSec}:argv=${encodedArgv}:cwd=${encodedCwd}`;
  const mac = signOsc7577Body(body, token);
  return `\x1b]7577;${body}:mac=${mac}\x1b\\`;
}

export function formatOsc7577Clear(
  token: string,
  pid = process.pid,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const body = `pid=${pid}:time=${nowSec}:clear=1`;
  const mac = signOsc7577Body(body, token);
  return `\x1b]7577;${body}:mac=${mac}\x1b\\`;
}

export class Osc7577Reporter {
  private readonly token: string | undefined;
  private readonly writeFn: (seq: string) => void;

  constructor(
    token: string | undefined = process.env["OSC7577_TOKEN"],
    writeFn: (seq: string) => void = (seq) => process.stdout.write(seq),
  ) {
    this.token = token && token.length > 0 ? token : undefined;
    this.writeFn = writeFn;
  }

  reportResume(argv: string[], cwd: string): void {
    if (!this.token) {
      return;
    }
    this.writeFn(formatOsc7577Resume(argv, cwd, this.token));
  }

  clear(): void {
    if (!this.token) {
      return;
    }
    this.writeFn(formatOsc7577Clear(this.token));
  }
}
