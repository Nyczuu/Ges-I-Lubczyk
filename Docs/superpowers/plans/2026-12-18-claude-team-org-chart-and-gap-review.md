# Claude Team: Org Chart and HR Gap Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the messenger a team structure (departments with a lead, a `team` and `specialty` per persona), an org
chart in the team view, and backend gap rules that wake Hania (HR) once per new gap to post a gap card the developer
can recruit from, apply, or dismiss.

**Architecture:** Builds on slices 1–5 (`tools/claude-team/`).
- `<personas-dir>/teams.yml` holds the team list.
- Personas gain optional `team` and `specialty` frontmatter.
- A pure `detectGaps` function computes gaps from personas, teams, tickets, channel logs and the repo skill catalog.
- A `GapStore` reconciles detected gaps with stored state (new / resolved / dismissed, per-day turn counter).
- A `GapDesk` (same shape as `AieDesk`):
  - debounces detection;
  - sends Hania one batched `[gap review]` turn;
  - serves the HR-only `propose_gap` / `close_gap` tools;
  - applies the developer's card actions.
- The UI adds an org chart in the team view and a gap card in chat.

**Tech Stack:** Same as before: Node ≥24 with TS type stripping, `node:test`, `yaml`, Preact + Vite UI.

**Spec:** [`Docs/superpowers/specs/2026-12-18-claude-team-org-chart-and-gap-review-design.md`](../specs/2026-12-18-claude-team-org-chart-and-gap-review-design.md)

All paths below are relative to `tools/claude-team/` unless they start with `Docs/`.

## Global Constraints

- **Team file.**
  - `teams.yml` entry: `id` lowercase `[a-z0-9-]{1,30}`, `name` up to 40 characters, `lead` an optional persona id.
  - A missing file means no teams. A file that does not parse is logged and treated as missing; the backend never
    rewrites it.
- **Persona fields.** `team: <team id>`; `specialty: <one line, up to 120 characters>`.
- **Reporting lines are derived, not stored.** No `reportsTo` field.
- **No routing change.** `find(role === ...)` code stays; HR, PM and AI Engineer stay one person each.
- **Thresholds.**
  - escalations ≥3 in the last 30 days, ticket channels only, counted against the team of `escalatedFrom`;
  - overload at `maxActiveTickets` tickets with status `open`, `ready-for-gate` or `held`;
  - debounce 5 s.
- **Setting `gapTurnsPerDay`:** integer 0-20, default 3, CLI flag `--gap-turns-per-day`. `0` = rules only. Counted
  per local calendar day and persisted in `gaps.json`.
- **"Named" for unowned skills.** A persona names a skill only with an exact `uses` entry equal to `<name>`,
  `.claude/skills/<name>`, `.claude/skills/<name>/SKILL.md`, `.claude/agents/<name>` or `.claude/agents/<name>.md`.
  Directory pointers and globs do not count; plugin skills are not part of the rule.
- **Gap card limits.**
  - `why`: single line ≤300 characters, must contain the gap's measure;
  - `specialty` ≤120; `close_gap` reason ≤300;
  - `uses`: same rules and reasons as hiring.
- **Hania gets no new read access.** `canRead`, `read_stats` and the existing `teamTools` stay as they are for her;
  only `propose_gap` and `close_gap` are added.
- **Unchanged rules:**
  - the backend never commits;
  - persona files change only through `src/personas-edit.ts` writers or a hire;
  - code and tests never write the real `personas/*.md` or `personas/teams.yml` (Task 9's hand edits are the only
    exception);
  - persona-written text renders as text nodes;
  - repo artefacts are in English.

## Review Focus

1. **Values that need YAML quoting.** A specialty with `: `, `#`, quotes or a leading `-` must be written as a valid
   quoted scalar, round-trip unchanged, and never produce a file the loader rejects. A persona file without a `team:`
   or `specialty:` line gets one inserted. Pinned in Task 2.
