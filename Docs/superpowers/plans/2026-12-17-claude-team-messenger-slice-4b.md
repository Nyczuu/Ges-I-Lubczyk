# Claude Team Messenger, Slice 4b (Feedback Session) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The developer writes feedback about a persona in its profile. That opens a feedback session: a channel with HR, the persona and the developer. HR runs it in SBI form (situation, behaviour, impact). The persona answers in character and may push back. The session ends in one change card, which the developer applies, edits or drops.

**Architecture:** Builds on slices 1–4a (`tools/claude-team/`).
- **The session is a channel with its own store** (`fb-<NNN>`). It reuses the typed-message validation and delivery from ticket channels through a small adapter.
- **HR ends the session with one of two team tools.** `propose_change` posts a change card. `close_feedback` closes the session without a change, when the feedback maps to nothing.
- **Applying a card** does three things:
  - writes trait, model and effort changes through slice 3's `applyPersonaEdit`;
  - replaces the Character or Duties section through a new section writer;
  - records an agreement as accepted.

  Every change lands in the persona's change log, credited to the session.

**Tech Stack:** Same as before.

**Spec:** [`Docs/superpowers/specs/2026-12-16-claude-team-messenger-design.md`](../specs/2026-12-16-claude-team-messenger-design.md).
The relevant sections are "Feedback session", "Persona" (traits are concrete knobs), "Memory" (agreements), "Communication control", and "UI" (profile feedback field, change log, cards).

**Scope:**
- the feedback field and starting a session;
- the session channel, with HR, the persona and the developer;
- SBI flow with at most two rounds;
- `propose_change` and `close_feedback`;
- the change card with *apply / edit / drop*;
- the change log credited to the session;
- HR reading the persona's channels to find a situation.

**Out of scope:** suggesting skills when the gap is "doesn't know how to X" (that is skill scouting, slice 4c); several feedback sessions about one persona at the same time.

## Global Constraints

- **Starting a session.** Feedback written in the profile's feedback field opens a **feedback session**: a channel with HR, the persona and the developer.
- **Form: SBI (situation, behaviour, impact)**, not the "sandwich". HR asks for one concrete situation. When HR can find one in the channel history, HR offers it.
- **The persona takes part and may push back in character.** There are **two rounds at most**; after that HR proposes.
- **The session ends in one change card.** The card holds the diff to the persona's traits, character or duties, plus an agreement where one came out of the session. The situation and impact are the reason. Actions: *apply / edit / drop*. Applied changes are written to the persona file and appear in the profile's change log.
- **Every change must land on a concrete knob or an agreement.** Feedback that maps to nothing is said back to the developer instead of being written as an adjective.
- **Knob values** (as in slice 3):

  | Knob | Allowed values |
  |---|---|
  | `effort` | low, medium, high, xhigh, max |
  | `plan` | none, per-unit |
  | `selfReview` | none, checklist, full-reviewer |
  | `tests` | gates, edge-cases |
  | `asksWhen` | blocked, any-ambiguity |
  | `turnsPerTask` | 1–500 |
  | `maxActiveTickets` | 1–20 |
  | `model` | haiku, sonnet, opus, or the current model |

- **Unchanged rules:**
  - typed messages only, 150-word limit, every message stored and visible;
  - persona text is rendered as text nodes;
  - the backend never commits;
  - persona files are changed only through the existing edit paths.

## Review Focus

1. **The developer starts a second session about a persona that already has an open one.**
   - Expected: 409, and the existing session stays.
   - Test: Task 3, `one open session per persona`.
2. **A third round is attempted.** Someone addresses the persona after it has already replied twice in the session.
   - Expected: refused with an error telling HR to propose or close. No turn runs.
   - Test: Task 3, `the persona answers at most two rounds`.
3. **A change card that maps to nothing.** This covers an empty proposal and a trait value outside the table.
   - Expected: 400 with the reason. No card is posted.
   - Test: Task 2, `a proposal must change a knob, a section or add an agreement`.
4. **A change is applied to a persona file that changed since the card was posted** (for example by a profile edit).
   - Expected: applying uses the current file. The change log's `from` is the current value. A no-op field is skipped.
   - Test: Task 4, `apply uses the current persona values`.
