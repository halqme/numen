# numen

Thin ACP client that lives inside Rex.

Launching Rex is launching an ADE.

## Install

Not yet.

## Usage

```sh
# Start a session with Claude Code
numen claude

# Or with another harness
numen agy
numen codex
```

`numen` opens a Claude Code-like TUI inside a Rex block.  
The actual agent runs as a normal process; the TUI just talks to it over ACP.

## What it does

- Chat UI in the terminal
- Permission prompts in the TUI (and reports `blocked` via OSC 7501)
- Session persistence and resume left entirely to Rex (OSC 7577)
- No built-in diff viewer. Use `git` or let the agent print one.

## Why

ACP clients and multiplexer primitives map almost 1:1.  
So instead of building another standalone ADE, melt the client into Rex.

The harness (Claude Code, agy, Codex, etc.) becomes a swappable part.  
Constants stay in the multiplexer.

## Status

Design stage. No implementation yet.
