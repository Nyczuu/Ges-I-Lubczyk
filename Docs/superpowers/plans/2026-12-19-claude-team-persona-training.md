# Persona training Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A training session (`tr-NNN`) in which Hania, Rafał, Marta and the persona's team lead give an existing persona a new function (a `Duties` paragraph, skills, tools, maybe a sharper `specialty`) under hard limits, or send it to recruitment.

**Architecture:** A new `TrainingDesk` beside `ScoutingDesk`, with its own store (`<state>/training/`), card validator and limit checker. R&D and AI Engineer tools from scouting also accept a live training channel. Router, HTTP, MCP, prompt and UI gain a `tr-` branch next to every `sc-` branch.

**Tech Stack:** Node ≥24 (TS type stripping), `node --test`, Preact + Vite UI, MCP server over stdio.

**Spec:** `Docs/superpowers/specs/2026-12-19-claude-team-persona-training-design.md`

## Global Constraints

- All commands run from `tools/claude-team`: `npm test`, `npm run typecheck`, `npm run ui:build`. `node --test` cannot import `.tsx`; UI logic that needs a test lives in `.ts` files.
- Everything written into the repo is in English. Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Tests never write the real `personas/*.md`, `personas/teams.yml`, `Docs/knowledge-base` or `~/.claude-team`: temp dirs only. Tests make no network calls.
- The backend never commits. Every persona-file write ends with the channel line `<file> changed; commit it.`
- Limits, exact: `Duties` 1500 characters (`SECTION_LIMITS.duties`), `uses` 10 entries, 3 tools added per training, 16 tools in total.
- A limit refusal names the limit and contains the words `recruit instead`.
- New tools pass `validateToolRequest(tool, { hiring: true, holder: { name, tools } })`; `WebSearch`/`WebFetch` are never granted; a persona holding either gets no tool and the refusal is the existing `<name> reads the web and gets no other tools` (no `recruit instead`).
- Persona turns per training session: 30. `request` 1-1000 characters; `duties` addition 1-400; `reason`, `extension`, fit `reason` single lines 1-300; `specialty` ≤120 (`SPECIALTY_MAX`).
- HR cannot be the subject. One live (`open` or `proposed`) training session per persona. Training cannot start while the persona has a live feedback session, and feedback cannot start while it has a live training session.
- Change-log credit: `training TR-NNN`.

## Review Focus

1. A persona file with CRLF line endings, or with no `Handoff contract:` paragraph: the addition lands as its own paragraph (before the first `Handoff contract:` paragraph, else at the end), every other byte of the file unchanged. Test in Task 1.
2. Tool strings with spaces and patterns (`Bash(dotnet test:*)`, `Write(Docs/Specs/**)`): the rewritten `tools: [...]` line round-trips through `parsePersona` with the same list plus the new ones. Test in Task 1.
3. The persona file changed between card and apply (a scouting add pushed `uses` to 10): apply is refused with `recruit instead` and nothing is written. Test in Task 4.
4. The lead is already a member by role (Marta for Rafał) or is the subject (Tomek, Kasia, Piotr, Marta): members are not duplicated, and a self-led persona has no lead. Test in Task 4.
5. R&D and AI Engineer tools called from a training channel work, and from a closed training channel are refused. Test in Task 4.

---

### Task 1: Limits and persona-file writers

**Files:**
- Create: `src/training/limits.ts`
- Modify: `src/personas-edit.ts` (new writers beside `appendPersonaUse`)
- Test: `test/training-limits.test.ts`, `test/personas-edit.test.ts` (add cases; create the file if absent)

**Interfaces:**
- Produces:
  - `export const TRAINING_LIMITS = { duties: 1500, uses: 10, toolsAdded: 3, tools: 16 } as const;`
  - `export interface TrainingUsage { duties: number; uses: number; tools: number; toolsAdded: number }`
  - `export function dutiesWithAddition(duties: string, addition: string): string` — the `Duties` text the file would hold: `addition` as its own paragraph before the first paragraph starting `Handoff contract:`, else appended; paragraphs separated by one blank line.
  - `export function trainingUsage(p: Persona, change: { duties: string; uses: string[]; tools: string[] }): TrainingUsage` — counts after the change; `uses`/`tools` already held are not counted twice.
  - `export function limitError(p: Persona, change: { duties: string; uses: string[]; tools: string[] }): string | null` — first exceeded limit, e.g. `` `uses would be 11 of 10; recruit instead` ``, `` `tools added would be 4 of 3; recruit instead` ``, `` `tools would be 17 of 16; recruit instead` ``, `` `duties would be 1534 of 1500 characters; recruit instead` ``.
  - In `personas-edit.ts`: `export function appendPersonaDuties(file: string, p: Persona, addition: string, by: string): Change[]` (one `Change` with field `duties`, written through the same section code `applyPersonaSections` uses) and `export function appendPersonaTools(file: string, p: Persona, tools: string[], by: string): Change[]` (rewrites the single `tools: [...]` line with the quoting of `renderPersonaFile` in `src/hr/offer.ts`; skips tools already held; one `Change` with field `tools`, from/to the joined lists; any other layout throws `UnsupportedLayout`).