5. **HR tries to read a channel of a persona that is not the subject of its open session.**
   - Expected: 403.
   - Test: Task 3, `HR reads only the subject persona's channels, only while the session is open`.

---

## File structure (new and changed)

```
tools/claude-team/
  src/types.ts                   + FeedbackSession, ChangeProposal, Message kind 'feedback' + proposalId, TeamEvent 'feedback'; Change.by widened to string
  src/state/feedback.ts          new: FeedbackStore (sessions + proposals, feedback.json)
  src/feedback/proposal.ts       new: validateProposal
  src/personas-edit.ts           + applyPersonaSections (Character / Duties rewrite)
  src/team/feedback-desk.ts      new: start, developerMessage, postFeedback, admit, propose, close, apply, drop
  src/router.ts                  + delegation to the feedback desk; turn() passes the session to the prompt
  src/prompt.ts                  + feedback protocol (HR and subject)
  src/http/server.ts             + POST /api/feedback, POST /api/feedback/:id/proposal, /internal routing for fb- channels, read access
  src/mcp/server.ts              + propose_change, close_feedback
  src/claude/args.ts             + both tools for role HR
  personas/hania.md              + feedback duty sentence
  ui/src/...                     profile feedback field, feedback channels in the list, ChangeCard, change log credit
  README.md                      feedback sessions
  test/feedback.test.ts, proposal.test.ts (new); personas-edit, router, http, mcp, prompt, personas, ui-state (extended)
```

## Shared types (added to `src/types.ts` in Task 1)

```ts
export interface FeedbackSession {
  id: string;            // channel id 'fb-001'
  key: string;           // 'FB-001'
  persona: string;       // the subject persona id
  hr: string;            // the HR persona id running it
  feedback: string;      // the developer's text (1..1000 chars)
  status: 'open' | 'proposed' | 'applied' | 'dropped' | 'closed';
  turnsUsed: number;     // persona turns in this session (HR + subject)
  at: string;
}
export interface ChangeProposal {
  id: string; session: string;
  edit?: PersonaEdit;                          // model / effort / traits (slice 3 shape)
  character?: string; duties?: string;         // full replacement text
  agreement?: { rule: string; why: string };
  situation: string; behaviour: string; impact: string;
  status: 'pending' | 'applied' | 'dropped' | 'superseded';
  at: string;
}
// Message: kind gains 'feedback'; new field proposalId?: string
// TeamEvent gains: | { type: 'feedback'; session: FeedbackSession; proposal?: ChangeProposal }
// Change.by: string — 'you' for profile edits, 'feedback FB-001' for applied cards
```

---

### Task 1: Feedback store and section writer

**Files:** Create `src/state/feedback.ts`. Modify `src/types.ts`, `src/personas-edit.ts`, `src/state/paths.ts` (`feedbackFile: <base>/feedback.json`). Test `test/feedback.test.ts` and `test/personas-edit.test.ts`.

**Interfaces:**
- Produces:
  - **`class FeedbackStore(file)`:**
    - `open(o: { persona; hr; feedback }): FeedbackSession`
      - id `fb-<NNN>`, one past the highest id seen; key upper-cased.
      - Throws `Conflict('<Name> already has an open feedback session (<KEY>)')` when a session for that persona has status `open` or `proposed`.
    - `get(id)`, `list()`, `openFor(persona): FeedbackSession | undefined`.
    - `setStatus(id, s)`, `countTurn(id)`.
    - `propose(p: Omit<ChangeProposal, 'id' | 'at' | 'status'>): ChangeProposal`
      - Supersedes the session's pending proposal.
      - Sets the session to `proposed`.
    - `getProposal(id)`, `pendingProposal(session)`.
    - `decideProposal(id, s: 'applied' | 'dropped')`
      - Throws `AlreadyDecided` when the proposal is not pending.
      - Sets the session to `applied` or `dropped`.
  - **`applyPersonaSections(file: string, p: Persona, s: { character?: string; duties?: string }, by: string): Change[]`** in `src/personas-edit.ts`:
    - Replaces the text under `## Character` and `## Duties` in the body. It keeps the frontmatter byte-identical and keeps the file's line ending.
    - Runs a `parsePersona` sanity check before an atomic write, then updates the in-memory `p`.
    - Returns one `Change` per section that really changed. `field` is `character` or `duties`; `from` and `to` are the full texts.
    - Rejects text that has a line starting with `#`, an empty value, or a value over 600 (character) or 1500 (duties) characters, with `UnsupportedLayout`-style errors that map to 422.
  - **`applyPersonaEdit`** gains an optional `by` argument (default `'you'`) that it passes through to the `Change` objects.
