# Team brainstorm Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A brainstorm session (`bs-NNN`) led by the PO, with the TechLead and up to four chosen personas, that runs a hidden ideas round and a discussion and ends in an outcome card: a new ticket through the PM, or the answer to an open question in a ticket.

**Architecture:** A new `BrainstormDesk` beside `TrainingDesk`, with its own store (`<state>/brainstorm/`), an outcome-card validator and a note writer under `src/brainstorm/`. Router, HTTP, MCP, prompt and UI gain a `bs-` branch next to every `tr-` branch. Answers go back to tickets through the router's existing ticket path (`TicketDesk.developerMessage`), so they close the question exactly like a typed answer.

**Tech Stack:** Node ≥24 (TS type stripping), `node --test`, Preact + Vite UI, MCP server over stdio.

**Spec:** `Docs/superpowers/specs/2026-12-20-claude-team-brainstorm-design.md` (the "Calls settled after the builder check" list wins over earlier sections).

## Global Constraints

- All commands run from `tools/claude-team`: `npm test`, `npm run typecheck`, `npm run ui:build`. `node --test` cannot import `.tsx`; UI logic that needs a test lives in `.ts` files. The full suite takes 2-4 minutes.
- Everything written into the repo is in English. Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Tests never write the real `personas/*.md`, `personas/teams.yml`, `Docs/knowledge-base`, `Docs/Brainstorms` or `~/.claude-team`: temp dirs only (the note writer takes the repo root as a parameter). No network calls.
- The backend never commits. Every note write ends with the channel line `<path> written; commit it.`
- Roles: lead = the persona with role `PO`, standing member = role `TechLead`, ticket opener = role `PM`. A session needs exactly one `PO` and one `TechLead`; a `ticket`-kind session also needs a `PM`.
- Members: lead + TechLead + at most 4 others, no duplicates.
- Limits, exact: `topic` 1-300; `context` ≤2000; proposal `why` single line 1-500; line-up `why` single line 1-300; ideas 0-5 per member, idea `title` 1-80, `text` 1-600; outcome `summary` 1-600, 2-4 options, option `title` 1-80, `description` 1-1000, `pros` and `cons` 1-400 each, `supporters` member ids; `recommended` an option index; recommendation `why` 1-400; `consensus` boolean; `dissent` 1-400, required when `consensus` is `false` and refused when `true`; `close` reason single line 1-300.
- Turn cap: one shared pool per session. 6 while in `lineup`; on line-up confirm it becomes 6 × members (turns already used still count). Once one turn is left, only the lead is admitted. At the cap with no pending card the session closes with `No outcome: turn cap reached`.
- Note path: `Docs/Brainstorms/BS-NNN-<slug>.md`, slug = topic lower-cased, runs of non-`[a-z0-9]` replaced by `-`, trimmed of `-`, cut to 40 characters and trimmed again; an empty slug is `topic`.

## Review Focus

1. A member who ends its ideas-round turn without calling `submit_ideas` (or whose turn fails): it is recorded as passed, and the round still completes and reveals the ideas. Test in Task 3.
2. During the ideas round a member tries `post_message` into the session, or reads the channel: the post is refused and no idea is visible anywhere before the reveal. Test in Task 3.
3. The developer answers a bound question by hand while the session is in discussion, or with an outcome card pending: the session closes, the card is superseded, and a later `accept` of that card is refused. Test in Task 3.
4. A persona in a ticket calls `propose_brainstorm` without `question`, or with the id of someone else's question, or of a question already answered: refused with a reason naming what to do. Test in Task 3.
5. A topic with only punctuation or non-Latin characters (`???`, `Zażółć`): the note path is still valid (`BS-001-topic.md`, `BS-001-za.md`). Test in Task 2.

---

### Task 1: Types and the brainstorm store

**Files:**
- Modify: `src/types.ts`
- Create: `src/state/brainstorm.ts`
- Test: `test/brainstorm-store.test.ts`

**Interfaces:**
- Produces (in `src/types.ts`):

