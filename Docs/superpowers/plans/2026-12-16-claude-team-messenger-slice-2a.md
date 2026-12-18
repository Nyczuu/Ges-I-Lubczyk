# Claude Team Messenger, Slice 2a (Team Conversation in Ticket Channels) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The developer tells the PM persona a goal. The PM opens a ticket channel and brings in the PO,
TechLead and Architect, who work it to "ready for the spec gate". They talk only through typed, capped
messages the developer can see, and questions for the developer reach the developer.

**Architecture:** This builds on slice 1 (`tools/claude-team/`, plan
`2026-12-16-claude-team-messenger-slice-1.md`).
- **Tickets.** A `TicketStore` keeps tickets and their channels in the state dir.
- **Team messages.** Personas post typed messages through new `team` MCP tools (`post_message`,
  `read_channel`, and `open_ticket` for the PM). The backend validates them in one pure module: shape per
  type, the 150-word limit, and escalation after two rounds.
- **Delivery.** The router turns a message addressed to a persona into a turn of that persona's session
  for that ticket. In ticket channels a persona's final reply is never shown as a message; it is kept as
  transcript activity.
- **Spec gate.** It comes in slice 2b. In 2a the team stops at a "ready for the spec gate" status.

**Tech Stack:** Same as slice 1: Node >= 24 (type stripping), `node:test`, `ws`,
`@modelcontextprotocol/sdk` + `zod`, `yaml`, Vite + Preact.

**Spec:** [`Docs/superpowers/specs/2026-12-16-claude-team-messenger-design.md`](../specs/2026-12-16-claude-team-messenger-design.md).
The relevant sections are "Channels and conversation", "Orchestration and the gate", "Communication
control", "The same persona on several tickets" and "UI".

**Scope:** In 2a:
- ticket channels;
- PM, PO, TechLead and Architect personas;
- typed messages;
- word limit;
- escalation;
- ticket turn cap;
- questions to the developer;
- `read_channel`;
- the "my other work" digest;
- the UI for all of the above.

Out of 2a, coming in slice 2b:
- the spec gate card;
- per-ticket worktrees and branches;
- Developer and QA on tickets;
- the load limit;
- the PM's file-overlap check;
- the draft PR;
- `request_approval`;
- the note to the PM when a persona takes a direct task in its 1:1 channel (it arrives with Developer and QA on tickets).

## Global Constraints

These are everything from slice 1's Global Constraints, still binding, plus the following.

**Message types.** Messages are typed, not free chat:
- `post_message` accepts only these types: `question`, `answer`, `handoff`, `proposal`, `decision`,
  `status`;
- there is no acknowledgement type;
- a handoff points at an artefact rather than summarising it.

**Hard limits in the tool:**
- **Word limit.** A message over **150 words** (all free-text fields together) is rejected.
- **Escalation.** A question still unresolved after **two rounds** between personas escalates to the
  developer.
- **Ticket turn cap.** The per-ticket turn cap starts at **60** persona turns. On reaching it the ticket
  stops and the developer is asked.

**No hidden channels:**
- the only way to pass anything is `post_message` into a channel;
- every message is stored and visible;
- a ticket channel's final reply text is transcript only.

**Questions to the developer** show in the ticket channel and in Needs you. A mirror line also goes in
the PM's direct channel, tagged with the asking persona and the ticket.

**Developer messages.** A developer message in a ticket channel goes to the PM unless it starts with
`@<persona-id>`.

**Ticket ids:**
- the ticket key is `<PREFIX>-<NNN>`;
- `PREFIX` is inferred from `Docs/Specs/<PREFIX>-<NNN>-*` folder names, and `--ticket-prefix` overrides
  it;
- `NNN` is one more than the highest number among `Docs/Specs` folders and existing tickets, zero-padded
  to 3;
- the channel id is the key lower-cased (`gil-006`).

**Personas** never restate harness content. Their duties state each role's handoff contract by pointing
at existing templates and skills.

**Repository.** Nothing Ges-I-Lubczyk-specific goes into code. Persona files may reference this repo's
skills.