2. **A broken or odd `teams.yml`:**
   - missing file, invalid YAML, not a list;
   - duplicate ids, bad id, an unknown `lead`, a lead outside its team.

   Startup never fails; the chart shows a warning or flag. Pinned in Task 1 (load) and Task 4 (flags).
3. **Hania ignores gaps.** A gap is offered in at most 2 turns until its measure changes. The daily cap survives a
   restart. Pinned in Tasks 5 and 6.
4. **Dismissal and resolution.** A dismissed gap returns only when its measure rises above the dismissed measure. A
   resolved gap that reappears is new. A proposed gap is not re-offered while its card is pending. Pinned in Task 5.
5. **Escalation counting edges.** These do not count:
   - escalations in `fb-*` and `sc-*` channels;
   - escalations older than 30 days;
   - an `escalatedFrom` persona with no team.

   Pinned in Task 4.

---

### Task 1: Teams file, persona fields, roster

**Files:**
- Create: `src/teams.ts`
- Modify: `src/types.ts`, `src/personas.ts`, `src/prompt.ts` (`team()` roster line)
- Test: `test/teams.test.ts`, `test/personas.test.ts`, `test/prompt.test.ts`

**Interfaces:**
- Produces:
  - `interface Team { id: string; name: string; lead?: string }` in `src/types.ts`;
  - `Persona` gains `team?: string; specialty?: string`;
  - `loadTeams(dir: string): { teams: Team[]; warning?: string }` in `src/teams.ts`;
  - `TEAM_ID = /^[a-z0-9-]{1,30}$/` and `SPECIALTY_MAX = 120`, exported from `src/teams.ts`.

- [ ] **Step 1: Write the failing tests**
  - `teams.test.ts` "loadTeams reads teams.yml":
    - a temp dir with `teams.yml` holding the six teams from the spec returns them in file order, with `lead`
      present only where given;
    - a missing file returns `{ teams: [] }` with no warning.
  - `teams.test.ts` "loadTeams never throws":
    - invalid YAML, a top level without a `teams` list, an entry with id `Bad_Id`, a name over 40 characters, and a
      duplicate id each return a `warning` string;
    - for invalid YAML or a non-list, the result is `teams: []`;
    - otherwise the valid entries are kept and only the bad ones are dropped;
    - the file is never rewritten: its bytes and mtime are unchanged.
  - `personas.test.ts` "team and specialty are optional":
    - a fixture with `team: engineering` and `specialty: ".NET backend: DDD"` parses to those values;
    - a fixture without them parses with both `undefined`;
    - `specialty` over 120 characters or multi-line fails with the file and field named;
    - a team id that is not in `teams.yml` still loads (the loader does not read `teams.yml`).
  - `prompt.test.ts`: the roster line renders as
    - `- bartek: Bartek, Developer, Engineering (.NET backend, DDD)`, using the team **name**;
    - `- bartek: Bartek, Developer, Engineering` without a specialty;
    - `- bartek: Bartek, Developer` without a team.