```ts
export interface BrainstormIdea { title: string; text: string }
export type BrainstormOutcome =
  | { kind: 'ticket' }
  | { kind: 'answer'; ticket: string; question: string; asker: string };
export interface BrainstormSession {
  id: string; key: string;                         // 'bs-001' / 'BS-001'
  topic: string; context?: string;
  origin: 'developer' | 'question' | 'proposal'; proposedBy?: string; source?: string;  // source: the channel it came from
  outcome: BrainstormOutcome;
  lead: string; techLead: string; members: string[];   // members always include lead and techLead
  suggested: string[];                                  // hint for the lead
  phase: 'lineup' | 'ideas' | 'discussion' | 'proposed' | 'closed';
  ideas: Record<string, BrainstormIdea[] | 'passed'>;
  turnsUsed: number; turnCap: number; closedReason?: string; at: string;
}
export interface BrainstormOption { title: string; description: string; pros: string; cons: string; supporters: string[] }
export interface BrainstormCard {
  id: string; kind: 'proposal' | 'lineup' | 'outcome'; channel: string; session?: string;   // proposal: no session until started
  by?: string; topic?: string; why?: string; question?: string; suggested?: string[];      // proposal
  members?: string[];                                                                      // lineup (why shared)
  summary?: string; options?: BrainstormOption[]; recommended?: number; recommendWhy?: string;
  consensus?: boolean; dissent?: string; chosen?: number;                                  // outcome
  status: 'pending' | 'started' | 'declined' | 'confirmed' | 'accepted' | 'dropped' | 'superseded';
  at: string;
}
```

  `Message.kind` gains `'brainstorm'`; `Message` gains `brainstormCardId?: string`. `TeamEvent` gains `{ type: 'brainstorm'; session?: BrainstormSession; card?: BrainstormCard; superseded?: BrainstormCard[] }`.
- Produces `class BrainstormStore` (`src/state/brainstorm.ts`), mirroring `TrainingStore`'s file handling:
  `constructor(files: { sessions: string; cards: string })`, `open(o: Pick<BrainstormSession, 'topic'|'context'|'origin'|'proposedBy'|'source'|'outcome'|'lead'|'techLead'|'suggested'>): BrainstormSession` (members `[lead, techLead]`, phase `lineup`, turnCap 6), `get(id)`, `all()`, `setPhase(id, phase, closedReason?)`, `countTurn(id)`, `setMembers(id, members: string[]): BrainstormSession` (sets `turnCap = 6 * members.length`), `setIdeas(id, member, ideas: BrainstormIdea[] | 'passed')`, `addCard(o: Omit<BrainstormCard,'id'|'status'|'at'>): { card: BrainstormCard; superseded: BrainstormCard[] }` (supersedes the pending card of the same `kind` and the same `session`, or for `proposal` the same `channel`), `card(id)`, `allCards()`, `pendingCards()`, `supersedePending(sessionId): BrainstormCard[]`, `bindSession(cardId, sessionId)`, `decide(id, status: 'started'|'declined'|'confirmed'|'accepted'|'dropped', chosen?: number): BrainstormCard` (throws `AlreadyDecided` from `src/state/agreements.ts` unless pending).

- [ ] **Step 1: Failing tests** — `open` numbers `bs-001`, `bs-002` with members `[lead, techLead]` and `turnCap` 6; `setMembers` with 4 members sets `turnCap` 24 and keeps `turnsUsed`; a second `outcome` card for a session supersedes the first and returns it in `superseded`; a second `proposal` in the same channel supersedes the first, in another channel does not; `decide` twice throws `AlreadyDecided`; a fresh store over the same files reads sessions, ideas and cards back.
- [ ] **Step 2: Run, expect FAIL** — `node --test test/brainstorm-store.test.ts` → missing module.
- [ ] **Step 3: Implement.** Add `case 'brainstorm'` to the UI reducer's exhaustive switch only if typecheck demands it now (a no-op return is fine; Task 5 replaces it).
- [ ] **Step 4: Run, expect PASS**; `npm run typecheck`.
- [ ] **Step 5: Commit** — `feat(claude-team): brainstorm session and card store`.