## Review Focus

1. **A ticket channel with two personas addressing each other in a loop.**
   - Expected: the turn cap stops it and the developer gets a cap card.
   - Test: Task 4, `ticket turn cap stops delivery and asks the developer`.
2. **A persona posting a 3rd question in the same thread to the same persona.**
   - Expected: it is rerouted to the developer, and the asker is told.
   - Test: Task 2, `third question in a thread escalates to the developer`.
3. **A message over 150 words, a missing required field, or an unknown addressee.**
   - Expected: the tool returns an error naming the problem, and nothing is stored or delivered.
   - Test: Task 2 validation tests and Task 6, `internal message rejects invalid input`.
4. **A developer answer to a question.**
   - Expected: it is delivered to the asking persona only.
   - Test: Task 4, `developer answer goes to the asker`.
5. **A persona reading a channel it is not a member of.**
   - Expected: 403, and nothing is returned.
   - Test: Task 6, `read_channel refuses non-member`.

---

## File structure (new and changed)

```
tools/claude-team/
  personas/piotr.md, ola.md, tomek.md, ada.md            new personas (PM, PO, TechLead, Architect)
  src/types.ts                    + Ticket, TeamMessageType, Message fields, TeamEvent 'ticket'
  src/state/tickets.ts            TicketStore + nextTicketKey + inferPrefix
  src/team/messages.ts            validateTeamMessage, threadOf, renderForInput (pure)
  src/team/digest.ts              buildDigest (pure)
  src/prompt.ts                   + ticket protocol section, + digest section
  src/claude/args.ts              + team tools by role
  src/router.ts                   + ticket channels, delivery, cap, escalation mirror
  src/mcp/server.ts               + post_message, read_channel, open_ticket
  src/http/server.ts              + /internal/messages, /internal/channels/:id, /internal/tickets,
                                    /api/tickets, /api/questions, /api/tickets/:id/cap, ticket channel ids
  src/main.ts                     + --ticket-prefix, --ticket-turn-cap, TicketStore wiring
  ui/src/state.ts, api.ts, components/{ChannelList,Chat,TeamMessage,Inbox,TicketHeader}.tsx
  test/tickets.test.ts, team-messages.test.ts, digest.test.ts, (extended) prompt, args, router, mcp, http, ui-state
```

## Shared types (added to `src/types.ts` in Task 1)

```ts
export type TeamMessageType = 'question' | 'answer' | 'handoff' | 'proposal' | 'decision' | 'status';
export interface Message {
  id: string; channel: string; author: string; // 'you' | persona id | 'system'
  kind: 'text' | 'system' | 'status' | 'agreement' | 'team' | 'activity';
  text: string; at: string; agreementId?: string;
  type?: TeamMessageType;      // kind 'team' only
  to?: string;                 // persona id or 'you' (question, handoff; answers: the asker)
  replyTo?: string;            // message id (answer; follow-up question)
  thread?: string;             // root question id, set by the backend
  blocking?: boolean;          // question
  options?: string[];          // question, 1..4 short choices
  ref?: string;                // handoff: path to the artefact
  open?: string;               // handoff: what is still open
  why?: string;                // proposal, decision
  rejected?: string;           // proposal, decision: the alternative rejected
  escalatedFrom?: string;      // question rerouted to 'you'
}
export interface Ticket {
  id: string;          // channel id, e.g. 'gil-006'
  key: string;         // 'GIL-006'
  title: string;
  openedBy: string;    // persona id
  at: string;
  status: 'open' | 'stopped' | 'ready-for-gate';
  members: string[];   // persona ids, PM first
  turnsUsed: number;
  turnCap: number;
}
// TeamEvent gains: | { type: 'ticket'; ticket: Ticket }
```

---

### Task 1: Types, ticket store, ticket key allocation

**Files:** Modify `src/types.ts`, `src/state/paths.ts` (adds `ticketsFile: <base>/tickets.json`). Create `src/state/tickets.ts`. Test `test/tickets.test.ts`.

