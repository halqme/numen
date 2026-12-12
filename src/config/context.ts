import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";

export interface AgentsMdFile {
  path: string;
  scope: "personal" | "project" | "nested";
  bytes: number;
  preview: string;
}

export interface DiscoveredSkill {
  name: string;
  description: string;
  path: string;
  source: string;
}

export interface DiscoveredPlugin {
  name: string;
  path: string;
  source: string;
}

const SKILL_DIR_CANDIDATES = [
  ".fx/skills",
  ".agents/skills",
  ".claude/skills",
  ".codex/skills",
  ".cursor/skills",
  ".numen/skills",
];

const PLUGIN_DIR_CANDIDATES = [
  ".fx/plugins",
  ".agents/plugins",
  ".claude/plugins",
  ".cursor/plugins",
  ".numen/plugins",
];

function safeReadUtf8(path: string, maxBytes = 64 * 1024): string | null {
  try {
    const st = statSync(path);
    if (!st.isFile() || st.size <= 0 || st.size > 64 * 1024 * 1024) {
      return null;
    }
    const buf = readFileSync(path);
    const slice = buf.subarray(0, Math.min(buf.length, maxBytes));
    return slice.toString("utf8");
  } catch {
    return null;
  }
}

function firstParagraph(text: string): string {
  const lines = text.split(/\r?\n/);
  const body: string[] = [];
  let pastFrontmatter = !text.startsWith("---");
  for (const line of lines) {
    if (!pastFrontmatter) {
      if (line.trim() === "---" && body.length === 0) {
        continue;
      }
      if (line.trim() === "---") {
        pastFrontmatter = true;
        continue;
      }
      continue;
    }
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      if (body.length > 0) break;
      continue;
    }
    if (trimmed.startsWith("#")) {
      if (body.length > 0) break;
      continue;
    }
    body.push(trimmed);
    if (body.join(" ").length > 160) break;
  }
  const joined = body.join(" ").replace(/\s+/g, " ").trim();
  return joined.length > 160 ? `${joined.slice(0, 157)}...` : joined;
}

function parseSkillFrontmatter(
  text: string,
  fallbackName: string,
): {
  name: string;
  description: string;
} {
  if (!text.startsWith("---")) {
    return { name: fallbackName, description: firstParagraph(text) };
  }
  const end = text.indexOf("\n---", 3);
  if (end === -1) {
    return { name: fallbackName, description: firstParagraph(text) };
  }
  const fm = text.slice(3, end);
  let name = fallbackName;
  let description = "";
  for (const line of fm.split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1]?.toLowerCase();
    const value = (m[2] ?? "").trim().replace(/^["']|["']$/g, "");
    if (key === "name" && value) name = value;
    if (key === "description" && value) description = value;
  }
  if (!description) {
    description = firstParagraph(text.slice(end + 4));
  }
  return { name, description };
}

function collectSkillDirs(cwd: string): Array<{ dir: string; source: string }> {
  const out: Array<{ dir: string; source: string }> = [];
  const seen = new Set<string>();
  const add = (dir: string, source: string) => {
    const abs = resolve(dir);
    if (seen.has(abs) || !existsSync(abs)) return;
    try {
      if (!statSync(abs).isDirectory()) return;
    } catch {
      return;
    }
    seen.add(abs);
    out.push({ dir: abs, source });
  };

  for (const rel of SKILL_DIR_CANDIDATES) {
    add(join(cwd, rel), `project:${rel}`);
  }
  add(join(homedir(), ".fx", "skills"), "user:~/.fx/skills");
  add(join(homedir(), ".agents", "skills"), "user:~/.agents/skills");
  add(join(homedir(), ".claude", "skills"), "user:~/.claude/skills");
  add(join(homedir(), ".numen", "skills"), "user:~/.numen/skills");
  return out;
}

function collectPluginDirs(
  cwd: string,
): Array<{ dir: string; source: string }> {
  const out: Array<{ dir: string; source: string }> = [];
  const seen = new Set<string>();
  const add = (dir: string, source: string) => {
    const abs = resolve(dir);
    if (seen.has(abs) || !existsSync(abs)) return;
    try {
      if (!statSync(abs).isDirectory()) return;
    } catch {
      return;
    }
    seen.add(abs);
    out.push({ dir: abs, source });
  };

  for (const rel of PLUGIN_DIR_CANDIDATES) {
    add(join(cwd, rel), `project:${rel}`);
  }
  add(join(homedir(), ".fx", "plugins"), "user:~/.fx/plugins");
  add(join(homedir(), ".agents", "plugins"), "user:~/.agents/plugins");
  add(join(homedir(), ".numen", "plugins"), "user:~/.numen/plugins");
  return out;
}

export function discoverSkills(cwd: string): DiscoveredSkill[] {
  const skills: DiscoveredSkill[] = [];
  const seenNames = new Set<string>();

  for (const { dir, source } of collectSkillDirs(cwd)) {
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      const skillDir = join(dir, entry);
      let skillFile = join(skillDir, "SKILL.md");
      try {
        const st = statSync(skillDir);
        if (st.isFile() && entry.endsWith(".md")) {
          skillFile = skillDir;
        } else if (!st.isDirectory() || !existsSync(skillFile)) {
          continue;
        }
      } catch {
        continue;
      }
      const text = safeReadUtf8(skillFile);
      if (!text) continue;
      const fallback = basename(skillDir, ".md");
      const meta = parseSkillFrontmatter(text, fallback);
      const key = meta.name.toLowerCase();
      if (seenNames.has(key)) continue;
      seenNames.add(key);
      skills.push({
        name: meta.name,
        description: meta.description || "(no description)",
        path: skillFile,
        source,
      });
    }
  }

  skills.sort((a, b) => a.name.localeCompare(b.name));
  return skills;
}