- [ ] **Step 2:** Run `node --test test/teams.test.ts test/personas.test.ts test/prompt.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `loadTeams`: parse with `yaml`; validate each entry against `TEAM_ID` and the name limit.
  - `parsePersona`: read the optional `team` (must match `TEAM_ID`) and `specialty` (single line, 1-120).
  - `team()` in `src/prompt.ts`: takes the team list.
    - `buildSystemPrompt`'s `ctx` gains `teams?: Team[]`.
    - The router passes `loadTeams(personasDir).teams`, re-read at each turn, like the skill catalog is.
- [ ] **Step 4:** Rerun the step 2 tests, then `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(claude-team): teams file and persona team/specialty fields`

### Task 2: Profile edit of team and specialty

**Files:**
- Modify: `src/personas-edit.ts`, `src/http/server.ts` (`PATCH /api/personas/<id>`), `src/types.ts` (`PersonaEdit`)
- Test: `test/personas-edit.test.ts`, `test/http.test.ts`

**Interfaces:**
- Consumes: `loadTeams`, `TEAM_ID`, `SPECIALTY_MAX` (Task 1).
- Produces:
  - `PersonaEdit` gains `team?: string; specialty?: string`;
  - `validatePersonaEdit(p: Persona, edit: unknown, teams?: Team[]): Result`;
  - `applyPersonaEdit` writes both fields.
  - Task 7 uses this to apply retrain cards (`specialty`) with `by = 'gap G-NNN'`.

- [ ] **Step 1: Write the failing tests** (`personas-edit.test.ts`):
  - "edit sets team and specialty":
    - start from a temp persona file with neither line;
    - `team: 'qa'` and `specialty: 'Perf: hot paths #1 "fast"'` are inserted after the `role:` line;
    - the file re-parses to the same values;
    - two `Change` rows come back: fields `team` and `specialty`, `from: ''`;
    - the body and the other lines are byte-identical.
  - "edit replaces an existing team line": an existing `team:` line is replaced, keeping CRLF.
  - "validate refuses":
    - a team id not in the given teams: `team must be one of ...`;
    - a specialty over 120 characters or multi-line;
    - an empty string for either;
    - fields other than model, effort, traits, team and specialty still give `unknown field`.
- [ ] **Step 2: Write the failing test** (`http.test.ts`): `PATCH /api/personas/<id> {"team":"qa"}`
  - is validated against a `teams.yml` in the test's personas dir;
  - an unknown team returns 400;
  - success emits the `persona` event with `team` in the view.
- [ ] **Step 3:** Run `node --test test/personas-edit.test.ts test/http.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement.**
  - `setLine` gets an insert-if-missing mode for top-level `team` / `specialty`: insert after the `role:` line.
  - Values are written as `JSON.stringify(value)` (a valid YAML double-quoted scalar) unless they match
    `/^[A-Za-z0-9 .,()-]+$/` with no leading `-`.
  - Keep the existing "never write a file the loader rejects" check.
  - `personaView` includes `team` and `specialty`.
  - The PATCH route passes `loadTeams(deps.personasDir).teams`.
- [ ] **Step 5:** Rerun the tests, then `npm test`. Expected: PASS.
- [ ] **Step 6: Commit.** `feat(claude-team): edit a persona's team and specialty`

### Task 3: Hiring with team and specialty

**Files:**
- Modify: `src/hr/offer.ts`, `src/types.ts` (`PersonaDraft`), `src/router.ts` (`validateGroup`), `src/mcp/server.ts`
  (`candidateShape` field descriptions), `ui/src/components/OfferGroupCard.tsx`
- Test: `test/offer.test.ts`, `test/offers.test.ts`

**Interfaces:**
- Consumes: `loadTeams`, `TEAM_ID`, `SPECIALTY_MAX`.
- Produces:
  - `PersonaDraft` gains `team: string; specialty?: string`;
  - `validateCandidates(input, ctx: { ...existing; teams: Team[] })`;
  - `renderPersonaFile` writes `team:` (and `specialty:` when set) after `effort:`.

- [ ] **Step 1: Write the failing tests** (`offer.test.ts`):
  - "a draft needs a team that exists": a missing `team` gives `team must be one of ...`, and so does an unknown one;
  - "specialty is optional, single line, at most 120";
  - "two candidates of one role may differ only by specialty and uses": the existing different-skills group rule
    still applies;
  - "renderPersonaFile writes team and specialty": `parsePersona(renderPersonaFile(d), 'x.md')` returns the same
    `team` and `specialty`, including a specialty with `: ` and quotes.