**Interfaces:**
- Produces:
  - `inferPrefix(specsDir: string): string | null`. Returns the most common `<PREFIX>` among folder names matching `^([A-Z][A-Z0-9]*)-(\d{3})-`.
  - `nextTicketKey(prefix: string, specsDir: string, existing: Ticket[]): string`.
  - `class TicketStore(file)`, with these methods:

    | Method | Behaviour |
    |---|---|
    | `list(): Ticket[]` | Returns all tickets. |
    | `get(id): Ticket \| undefined` | Returns one ticket. |
    | `open(o: { key; title; openedBy; turnCap }): Ticket` | Sets `id = key.toLowerCase()`, `members = [openedBy]`, `status 'open'`, `turnsUsed 0`. |
    | `addMember(id, persona): Ticket` | Adds the member once only. |
    | `countTurn(id): Ticket` | Adds 1 to `turnsUsed`. |
    | `setStatus(id, s): Ticket` | Sets the status. |
    | `extendCap(id, by: number): Ticket` | Adds `by` to `turnCap` and sets the status back to `'open'`. |

  - The store writes atomically. Unknown ids throw `NotFound`, reused from `state/agreements.ts`.
- [ ] **Step 1: Failing tests:**
  - `infers prefix from spec folders`: a temp dir holds `GIL-001-a`, `GIL-005-b` and `README.md`. The result is `'GIL'`. An empty dir gives `null`.
  - `next key is one past the highest folder or ticket`: folders `GIL-001` and `GIL-005` plus a ticket `GIL-007` give `'GIL-008'`. With no folders and no tickets the result is `'GIL-001'`.
  - `ticket store round-trips and counts turns`: open, then `countTurn` twice gives `turnsUsed === 2`. A new store instance sees the same data.
  - `addMember is idempotent`.
  - `extendCap reopens a stopped ticket`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS. The existing UI may need `kind` union handling to compile; adjust the type guards only.
- [ ] **Step 5:** Commit: `feat(claude-team): tickets and ticket keys`.

### Task 2: Team message validation, threads, rendering (pure)

**Files:** Create `src/team/messages.ts`. Test `test/team-messages.test.ts`.

**Interfaces:**
- Consumes: `Message`, `Persona`, `Ticket`.
- Produces:
  - `validateTeamMessage(input: unknown, ctx: { author: Persona; ticket: Ticket; personas: Persona[]; channelLog: Message[] }): { ok: true; message: Omit<Message,'id'|'at'> } | { ok: false; error: string }`
  - `renderForInput(m: Message, ctx: { personas: Persona[]; ticket: Ticket; question?: Message }): string`
  - `WORD_LIMIT = 150`

Validation rules. Every error string below is exact.

| Type | Required fields | Optional fields | Notes |
|---|---|---|---|
| `question` | `to` (a persona id, not the author, or `'you'`), `text`, `blocking` (boolean) | `options` (1..4 strings, each ≤ 40 chars), `replyTo` | |
| `answer` | `replyTo` (a `question` message in this channel), `text` | | `to` is set to the question's author. Only the question's addressee may answer; anyone else gets `only <Name> can answer this question`. |
| `handoff` | `to` (a persona id), `text`, `ref` | `open` | |
| `proposal`, `decision` | `text`, `why` | `rejected` | |
| `status` | `text` | | |

- **Unknown type:** `unknown type "<t>"; use question, answer, handoff, proposal, decision or status`.
- **Missing field:** `<type> needs <field>`.
- **Bad addressee:** `unknown addressee "<to>"`.
- **Single line:** the free-text fields are `text`, `open`, `why` and `rejected`. `text` and `open` may contain newlines; `why`, `rejected`, `ref` and the options must be single-line. Breaking this gives `<field> must be a single line`.
- **Word count:** words are whitespace-separated tokens across `text`, `open`, `why` and `rejected`. Over the limit gives `message has <n> words; the limit is 150 — shorten it and point at files instead of quoting them`.