- [ ] **Step 1: Write failing tests**

```ts
test('dutiesWithAddition puts the function before the handoff contract', () => {
  assert.equal(dutiesWithAddition('Does A.\n\nHandoff contract: to the PM.', 'Also does B.'),
    'Does A.\n\nAlso does B.\n\nHandoff contract: to the PM.');
  assert.equal(dutiesWithAddition('Does A.', 'Also does B.'), 'Does A.\n\nAlso does B.');
});
test('limitError names the first exceeded limit and says recruit instead', () => {
  const p = persona({ uses: Array.from({ length: 10 }, (_, i) => `u${i}`), tools: ['Read'] });
  assert.equal(limitError(p, { duties: 'x', uses: ['new'], tools: [] }), 'uses would be 11 of 10; recruit instead');
  assert.equal(limitError(p, { duties: 'x', uses: ['u1'], tools: [] }), null);           // already held, not counted
  assert.match(limitError(p, { duties: 'x', uses: [], tools: ['Grep', 'Glob', 'Edit(a/**)', 'Write(a/**)'] })!, /tools added would be 4 of 3; recruit instead/);
});
test('appendPersonaTools round-trips patterns and keeps CRLF', () => { /* temp copy of a persona file with CRLF and tools [Read, "Bash(dotnet test:*)"]; append ["Bash(git diff:*)", "Read"]; parsePersona(file).tools deep-equals [Read, Bash(dotnet test:*), Bash(git diff:*)]; every other line byte-identical; returned Change field 'tools' */ });
test('appendPersonaDuties keeps the rest of the file byte for byte', () => { /* CRLF file without a handoff contract; addition at the end of Duties; Character and frontmatter unchanged */ });
test('appendPersonaTools refuses a block-list tools layout', () => { /* tools:\n  - Read  → throws UnsupportedLayout */ });
```

- [ ] **Step 2: Run, expect FAIL** — `node --test test/training-limits.test.ts test/personas-edit.test.ts` → missing exports.
- [ ] **Step 3: Implement** the functions above. Count `Duties` characters on `dutiesWithAddition(...)` output, as `applyPersonaSections` would write it.
- [ ] **Step 4: Run, expect PASS**, then `npm test`.
- [ ] **Step 5: Commit** — `feat(claude-team): training limits and persona duties/tools writers`.

### Task 2: Types and the training store

**Files:**
- Modify: `src/types.ts`
- Create: `src/state/training.ts`
- Test: `test/training-store.test.ts`

**Interfaces:**
- Produces (in `src/types.ts`):

```ts
export interface FitRecord { verdict: 'fits' | 'sharpen' | 'outside'; specialty?: string; reason: string; by: string; at: string }
export interface ToolReview { tool: string; verdict: 'ok' | 'reject'; notes: string; by: string; at: string }
export interface TrainingSession {
  id: string; key: string;                 // 'tr-001' / 'TR-001'
  persona: string; request: string; origin: 'developer' | 'hr';
  hr: string; rnd: string; aie: string; lead?: string;   // no lead: the developer judges fit
  fit?: FitRecord; toolReviews: ToolReview[];
  status: 'open' | 'proposed' | 'closed'; turnsUsed: number; at: string;
}
export interface TrainingTool { tool: string; why: string; review: string }   // review: the AI Engineer's notes
export interface TrainingCard {
  id: string; session: string; persona: string; kind: 'training' | 'recruit';
  duties?: string; skills?: SkillSuggestion[]; tools?: TrainingTool[]; specialty?: string;
  fit?: FitRecord; extension?: string; usage?: TrainingUsage;          // kind 'training'
  reason?: string; role?: string; team?: string;                         // kind 'recruit' (specialty shared)
  status: 'pending' | 'applied' | 'dropped' | 'recruited' | 'dismissed' | 'superseded'; at: string;
}
```

  `TrainingUsage` moves to `types.ts` (re-exported by `limits.ts`). `Message.kind` gains `'training'`; `Message` gains `trainingCardId?: string`. `TeamEvent` gains `{ type: 'training'; session: TrainingSession; card?: TrainingCard }`.