### Task 2: Outcome validation and the note

**Files:**
- Create: `src/brainstorm/card.ts`, `src/brainstorm/note.ts`
- Test: `test/brainstorm-card.test.ts`, `test/brainstorm-note.test.ts`

**Interfaces:**
- Consumes: types (Task 1); `BadRequest` from `src/team/ticket-router.ts`; `writeTextAtomic` from `src/state/atomic.ts`.
- Produces:
  - `export function validateOutcome(input: unknown, members: string[]): Pick<BrainstormCard, 'summary'|'options'|'recommended'|'recommendWhy'|'consensus'|'dissent'>` — the Global Constraints limits; input keys `summary`, `options`, `recommended`, `why` (stored as `recommendWhy`), `consensus`, `dissent`; unknown keys refused; every supporter must be in `members` (`` `<id> is not a member` ``); `recommended` out of range → `` `recommended must be an option index` ``. Throws `BadRequest`.
  - `export function validateIdeas(input: unknown): BrainstormIdea[]`, `export function validateLineup(input: unknown, o: { lead: string; techLead: string; known: (id: string) => boolean }): { members: string[]; why: string }` — `members` the extra ids only (lead and TechLead added, not listed; listing them is ignored), unknown id → `` `unknown persona <id>` ``, more than 4 → `` `at most 4 members besides the lead and the TechLead` ``; returns the full member list `[lead, techLead, ...others]`.
  - `export function noteSlug(topic: string): string`, `export function notePath(s: BrainstormSession): string` (repo-relative, `Docs/Brainstorms/<KEY>-<slug>.md`).
  - `export function renderNote(s: BrainstormSession, card: BrainstormCard, d: { action: 'accepted' | 'dropped'; option?: number; at: string; names: (id: string) => string; ticketKey?: string }): string` — sections in order: `# <KEY>: <topic>`, a line with date, origin (`started by the developer` / `from a question by <asker> in <ticketKey>` / `proposed by <name>`), `## Context` (when set), `## Members`, `## Ideas` (one `### <name>` per member, `passed` when passed), `## Options` (per option: title, description, `Pros:`, `Cons:`, `Supporters:`), `## Recommendation` (option title, why, `Consensus: yes` or `Consensus: no — <dissent>`), `## Decision` (`Accepted: <option title> (<date>)` or `Dropped (<date>)`).
  - `export function writeNote(repoRoot: string, rel: string, text: string): void` — creates `Docs/Brainstorms` if missing, refuses to overwrite an existing file (`Conflict`), writes atomically.
  - `export function optionText(card: BrainstormCard, i: number): string` — `<title>: <description> Pros: <pros> Cons: <cons>` plus ` No consensus: <dissent>` when `consensus` is false; used by the PM brief and the answer.

- [ ] **Step 1: Failing tests:**
  - `noteSlug('How should HR & AI see their work?')` → `'how-should-hr-ai-see-their-work'`; `noteSlug('???')` → `'topic'`; `noteSlug('Zażółć')` → `'za'` (`'za-'` trimmed; Review Focus 5); a 100-character topic → at most 40 characters, no trailing `-`.
  - `validateOutcome`: 1 option → 400; 5 options → 400; supporter not a member → 400; `consensus: false` without `dissent` → 400; `consensus: true` with `dissent` → 400; a valid input round-trips with `recommendWhy`.
  - `validateLineup`: 5 extras → 400; lead listed → ignored; returns `[lead, techLead, ...]`.
  - `validateIdeas`: 6 ideas → 400; `[]` → `[]`.
  - `renderNote` for an accepted answer-kind card contains `from a question by Bartek in GIL-012`, `### Kasia\n\npassed`, `Accepted: <title>`; for a dropped card `Dropped (2026-12-20)`.
  - `writeNote` into a temp repo root creates the folder; a second write of the same path throws `Conflict`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**; `npm test`.
- [ ] **Step 5: Commit** — `feat(claude-team): brainstorm outcome validation and note`.

### Task 3: BrainstormDesk