Threads and escalation:
- **Thread id.** A `question` without `replyTo` starts a thread, so its id is its own thread. A message with `replyTo` inherits the thread of the referenced message.
- **Rounds.** A thread's rounds between two personas are the number of `question` messages in that thread between that pair, in either direction, with `to` not equal to `'you'`.
- **Escalation.** When a new persona-to-persona question would be the 3rd round, the returned message has `to: 'you'` and `escalatedFrom: <original to>`. The caller (Task 6) posts the system line `Escalated to you after two rounds between <A name> and <B name>.`
- **Author.** The validated message carries `kind: 'team'`, `author: author.id`, `channel: ticket.id`, and a `thread` where applicable.

`renderForInput` output (lines in this order, each present only when its field exists):
```
[<KEY> · from <Name> (<role>) · <type>]
<text>
ref: <ref>
open: <open>
why: <why>
rejected: <rejected>
blocking: yes
options: <a> | <b>
in reply to: "<first 80 chars of the question text>"
```
- A developer message renders as `[<KEY> · from the developer]\n<text>`.
- A developer answer renders as `[<KEY> · the developer answered your question "<first 80 chars>"]\n<text>`.

- [ ] **Step 1: Failing tests:**
  - `accepts each valid type`.
  - `rejects unknown type with the exact message`.
  - `rejects missing field`, for example handoff without `ref` gives `handoff needs ref`.
  - `rejects unknown addressee and self-address`.
  - `rejects 151 words with the exact message` and `accepts 150 words`.
  - `answer to a non-question is rejected`.
  - `third question in a thread escalates to the developer`: question A→B, answer, follow-up A→B, answer, follow-up A→B. The result has `to 'you'` and `escalatedFrom 'b'`.
  - `renders handoff for the addressee's input` (exact string).
  - `renders developer answer` (exact string).
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): typed team messages with word limit and escalation`.

### Task 3: Personas, team tools by role, ticket protocol and digest in the prompt

**Files:**
- Create `personas/piotr.md`, `personas/ola.md`, `personas/tomek.md`, `personas/ada.md`.
- Create `src/team/digest.ts`.
- Modify `src/prompt.ts` and `src/claude/args.ts`.
- Test `test/digest.test.ts`; extend `test/prompt.test.ts`, `test/args.test.ts` (or `claude.test.ts`) and `test/personas.test.ts`.

**Interfaces:**
- Produces:
  - `buildDigest(personaId: string, currentChannel: string, tickets: Ticket[], logOf: (channel: string) => Message[]): string`
  - `buildSystemPrompt(p, accepted, ctx?: { ticket?: Ticket; digest: string })`. This is backward compatible: with no `ctx` there is no ticket section, and the digest shows `- none`.
  - `teamTools(p: Persona): string[]`

Personas (same frontmatter format as Bartek and Kasia; `uses` are pointers only). Every `duties` text ends with that role's handoff contract.

| id | Name | Role | Model | Effort | Tools |
|---|---|---|---|---|---|
| `piotr` | Piotr | PM | sonnet | medium | `Read Grep Glob` |
| `ola` | Ola | PO | opus | high | `Read Grep Glob Skill "Write(Docs/Specs/**)" "Edit(Docs/Specs/**)"` |
| `tomek` | Tomek | TechLead | opus | high | `Read Grep Glob Skill "Edit(Docs/Specs/**)"` |
| `ada` | Ada | Architect | opus | high | `Read Grep Glob Skill` |

- **piotr (PM):**
  - uses: `Docs/Specs/README.md`.
  - Duties:
    - opens a ticket with `open_ticket` when the developer states a goal;
    - hands it to the PO;
    - keeps track of who holds what;
    - forwards questions only when a persona cannot ask directly;
    - when the TechLead hands back a refined ticket, posts the status `Ready for the spec gate.` and stops;
    - never writes specs or code.
  - Handoff contract: to PO, the goal in the developer's words and links to related tickets.
- **ola (PO):**
  - uses: `spec-authoring`, `Docs/Specs/TEMPLATE-task.md`, `Docs/Specs/README.md`.
  - Duties: writes the business spec in `Docs/Specs/<KEY>-<slug>/`, and asks the developer business questions.
  - Handoff contract: to TechLead, the spec at Status Ready (`ref` = the spec file) plus the open questions in `open`.
- **tomek (TechLead):**
  - uses: `refinement-check`, `Docs/ai-harness/00-system-instructions.md`.
  - Duties: refines the spec technically, and consults the Architect with a `question` when the design is unclear.
  - Handoff contract: to PM, the refined spec (`ref`) plus the decisions taken.
- **ada (Architect):**
  - uses: `implementation-planner`, `Docs/knowledge-base/`.
  - Duties: answers design questions with a `decision`, always including the rejected alternative; never edits files.

Characters: one or two sentences each. Each persona also has a `compact_focus` keep-list, taken from the design doc for its role.

`teamTools`:
- every persona gets `mcp__team__propose_agreement`, `mcp__team__post_message` and `mcp__team__read_channel`;
- a persona whose role is `PM` also gets `mcp__team__open_ticket`;
- `buildArgs` appends `teamTools(persona)` in place of the single tool it appends today.

Prompt additions:
- **Section order.** `## My other work` comes after Agreements. `## Ticket protocol` comes last, and only when `ctx.ticket` is set.
- **Ticket protocol** (exact text):
  `You are working in ticket <KEY>: <title>. Nothing in your final reply reaches anyone; pass everything through post_message. Use exactly one type per message: question (to a persona or the developer), answer (reply to a question), handoff (what is done, where it is, what is still open), proposal or decision (what, why, which alternative you rejected), status. Point at files instead of summarising them. Keep each message under 150 words. Never acknowledge or thank; there is no message type for that.`