- [ ] **Step 2:** Run `node --test test/offer.test.ts test/offers.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Add `team` and `specialty` to `DRAFT_KEYS`.
  - `validateGroup` passes `loadTeams(d.personasDir).teams`.
  - Extend the `make_candidates` schema description with `team` (required, a team id) and `specialty` (optional,
    ≤120).
  - `OfferGroupCard` shows team and specialty next to the role.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS. Update existing offer fixtures that now lack
  `team`.
- [ ] **Step 5: Commit.** `feat(claude-team): candidates carry a team and a specialty`

### Task 4: Gap detection

**Files:**
- Create: `src/org/gaps.ts`
- Modify: `src/types.ts`
- Test: `test/gaps.test.ts`

**Interfaces:**
- Consumes: `Team`, `Persona.team`, `Ticket`, `Message.escalatedFrom`, `SkillEntry`.
- Produces, in `src/types.ts`:
  ```ts
  export type GapKind = 'empty-team' | 'overload' | 'escalations' | 'skills-unowned' | 'single' | 'no-lead' | 'no-team' | 'lead-outside';
  export interface DetectedGap {
    key: string; kind: GapKind; measure: number; detail: string; wakes: boolean;
    team?: string; persona?: string;
    data?: { questions?: string[]; skills?: { name: string; description: string }[]; tickets?: string[] };
  }
  ```
- Produces, in `src/org/gaps.ts`:
  ```ts
  export function detectGaps(o: {
    personas: Persona[]; teams: Team[]; tickets: Ticket[];
    log: (channel: string) => Message[]; catalog: SkillEntry[]; now: number;
  }): DetectedGap[]
  ```
  Output is sorted by `key`; `wakes` is true only for the first four kinds.

- [ ] **Step 1: Write the failing tests** (`gaps.test.ts`). Fixture: the spec's six teams and nine personas.
  - "empty team": `empty-team:analytics`, measure 0, wakes; `detail` contains `Analytics`.
  - "overload":
    - bartek with `maxActiveTickets: 2`, in two tickets with status `open` and `held`, gives `overload:bartek` with
      measure 2;
    - a `stopped` ticket does not count;
    - with one ticket the gap does not appear.
  - "escalations count against the asked persona's team":
    - three messages in ticket channels with `escalatedFrom: 'ada'`, inside 30 days, give `escalations:engineering`
      with measure 3, and `data.questions` holds their texts (last 5, newest first);
    - adding one 31 days old, one in `fb-001` and one with `escalatedFrom` a persona without a team leaves measure 3;
    - two inside the window give no gap.
  - "unowned skills":
    - catalog of repo entries `caching-standards-check`, `plan-and-implement` and `unit-implementer` (kind agent);
    - uses entries `plan-and-implement`, `.claude/agents/unit-implementer.md`, `.claude/skills` and `*-check skills`;
    - expect `skills-unowned` with measure 1 and `data.skills` = `[caching-standards-check]`;
    - a plugin-sourced catalog entry is ignored;
    - no unowned entries gives no gap.
  - "chart-only flags" all have `wakes: false`:
    - `single:qa` and `single:hr`;
    - `no-lead:<team>` for a team with members and no lead;
    - `no-team:<persona>` for no team and for a team id not in the list;
    - `lead-outside:<team>` when the lead's `team` differs.
  - "detail contains the measure": for every detected gap with measure > 0, `detail.includes(String(measure))`.
- [ ] **Step 2:** Run `node --test test/gaps.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `detectGaps`.** Pure: no file access. The 30-day window is computed from `now` and each
  message's `at`.