**Files:**
- Create: `src/team/brainstorm-desk.ts`
- Modify: `src/router.ts` (`RouterDeps.brainstorm: BrainstormStore` only; full wiring is Task 4)
- Test: `test/brainstorm-desk.test.ts` (setup mirrors `test/training-desk.test.ts`: temp persona dir with a PO, a TechLead, a PM, a Developer and a QA; a fake `DeskHost`; a fake `answer` callback recording calls)

**Interfaces:**
- Consumes: Tasks 1-2; `deliverTeamMessage`, `validateTeamMessage`, `isOpenQuestionToYou` as `TrainingDesk.postTeam` and `TicketDesk` use them.
- Produces `class BrainstormDesk`, `constructor(host: DeskHost, o: { answer: (ticket: string, text: string, replyTo: string) => Message })`, `export const BRAINSTORM_TURNS_PER_MEMBER = 6`, `export const BRAINSTORM_MAX_EXTRA = 4`:
  - `start(o: { topic: string; context?: string; question?: { ticket: string; message: string } }): BrainstormSession` — the developer's start. With `question`: the message must be an open persona question to the developer in that ticket (`Conflict` otherwise), at most one live session per question (`` `<question> already has brainstorm BS-NNN` ``), outcome `answer` with its author as asker. Without: outcome `ticket` and a `PM` must exist. Missing `PO`/`TechLead` → `Conflict` `` `hire a PO and a TechLead persona first` ``. Posts the topic as the developer's message, enqueues the lead with `[BS-NNN · line-up] Topic: <topic>` (+ `Context:`, `Suggested:`) and `Call set_lineup with up to 4 members besides you and <TechLead name>.`
  - `propose(author, channel, input: { topic, why, question?, members? })` (result type as `TrainingDesk.proposeTraining`) — any persona. In a ticket channel `question` is required and must be the author's own open question to you in that ticket (`` `ask the developer first, then propose a brainstorm on that question` `` / `` `<id> is not your open question to the developer` ``); in `dm-<author>` `question` is refused; elsewhere → 403. Adds a `proposal` card in `channel`, posts a `kind: 'brainstorm'` message carrying it.
  - `setLineup(author, channel, input)` — lead only, phase `lineup`; adds a `lineup` card in the session channel.
  - `submitIdeas(author, channel, input)` — members only, phase `ideas`, once (`` `your ideas are in` ``). When every member has an entry: posts `Ideas from the round:` with each member's ideas (`**<name>**: <title> — <text>` lines, `passed`), sets phase `discussion`, enqueues the lead with `[BS-NNN · discussion] All ideas are in. Lead the discussion; end with propose_outcome or close_brainstorm.`
  - `turnEnded(persona: string, channel: string): void` — in phase `ideas`, a member with no entry is recorded `'passed'`, then the same completion check as `submitIdeas`.
  - `developerMessage(session, text, replyTo?)` — to the lead always.
  - `postTeam(author, channel, input): PostTeamResult` — as training: members only; only the lead may write `to: 'you'`; phase `ideas` → 403 `` `submit_ideas first; the discussion starts when every member's ideas are in` ``; phase `lineup`/`closed` → 403.
  - `proposeOutcome(author, channel, input)` — lead only, phase `discussion` or `proposed`; adds an `outcome` card, phase `proposed`.
  - `close(author, channel, reason)` — lead only, no pending card; posts `No outcome: <reason>`, phase `closed`.
  - `closeByDeveloper(id: string): BrainstormSession` — any live phase; supersedes pending cards; posts `Closed by the developer.`
  - `questionAnswered(ticket: string, question: string): void` — closes a live `answer` session bound to it: supersedes pending cards, posts `No outcome: the question was answered by hand`.
  - `decide(cardId: string, action: 'start' | 'decline' | 'confirm' | 'accept' | 'drop', o?: { members?: string[]; option?: number }): BrainstormCard` — `Conflict` when the action does not fit the card kind.
    - `start`: runs the same role, PM and one-live-session-per-question checks as `start()`, then opens a session from the proposal (`origin: 'proposal'` or `'question'`, `proposedBy`, `source`, `suggested`), binds it, posts `Brainstorm BS-NNN started on this question.` (or `... on <topic>.`) in the source channel. `decline` posts `Brainstorm declined.` there.
    - `confirm`: `o.members` (extras only) when given replaces the line-up through `validateLineup`; `setMembers`; posts `Ideas round: <names>. Ideas stay hidden until everyone is in.`; enqueues every member with `[BS-NNN · ideas] Topic: <topic>` (+ context) and `Submit your own ideas with submit_ideas (0-5). You will see the others' ideas when all are in.`
    - `accept`: `o.option` defaults to `recommended`; `answer` kind with the question no longer open → `Conflict` `` `the question was already answered; drop the card` `` (nothing written). Writes the note (`writeNote(deps.repoRoot, notePath(s), renderNote(...))`), posts `<path> written; commit it.`, then `ticket`: enqueues the PM in `dm-<pm>` with `[BS-NNN · ticket] The developer accepted an option from brainstorm BS-NNN: <optionText>` + `Note: <path>` + `Open a ticket for it with open_ticket and start it as usual.` and posts `Sent to <PM name>: open a ticket from BS-NNN.`; `answer`: calls `o.answer(ticket, 'Answer from BS-NNN (<title>): <optionText> Note: <path>', question)`. Phase `closed`.
    - `drop`: writes the note with decision dropped, posts the commit line, phase `closed`.
  - `admit(persona, id): boolean`, `countTurn(id)`, `canRead(personaId, channel)`, `sessions()`, `session(id)`, `cards()`, `pendingCards()` — as `TrainingDesk`, with phase rules: `lineup` lead only; `ideas` members without an entry; `discussion` members; `proposed` lead only; `closed` none; one turn left → lead only; at the cap with no pending card → close with `No outcome: turn cap reached`.
  - Every change emits `{ type: 'brainstorm', session, card?, superseded? }`.

