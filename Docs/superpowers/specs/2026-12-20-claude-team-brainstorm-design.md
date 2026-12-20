# Claude team: team brainstorm — design

**Date:** 2026-12-20
**Status:** SHIPPED AS DESIGNED — see `tools/claude-team/src/team/brainstorm-desk.ts`, `src/brainstorm/`, `src/state/brainstorm.ts`
and `ui/src/components/BrainstormCard.tsx` for current behavior; this doc will not be kept in sync with them. Plan in
`Docs/superpowers/plans/2026-12-20-claude-team-brainstorm.md`.

## Problem

Some topics have no obvious answer, and the developer wants the team to think them through together instead of
one persona guessing or the developer deciding alone. The first real case was the work view for the HR and AI
teams, where the developer said they did not know how it should work and asked for a team brainstorm.

Nothing today does this:

- **Ticket channels** move work through stages; they are not a place to weigh options before work exists.
- **A question to the developer** (`type: question`, `to: you`, usually `blocking: true`) stops the asking persona
  until the developer answers. The developer answers alone, even when the question deserves several views.
- **Scouting (`sc-NNN`) and training (`tr-NNN`)** are multi-persona sessions, but with a fixed HR-led crew and
  a persona-file card as the result.

## Decisions

### Shape (approach A, chosen by the developer)

A new session kind, **brainstorm**: channel `bs-NNN`, key `BS-NNN`. It is its own desk (`BrainstormDesk`), its own
state (`<state>/brainstorm/{sessions,cards}.json`) and its own cards, built on the same pattern as scouting and
training (member checks, a turn cap, one persona who talks to the developer, a card the developer decides).

### Who takes part

- **Ola (the PO; the persona with role `PO`)** leads: proposes the line-up, leads the discussion, writes the outcome.
  Only the lead addresses the developer.
- **Tomek (the TechLead; role `TechLead`)** is always a member.
- **Up to 4 more personas**, proposed by the lead and confirmed by the developer (see Line-up). Any persona may be
  one, including the persona that asked the question the session answers.
- **The developer** confirms the line-up and decides the outcome card.

A session cannot start without exactly one `PO` and one `TechLead` persona (`Conflict` naming the missing role).

### Outcome kinds

Every session has an `outcomeKind`, fixed when it opens, stored as a discriminated union so a later kind is one new
variant:

- **`ticket`**: the chosen option becomes a new ticket. Used for sessions the developer starts and for proposals
  made outside a ticket question.
- **`answer`**: the chosen option answers one open question to the developer in a ticket. Used when the session
  starts from that question.

Future kinds (a knowledge-base rule, an ADR, a training card) are out of scope here.

### Starting a session

Three ways in, all needing the developer's yes:

1. **The developer** starts one from the UI (a `new brainstorm` form in the brainstorms group of the channel list:
   topic 1-300 characters, optional context up to 2000) or `POST /api/brainstorms {"topic","context?"}`. Kind
   `ticket`.
2. **From an open question.** Every open persona question to the developer in a ticket channel (an
   `isOpenQuestionToYou` message not authored by `system`) gets a `brainstorm` button next to answering it. The
   topic defaults to the question text and may be edited. Kind `answer`, bound to that question's id, ticket and
   asker.
3. **A persona proposes.** Any persona may call `propose_brainstorm { topic, why, question?, members? }` from a
   ticket or direct channel. It posts a **proposal card** to the developer with the topic, the reason, and the
   suggested members (a hint for the lead, not a line-up). `question` is the id of the persona's own open question to
   the developer in the same ticket; with it the kind is `answer`, without it `ticket`. **start** opens the session,
   **decline** closes the card. At most one pending proposal per source channel; a new one supersedes it.

At most one live session per question. There is no global limit on live sessions: each one starts on the
developer's explicit yes.

### Phases

`lineup` → `ideas` → `discussion` → `proposed` → `closed`.

**Line-up.** The lead's first turn gets the topic, context and any suggested members, and calls
`set_lineup { members, why }` (lead only; Tomek is added automatically and need not be listed; up to 4 others). This
posts a **line-up card**: the members and why. The developer **confirms**, or **edits** by choosing the members
in the card (Ola and Tomek fixed), which confirms in the same step. Confirming sets the turn cap and starts the
ideas round.