- [ ] **Step 1: Failing tests:**
  - `opening a session numbers it and refuses a second open one for the persona`.
  - `a new proposal supersedes the pending one and marks the session proposed`.
  - `deciding a proposal closes the session`.
  - `section writer replaces Duties and keeps frontmatter and line endings`: the test uses CRLF and LF temp copies.
  - `section writer refuses headings and oversized text and writes nothing`.
  - `applyPersonaEdit records who made the change`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): feedback store and persona section writer`.

### Task 2: Proposal validation

**Files:** Create `src/feedback/proposal.ts`. Test `test/proposal.test.ts`.

**Interfaces:**
- Consumes `validatePersonaEdit` (slice 3).
- Produces `validateProposal(p: Persona, input: unknown): { ok: true; proposal: Omit<ChangeProposal, 'id' | 'session' | 'at' | 'status'> } | { ok: false; error: string }`:
  - `situation`, `behaviour` and `impact` are each required: single-line, 1–300 characters.
  - At least one of `edit`, `character`, `duties` or `agreement` must be present. Otherwise the error is `a proposal must change a knob, a section or add an agreement`.
  - `edit` goes through `validatePersonaEdit(p, edit)`, and its error is passed through. An edit that changes nothing compared with `p` is an error: `the edit changes nothing`.
  - `character` (1–600 characters) and `duties` (1–1500 characters) have no line starting with `#`, and each must differ from the current text.
  - `agreement.rule` and `agreement.why` are single-line, 1–300 characters each.
  - Unknown keys give the error `unknown field: <k>`.
