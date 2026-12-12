# numen

Thin ACP client that lives inside Rex.

Launching Rex is launching an ADE.

## Install

```sh
bun install
bun run build   # writes ./numen via scriptc
# Melt into Rex (resume.trust, palette action, session boot hook):
./numen install
rex config reload
rex do --all ~/.config/rex/numen-boot.lua   # open ADE on new sessions
# or for development:
bun run dev -- claude
```

`numen` only runs inside Rex (`REX_BLOCK`). Outside Rex it exits (except `list` / `help` / `install`). For local tests set `NUMEN_ALLOW_OUTSIDE_REX=1`.

## Usage

```sh
# Start with the configured default provider (inside Rex)
numen

# Or name a harness
numen claude
numen agy
numen codex

# Headless one-shot
numen --prompt "summarize this repo" claude

# List providers (* marks the default)
numen list

# Inject Rex melt-in (safe to re-run)
numen install
```

`numen` opens a Claude Code-like TUI inside a Rex block.  
The actual agent runs as a normal process; the TUI just talks to it over ACP.  
On the first prompt of each session it injects Rex startup context (`REX_BLOCK`) so the agent knows its pane without `rex skill setup`.

### Config (`~/.config/numen/config.json`)

```json
{
  "defaultAgent": "claude",
  "autoApprove": false,
  "showThoughts": true,
  "agents": {
    "my-agent": ["npx", "-y", "some-acp-bridge"]
  }
}
```

`defaultProvider` is accepted as an alias of `defaultAgent`. After `/provider <name>`, that name is saved as the default so plain `numen` launches it next time.

### Slash commands (Fx-inspired)

Type `/` to open the palette. Matching is Fx-style (case-insensitive, by words, by letters in order).

| Command                              | What it does                                  |
| ------------------------------------ | --------------------------------------------- |
| `/help`                              | List local + agent commands                   |
| `/provider` `/agent`                 | Switch ACP provider and save as default       |
| `/model`                             | Set model via ACP `session/set_config_option` |
| `/effort`                            | Set reasoning / thought level                 |
| `/settings`                          | Show or update numen settings                 |
| `/login`                             | Retry agent authentication                    |
| `/skills`                            | Browse / show / inject Agent Skills           |
| `/plugins`                           | List discovered plugins                       |
| `/agents` `/context`                 | AGENTS.md + skills/plugins discovery          |
| `/status` `/diagnostics` `/commands` | Inspect session / stderr / agent commands     |
| `/clear` `/quit`                     | Clear transcript / exit                       |

Agent-advertised commands from `available_commands_update` appear in the same palette and are forwarded as ordinary prompts (ACP slash-command convention).

Skills are discovered from Fx-compatible paths: `.fx/skills`, `.agents/skills`, `.claude/skills`, `~/.fx/skills`, and similar. `/skills use <name>` injects the skill body into the next prompt when the harness does not load skills itself.

## What it does

- Runs only inside Rex; exits when `REX_BLOCK` is missing
- Injects Rex startup context into the ACP session (hook equivalent)
- `numen install` writes Rex Lua: `resume.trust.numen`, `numen.open`, session boot listener
- Chat UI in the terminal (thoughts, wrapped prompts, tool results)
- Permission prompts in the TUI (and reports `blocked` via OSC 7501)
- Interactive auth recovery (`/login`, `a`, or method hotkeys)
- Session persistence and resume left entirely to Rex (OSC 7577)
- No built-in diff viewer. Use `git` or let the agent print one.

## Why

ACP clients and multiplexer primitives map almost 1:1.  
So instead of building another standalone ADE, melt the client into Rex.

The harness (Claude Code, agy, Codex, etc.) becomes a swappable part.  
Constants stay in the multiplexer.

## Status

Usable client. UX continues to track vercel-labs/fx where ACP allows.