- [ ] **Step 1: Failing tests:**
  - start without a TechLead → `Conflict`; ticket-kind start without a PM → `Conflict`; start on a question that is already answered → `Conflict`; second start on the same question → `Conflict`.
  - propose from a ticket without `question` → 400 `ask the developer first...`; with someone else's question → 400; from `dm-<author>` with `question` → 400 (Review Focus 4); a second proposal in the same ticket supersedes the first.
  - line-up: non-lead `set_lineup` → 403; confirm with members `['kasia']` makes members `[ola, tomek, kasia]`, `turnCap` 18, and enqueues three ideas turns.
  - ideas: Kasia's `post_message` → 403; nothing about Tomek's ideas appears in the channel log after he submits and before the reveal; `turnEnded('kasia', 'bs-001')` without submit records `passed`; after the last entry the reveal is posted once and the lead is enqueued (Review Focus 1, 2).
  - discussion: a member's `to: 'you'` → 403; the lead's → delivered.
  - accept on a `ticket` card writes `Docs/Brainstorms/BS-001-<slug>.md` under the temp repo root, enqueues the PM with the option text and closes the session; accept on an `answer` card calls `answer` with `replyTo` the question id.
  - `questionAnswered` with an outcome card pending: session closed, card superseded, later `accept` → `AlreadyDecided` or `Conflict` (Review Focus 3).
  - cap: with members 2 (cap 12) after 11 turns only the lead is admitted; after 12 with no card the session is `closed` with `No outcome: turn cap reached`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**; `npm test`.
- [ ] **Step 5: Commit** — `feat(claude-team): brainstorm desk`.

### Task 4: Wiring — router, HTTP, MCP, prompt, main

**Files:**
- Modify: `src/router.ts`, `src/http/server.ts`, `src/mcp/server.ts`, `src/claude/args.ts`, `src/prompt.ts`, `src/main.ts`
- Test: `test/router.test.ts`, `test/http.test.ts`, `test/mcp.test.ts`, `test/prompt.test.ts`, `test/claude.test.ts` (exact tool lists)