- [ ] **Step 1: Failing tests:**
  - `a knob change with SBI passes`.
  - `an agreement alone passes`.
  - `a proposal must change a knob, a section or add an agreement`: covers `{}`, SBI with nothing else, and `edit: { traits: { asksWhen: 'sometimes' } }`.
  - `SBI fields are required and single-line`.
  - `section text with a heading is refused`.
  - `an edit to the current value is refused`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): validate feedback change proposals`.

### Task 3: The feedback desk — start, talk, propose, close

**Files:** Create `src/team/feedback-desk.ts`. Modify `src/router.ts`, `src/http/server.ts`, `src/mcp/server.ts`, `src/claude/args.ts`, `src/team/questions.ts` if needed, and `src/main.ts`. Tests: `test/router.test.ts`, `test/http.test.ts`, `test/mcp.test.ts`, `test/claude.test.ts`.

**Interfaces:**
- Consumes `FeedbackStore` (Task 1), `validateProposal` (Task 2), and slice 2a's `validateTeamMessage` and `renderForInput`.
- Produces the following.
  - **`RouterDeps.feedback: FeedbackStore`.**
  - **`Router.startFeedback(persona: string, text: string): FeedbackSession`**:
    - The HR persona is the first loaded persona with role `HR`. With none, throw `Conflict('hire an HR persona first')`.
    - The subject may not be the HR persona itself (`Conflict`).
    - `text` must be 1–1000 characters (`HttpError` 400 at the route).
    - It opens the session and posts the developer's text as `{ author: 'you', kind: 'text', text, to: hr }` in the session channel.
    - It enqueues an HR turn with the input `[<KEY> · feedback] Feedback about <Name> from the developer: <text>`.
    - It emits `{ type: 'feedback', session }`.
  - **Adapter.** `sessionAsTicket(s): Ticket` returns `{ id, key, title: 'Feedback on <Name>', members: [hr, persona], status: 'open', turnsUsed, turnCap: 16, … }`. It is used only to call `validateTeamMessage` and `renderForInput`, so addressees can only be `hr`, the subject, or `you`.
  - **Developer messages in an `fb-` channel** go to HR by default, or to the subject with a leading `@<id>`. This is the same parsing as ticket channels. A message in a session whose status is `applied`, `dropped` or `closed` gets 409.
  - **`postFeedback(author, channel, input)`** handles `post_message` into an `fb-` channel:
    - Only HR and the subject may post (403 otherwise).
    - The message is validated with the adapter.
    - A message addressed to a persona enqueues that persona's turn in the channel.
    - Questions to `you` show in Needs you: `/api/questions` also scans the open sessions' channels.
  - **Two rounds.**
    - When a message is addressed to the subject and the subject has already posted 2 team messages in the session, refuse it with 403 and the error `two rounds are done; propose the change with propose_change or close with close_feedback`. Nothing is stored and no turn runs.
    - This is the hard limit. The prompt also states it (Task 5).
  - **Turn cap.** `admit` for an `fb-` channel counts turns with `countTurn`. At 16 turns the session is set to `closed`, and the line `Feedback session closed: turn limit reached.` is posted. Further turns are dropped.
  - **`Router.proposeChange(persona, channel, input)`**:
    - HR only; the channel must be HR's own `open` or `proposed` session (otherwise 403).
    - It validates with `validateProposal` (400 on error).
    - It stores the proposal and posts `{ kind: 'feedback', author: hr, text: 'Change proposal for <Name>', proposalId }`.
    - It emits `feedback` with the session and the proposal.
  - **`Router.closeFeedback(persona, channel, reason)`**:
    - HR only, on its own open session. `reason` is single-line, 1–300 characters.
    - It sets the session to `closed` and posts the system status `No change: <reason>`. It emits.
  - **Read access.** In `/internal/channels/:id`, HR may also read the subject persona's `dm-<subject>` channel and every ticket channel the subject is a member of, but only while HR has an `open` or `proposed` session about that persona.
  - **HTTP:**
    - `POST /api/feedback` with `{ persona, text }` returns 201 with the session. An unknown persona gives 404; a `Conflict` gives 409.
    - `GET /api/feedback` returns all sessions.
    - The `/internal/messages` routing sends `fb-` channels to `postFeedback`.
    - `POST /internal/proposals` takes `{ persona, channel, proposal }`.
    - `POST /internal/feedback-close` takes `{ persona, channel, reason }`.
  - **MCP:**
    - `propose_change` takes `{ edit?, character?, duties?, agreement?, situation, behaviour, impact }` and returns `Posted the change card.` or the error.
    - `close_feedback` takes `{ reason }` and returns `Closed without a change.`
    - Both are registered for role HR in `teamTools`.
- [ ] **Step 1: Failing tests:**
  - `starting a session posts the feedback and wakes HR`.
  - `one open session per persona`.
  - `no HR persona, no session`.
  - `developer messages go to HR unless @subject`.
  - `HR and the subject talk through post_message; others are refused`.
  - `the persona answers at most two rounds`: after the subject has posted 2 messages, a third question from HR to the subject gets 403, and no run happens.
  - `HR proposes a change card`.
  - `an invalid proposal posts nothing`.
  - `HR closes without a change`.
  - `HR reads only the subject persona's channels, only while the session is open`.
  - `the session stops at 16 turns`.
  - In `test/mcp.test.ts`: `propose_change and close_feedback call the backend`.
  - In `test/claude.test.ts`: `team tools by role` gains the HR tools.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): feedback sessions with HR and the persona`.

### Task 4: Apply, edit or drop the change card

**Files:** Modify `src/team/feedback-desk.ts`, `src/router.ts` and `src/http/server.ts`. Test `test/router.test.ts` and `test/http.test.ts`.

**Interfaces:**
- Consumes the store (Task 1), `applyPersonaEdit(file, p, edit, by)`, `applyPersonaSections`, `ChangeLog`, `AgreementStore`, `Router.noteAgreement`, and the `personasDir` from `RouterDeps`.
- Produces:
  - **`Router.applyProposal(id): ChangeProposal`.** It throws `Conflict` unless the proposal is pending, then:
    1. If `edit` is present, it calls `applyPersonaEdit(file, persona, edit, 'feedback <KEY>')`. Fields that now equal the current value are skipped by the existing no-op rule.
    2. If `character` or `duties` is present, it calls `applyPersonaSections(…, 'feedback <KEY>')`.
    3. If `agreement` is present, it calls `agreements.propose({ persona, rule, why, withWhom: 'you', channel: session.id })`, then `agreements.decide(id, 'accepted')`, emits the agreement, and calls `noteAgreement`.
    4. It appends every change to the `ChangeLog`, decides the proposal `applied`, emits `persona` (the view), `feedback` and `agreement`, and posts the system status `Applied: <comma-separated fields>[, agreement]. personas/<id>.md changed; commit it.` The path is relative to the repo when the file is inside it, as in slice 4a.
    5. When a step throws a 422 layout error, nothing after it runs. Earlier steps are already written. The proposal stays pending, and the error message names the step that failed.
  - **`Router.dropProposal(id)`.** It decides `dropped` and posts `Change proposal dropped.`
  - **Edit** is a reply to HR in the session channel, which is already routed. HR then calls `propose_change` again, and that supersedes the pending proposal.
  - **HTTP:** `POST /api/feedback/proposals/:id` with `{ action: 'apply' | 'drop' }` returns 200 with the proposal, 404 for an unknown id, 409 when it is not pending, 422 for a layout error, and 400 for a bad body.
- [ ] **Step 1: Failing tests** (temp personas folders):
  - `apply writes knobs, sections and an accepted agreement, credited to the session`.
  - `apply uses the current persona values`: a profile edit after the proposal makes one knob a no-op. That knob is skipped, and the other knob's change log `from` is the current value.
  - `drop closes the session without changes`.
  - `a superseded proposal cannot be applied`.
  - In `test/http.test.ts`: `proposal API applies, drops, 404s and 409s`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): apply or drop a feedback change card`.