- **Digest.** One line per ticket where the persona is a member and the ticket is not `currentChannel`: `- <KEY> <title> (<status>): last <type> by <Name>: <first 100 chars>`. The "last" part comes from the newest `kind 'team'` message, or reads `no messages yet` when there is none. With no such ticket the digest is `- none`. Files touched per ticket arrive with the plans in slice 2b.

- [ ] **Step 1: Failing tests:**
  - `loads all six personas`.
  - `PM gets open_ticket, others do not`.
  - `ticket prompt has the protocol section`: exact text, placed last.
  - `dm prompt has no ticket section`.
  - `digest lists other tickets only`.
  - `digest says none`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): PM, PO, TechLead, Architect personas and ticket prompt`.

### Task 4: Router for ticket channels

**Files:** Modify `src/router.ts`. Test `test/router.test.ts` (extend).

**Interfaces:**
- Consumes: `TicketStore`, `validateTeamMessage`, `renderForInput`, `buildDigest`.
- Produces. `RouterDeps` gains `tickets: TicketStore`. The Router gains these methods:

| Method | What it does | Throws |
|---|---|---|
| `send(channel, text, replyTo?)` | Developer message in a dm or ticket channel. | Unknown channel (synchronously). |
| `postTeam(author: string, channel: string, input: unknown): { ok: true; message: Message; escalated: boolean } \| { ok: false; error: string; status: 400 \| 403 }` | Called by `/internal/messages`. | |
| `openTicket(author: string, title: string): Ticket` | PM only. | `Forbidden` otherwise. |
| `continueTicket(id)` / `stopTicket(id)` | Answer the cap card. | |

Behaviour:
- **Channel kinds.** `dm-<id>` channels keep slice-1 behaviour exactly, except that the prompt now gets the digest. A ticket channel is any `tickets.get(channel)`.
- **Developer message in a ticket.**
  - The addressee is a leading `@<id>` (stripped from the text) if it names a member or a loaded persona, else the PM (the ticket's `members[0]`).
  - With `replyTo` pointing at an open question to `'you'`, the input is rendered as the developer's answer and goes to that question's author.
  - The message is stored as `kind 'text'` with `to` (and `replyTo`) set, then a turn is enqueued for the addressee.
- **`postTeam`:**
  - **Rejections.** The author must be a member of the ticket (else 403 `not a member of <KEY>`). A stopped ticket gives 403 `<KEY> is stopped`.
  - **Validation.** Runs `validateTeamMessage`; failures return status 400 with its error.
  - **Store and membership.** Stores the message and emits it. If `to` is a persona, adds that persona as a member.
  - **Turns.** When `to` is a persona, enqueues a turn for `(to, channel)` with input `renderForInput(message)`. An `answer` enqueues a turn for the question's author. `decision`, `proposal` and `status` start no turn.
  - **Questions to `'you'`.**
    - Posts the mirror message in `dm-<pm>` as `kind 'status'`, author `system`: `<Name> asks you in <KEY>: <first 120 chars>`.
    - When the question was escalated, first posts the system line `Escalated to you after two rounds between <A> and <B>.` in the ticket channel.
  - **Ready for the gate.** A `status` from the PM whose text starts with `Ready for the spec gate` sets the ticket status to `ready-for-gate` and emits a ticket event.
- **Ticket turns.** Same as dm turns, with these differences:
  - **Prompt.** Includes `ctx.ticket` and the digest.
  - **Activity.** Lines are also stored as `kind 'activity'` messages (author = persona) in the ticket channel log.
  - **Final reply.** A successful run's text is stored as `kind 'activity'` with the text `<Name> finished: <text first 300 chars>`, not as `text`.
  - **Failures.** These still post `system` messages.
  - **Turn counting.** Each run, compaction included, calls `tickets.countTurn`.
  - **Cap reached.** Before starting a turn, if `turnsUsed >= turnCap`:
    - do not run it;
    - set the status to `'stopped'`;
    - post once a `kind 'team'`, `type 'question'`, `to 'you'`, author `system` message with text `<KEY> reached its turn cap (<cap>). Continue with 30 more turns, or stop the ticket?` and options `['continue', 'stop']`;
    - emit a ticket event;
    - drop the queued input for that turn, and record it in the log as a `system` message `Dropped a turn for <Name>: the ticket is stopped.`
- **`continueTicket`.** Runs `extendCap(id, 30)` and posts the status `Ticket continued with 30 more turns.`
- **`stopTicket`.** Keeps the ticket stopped and posts the status `Ticket stopped by the developer.`
- **Sessions.** Keyed `(persona, ticket channel)`, as in slice 1.

- [ ] **Step 1: Failing tests** (fake `run`, temp state):
  - `developer message in a ticket goes to the PM`.
  - `@mention routes to that persona`.
  - `handoff to a persona runs its turn with the rendered input`: the input equals `renderForInput(...)`.
  - `answer runs the asker's turn`.
  - `decision runs no turn`.
  - `final reply in a ticket is activity, not text`.
  - `question to you mirrors into the PM channel`.
  - `escalated question posts the escalation line before the mirror`.
  - `non-member post is rejected 403 and stores nothing`.
  - `ticket turn cap stops delivery and asks the developer`: cap 2, with two personas handing off in a loop. Exactly 2 runs happen, the status is `stopped`, and there is one cap question.
  - `continue extends the cap and delivery resumes`.
  - `developer answer goes to the asker`.
  - `ready-for-gate status updates the ticket`.
  - `dm channels behave as in slice 1`: the existing tests stay green.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Keep per-key chains; deliveries to different personas in one ticket run in parallel.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): ticket channels in the router`.

### Task 5: Team MCP tools

**Files:** Modify `src/mcp/server.ts`. Test `test/mcp.test.ts` (extend).

**Interfaces:**
- Produces: tools on the `team` server.

| Tool | Input | Calls | Returns |
|---|---|---|---|
| `post_message` | `{ type, to?, text, blocking?, options?, replyTo?, ref?, open?, why?, rejected? }` | `POST ${TEAM_API}/internal/messages` with body `{ persona, channel, message }` | On 201: `Posted.`, or `Escalated to the developer after two rounds.` when the response has `escalated:true`. On 400/403: an MCP tool error whose text is the backend's `error`. |
| `read_channel` | `{ channel?: string (default current), limit?: 1..100 (default 30) }` | `GET ${TEAM_API}/internal/channels/<channel>?persona=<persona>&limit=<n>` | One line per message: `<HH:MM> <Name> <type or kind>: <text>`, oldest first. |
| `open_ticket` | `{ title: string 1..120, single-line }` | `POST ${TEAM_API}/internal/tickets` with body `{ persona, title }` | On 201: `Opened <KEY> (channel <id>).` On 403: a tool error. |

- Zod checks only the shape. The backend is the authority on the rules.
- All three tools keep slice 1's error handling and token header.

- [ ] **Step 1: Failing tests:**
  - `post_message forwards and reports escalation`.
  - `post_message surfaces backend error text`.
  - `read_channel renders lines`.
  - `open_ticket returns the key`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): post_message, read_channel, open_ticket tools`.