- [ ] **Step 4:** Rerun. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(claude-team): detect team gaps`

### Task 5: Gap state

**Files:**
- Create: `src/state/gaps.ts`
- Modify: `src/types.ts`
- Test: `test/gap-store.test.ts`

**Interfaces:**
- Consumes: `DetectedGap` (Task 4).
- Produces, in `src/types.ts`:
  ```ts
  export interface GapRecord {
    id: string; key: string; kind: GapKind; measure: number; detail: string; team?: string; persona?: string; wakes: boolean;
    firstSeen: string; status: 'open' | 'proposed' | 'dismissed' | 'resolved';
    offers: number; dismissedAt?: string; dismissedMeasure?: number; reason?: string; cardId?: string;
  }
  ```
  (`id` is `G-001`...)
- Produces, `GapStore` in `src/state/gaps.ts`:
  - `constructor(file: string)`;
  - `reconcile(detected: DetectedGap[], now: number): GapRecord[]` — returns the records that became new in this
    pass;
  - `current(): GapRecord[]` — every record whose key was in the last reconcile;
  - `toOffer(): GapRecord[]` — `wakes`, `open`, `offers < 2`;
  - `markOffered(ids: string[]): void`;
  - `propose(id: string, cardId: string): void`;
  - `dismiss(id: string, reason?: string, now?: number): void`;
  - `turnsOn(day: string): number`;
  - `noteTurn(day: string): void`;
  - `get(id: string): GapRecord | undefined`.
- Produces `localDay(now: number): string`, returning `YYYY-MM-DD` in local time.

- [ ] **Step 1: Write the failing tests** (`gap-store.test.ts`, temp file):
  - "first sight is new, then not": reconcile `[empty-team:analytics]` returns it as `G-001` with status `open`; a
    second reconcile with the same input returns `[]`.
  - "a key that disappears resolves, and reappears as new with the same id":
    - status `resolved`, then `open`;
    - `offers` reset to 0;
    - it is returned as new.
  - "dismissed stays dismissed until its measure rises":
    - dismiss at measure 3; reconcile at 3 and at 2 stays `dismissed`;
    - at 4 it becomes `open` and is returned as new;
    - an empty team (measure 0) dismissed never returns while detected.
  - "proposed is not re-offered":
    - after `propose`, a measure rise keeps status `proposed`;
    - `detail` and `measure` refresh;
    - `toOffer()` excludes it.
  - "offers cap":
    - after two `markOffered`, `toOffer()` excludes the gap;
    - a measure change resets `offers` to 0.
  - "turn counter persists": `noteTurn('2026-12-18')` twice, then a new `GapStore` on the same file gives
    `turnsOn('2026-12-18') === 2` and `turnsOn('2026-12-19') === 0`.
  - "unreadable file":
    - invalid JSON is moved aside to `<file>.corrupt-<ms>` and reads as empty;
    - a read error other than not-found makes writes no-ops, the same rule as `StatsStore`.
- [ ] **Step 2:** Run `node --test test/gap-store.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `GapStore`.** Write the whole document atomically with `writeJsonAtomic`. Mirror
  `StatsStore`'s read/warn handling.