### Task 5: Prompts and Hania's duty

**Files:** Modify `src/prompt.ts`, `src/router.ts` (pass the session into `buildSystemPrompt` for `fb-` channels), `personas/hania.md`, `test/prompt.test.ts` and `test/personas.test.ts`.

**Interfaces:**
- Produces:
  - **`buildSystemPrompt(p, accepted, ctx)`.** `ctx` gains `feedback?: FeedbackSession`. With it, the prompt adds a `## Feedback session` section. Its text depends on who is reading.
  - **HR text (exact):**
    `You are running feedback session <KEY> about <Name>. Use SBI: ask the developer for one concrete situation, or offer one you found with read_channel in <Name>'s channels; then the behaviour and its impact. Ask <Name> for their view with post_message; <Name> may push back. After at most two rounds, call propose_change with a change that lands on a concrete knob (model, effort, traits), a rewritten Character or Duties section, or one agreement, giving situation, behaviour and impact as the reason. If the feedback maps to nothing concrete, call close_feedback and say why. Never write adjectives into the persona.`
  - **Subject text (exact):**
    `You are the subject of feedback session <KEY>, run by <HR name>. Answer in character: say what you did and why, accept a better argument, and push back with reasons when you disagree. You have at most two replies; keep each short.`
  - **Ticket protocol:** it is not included for `fb-` channels.
  - **`personas/hania.md` duties:** add, before her handoff contract, `Runs feedback sessions when the developer writes feedback about a persona: SBI, at most two rounds with the persona, then one change card or a close with the reason.` Her handoff contract stays the last sentence.
- [ ] **Step 1: Failing tests:**
  - `HR gets the feedback protocol in a session`.
  - `the subject gets the subject protocol`.
  - `no ticket protocol in a feedback channel`.
  - In `test/personas.test.ts`: Hania's duties include `feedback sessions`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): feedback session prompts`.

### Task 6: UI

