# claude-team

A local web messenger for chatting 1:1 with Claude personas (Bartek, developer; Kasia, QA). Each persona is a headless
`claude -p` run with its own system prompt, tools and memory. Design:
[`Docs/superpowers/specs/2026-12-16-claude-team-messenger-design.md`](../../Docs/superpowers/specs/2026-12-16-claude-team-messenger-design.md).

## Prerequisites

- Node >= 24 (the server runs TypeScript directly).
- A logged-in `claude` CLI on `PATH` (run `claude` once and sign in). No API key and no Anthropic SDK are used.

## Run

```
cd tools/claude-team
npm install
npm run ui:build
npm start -- --repo ../..
```

The server prints `claude-team: http://127.0.0.1:4870` and binds to `127.0.0.1` only. Open that URL in a browser.
Every `/api` call and the WebSocket need a per-start token (embedded in the served page) and a same-origin `Origin`.

Options: `--repo <path>` (default: the enclosing git repo), `--port` (default 4870), `--state <dir>`,
`--context-window` (default 200000), `--compact-at` (default 0.7; backend-triggered `/compact` at that fraction of the
window, logged in the channel as a status message), `--turn-timeout-min` (default 20; a turn running longer is
killed, with its whole process tree, and reported in the channel).

Environment: `CLAUDE_BIN` overrides the `claude` executable.

> Windows: `CLAUDE_BIN` must point at a real executable (e.g. `claude.exe`). Spawning uses `shell: false`, so
> `claude.cmd` shims do not work.

## Where state lives

Outside the repo, in `~/.claude-team/<repo-id>/`: `channels/` (message logs), `sessions.json` (persona session ids),
`memory/` (agreements), `notes.json` (queued one-line notes about decided agreements, delivered with the persona's next
turn) and `run/` (generated MCP configs and prompt files). Persona definitions live in the
repo under `personas/`.

## Subscription limits

Personas run your own `claude` CLI, so every turn counts against your Claude subscription limits, the same as if you
typed it yourself. Opus personas with high effort use them quickly.

## Slice 1 scope and limits

- Direct channels only (`dm-<persona>`). No ticket channels, no persona-to-persona chat.
- Persona edits land in the **current working tree** of `--repo`, because worktree isolation arrives with ticket
  channels. Bartek can `git add` and `git commit` onto the current branch of `--repo`. Personas cannot push (no `git push`, `gh` or network tools).
- Personas only *propose* agreements. A proposal is stored when it is made and takes effect (reaches the persona's
  system prompt) once you accept it in the UI.
- The "a persona cannot accept its own agreement" boundary holds at the tool-permission level only: personas get just
  the propose tool, not the decide endpoint. A persona able to run arbitrary code could still call the local API.

## Adding a persona

Create `personas/<id>.md` with YAML frontmatter and two sections:

```
---
id: dana
name: Dana
role: Reviewer
model: opus            # CLI --model
effort: high           # low | medium | high | xhigh | max
tools: [Read, Grep, Glob, "Bash(git diff:*)"]   # each entry is an --allowedTools value
uses: [Docs/ai-harness/00-system-instructions.md] # pointers to harness parts, never copies
traits:
  plan: per-unit             # none | per-unit
  selfReview: checklist      # none | checklist | full-reviewer
  tests: gates               # gates | edge-cases
  asksWhen: blocked          # blocked | any-ambiguity
  turnsPerTask: 20           # positive integer
  maxActiveTickets: 5        # positive integer (unused in slice 1)
compact_focus:
  keep: [current plan step]
  drop: [raw tool output]
---

## Character
...
## Duties
...
```

Restart the server to pick it up; the persona gets a `dm-<id>` channel.

## Tests

`npm test` and `npm run typecheck`.
