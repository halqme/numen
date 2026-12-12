import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const MARKER_BEGIN = "-- numen:managed:begin";
const MARKER_END = "-- numen:managed:end";
const REQUIRE_LINE = 'require("numen")';

export interface InstallPaths {
  rexConfigDir: string;
  initLua: string;
  numenLua: string;
  bootLua: string;
}

export function defaultInstallPaths(
  home: string = homedir(),
  env: Record<string, string | undefined> = process.env,
): InstallPaths {
  const xdg = env["XDG_CONFIG_HOME"];
  const configHome =
    typeof xdg === "string" && xdg.length > 0 ? xdg : join(home, ".config");
  const rexConfigDir = join(configHome, "rex");
  return {
    rexConfigDir,
    initLua: join(rexConfigDir, "init.lua"),
    numenLua: join(rexConfigDir, "numen.lua"),
    bootLua: join(rexConfigDir, "numen-boot.lua"),
  };
}

export function numenLuaSource(): string {
  return [
    'rex.set("resume.trust.numen", {',
    '  command = { "numen", "--resume", rex.match.uuid },',
    "  flags = {",
    '    ["--cwd"] = { "keep", values = 1 },',
    '    ["--auto-approve"] = "keep",',
    "  },",
    "})",
    "",
    "rex.action{",
    '  name = "numen.open",',
    '  title = "Open numen (ADE)",',
    "  run = function(ctx, args)",
    "    rex.session.new_window{",
    "      layout = rex.layout.block{",
    '        flavor = "com.superlogical.terminal.shell",',
    "        options = {",
    '          command = { "numen" },',
    '          shell = "none",',
    "        },",
    "      },",
    "    }",
    "  end,",
    "}",
    "",
  ].join("\n");
}

export function bootLuaSource(): string {
  return [
    'rex.on("session_created", function(ctx, ev)',
    "  rex.session.new_window{",
    "    layout = rex.layout.block{",
    '      flavor = "com.superlogical.terminal.shell",',
    "      options = {",
    '        command = { "numen" },',
    '        shell = "none",',
    "      },",
    "    },",
    "  }",
    "end)",
    "",
  ].join("\n");
}

export function ensureRequireInInitLua(existing: string): string {
  if (existing.includes(MARKER_BEGIN) && existing.includes(MARKER_END)) {
    const before = existing.slice(0, existing.indexOf(MARKER_BEGIN));
    const after = existing.slice(
      existing.indexOf(MARKER_END) + MARKER_END.length,
    );
    const block = `${MARKER_BEGIN}\n${REQUIRE_LINE}\n${MARKER_END}`;
    return `${before}${block}${after}`;
  }
  if (existing.includes(REQUIRE_LINE)) {
    return existing;
  }
  const trimmed = existing.replace(/\s+$/, "");
  const prefix = trimmed.length > 0 ? `${trimmed}\n\n` : "";
  return `${prefix}${MARKER_BEGIN}\n${REQUIRE_LINE}\n${MARKER_END}\n`;
}

export interface InstallResult {
  paths: InstallPaths;
  wroteNumenLua: boolean;
  wroteBootLua: boolean;
  wroteInitLua: boolean;
  initCreated: boolean;
}

export function installRexHooks(paths: InstallPaths = defaultInstallPaths()): InstallResult {
  mkdirSync(paths.rexConfigDir, { recursive: true });

  writeFileSync(paths.numenLua, numenLuaSource(), "utf8");
  writeFileSync(paths.bootLua, bootLuaSource(), "utf8");

  const initExists = existsSync(paths.initLua);
  const previous = initExists ? readFileSync(paths.initLua, "utf8") : "";
  const next = ensureRequireInInitLua(previous);
  const wroteInitLua = next !== previous;
  if (wroteInitLua) {
    mkdirSync(dirname(paths.initLua), { recursive: true });
    writeFileSync(paths.initLua, next, "utf8");
  }

  return {
    paths,
    wroteNumenLua: true,
    wroteBootLua: true,
    wroteInitLua,
    initCreated: !initExists && wroteInitLua,
  };
}

export function formatInstallReport(result: InstallResult): string {
  const lines = [
    "Installed Rex melt-in for numen:",
    `  ${result.paths.numenLua}`,
    `  ${result.paths.bootLua}`,
  ];
  if (result.initCreated) {
    lines.push(`  created ${result.paths.initLua} with require("numen")`);
  } else if (result.wroteInitLua) {
    lines.push(`  updated ${result.paths.initLua} with require("numen")`);
  } else {
    lines.push(`  ${result.paths.initLua} already requires numen`);
  }
  lines.push(
    "",
    "Reload Rex config:  rex config reload",
    "Auto-open ADE:      rex do --all " + result.paths.bootLua,
    "Palette action:     Open numen (ADE)",
  );
  return lines.join("\n") + "\n";
}