### Task 6: HTTP API for tickets and team messages

**Files:** Modify `src/http/server.ts` and `src/main.ts`. Test `test/http.test.ts` (extend).

**Interfaces:**
- Consumes: the Router methods from Task 4, and `TicketStore`.
- Produces:
  - **Valid channel ids.** A channel id is valid when it is `dm-<loaded persona>` or `tickets.get(id)`; everything else gives 404.
  - **`GET /api/tickets`** returns `Ticket[]`.
  - **`GET /api/questions?status=open`** returns the `kind 'team'`, `type 'question'`, `to 'you'` messages across ticket channels that no later developer message or `answer` points at with `replyTo`.
  - **`POST /api/channels/:id/messages`** accepts an optional `replyTo`, which must be a 36-char id or it gets 400.
  - **`POST /api/tickets/:id/cap`** takes `{ action: 'continue' | 'stop' }` and returns 200 with the `Ticket`. It returns 409 if the ticket is not stopped.
  - **`POST /internal/messages`** takes `{ persona, channel, message }`:
    - unknown persona or channel gives 400;
    - otherwise it calls `router.postTeam`, mapping `{ok:false}` to its status and `{ error }`;
    - success gives 201 with `{ message, escalated }`.
  - **`GET /internal/channels/:id?persona=&limit=`** gives 403 `not a member` unless the persona is a member of the ticket or the channel is `dm-<persona>`. Otherwise 200 with the last `limit` messages; `activity` messages are excluded.
  - **`POST /internal/tickets`** takes `{ persona, title }`. It calls `router.openTicket`: 403 for a non-PM, 201 with the `Ticket` on success.
  - **Events.** The WS broadcasts `ticket` events.