- Produces `class TrainingStore` (`src/state/training.ts`), mirroring `ScoutingStore`'s file handling:
  `constructor(files: { sessions: string; cards: string })`, `open(o: Omit<TrainingSession, 'id'|'key'|'status'|'turnsUsed'|'at'|'toolReviews'|'fit'>): TrainingSession`, `get(id)`, `all()`, `setStatus(id, status)`, `countTurn(id)`, `setFit(id, fit: FitRecord)`, `addToolReview(id, r: ToolReview)` (a later review of the same exact tool replaces the earlier), `propose(o: Omit<TrainingCard,'id'|'status'|'at'>): TrainingCard` (supersedes the session's pending card), `card(id)`, `allCards()`, `pendingCards()`, `decide(id, status: 'applied'|'dropped'|'recruited'|'dismissed'): TrainingCard` (throws `AlreadyDecided` unless pending).

- [ ] **Step 1: Failing tests** — `open` numbers `tr-001`, `tr-002`; `propose` twice leaves the first `superseded`; `addToolReview` replaces by exact tool string only (`Bash(git diff:*)` vs `Bash(git log:*)` are two reviews); `decide` on a decided card throws `AlreadyDecided`; a fresh store over the same files reads everything back.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**; `npm run typecheck`.
- [ ] **Step 5: Commit** — `feat(claude-team): training session and card store`.

### Task 3: Card validation

**Files:**
- Create: `src/training/card.ts`
- Modify: `src/scout/card.ts` (`CardContext.session` becomes `Pick<ScoutingSession, 'includeSkipped' | 'aie'>`)
- Test: `test/training-card.test.ts`

**Interfaces:**
- Consumes: `validateCard` (scouting items), `validateToolRequest`, `limitError`, `trainingUsage`, `dutiesWithAddition` (Task 1), types (Task 2).
- Produces:
  - `export interface TrainingContext extends Omit<CardContext, 'session'> { session: TrainingSession; teams: Team[] }`
  - `export function validateTraining(input: unknown, ctx: TrainingContext): Omit<TrainingCard, 'id'|'session'|'persona'|'status'|'at'>` — throws `BadRequest`. Fields: `duties` (required, 1-400), `skills?` (scouting items; skips respected: pass `{ includeSkipped: false, aie: session.aie }`), `tools?` (`{tool, why}[]`, at most 3 entries, `why` single line 1-300), `specialty?`, `extension` (required single line 1-300). Unknown keys refused. Rules, in this order:
    1. With `session.lead`: `session.fit` required (`` `the team lead has not judged fit yet` ``); `outside` → `` `the team lead judged it outside the specialty; recommend_recruit` ``; `sharpen` → card `specialty` is the fit's, and a different `specialty` in the input is refused; `fits` → `specialty` in the input is refused.
    2. Without a lead: `fit` is left off; `specialty` optional.
    3. Each tool: `validateToolRequest(tool, { hiring: true, holder: { name: persona.name, tools: persona.tools } })` error passes through; a tool the persona holds → `` `<tool> is already held` ``; no `ok` review of that exact string in `session.toolReviews` → `` `<tool> has no ok review from the AI Engineer` ``. `TrainingTool.review` is that review's notes.
    4. `limitError(persona, { duties: dutiesWithAddition(persona.duties, duties), uses, tools })` → `BadRequest` with that text.
    Returns `kind: 'training'`, the fit snapshot and `usage`.
  - `export function validateRecruit(input: unknown, teams: Team[]): Pick<TrainingCard, 'kind'|'reason'|'role'|'team'|'specialty'>` — `reason` single line 1-300, `role` 1-40, `team` an id in `teams`, `specialty?` ≤120.

- [ ] **Step 1: Failing tests** (one per rule): fit missing; `outside`; `sharpen` takes the lead's specialty; `fits` refuses a specialty; tool without review; tool with a `reject` review; `WebFetch` refused; R&D subject with any tool → `Rafał reads the web and gets no other tools`; held tool; 4 tools; uses 11 → `recruit instead`; a valid card carries `usage` `{ uses, tools, toolsAdded, duties }`. Existing `test/scout-card.test.ts` still passes.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**; `npm test`.
- [ ] **Step 5: Commit** — `feat(claude-team): training and recruit card validation`.

### Task 4: TrainingDesk

**Files:**
- Create: `src/team/training-desk.ts`
- Modify: `src/team/scouting-desk.ts` (R&D/AI Engineer tools accept a live training channel), `src/team/feedback-desk.ts` (start conflict), `src/router.ts` (`RouterDeps.training: TrainingStore`)
- Test: `test/training-desk.test.ts` (setup mirrors `test/scouting-desk.test.ts`: temp persona dir with an HR, R&D, AI Engineer, a Developer and a TechLead lead, `teams.yml` in the temp dir)

**Interfaces:**
- Consumes: Tasks 1-3; `deliverTeamMessage`, `validateTeamMessage` as `ScoutingDesk.postTeam` uses them.
- Produces `class TrainingDesk` (`constructor(host: DeskHost)`), `export const TRAINING_TURN_CAP = 30`:
  - `start(o: { persona: string; request: string; origin: 'developer' | 'hr'; hr?: string }): TrainingSession` — throws `NotFound`, `BadRequest`, `Conflict`: HR subject (`` `HR runs training; it cannot be trained` ``), missing HR/R&D/AI Engineer (`hire an HR, an R&D and an AI Engineer persona first`, wording from scouting's `andList`), live training (`` `<name> already has training session TR-NNN` ``), live feedback (`` `<name> has feedback session FB-NNN open` ``). Lead: the persona's team's `lead` from `loadTeams(personasDir)` when that persona is loaded and is not the subject. Posts the request (as `you` or as HR, like scouting) and enqueues HR with `[TR-NNN · training] <name>: <request>`.
  - `startFromHr(author: string, channel: string, input: { persona?: unknown; request?: unknown })` — HR only, from `dm-<author>`; result type like `StartScoutingResult`.
  - `developerMessage(session, text, replyTo?)`, `postTeam(author, channel, input): PostTeamResult` — as scouting; members are `hr`, `rnd`, `aie`, `lead` de-duplicated; only HR addresses `you`.
  - `recordFit(author, channel, input: { verdict, specialty?, reason })` — only `session.lead`; `sharpen` needs `specialty` (1-120), others refuse one. Posts `` `<lead> judged fit: <verdict> — <reason>` ``.
  - `reviewTool(author, channel, input: { tool, verdict, notes })` — only `session.aie`; `tool` must pass `validateToolRequest(tool, { hiring: true })`; notes 1-600. Posts `` `<name> reviewed tool <tool>: <verdict>.` ``.
  - `proposeTraining(author, channel, input)`, `recommendRecruit(author, channel, input)` — HR only, live session; post a `kind: 'training'` message with `trainingCardId`, set status `proposed`.
  - `close(author, channel, reason)` — HR only, status `open`; posts `No change: <reason>`.
  - `decide(cardId: string, action: 'apply' | 'drop' | 'recruit' | 'dismiss'): TrainingCard` — `apply`/`drop` on `training` cards, `recruit`/`dismiss` on `recruit` cards (`Conflict` otherwise). `apply` mirrors `FeedbackDesk.apply` (`src/team/feedback-desk.ts`): re-run `limitError` against the persona as loaded now (refusal → `Conflict`, nothing written), then specialty (`applyPersonaEdit`), `appendPersonaDuties`, each `appendPersonaUse` (logged like scouting's add), `appendPersonaTools`, each step named on failure, card stays pending on failure; success posts `Applied: <fields>. <file> changed; commit it.` and closes the session. `recruit` mirrors `GapDesk.recruit`: card `recruited`, session closed, HR enqueued in `dm-<hr>` with `[TR-NNN · recruit] The developer wants to recruit instead of training <name>.`, `Role:`, `Team:`, `Specialty:` (when set), `Why: <reason>`, `Post candidates with make_candidates.` `drop`/`dismiss` close the session, touching nothing.
  - `admit(persona, id)`, `countTurn(id)`, `canRead(personaId, channel)`, `sessions()`, `session(id)`, `cards()`, `pendingCards()` — as in `ScoutingDesk`, cap 30, turn-limit lines `Turn limit reached; decide the training card.` / `Training session closed: turn limit reached.`
- `ScoutingDesk`: R&D tools (`searchGithub`, `searchMarketplaceRepos`, `searchMarketplaces`) and AI Engineer tools (`fetchSource`, `recordReview`) accept the caller when it holds that role in a live scouting **or** training session of `channel`; refusals read `... in its open scouting or training session`. `FeedbackDesk.start` throws `Conflict` `` `<name> has training session TR-NNN live` ``.

- [ ] **Step 1: Failing tests:**
  - start: HR subject refused; feedback open refused both ways; second live session refused.
  - lead: Bartek's lead Tomek is a member; Rafał's lead Marta is one member, not two (Review Focus 4); Tomek (self-led) has no lead, and `proposeTraining` without fit succeeds with no `fit` on the card.
  - `recordFit` from a non-lead → 403; `proposeTraining` after `outside` → 400 naming `recommend_recruit`.
  - `fetchSource` and `searchMarketplaces` from the training channel → ok; after `close` → 403 (Review Focus 5).
  - apply writes duties, uses, tools and specialty into the temp persona file, logs `training TR-001`, posts `commit it`, closes the session.
  - apply after the file reached 10 `uses` → `Conflict` with `recruit instead`, file unchanged (Review Focus 3).
  - recruit enqueues HR in `dm-<hr>` with the brief; drop touches nothing.
  - turn cap: 31st turn not admitted.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**; `npm test` (scouting and feedback suites unchanged).
- [ ] **Step 5: Commit** — `feat(claude-team): training desk`.

### Task 5: Wiring — router, HTTP, MCP, prompt, main

**Files:**
- Modify: `src/router.ts`, `src/http/server.ts`, `src/mcp/server.ts`, `src/claude/args.ts`, `src/prompt.ts`, `src/main.ts`
- Test: `test/router.test.ts`, `test/http.test.ts`, `test/mcp.test.ts`, `test/prompt.test.ts`

**Interfaces:**
- Router: `trainingDesk`; `tr-` branches wherever `sc-` has one (developer post, team post, `turn()` admit/countTurn/prompt ctx/`team` flag, `canRead`); forwarding methods `startTraining(o)`, `startTrainingFrom(...)`, `trainingSessions()`, `trainingSession(id)`, `trainingCards()`, `pendingTrainingCards()`, `decideTraining(cardId, action)`, `proposeTraining`, `recommendRecruit`, `closeTraining`, `recordFit`, `reviewTool`.
- HTTP public: `GET /api/training`; `POST /api/training {"persona","request"}` (request 1-1000) → 201; `GET /api/training/cards[?status=pending]`; `POST /api/training/cards/<id> {"action":"apply"|"drop"|"recruit"|"dismiss"}`. Internal: `POST /internal/training/{start,card,recruit,close,fit,tool-review}`. `tr-` channels valid wherever `server.ts` accepts `deps.router.scoutingSession(...)` (channel check, `read_channel`, the unread/session list).
- MCP tools (`offered(...)` gated): HR `start_training {persona, request}`, `propose_training {duties, skills?, tools?, specialty?, extension}`, `recommend_recruit {reason, role, team, specialty?}`, `close_training {reason}`; AI Engineer `review_tool {tool, verdict, notes}`; everyone `record_fit {verdict, specialty?, reason}` (the backend checks the lead).
- `teamTools`: HR gains `start_training`, `propose_training`, `recommend_recruit`, `close_training`; AI Engineer gains `review_tool`; every persona gains `record_fit`.
- `buildSystemPrompt` ctx gains `training?: TrainingSession`; `## Training` section from `trainingProtocol(p, s, roster)` covering: HR (ask the lead to judge fit first; ask R&D only when skills are needed; ask the AI Engineer to review each skill source and each tool; the limits; one `propose_training`, or `recommend_recruit` after `outside` or a `recruit instead` refusal, or `close_training`), the lead (`record_fit` against the subject's specialty, quoted), R&D and the AI Engineer (as in scouting, plus `review_tool`). Same `SCOUTING_NO_TOOLS` restriction.
- `main.ts`: `new TrainingStore({ sessions: <state>/training/sessions.json, cards: <state>/training/cards.json })` into the router deps.

- [ ] **Step 1: Failing tests** — HTTP: `POST /api/training` 201 then `GET /api/training` lists it; bad action 400; MCP: `record_fit` registered for a Developer, `review_tool` only for the AI Engineer; prompt: Tomek as lead in `tr-001` gets `record_fit` instructions naming the subject's specialty; router: a developer message in `tr-001` reaches HR.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**; `npm test`, `npm run typecheck`.
- [ ] **Step 5: Commit** — `feat(claude-team): training over router, HTTP and MCP`.

### Task 6: UI

**Files:**
- Modify: `ui/src/api.ts`, `ui/src/state.ts`, `ui/src/health.ts`, `ui/src/main.tsx`, `ui/src/components/ChannelList.tsx`, `ui/src/components/Chat.tsx`, `ui/src/components/Inbox.tsx`, `ui/src/components/Profile.tsx`, `ui/src/theme.css`
- Create: `ui/src/components/TrainingCard.tsx`
- Test: `test/ui-state.test.ts`, `test/ui-health.test.ts`

**Interfaces:**
- `api`: `trainingSessions()`, `trainingCards()`, `startTraining(persona, request)`, `decideTraining(card, action)`.
- `UiState`: `training: Record<string, TrainingSession>`, `trainingCards: Record<string, TrainingCard>`; reducer handles the `training` event and the initial load; `pendingTraining(s): TrainingCard[]` (pending, session not closed, oldest first); `trainingSessions(s)` (newest first).
- `waitingPersonas(s)` also takes `training`/`trainingCards` and adds the HR of each pending training card's session (the waiting dot on Hania's row). The Inbox lists pending training cards with the same `TrainingCard`.
- Health queue: item kind `'training'`, key `TR-NNN`, persona the subject, text `training: <first 80 chars of duties>` or `recruit instead: <reason>`; `enter` opens the channel; `a`/`s`/`r` do nothing for it.
- Channel list: a `training` group like `scouting`, row label `TR-NNN · <name>`.
- Chat: header `TR-NNN · <name>`, sub `training with <hr name>`, `Live` corner; composer hint `to <hr name>`; `kind: 'training'` messages render `TrainingCard`.
- `TrainingCard`: function text; skills (reuse the item row of `SuggestionCard` read-only, no per-item buttons); tools in a highlighted block with reason and review notes; specialty change; fit line (`Fit: no separate team lead; applying confirms the function fits` when no lead); Hania's line; usage `uses 7/10 · tools 9/16 (+2) · duties 1210/1500`; buttons `apply`/`drop` or `recruit`/`dismiss`; decided cards show their status.
- Profile: `train` field + `start training` button under `scout skills`, hidden for HR; while a live session exists, a link `TR-NNN is <status> · open the session`.

- [ ] **Step 1: Failing tests** — `waitingPersonas` includes Hania while a training card is pending; `pendingTraining` skips superseded and closed-session cards; the reducer merges a `training` event; the health queue lists a pending training card with key `TR-001` and a recruit card's text starts `recruit instead:`; `healthKey` returns null for `a` on a training item.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**; `npm test`, `npm run typecheck`, `npm run ui:build`; check `tr-` channel, card and profile field in the running dashboard (`.claude/launch.json` `claude-team`) without applying a card to real personas.
- [ ] **Step 5: Commit** — `feat(claude-team): training in the UI`.

### Task 7: Docs and Hania

**Files:**
- Modify: `tools/claude-team/README.md` (new `## Persona training` section after Skill scouting; `training/` in "Where state lives"; tools list; feedback section notes the training conflict), `tools/claude-team/personas/hania.md`, the design doc
- Test: none (docs); run the full checks.

- [ ] **Step 1:** Append to Hania's first `Duties` paragraph, after its last sentence and before `Handoff contract:`, exactly this sentence (existing text verbatim): `Runs training sessions: asks the persona's team lead to judge the new function against its specialty, R&D for skills only when needed, and the AI Engineer to review each skill source and each tool, then posts one training card, or a recruit card when the lead judges it outside the specialty or a limit says recruit instead.`
- [ ] **Step 2:** README section covering start (profile, API, `start_training`), members and the lead rule, `record_fit`, limits, the card, apply/drop/recruit/dismiss, the feedback conflict, `commit the changed persona file`.
- [ ] **Step 3:** Design doc status `SHIPPED AS DESIGNED — see tools/claude-team/src/team/training-desk.ts, src/training/ and ui/src/components/TrainingCard.tsx …`, plus a "Changes made while building" section if anything moved.
- [ ] **Step 4:** `npm test`, `npm run typecheck`, `npm run ui:build` all green.
- [ ] **Step 5: Commit** — `docs(claude-team): persona training in the README; Hania runs training`.