**Files:** Create `ui/src/components/ChangeCard.tsx`. Modify `ui/src/state.ts`, `ui/src/api.ts`, `ui/src/main.tsx`, `ui/src/components/Profile.tsx`, `ui/src/components/ChannelList.tsx`, `ui/src/components/Chat.tsx` and `ui/src/components/Inbox.tsx`. Test `test/ui-state.test.ts`.

**Interfaces:**
- Consumes the feedback API and the `feedback` event.
- Produces:
  - **`api`:** `feedback()`, `startFeedback(persona, text)` and `decideProposal(id, action)`.
  - **State.** `UiState.feedback: Record<string, FeedbackSession>` and `UiState.proposals: Record<string, ChangeProposal>`. Both are upserted by the `feedback` event and loaded on startup and on reconnect. Session channels get their message lists like tickets do. Pending proposals count in Needs you.
  - **Profile:**
    - A **feedback** field (textarea plus a *start feedback session* button). It shows only when an HR persona exists and the profile is not HR's own.
    - On submit it starts the session and opens its channel.
    - While the persona has an open session, the field is replaced by a link to that session.
    - The change log shows the `by` value, either `you` or `feedback FB-001`.
  - **Channel list:** a `feedback` section listing sessions as `<KEY> · <Name>` with their status, newest first.
  - **ChangeCard** (for `kind: 'feedback'` messages):
    - SBI as three labelled lines;
    - each knob change as `field: old → new`, where old is the persona's current value;
    - for Character and Duties, the old text and the new text as two blocks;
    - the agreement, as rule plus why;
    - the buttons *apply* (primary), *edit* (focuses the composer) and *drop*. A busy guard stops double clicks.
    - A decided proposal shows `applied`, `dropped` or `superseded`, with no buttons.
    - Every value renders as a text node.
- [ ] **Step 1: Failing tests:**
  - `feedback events upsert sessions and proposals; pending proposals count in Needs you`.
  - `a decided proposal leaves Needs you`.
  - `feedback channels appear newest first`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`, `npm run typecheck` and `npm run ui:build`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): feedback field, sessions and change card in the UI`.

### Task 7: README and live smoke

**Files:** Modify `README.md`.

- [ ] **Step 1: README.** Add a section on feedback sessions covering:
  - how to start one;
  - SBI and the two rounds;
  - the change card: what it can change, apply, edit and drop;
  - "no change" closes;
  - the change log credit;
  - the persona file changes, and that you commit them.
- [ ] **Step 2: Live smoke.** This spends a few turns.
  1. Start the backend on a **scratch copy** of `personas/` and a fresh state dir.
  2. Start feedback on `kasia` with: `In GIL-006 Kasia asked me three times whether to add E2E tests for non-critical paths. She should decide that herself: E2E covers only critical paths.`
  3. Expected:
     - Hania asks for, or offers, the situation, then asks Kasia;
     - Kasia replies in character, at most twice;
     - Hania posts one change card. It is likely an agreement, and maybe also `asksWhen: blocked`, with SBI.
  4. Apply it.
  5. Expected:
     - the scratch `kasia.md` shows the knob change (when one was proposed);
     - the agreement is accepted;
     - the change log credits `feedback FB-001`.
  6. Record the flow and anything that needed a nudge in the commit message.
- [ ] **Step 3:** Commit: `docs(claude-team): feedback sessions`.

---

## Calls made in this plan (developer to check)

1. **The SBI procedure lives in the persona prompt, not in a repo skill.** The spec names an HR skill `feedback-session`. A repo skill would be a harness artefact (lint, frontmatter rules) that only this module uses, so the plan uses a protocol section in the persona prompt instead, the same way ticket channels work.
2. **One open session per persona.** The persona answers at most twice; the backend enforces this. A session also has a cap of **16 turns**.
3. **HR may read the subject's direct and ticket channels, only while the session is open,** so it can offer a situation from history.
4. **The change card can change four things:** model, effort and traits (slice 3's knobs), full replacement Character or Duties text, and at most one agreement. Feedback that maps to nothing ends with `close_feedback` and a reason.
5. **Applying uses the persona's current values,** so a knob that already changed meanwhile is skipped. Steps already written stay written when a later step fails. The card stays pending and names the step that failed.
6. **The developer commits the persona file changes,** as before.