- `main.ts`:
  - `--ticket-prefix` (default: `inferPrefix(<repo>/Docs/Specs)`, else `T`);
  - `--ticket-turn-cap` (default `60`);
  - constructs `TicketStore(paths.ticketsFile)` and passes it to the Router and the server.
- [ ] **Step 1: Failing tests:**
  - `lists tickets`.
  - `ticket channel messages are served, unknown ids 404`.
  - `internal message rejects invalid input`: 400 with the validation text, nothing stored.
  - `read_channel refuses non-member`: 403.
  - `open questions endpoint excludes answered ones`.
  - `cap continue only when stopped`: 409 otherwise.
  - `internal tickets is PM only`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): ticket and team-message API`.

### Task 7: UI for tickets

**Files:**
- Modify `ui/src/state.ts`, `ui/src/api.ts`, `ui/src/main.tsx`, `ui/src/components/ChannelList.tsx` and `ui/src/components/Chat.tsx`.
- Create `ui/src/components/TeamMessage.tsx`, `Inbox.tsx` and `TicketHeader.tsx`.
- Test `test/ui-state.test.ts` (extend).

**Interfaces:**
- Consumes: the Task 6 API and the `ticket` event.
- Produces: `UiState` gains `tickets: Record<id, Ticket>`, `questions: Message[]` and `feed: Record<channel, 'timeline' | 'transcript'>`.

Behaviour (same visual language as the slice-1 mockup, "Ticket channel" and "Board" sections):
- **Channel list.** A `tickets` group above `people`, one row per ticket:
  - the key in mono and the title;
  - an accent dot when it has an open question to you or a stopped cap;
  - the unread dot.
- **Ticket header.** Key and title, then the status and `turns <used>/<cap>` in mono, then a `timeline / transcript` toggle (key `T`).
  - **Timeline** shows only `kind` `team`, `text`, `system` and `status`.
  - **Transcript** adds the `activity` messages.
- **TeamMessage:**
  - author name and role;
  - the type as an icon plus label (`question`, `answer`, `handoff`, `proposal`, `decision`, `status`);
  - `→ <to name>`;
  - the fields as labelled lines (`ref` in mono, `open`, `why`, `rejected`).
  - **Question to you.** It gets the accent left edge. Option buttons send `{ text: option, replyTo: id }`, and a *reply* button puts the composer into reply mode.
  - **Escalated question.** Shows `escalated from <name>` in mono.
  - **Cap question.** `continue` and `stop` call the cap API instead of sending a message.
- **Composer in a ticket.** It shows `to <PM name> · @name to address someone` as its hint, plus a reply-mode chip (`replying to <name>`, `esc` to cancel).
- **Inbox.** Shows the pending agreement cards (slice 1) and the open questions grouped by ticket. Clicking one opens its channel scrolled to the question.
- **PM channel mirror lines** render like other `status` messages. Clicking one opens the ticket.
- [ ] **Step 1: Failing tests:**
  - `ticket event upserts ticket`.
  - `question to you appears in questions until answered`: a developer message with `replyTo` removes it.
  - `feed mode toggles per channel`.
  - `timeline filter hides activity`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Keep one component per file and render all text as text nodes.
- [ ] **Step 4:** Run `npm test`, `npm run typecheck` and `npm run ui:build`. Expected: PASS and a build.
- [ ] **Step 5:** Commit: `feat(claude-team): ticket channels, team messages and inbox in the UI`.

### Task 8: README and end-to-end smoke with the real CLI

**Files:** Modify `tools/claude-team/README.md`.

- [ ] **Step 1:** Update the README. Cover:
  - ticket channels and the six personas;
  - message types and limits;
  - the questions and cap cards;
  - the flags `--ticket-prefix` and `--ticket-turn-cap`;
  - that in 2a the team stops at `Ready for the spec gate.`;
  - that the PO and TechLead write spec files into the current working tree (worktrees come in 2b).
- [ ] **Step 2:** Run the smoke through the HTTP API, as in slice 1. Start with `--ticket-turn-cap 25`. In `dm-piotr`, send: `We want customers to add gift wrapping at checkout. Get it specified and refined.` Expected:
  - Piotr opens a ticket (a new key appears in `/api/tickets`) and posts a `handoff` to Ola;
  - Ola runs, and posts either a `question` (to you or to Tomek) or a `handoff` to Tomek with `ref` pointing at `Docs/Specs/<KEY>-*/`;
  - every message stored in the ticket channel has a `type`, and none exceeds 150 words;
  - any question to you appears in `/api/questions?status=open` and as a mirror line in `dm-piotr`.
- [ ] **Step 3:** Answer the first question to you through `POST /api/channels/<id>/messages` with `replyTo`. Expected: the asking persona runs next, and the question leaves the open list.
- [ ] **Step 4:** Let it run until either `ready-for-gate` or the cap. Expected: one of the two.
  - **At the cap:** the cap question exists. `continue` adds 30 turns; then stop it with `stop`.
  - **Either way:** record the sequence of authors and types, and the turns used.
- [ ] **Step 5:** Check that `git status` shows only spec files under `Docs/Specs/<KEY>-*`. Report them, but do not commit them: they are smoke output. Then remove them with the developer's consent only. Stop every server you started.
- [ ] **Step 6:** Commit: `docs(claude-team): README for ticket channels, smoke-tested slice 2a`.