- [ ] **Step 4:** Rerun. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(claude-team): gap state with dismissal and a persisted turn counter`

### Task 6: Gap desk — detection, Hania's turn, tools

**Files:**
- Create: `src/team/gap-desk.ts`, `src/state/gap-cards.ts`
- Modify:
  - `src/types.ts`: `GapCard`, `TeamSettings.gapTurnsPerDay`, `Message.kind` adds `'gap'`, `Message.gapCardId`,
    `TeamEvent` adds `{ type: 'gap'; card: GapCard }` and `{ type: 'org' }`;
  - `src/state/settings.ts`: range `gapTurnsPerDay: { min: 0, max: 20, integer: true }`, flag `gap-turns-per-day`;
  - `src/main.ts`: flag default 3; `GapStore`/`GapCardStore` at `<state>/gaps.json` and `<state>/gap-cards.json`;
    `emitter.on('event', (e) => router.noteEvent(e))`; `router.scheduleGapReview()` after start;
  - `src/router.ts`: deps `gaps`, `gapCards`, optional `gapDelayMs` (default 5000); construct `GapDesk`; delegates;
  - `src/http/server.ts`: `POST /internal/gaps/propose` and `/internal/gaps/close`;
  - `src/mcp/server.ts`: tools `propose_gap` and `close_gap`;
  - `src/claude/args.ts`: HR allowlist gains `mcp__team__propose_gap` and `mcp__team__close_gap`.
- Test: `test/gap-desk.test.ts`, `test/settings.test.ts`, `test/claude.test.ts`, `test/mcp.test.ts`

**Interfaces:**
- Consumes: `detectGaps` (Task 4), `GapStore` and `localDay` (Task 5), `loadTeams` (Task 1), `buildSkillCatalog`,
  `DeskHost`.
- Produces `GapCard` in `src/types.ts`:
  ```ts
  export interface GapCard {
    id: string; key: string; gap: string; by: string; channel: string;
    proposal: 'hire' | 'retrain'; role: string; team: string; specialty?: string; persona?: string;
    uses: { entry: string; reason: string }[]; why: string;
    status: 'pending' | 'recruited' | 'applied' | 'dismissed' | 'superseded'; offerGroup?: string; at: string;
  }
  ```
  (`key` is `GC-001`...)
- Produces `GapCardStore` (`add`, `get`, `list`, `update`, mirroring `AieCardStore`).
- Produces `Router` methods:
  - `scheduleGapReview(): void`;
  - `noteEvent(e: TeamEvent): void`;
  - `proposeGap(persona: string, channel: string, input: unknown): { ok: true; card: GapCard } | Failure`;
  - `closeGap(persona: string, channel: string, input: unknown): { ok: true } | Failure`;
  - `org(): OrgView`, where `interface OrgView { teams: (Team & { members: string[] })[]; noTeam: string[]; gaps: GapRecord[]; warning?: string }`.

- [ ] **Step 1: Write the failing tests** (`gap-desk.test.ts`). Build the router the way `router.test.ts` does, with
  `gapDelayMs: 0`, a fake `run`, a temp personas dir with `teams.yml`, and an HR persona `hania`.
  - "a new gap wakes HR once, batched":
    - with Analytics empty and two unowned skills, `scheduleGapReview()` enqueues exactly one turn for `hania` in
      `dm-hania`;
    - its input starts with `[gap review]` and names `G-001` and `G-002` with their details and the skill names;
    - a second `scheduleGapReview()` with nothing new enqueues nothing.
  - "events schedule a review": `noteEvent` with `persona`, `ticket` and `message` (escalated) events schedules one;
    a `status` event for another persona does not.
  - "daily cap": with `gapTurnsPerDay: 1`, after one turn a further new gap enqueues nothing that day; with 0, no
    turn is ever enqueued, but `org().gaps` still lists the gaps.
  - "one review in flight":
    - while HR's gap turn has not ended, new gaps wait;
    - the `status` event `{ persona: 'hania', channel: 'dm-hania', status: 'idle' }` triggers the next pass;
    - unanswered gaps are offered at most twice.
  - "no HR, no turn": without an HR persona nothing is enqueued.
  - "propose_gap validates":
    - only the HR persona, from its own `dm-` channel (403 otherwise);
    - `gap` must be an `open` or `proposed` gap that `wakes`;
    - `proposal` is `hire` or `retrain`;
    - `hire` needs `team` in `teams.yml`;
    - `retrain` needs an existing `persona` whose `role` equals `role`;
    - `why` must contain the gap's measure;
    - limits as in Global Constraints.
  - "propose_gap posts":
    - posts a `kind: 'gap'` message with `gapCardId`;
    - emits `{ type: 'gap' }`;
    - the gap becomes `proposed`;
    - a second card for the same gap supersedes the first.
  - "close_gap dismisses": the gap becomes `dismissed` with the reason; a status line `No gap G-001: <reason>` is
    posted in `dm-hania`.
  - `settings.test.ts`: `gapTurnsPerDay` accepts 0 and 20, refuses 21 and 1.5, and defaults from the flag.
  - `claude.test.ts`: HR's allowed tools include `mcp__team__propose_gap` and `mcp__team__close_gap`; no other role
    gets them.
- [ ] **Step 2:** Run `node --test test/gap-desk.test.ts test/settings.test.ts test/claude.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `GapDesk`.**
  - `schedule()` debounces with `setTimeout(gapDelayMs)`.
  - Each pass:
    1. `detectGaps` (teams re-read, catalog from `buildSkillCatalog`);
    2. `gaps.reconcile`;
    3. emit `{ type: 'org' }` when anything changed;
    4. if HR exists, no review is in flight, `gaps.toOffer()` is non-empty and
       `gaps.turnsOn(localDay(now)) < settings.get().gapTurnsPerDay`: enqueue one turn, `markOffered`, `noteTurn`.
  - The turn input lists, per gap: id, kind, detail; up to 5 question texts for escalations; skill names with
    descriptions for unowned skills; ticket keys for overload. Then the roster line format from Task 1. It ends with:
    `Answer each gap with propose_gap or close_gap. Propose a specialist only when the data shows a repeated need; never propose cap, limit or compaction changes.`
  - `org()` runs a synchronous pass without the debounce.