export function readSkillBody(skill: DiscoveredSkill): string | null {
  return safeReadUtf8(skill.path, 128 * 1024);
}

export function discoverPlugins(cwd: string): DiscoveredPlugin[] {
  const plugins: DiscoveredPlugin[] = [];
  for (const { dir, source } of collectPluginDirs(cwd)) {
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      const path = join(dir, entry);
      try {
        if (!statSync(path).isDirectory()) continue;
      } catch {
        continue;
      }
      plugins.push({ name: entry, path, source });
    }
  }
  plugins.sort((a, b) => a.name.localeCompare(b.name));
  return plugins;
}

export function discoverAgentsMd(cwd: string): AgentsMdFile[] {
  const files: AgentsMdFile[] = [];
  const absCwd = resolve(cwd);
  const home = resolve(homedir());

  const personal = join(home, ".fx", "AGENTS.md");
  const personalAlt = join(home, ".numen", "AGENTS.md");
  for (const path of [personal, personalAlt]) {
    const text = safeReadUtf8(path, 8 * 1024);
    if (!text) continue;
    files.push({
      path,
      scope: "personal",
      bytes: Buffer.byteLength(text, "utf8"),
      preview: firstParagraph(text) || "(empty)",
    });
  }

  const root = join(absCwd, "AGENTS.md");
  const rootText = safeReadUtf8(root, 8 * 1024);
  if (rootText) {
    files.push({
      path: root,
      scope: "project",
      bytes: Buffer.byteLength(rootText, "utf8"),
      preview: firstParagraph(rootText) || "(empty)",
    });
  }

  files.push(...collectParentAgentsMd(absCwd, home));
  return files;
}

function collectParentAgentsMd(absCwd: string, home: string): AgentsMdFile[] {
  const files: AgentsMdFile[] = [];
  let dir = absCwd;
  const stopAt = dirname(home);
  while (dir !== home && dir !== stopAt && dir !== dirname(dir)) {
    if (dir === absCwd) {
      dir = dirname(dir);
      continue;
    }
    const candidate = join(dir, "AGENTS.md");
    const text = safeReadUtf8(candidate, 4 * 1024);
    if (text) {
      files.push({
        path: candidate,
        scope: "nested",
        bytes: Buffer.byteLength(text, "utf8"),
        preview: firstParagraph(text) || "(empty)",
      });
    }
    if (!dir.startsWith(home)) break;
    dir = dirname(dir);
  }
  return files;
}

export function formatContextReport(cwd: string): string[] {
  const lines: string[] = [];
  const agents = discoverAgentsMd(cwd);
  const skills = discoverSkills(cwd);
  const plugins = discoverPlugins(cwd);

  lines.push(`workspace: ${resolve(cwd)}`);
  lines.push("");
  lines.push(`AGENTS.md (${agents.length})`);
  if (agents.length === 0) {
    lines.push("  (none found)");
  } else {
    for (const file of agents) {
      const rel =
        file.scope === "personal"
          ? file.path.replace(homedir(), "~")
          : relative(cwd, file.path) || "AGENTS.md";
      lines.push(`  [${file.scope}] ${rel}  ${file.bytes}B`);
      lines.push(`    ${file.preview}`);
    }
  }

  lines.push("");
  lines.push(`Skills (${skills.length})`);
  if (skills.length === 0) {
    lines.push(
      "  (none found — look in .fx/skills, .agents/skills, ~/.fx/skills, …)",
    );
  } else {
    for (const skill of skills.slice(0, 30)) {
      lines.push(`  ${skill.name}  ← ${skill.source}`);
      lines.push(`    ${skill.description}`);
    }
    if (skills.length > 30) {
      lines.push(`  …and ${skills.length - 30} more`);
    }
  }

  lines.push("");
  lines.push(`Plugins (${plugins.length})`);
  if (plugins.length === 0) {
    lines.push("  (none found)");
  } else {
    for (const plugin of plugins.slice(0, 30)) {
      lines.push(`  ${plugin.name}  ← ${plugin.source}`);
    }
  }

  return lines;
}