**Interfaces:**
- Router: `brainstormDesk = new BrainstormDesk(host, { answer: (t, text, replyTo) => this.desk.developerMessage(ticket(t), text, replyTo) })`; `bs-` branches wherever `tr-` has one (`send`, `postTeam`, `turn()` admit/countTurn/prompt ctx `brainstorm`/`team` flag, `canRead`). In `send`'s ticket branch, after `desk.developerMessage`, call `brainstormDesk.questionAnswered(ticket.id, replyTo)` when `replyTo` is set. In `turn()`'s `finally`, call `brainstormDesk.turnEnded(persona.id, channel)` for `bs-` channels. Forwarding methods: `startBrainstorm(o)`, `proposeBrainstorm`, `setLineup`, `submitIdeas`, `proposeOutcome`, `closeBrainstorm`, `closeBrainstormByDeveloper(id)`, `brainstormSessions()`, `brainstormSession(id)`, `brainstormCards()`, `pendingBrainstormCards()`, `decideBrainstorm(cardId, action, o?)`.
- HTTP public: `GET /api/brainstorms`; `POST /api/brainstorms {"topic","context?","question?":{"ticket","message"}}` → 201; `POST /api/brainstorms/<id>/close`; `GET /api/brainstorms/cards[?status=pending]`; `POST /api/brainstorms/cards/<id> {"action":"start"|"decline"|"confirm"|"accept"|"drop","members?":[...],"option?":n}`. Internal: `POST /internal/brainstorm/{propose,lineup,ideas,outcome,close}`. `bs-` channels valid wherever `server.ts` accepts `deps.router.trainingSession(...)`. The developer's questions list includes brainstorm sessions as it does training.
- MCP tools (`offered(...)` gated): everyone `propose_brainstorm {topic, why, question?, members?}`; PO `set_lineup {members, why}`, `propose_outcome {summary, options, recommended, why, consensus, dissent?}`, `close_brainstorm {reason}`; everyone `submit_ideas {ideas}` (the backend checks membership). Bodies through the existing `defined()` helper.
- `teamTools` (`src/claude/args.ts`): every persona gains `propose_brainstorm` and `submit_ideas` after `record_fit`; the PO gains `set_lineup`, `propose_outcome`, `close_brainstorm`.
- `buildSystemPrompt` ctx gains `brainstorm?: BrainstormSession`; `## Brainstorm` section from `brainstormProtocol(p, s, roster)`: lead (phases, `set_lineup` limit of 4, outcome card shape with 2-4 options and supporters, mark no consensus honestly, `close_brainstorm` when nothing useful came out, only you talk to the developer); other members (in the ideas round submit your own ideas with `submit_ideas` before anything else and do not ask others; in the discussion answer the lead, address the lead not the developer). Every persona's prompt gains one line in the Harness section: `When a question you asked the developer deserves several views, propose a brainstorm on it with propose_brainstorm and the question's id.`
- `main.ts`: `new BrainstormStore({ sessions: <state>/brainstorm/sessions.json, cards: <state>/brainstorm/cards.json })` into the router deps; update every test deps builder that lists the training store (aie-desk, gap-desk, http, router, scouting-desk, training-desk tests).

- [ ] **Step 1: Failing tests** — HTTP: `POST /api/brainstorms` 201 then `GET /api/brainstorms` lists it; bad card action 400; `POST /api/brainstorms/bs-001/close` closes it. Router: a developer message in `bs-001` reaches the lead; answering a bound question in its ticket closes the session. MCP: `set_lineup` registered for the PO only, `propose_brainstorm` for a Developer. Prompt: the PO in `bs-001` gets `set_lineup` instructions; Tomek in the ideas phase gets `submit_ideas`; every persona prompt contains `propose_brainstorm`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**; `npm test`, `npm run typecheck`.
- [ ] **Step 5: Commit** — `feat(claude-team): brainstorm over router, HTTP and MCP`.

### Task 5: UI

**Files:**
- Modify: `ui/src/api.ts`, `ui/src/state.ts`, `ui/src/health.ts`, `ui/src/main.tsx`, `ui/src/components/ChannelList.tsx`, `ui/src/components/Chat.tsx`, `ui/src/components/TeamMessage.tsx`, `ui/src/components/Inbox.tsx`, `ui/src/theme.css`
- Create: `ui/src/components/BrainstormCard.tsx`
- Test: `test/ui-state.test.ts`, `test/ui-health.test.ts`

**Interfaces:**
- `api`: `brainstormSessions()`, `brainstormCards()`, `startBrainstorm(o)`, `closeBrainstorm(id)`, `decideBrainstorm(card, action, o?)`.
- `UiState`: `brainstorms: Record<string, BrainstormSession>`, `brainstormCards: Record<string, BrainstormCard>`; reducer handles the `brainstorm` event (session, card, and every `superseded` card) and the initial load; `pendingBrainstorm(s): BrainstormCard[]` (pending, session not closed, oldest first); `brainstormSessions(s)` (live first, then newest).
- `waitingPersonas(s)` adds the proposer of each pending `proposal` card and the lead of each pending `lineup`/`outcome` card.
- Health queue: item kind `'brainstorm'`, key `BS-NNN` (or `proposal` for a proposal card), persona the proposer or lead, text `proposal: <topic 80>` / `line-up: <names>` / `outcome: <summary 80>`; `enter` opens the card's channel; `a`/`s`/`r` do nothing for it.
- Channel list: a `brainstorms` group like `training`, row `BS-NNN · <topic 40>` with the phase, and a `new brainstorm` button opening a form (topic, context).
- Chat: header `BS-NNN · <topic>`, sub `<phase> · led by <lead name> · turns <used>/<cap>`, a `close` control while live; composer hint `to <lead name>`; during `ideas` a line `waiting for ideas: <n>/<members>` without names of who is missing; `kind: 'brainstorm'` messages render `BrainstormCard`.
- `TeamMessage`: an open persona question to you in a ticket gets a `brainstorm` button (form prefilled with the question text) unless a live session is bound to it, in which case it shows `in BS-NNN` linking the session.
- `BrainstormCard`: proposal (topic, why, suggested; `start`/`decline`); line-up (members with checkboxes, lead and TechLead fixed and disabled, max 4 others; `confirm`); outcome (summary; options with pros, cons, supporters; recommended preselected and starred; `no consensus` badge with dissent; radio to pick; `accept`/`drop`; a hint `reply to <lead> to ask for changes`). Decided cards show their status.

- [ ] **Step 1: Failing tests** — `waitingPersonas` includes Ola while a line-up card is pending and Bartek while his proposal is pending; `pendingBrainstorm` skips superseded cards and cards of closed sessions; the reducer marks cards from `superseded`; the health queue lists an outcome card with key `BS-001` and text starting `outcome:`; `healthKey` returns null for `a` on a brainstorm item.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**; `npm test`, `npm run typecheck`, `npm run ui:build`; check the brainstorms group, a line-up card and an outcome card in the running dashboard with a temp `--state` and `--personas-dir` (as the training smoke did), without writing the real `Docs/Brainstorms`.
- [ ] **Step 5: Commit** — `feat(claude-team): brainstorm in the UI`.

### Task 6: Docs

**Files:**
- Modify: `tools/claude-team/README.md` (new `## Team brainstorm` section after Persona training; `brainstorm/` in "Where state lives"; tools list), the design doc
- Test: none (docs); run the full checks.

- [ ] **Step 1:** README section covering: who takes part, the three ways to start (form, question button, `propose_brainstorm`), phases and the hidden ideas round, the turn cap, the outcome card and what accept and drop do for each kind, the note in `Docs/Brainstorms/` and committing it, closing a session, and answering a bound question by hand.
- [ ] **Step 2:** Design doc status `SHIPPED AS DESIGNED — see tools/claude-team/src/team/brainstorm-desk.ts, src/brainstorm/, src/state/brainstorm.ts and ui/src/components/BrainstormCard.tsx for current behavior; this doc will not be kept in sync with them.`, plus a "Changes made while building" section if anything moved.
- [ ] **Step 3:** `npm test`, `npm run typecheck`, `npm run ui:build` all green.
- [ ] **Step 4: Commit** — `docs(claude-team): team brainstorm in the README`.