- [ ] **Step 4:** Register the MCP tools.
  - `propose_gap` input: `{ gap, proposal, role, team, specialty?, persona?, uses: [{ entry, reason }], why }`. Its
    description states the limits.
  - `close_gap` input: `{ gap, reason }`.
  - Add both to the internal routes, mirroring `/internal/aie/*`.
- [ ] **Step 5:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Commit.** `feat(claude-team): HR gap review turns and gap cards`

### Task 7: Gap card actions and org API

**Files:**
- Modify: `src/team/gap-desk.ts`, `src/router.ts` (`makeCandidates` success hook), `src/http/server.ts`
- Test: `test/gap-desk.test.ts`, `test/http.test.ts`

**Interfaces:**
- Consumes: `applyPersonaEdit` with `specialty` (Task 2), `appendPersonaUse`, `GapCardStore` (Task 6).
- Produces:
  - `Router.decideGapCard(cardId: string, action: 'recruit' | 'apply' | 'dismiss'): GapCard`. It throws `NotFound`
    or `Conflict` the way `decideAieItem` does.
  - `GET /api/org` returns `OrgView`.
  - `GET /api/gaps?status=open|proposed|dismissed|resolved` returns `GapRecord[]`.
  - `GET /api/gaps/cards` returns `GapCard[]`.
  - `POST /api/gaps/cards/<id> {"action":"recruit"|"apply"|"dismiss"}` returns `GapCard`.

- [ ] **Step 1: Write the failing tests** (`gap-desk.test.ts`):
  - "recruit":
    - only on a pending `hire` card;
    - enqueues HR in `dm-hania` with input starting `[gap G-001 · recruit]` and naming role, team, specialty and
      every uses entry with its reason;
    - card status `recruited`;
    - the next offer group HR posts in that channel sets the card's `offerGroup`;
    - recruit with no HR persona throws and the card stays pending.
  - "apply":
    - only on a pending `retrain` card;
    - writes `specialty` and each new `uses` entry to the temp persona file;
    - change log rows have `by: 'gap G-001'`;
    - posts `<file> changed; commit it.`;
    - card status `applied`;
    - a mid-way failure (unsupported layout for `uses`) keeps the specialty written, the card pending, and the error
      names the failed step.
  - "dismiss": card `dismissed`; the gap is dismissed with `dismissedMeasure` equal to its current measure.
  - "a decided or superseded card refuses further actions" (`Conflict`).
  - `http.test.ts`:
    - `GET /api/org` with the fixture returns six teams with members, `noTeam: []`, and gaps including
      `empty-team:analytics`;
    - an unknown card id returns 404;
    - an unknown action returns 400.
- [ ] **Step 2:** Run `node --test test/gap-desk.test.ts test/http.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Apply writes `specialty` first, then `uses` entries, logging each step, and emits the
  `persona` event (same rule as the feedback card). A detection pass follows through `noteEvent`.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(claude-team): recruit, apply or dismiss a gap card`

### Task 8: UI — org chart, gap card, settings

**Files:**
- Create: `ui/src/components/OrgChart.tsx`, `ui/src/components/GapCard.tsx`
- Modify: `ui/src/api.ts`, `ui/src/state.ts`, `ui/src/main.tsx`, `ui/src/components/Chat.tsx`,
  `ui/src/components/Profile.tsx`, `ui/src/components/Settings.tsx`, `ui/src/components/ChannelList.tsx`,
  `ui/src/theme.css`