**Ideas round (independent).** Every member, the lead included, gets one turn with the topic and context only, and
calls `submit_ideas { ideas: [{ title, text }] }` (0-5 ideas, title up to 80 characters, text up to 600; an empty
list is an explicit pass). Ideas go to the store, **not** to the channel. While the round runs:

- `post_message` into the session is refused for members (`submit_ideas first; the discussion starts when every
  member's ideas are in`).
- `read_channel` on the session shows only the topic and system lines, so nobody can read another member's ideas.
- A member whose ideas-round turn ends without `submit_ideas` is recorded as passed (checked in the router's
  end-of-turn `finally`, as `signalIdle` is for tickets).

When every member has submitted or passed, the system posts all ideas at once, grouped by author, and wakes the
lead to start the discussion.

**Discussion.** Normal team messages inside the session, as in training: each message wakes the persona it is
addressed to; only the lead may address the developer; the developer's messages go to the lead. The lead decides
who speaks and when the discussion is done.

**Outcome.** The lead ends the session with exactly one of:

- **`propose_outcome`**: the outcome card (below). A new card supersedes the pending one.
- **`close_brainstorm { reason }`**: no outcome (`No outcome: <reason>`). No note is written.

The lead cannot close a session while a card is pending; the card is the developer's to decide.

### Turn cap

Six persona turns per member, counted over the whole session (two members plus four others is at most 36). The last
turn is reserved for the lead: once one turn is left, only the lead is admitted, so the session can always end with
a card. At the cap no more turns are admitted and the channel says so; the developer can still decide a pending
card or close the session.

### The outcome card

Posted by the lead with `propose_outcome`:

- **Summary**: the question as the team understood it (up to 600 characters).
- **Options**: 2-4, each with a title (up to 80), a description (up to 1000), pros and cons (up to 400 each),
  and its supporters (member ids).
- **Recommendation**: one option index and why (up to 400).
- **Consensus**: `true`, or `false` with a dissent line (up to 400). With no consensus the card shows the
  recommendation marked **no consensus**.

The developer picks an option (the recommended one is preselected) and:

- **accept**: writes the note (below), then
  - `ticket`: enqueues the PM persona in `dm-<pm>` with the chosen option and the note path, asking it to open a
    ticket with `open_ticket` and start it as usual (as training's recruit enqueues HR). The channel says
    `Sent to <PM>: open a ticket from BS-NNN.`
  - `answer`: posts the developer's reply to the bound question in its ticket (`author: you`, `replyTo` the question,
    `Answer from BS-NNN (<option title>): <option text> Note: <path>`). This closes the question
    (`closesQuestion`) and wakes the asker exactly like a typed answer. If the question is already closed (the
    developer answered it by hand meanwhile), accept is refused with `Conflict` (`the question was already answered;
    drop the card`).
- **edit**: a reply to the lead in the channel; the revised card supersedes this one.
- **drop**: writes the note with decision `dropped`, and closes the session. No ticket, no answer.

Accept and drop both close the session.

### The note

`Docs/Brainstorms/BS-NNN-<slug>.md`, rendered by the backend from the session and the decided card (the slug is
the topic, kebab-cased, up to 40 characters). It contains the topic and context, the origin (developer, question
with ticket key, or proposal by whom), the members, every idea from the ideas round by author, the options with
pros, cons and supporters, the recommendation and consensus, and the developer's decision with the date. The backend
writes the file and never commits; the channel says `<path> written; commit it.` as after persona-file changes.

### Routing and visibility

- `canRead` for a `bs-` channel: its members, during the ideas round only the system lines and topic.
- Pending proposal, line-up and outcome cards show in the Team Health "Needs you" queue (queue kind `brainstorm`)
  and put the waiting dot on the lead's row.
- A question bound to a live session shows `in BS-NNN` beside it in its ticket. It stays answerable by hand.
- The channel list gets a **brainstorms** group: the live sessions with their phase, and the decided ones.

### Tools

| Tool | Who | What |
|---|---|---|
| `propose_brainstorm` | every persona | proposal card (see Starting a session) |
| `set_lineup` | the lead, line-up phase | line-up card |
| `submit_ideas` | members, ideas round | hidden ideas |
| `propose_outcome` | the lead, discussion | outcome card |
| `close_brainstorm` | the lead | no outcome |

