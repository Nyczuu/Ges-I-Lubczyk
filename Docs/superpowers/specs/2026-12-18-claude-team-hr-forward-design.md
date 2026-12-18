# Claude team: HR forwards a message — design

**Date:** 2026-12-18
**Status:** SHIPPED AS DESIGNED — see `forwardMessage` in `tools/claude-team/src/router.ts` and the `forward_message` tool in `tools/claude-team/src/mcp/server.ts`; this doc will not be kept in sync with them.

## Problem

The developer asked Hania (HR) to pass a research request to Rafał (R&D). She could not. `post_message` only
works in ticket, feedback and scouting channels, and no persona can write to another persona's direct chat. She
offered to forward anyway, because nothing in her prompt said she could not, and then guessed channel names that
do not exist.

The HR directory design (2026-12-18-claude-team-hr-directory-design.md) chose "point, don't forward". In practice,
the developer wants forwarding when he asks for it.

## Decision

**Tool `forward_message { persona, text }`.**
- Who can call it: HR only, and only from its own `dm-<hr>` channel, where the developer asks. The backend
  enforces this and returns 403 otherwise.
- Recipient: a loaded persona other than the HR persona itself. An unknown or self recipient returns 400.
- `text`: 1–4000 characters.

**What it does:**
- It posts the text into `dm-<recipient>` as a message by the HR persona, prefixed
  `Forwarded by <HR name> at the developer's request:`. The developer sees who sent what in that chat.
- It wakes the recipient with one turn in its own direct channel. The input is
  `[forwarded by <HR name> at the developer's request] <text>`. The recipient answers there, to the developer,
  the way it answers any direct message.
- It posts a status line in `dm-<hr>`: `Forwarded to <recipient name>.`
- The tool returns the recipient's id, so Hania can link `@<id>`.

**Hania's duties.** One sentence appended; the existing text stays verbatim:

> Forwards a message to another persona with `forward_message` only when the developer asks, links `@<id>` so he
> can follow the answer there, and never says something was sent unless a tool confirmed it.

**No loops.** Only HR holds the tool, and the recipient's answer goes to the developer, not back to Hania.

## Rejected

- **Opening `post_message` to direct channels.** That would let any persona write into any other persona's chat.
- **Prompt-only "stop offering".** The developer chose forwarding.

## Out of scope

- Forwarding by personas other than HR.
- Forwarding into ticket channels (the PM's job).
- Collecting the recipient's answer back into `dm-hania`.