- Test: `test/ui-state.test.ts`

**Interfaces:**
- Consumes: `/api/org`, `/api/gaps/cards`, `POST /api/gaps/cards/<id>`, events `gap` and `org`, `PATCH` with
  `team` / `specialty`.

- [ ] **Step 1: Write the failing tests** (`ui-state.test.ts`):
  - a `gap` event upserts the card by id;
  - an `org` event marks the org data stale;
  - the reducer's `org` action stores an `OrgView`.
- [ ] **Step 2:** Run `node --test test/ui-state.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **Team view:** opens on the chart. The team list gets an `org chart` row first, and `profileId` stays `''` until
    a person is chosen (drop the auto-select of the first persona for the team view).
  - **OrgChart:**
    - "You" on top, one box per team (name; lead marked ★; members with role and specialty), plus a "No team" box
      when `noTeam` is non-empty;
    - an empty team is drawn dashed with an `empty` badge;
    - gap badges on the team or person show the gap's `detail` and link to its card's channel (`dm-<hr>`), or show
      `no HR persona`;
    - arrow keys move between people, Enter opens the profile;
    - refetches `/api/org` when the view opens and on `org` / `persona` events;
    - a `warning` renders as one line above the chart.
  - **GapCard:** gap id and detail, proposal kind, role, team, specialty, persona, uses with reasons, why.
    - Buttons: `recruit` (hire), `apply` (retrain), `dismiss`.
    - Status and the linked offer once decided.
    - Every persona-written value is a text node.
  - **Profile:** team (select from the org's teams) and specialty (text, 120) in the existing edit form.
  - **Clone request:** the `clone` button's text to Hania now names the persona's team and asks for the same role
    and team with a different specialty.
  - **Settings:** a `gapTurnsPerDay` row, label `HR gap reviews per day (0 = off)`.
  - Use only existing theme tokens (`--sub-txt` for secondary text).
- [ ] **Step 4:** Run `npm test` and `npm run ui:build`. Expected: PASS and a clean build.
- [ ] **Step 5:** Smoke against a temp `--state-dir` and a copied personas dir, never the real ones.
  - Start the server and open the team view: the chart shows six teams, with Analytics dashed.
  - Read `/api/org`.
  - Stop the server.
- [ ] **Step 6: Commit.** `feat(claude-team): org chart and gap cards in the UI`

### Task 9: Real team data, Hania's duties, docs

**Files:**
- Create: `personas/teams.yml` (the six teams and leads from the spec's Data model)
- Modify:
  - `personas/{ada,bartek,hania,kasia,marta,ola,piotr,rafal,tomek}.md`: add a `team:` line after `role:`, per the
    spec's assignment table;
  - `personas/hania.md` Duties: add the gap-review sentence from the spec's "Hania's duties";
  - `README.md`: new section "Org chart and gap review", after "AI Engineer: memory and tuning (slice 5)", plus
    `--gap-turns-per-day` in Run options;
  - `Docs/superpowers/specs/2026-12-18-claude-team-org-chart-and-gap-review-design.md`: Status
    `SHIPPED AS DESIGNED`, pointing at `src/org/gaps.ts`, `src/team/gap-desk.ts`, `src/teams.ts` and
    `ui/src/components/OrgChart.tsx`.

These are the only hand edits of real persona files in this plan.

- [ ] **Step 1:** Make the edits.
- [ ] **Step 2:** Verify.
  - Run `npm test`.
  - Load check: start the server once with the real personas dir and a temp `--state-dir`, with
    `--gap-turns-per-day 0` so no real Hania turn runs.
  - `GET /api/org` shows the spec's table, and the gaps include `empty-team:analytics` and `skills-unowned`.
  - Stop the server.
  - Duties stay under 1500 characters.
- [ ] **Step 3: Commit.** `feat(claude-team): assign the team to departments and document gap review`