HTTP: `GET/POST /api/brainstorms`, `GET /api/brainstorms/cards[?status=pending]`,
`POST /api/brainstorms/cards/<id>` with `start|decline` (proposal), `confirm` with optional `members`
(line-up), `accept` with `option` or `edit` or `drop` (outcome). Matching internal routes back the MCP tools.

### Prompts

A `## Brainstorm` section in the prompt of each member of a session: for the lead (phases, the line-up limit, the
outcome card's shape, when to close), for the other members (submit your own ideas before seeing anyone else's;
in the discussion, answer the lead). Every persona's prompt gets one line on `propose_brainstorm`: when a question to
the developer deserves several views, propose a brainstorm instead of asking it alone.

### Calls settled after the builder check (designer's calls, not the developer's)

These refine the sections above; where they differ, this list wins.

1. **A proposal from a ticket must carry `question`.** In a ticket channel `propose_brainstorm` is refused without
   the id of the proposer's own open question to the developer in that ticket, so the result always comes back to
   the ticket that needed it. The prompt line says: ask the question, then propose a brainstorm on it. From a direct
   channel `question` is not accepted and the kind is `ticket`. The source channel gets a system line when the
   proposal is started (`Brainstorm BS-NNN started on this question.`) or declined; the asker is otherwise woken only
   by the answer itself.
2. **The developer can close a live session in every phase** (`POST /api/brainstorms/<id>/close`, a `close` control
   in the session header). It writes no note and supersedes any pending card. When the turn cap is reached with no
   card pending, the session closes itself (`No outcome: turn cap reached`), as training does.
3. **Answering a bound question by hand closes its session.** When the developer's own reply closes a question that
   a live `answer` session is bound to, the session closes (`No outcome: the question was answered by hand`) and any
   pending card is superseded, so no further turns are spent on an outcome that can no longer be accepted.
4. **The turn cap is one shared pool for the session.** Before the line-up is confirmed the pool is 6 (the lead's
   line-up turns); confirming raises it to 6 × members, with the turns already used still counted.
5. **The note is written in the main checkout** (the repo root, like persona files) and the developer commits it.
   Nothing downstream depends on the file: the PM's brief and the answer posted to the question carry the chosen
   option in full (title, description, pros, cons, and the dissent line when there was no consensus), with the note
   path as a pointer.
6. **Where each card lives.** A proposal card lives in its source channel (the ticket or DM it was proposed from)
   and puts the waiting dot on the proposer's row; line-up and outcome cards live in the session's `bs-` channel and
   put it on the lead's row.

## Changes made while building

- The lead may post in the line-up phase (to ask the developer about an unclear topic); other members may not.
- A member passes only when an ideas-round turn ends without ideas: a turn that started in the line-up and ends after
  the developer confirmed does not count. This is tracked in memory, so after a backend restart a member whose turn was
  running never passes; the developer closes the session.
- The `propose_brainstorm` line is in every persona's Team protocol rather than in a Harness section.
- The ideas reveal is plain text (`Name: title — text`), since system messages are not rendered as markdown.
- The question's `brainstorm` button asks for the topic in a prefilled browser prompt.

## Rejected alternatives

- **B. Extract a shared session-desk base first.** It would cut repeated code across feedback, scouting, training
  and this desk, but it means refactoring three shipped desks in the same change. Worth a separate ticket when a
  fifth desk appears.
- **C. A brainstorm as a special kind of ticket.** A ticket carries a worktree, stages, a spec and a PR, and the board
  is the engineering funnel. None of that fits.
- **Two leads (PM/PO and TechLead together).** Two people deciding who speaks next doubles the coordination turns.
  The developer agreed to one lead (the PO) with the TechLead as a standing member.
- **An open conversation from the first turn.** Members who write later anchor on the first idea; the hidden ideas
  round prevents that.

## Out of scope

- Outcome kinds beyond `ticket` and `answer`.
- Changing a session's outcome kind on the card (an `answer` session that concludes a separate ticket is needed).
- Persona-started sessions without the developer's yes.
- Votes or scoring of ideas.
- Editing persona files from a brainstorm.
