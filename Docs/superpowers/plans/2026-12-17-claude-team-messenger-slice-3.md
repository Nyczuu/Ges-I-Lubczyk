# Claude Team Messenger, Slice 3 (Board, Run Details, Persona Profile) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Three new views for the developer:
- a **board** of tickets by stage;
- **run details** read from the observer's run files;
- an **editable persona profile**: model, effort, traits, change log, stats.

**Architecture:** This builds on slices 1, 2a and 2b (`tools/claude-team/`).
- **Board.** The stage of a ticket is derived, not stored. One pure module computes it from the ticket and its channel log, and the UI imports it the way it imports `team/questions.ts`.
- **Run details.** A read-only `RunStore` discovers observer run files with the same rule as `render-runs.py` (`**/<KEY>.runs/*.json` under a runs folder) and summarises them for the API.
- **Profile edits.** Edits go through one backend function. It edits only the changed keys in the persona file's frontmatter (`yaml` `parseDocument`, so comments and layout survive), mutates the in-memory persona object in place, and appends a change-log entry in the state dir.

**Tech Stack:** Same as before: Node >= 24 (type stripping), `node:test`, `yaml`, `ws`, Vite + Preact.

**Spec:** [`Docs/superpowers/specs/2026-12-16-claude-team-messenger-design.md`](../specs/2026-12-16-claude-team-messenger-design.md).
The relevant sections are "Board and details", "UI" (the Board and Persona profile bullets, keyboard) and
"Persona" (traits are concrete settings).

**Scope:**
- the board (stage columns, cards, flags, filters, `g b`);
- run details for a ticket's observer runs;
- the profile: editable model, effort, active-ticket limit and traits, plus change log, stats, and tools and uses;
- `g i` and `g b` keyboard jumps.

**Out of scope:**
- clone persona and the feedback field (HR, slice 4);
- the stats the backend does not record yet, namely review rounds and turns per task (they need the AI Engineer's telemetry, slice 5);
- editing character or duties text.

## Global Constraints

- **Board columns,** in order: `spec`, `refine`, `plan`, `build`, `review`, `draft pr`.
- **Board cards:**
  - a card shows the ticket id, the title, who works on it, and a progress bar;
  - an accent edge and a flag (`1 ask`, `gate`) appear only when the ticket waits on the developer;
  - filters: `all`, `waits on me`, and by person.
- **Profile left column:**
  - name, role and character;
  - the actions *message* and *edit traits*;
  - stats;
  - defaults: a model dropdown, an effort slider, and the active-ticket limit (default 5);
  - traits as button rows.
- **Profile right column:**
  - agreements;
  - the change log (what changed, old value, who, when);
  - tools and the harness parts the persona uses.
- **Board data.** The observer records only `nm-*` runs plus skills that call its `mark` tool. The board is therefore built from the team's own ticket state, and observer run files are shown in addition where they exist.
- **Traits are concrete settings.** An edit can only set a value of the existing knobs:

  | Knob | Allowed values |
  |---|---|
  | `effort` | low, medium, high, xhigh, max |
  | `plan` | none, per-unit |
  | `selfReview` | none, checklist, full-reviewer |
  | `tests` | gates, edge-cases |
  | `asksWhen` | blocked, any-ambiguity |
  | `turnsPerTask` | integer 1–500 |
  | `maxActiveTickets` | integer 1–20 |
  | `model` | haiku, sonnet, opus, or the persona's current value |

- **Unchanged from 2a and 2b:** UI tokens and accessibility rules; persona-written and file-read values render as text nodes; links only for `https://`.

## Review Focus

1. **A malformed or half-written run file** (the observer writes these while a run is live).
   - Expected: the file is skipped, and the other runs still list.
   - Test: Task 2, `a malformed run file is skipped`.
2. **The runs folder does not exist.**
   - Expected: an empty list, not an error.
   - Test: Task 2, `missing runs folder lists nothing`.
3. **A profile edit with an invalid value** (`effort: 'ultra'`, `turnsPerTask: 0`, an unknown trait).
   - Expected: 400, and the file, the in-memory persona and the change log stay unchanged.
   - Test: Task 3, `invalid edit changes nothing`.
4. **A profile edit on a persona file with comments and a body.**
   - Expected: only the changed key differs; comments, other keys and the body are kept.
   - Test: Task 3, `edit keeps comments, other keys and the body`.
5. **A run id with path characters** (`../x`).
   - Expected: 404, and nothing is read.
   - Test: Task 2, `run ids with path characters are refused`.

---

## File structure (new and changed)

```
tools/claude-team/
  src/team/stage.ts            new: ticketStage, STAGES (pure, imported by the UI)
  src/state/runs.ts            new: RunStore (discover, summarise, read one)
  src/personas-edit.ts         new: validatePersonaEdit, applyPersonaEdit (frontmatter edit)
  src/state/changes.ts         new: ChangeLog (memory/<persona>/changes.json)
  src/types.ts                 + Stage, RunSummary, RunDetail, PersonaEdit, Change, TeamEvent 'persona'
  src/state/paths.ts           (memoryDir reused)
  src/http/server.ts           + GET /api/runs?ticket=, GET /api/runs/:id, PATCH /api/personas/:id, GET /api/personas/:id/changes
  src/main.ts                  + --runs-dir (default ~/.northmill-harness/runs), personas dir passed to the server
  ui/src/state.ts              + persona event, boardCards, filters
  ui/src/api.ts                + runs, run, editPersona, changes
  ui/src/components/Board.tsx, RunDetails.tsx (new); Profile.tsx, Rail.tsx, TicketHeader.tsx (changed)
  ui/src/main.tsx              + board and run views, g i / g b
  README.md                    board, runs, profile editing
  test/stage.test.ts, runs.test.ts, personas-edit.test.ts (new); http, ui-state (extended)
```

## Shared types (added to `src/types.ts` in Task 1)

```ts
export type Stage = 'spec' | 'refine' | 'plan' | 'build' | 'review' | 'draft pr';
export interface RunSummary {
  runId: string; ticket: string; skill: string; status: string; result: string | null;
  startedAt: string; endedAt: string | null; costUsd: number; agents: number;
}
export interface RunAgent {
  role: string; model: string | null; description: string; durationMs: number; turns: number;
  costUsd: number; tokens: { input: number; cacheRead: number; cacheWrite: number; output: number };
}
export interface RunUnit { id: string; status: string; round: number; reviews: number; flagged: boolean }
export interface RunDetail extends RunSummary { units: RunUnit[]; agentList: RunAgent[]; orchestratorCostUsd: number }
export interface PersonaEdit {
  model?: string; effort?: Effort;
  traits?: Partial<Traits>;
}
export interface Change { persona: string; field: string; from: string; to: string; by: 'you'; at: string }
// TeamEvent gains: | { type: 'persona'; persona: Persona }
```

`RunDetail.agentList` is the agent list, and `RunSummary.agents` is the agent count.

---

### Task 1: Ticket stage

**Files:** Create `src/team/stage.ts`. Modify `src/types.ts` (the shared types above). Test `test/stage.test.ts`.

**Interfaces:**
- Produces:
  - `export const STAGES: readonly Stage[] = ['spec', 'refine', 'plan', 'build', 'review', 'draft pr'];`
  - `export function ticketStage(t: Ticket, log: Message[], roleOf: (personaId: string) => string | undefined): Stage`.
    It is pure, has no imports outside `types.ts`, and the UI imports it. The first rule that matches wins:
    1. `t.pr` is set: `'draft pr'`.
    2. `t.gate === 'approved'`:
       - `'review'` when the newest `kind 'team'` `handoff` in `log` targets a persona whose role is `QA`;
       - `'build'` when `t.files` is non-empty;
       - else `'plan'`.
    3. `t.status === 'ready-for-gate'`, or the newest handoff targets a `TechLead` or `Architect`: `'refine'`.
    4. Otherwise: `'spec'`.
- [ ] **Step 1: Failing tests** (`test/stage.test.ts`), one per rule:
  - `a ticket with a PR is in draft pr`.
  - `approved with a QA handoff is in review`.
  - `approved with declared files is in build`.
  - `approved without files is in plan`.
  - `ready for gate is in refine`.
  - `a handoff to the TechLead is in refine`.
  - `a new ticket with an empty log is in spec`.
  - `only the newest handoff counts`: a handoff to the TechLead, then a later handoff back to the PO, gives `'spec'`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): derive a ticket's board stage`.

### Task 2: Run store and run API

**Files:** Create `src/state/runs.ts`. Modify `src/http/server.ts` and `src/main.ts`. Test `test/runs.test.ts` and `test/http.test.ts`. Fixtures live in `test/fixtures/runs/` and are trimmed copies of the observer schema: one complete run, one with agents and units, and one malformed file.

**Interfaces:**
- Produces:
  - **`class RunStore(root: string)`**, with these methods:
    - `list(ticketKey: string): RunSummary[]`, newest `startedAt` first;
    - `get(runId: string): RunDetail | undefined`.
  - **Discovery.** Every `*.json` in any directory named `<KEY>.runs` under `root`, found recursively. `list` uses only the directories whose name is `ticketKey + '.runs'`. `get` searches every `.runs` directory for `<runId>.json`.
  - **Summarising**, where `n(x)` means a finite number or else 0:
    - `costUsd = n(orchestrator.costUsd) + Σ n(agent.costUsd)`;
    - `agents = agents.length`;
    - `result` and `endedAt` are `null` when absent;
    - in `units`, `Object.values(units)` is mapped to `RunUnit` with missing numbers as 0 and `flagged` as false;
    - `agentList` maps each agent to `RunAgent`: `role` falls back to `subagentType`, then `'agent'`, and `tokens` comes from `usage`, with missing values as 0.
  - **Robustness.**
    - A file that fails `JSON.parse`, or lacks a string `runId` and `startedAt`, is skipped.
    - A missing `root` gives `[]`.
    - `runId` must match `^[A-Za-z0-9._-]{1,120}$` and must not contain `..`; otherwise `get` returns `undefined` without touching the disk.
  - **HTTP.**
    - `GET /api/runs?ticket=<KEY>`: the key must match `^[A-Z][A-Z0-9]*-\d+$`, otherwise 400. Returns `RunSummary[]`.
    - `GET /api/runs/:id`: returns 200 with the `RunDetail`, or 404.
  - **`main.ts`.** Add the `--runs-dir` flag, default `path.join(os.homedir(), '.northmill-harness', 'runs')`, and pass a `RunStore` to the server deps as `runs`.
- [ ] **Step 1: Failing tests:**
  - `lists a ticket's runs newest first with summed cost`: two fixture runs for `GIL-010` are listed newest first, and `costUsd` equals the orchestrator cost plus the agent costs.
  - `a malformed run file is skipped`.
  - `missing runs folder lists nothing`.
  - `get returns units and agents`.
  - `run ids with path characters are refused`: `get('../x')` is `undefined`; over HTTP, both `/api/runs/..%2Fx` and an unknown id give 404.
  - `runs API validates the ticket key`: `?ticket=gil-1` gives 400.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): read observer run files for a ticket`.

### Task 3: Persona edits and change log

**Files:** Create `src/personas-edit.ts` and `src/state/changes.ts`. Modify `src/http/server.ts`, `src/main.ts` and `src/types.ts`. Test `test/personas-edit.test.ts` and `test/http.test.ts`.

**Interfaces:**
- Produces:
  - **`validatePersonaEdit(p: Persona, edit: unknown): { ok: true; edit: PersonaEdit } | { ok: false; error: string }`.**
    - It enforces the value table in Global Constraints.
    - Unknown keys anywhere give an error, for example `unknown field: traits.speed`.
    - An empty edit gives the error `nothing to change`.
  - **`applyPersonaEdit(file: string, p: Persona, edit: PersonaEdit): Change[]`.**
    - It reads the file and splits off the `---` frontmatter. It edits the frontmatter with `yaml` `parseDocument` and `doc.setIn([...])` for each changed key (`model`, `effort`, `traits.<k>`).
    - It writes the file back with the body unchanged, atomically (temp file and rename), and then sets the same fields on the in-memory `p`.
    - It returns one `Change` per field whose value actually changed: `field` is `model`, `effort` or `traits.<k>`, `from` and `to` are strings, `by` is `'you'`, and `at` is now.
    - When no value changed it writes nothing and returns `[]`.
  - **`class ChangeLog(memoryDir)`.**
    - `append(changes: Change[]): void` writes to `memory/<persona>/changes.json`.
    - `list(persona: string): Change[]` returns the entries newest first.
  - **HTTP.**
    - `PATCH /api/personas/:id`, body `PersonaEdit`. It returns 200 with the updated persona view (`{ ...persona without file, channel }`), 404 for an unknown persona, and 400 for an invalid edit.
    - On success it appends the changes and emits `{ type: 'persona', persona }`.
    - The server needs the persona folder. Add a `--personas-dir` flag to `main.ts` (default `<module>/personas`), load the personas from it, and pass it as `personasDir` in the server deps. The file is `path.join(personasDir, persona.file)`.
  - **HTTP.** `GET /api/personas/:id/changes` returns `Change[]`.
- [ ] **Step 1: Failing tests:**
  - `edit keeps comments, other keys and the body`. The fixture persona file in a temp dir has a `# comment` line in its frontmatter, a quoted tools list, and Character and Duties sections. Setting `effort: 'low'` changes only the effort line, and everything else is identical byte for byte, line endings included.
  - `edit updates the in-memory persona and returns changes`. Setting `traits.turnsPerTask` to 30 gives one change, `{ field: 'traits.turnsPerTask', from: '40', to: '30' }`.
  - `unchanged values write nothing`. Setting the effort to its current value leaves the file mtime unchanged and returns `[]`.
  - `invalid edit changes nothing`. Run each of `effort: 'ultra'`, `traits.turnsPerTask: 0`, `traits.maxActiveTickets: 21`, `traits.speed: 1`, `model: 'gpt'` and `{}` over HTTP. Each gives 400, and the file content, the persona and the change log are all unchanged.
  - `change log lists newest first`.
  - In `test/http.test.ts`: `PATCH persona emits a persona event and logs the change`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Keep CRLF if the file has it: detect the line ending from the original text and keep it on write.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): edit persona defaults and traits with a change log`.

### Task 4: Board view

**Files:** Create `ui/src/components/Board.tsx`. Modify `ui/src/state.ts`, `ui/src/components/Rail.tsx` and `ui/src/main.tsx`. Test `test/ui-state.test.ts`.

**Interfaces:**
- Consumes `ticketStage` and `STAGES` (Task 1) and the existing `waitsOnYou`.
- Produces:
  - **`boardCards(s: UiState, filter: BoardFilter): Record<Stage, BoardCard[]>`** in `ui/src/state.ts`.
    - `type BoardFilter = { kind: 'all' } | { kind: 'waits' } | { kind: 'person'; id: string }`.
    - `interface BoardCard { ticket: Ticket; stage: Stage; workers: string[]; progress: number; asks: number; gate: boolean; flags: string[] }`.
  - **Card fields.**
    - `workers`: the members other than the PM. A persona whose status is `working` in this channel comes first.
    - `progress`: `(STAGES.indexOf(stage) + 1) / STAGES.length`.
    - `asks`: the open questions to the developer in this ticket, gate cards excluded.
    - `gate`: true when a gate card is open.
    - `flags`: `'stopped'` and `'held'` when they apply.
  - **Filters.**
    - `waits` keeps the cards with `asks > 0`, an open gate, or another waiting card (`waitsOnYou`).
    - `person` keeps the tickets where that persona is a member.
  - **The `Board` component.**
    - One column per stage, labelled with the stage name and a count.
    - Each card shows: the key in mono, the title, the worker names, a progress bar (`role="progressbar"` with `aria-valuenow`), an accent edge when it waits, and the flags `<n> ask` / `gate` / `stopped` / `held`.
    - Clicking a card opens the ticket chat.
    - Filter buttons: all, waits on me, and one per persona.
  - **Rail.** The board button becomes active (`View` gains `'board'`).
  - **Keyboard.** `g` followed by `b` opens the board, and `g` followed by `i` opens the inbox. The second key must come within 1 s, and the shortcut is ignored while focus is in an input or textarea.
- [ ] **Step 1: Failing tests** (`test/ui-state.test.ts`):
  - `board puts tickets in their stage columns`.
  - `waits filter keeps only tickets waiting on you`.
  - `person filter keeps tickets with that member`.
  - `card counts asks and marks an open gate`.
  - `progress grows with the stage`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`, `npm run typecheck` and `npm run ui:build`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): ticket board by stage`.

### Task 5: Run details view

**Files:** Create `ui/src/components/RunDetails.tsx`. Modify `ui/src/api.ts`, `ui/src/components/TicketHeader.tsx`, `ui/src/components/Board.tsx` and `ui/src/main.tsx`. Test `test/ui-state.test.ts`, where a pure formatter is added to `ui/src/state.ts`.

**Interfaces:**
- Consumes the run API (Task 2).
- Produces:
  - **`api`:** `runs(key: string): Promise<RunSummary[]>` and `run(id: string): Promise<RunDetail>`.
  - **`formatCost(usd: number): string`** in `ui/src/state.ts`: `'$0.00'` below 0.005, otherwise two decimals.
  - **`formatTokens(n: number): string`:** `1234` becomes `1.2k`, `1234567` becomes `1.2m`, and values below 1000 stay as they are.
  - **Ticket header.** It shows a `runs` button with the count when the ticket's key has runs; the count is loaded when the ticket opens.
  - **`RunDetails` view.**
    - A list of the ticket's runs: skill, status, started time, duration and total cost.
    - Selecting a run shows its result, its units (id, status, round, reviews, flagged), and a table of agents (role, model, description, duration, turns, tokens in and out, cost), plus the orchestrator's cost.
    - A back button returns to the chat.
  - **Board.** A card's flags include `<n> runs` when runs exist. Fetch them lazily; for this slice, fetching once per board open is enough.
- [ ] **Step 1: Failing tests:** `formatCost and formatTokens`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`, `npm run typecheck` and `npm run ui:build`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): run details for a ticket`.

### Task 6: Editable profile

**Files:** Modify `ui/src/components/Profile.tsx`, `ui/src/state.ts`, `ui/src/api.ts` and `ui/src/main.tsx`. Test `test/ui-state.test.ts`.

**Interfaces:**
- Consumes the PATCH and changes API (Task 3), and the `persona` event.
- Produces:
  - **`api`:** `editPersona(id, edit: PersonaEdit): Promise<PersonaView>` and `changes(id): Promise<Change[]>`.
  - **Reducer.** A `persona` event replaces that persona in `s.personas`, keeping its `channel`.
  - **`personaStats(s: UiState, id: string): { active: number; withPr: number; asks: number; agreements: number }`.**
    - `active`: tickets where the persona is a member and the ticket is active, using `isActive` from `src/state/tickets.ts`.
    - `withPr`: tickets where the persona is a member and that have a PR.
    - `asks`: open questions to the developer authored by this persona.
    - `agreements`: the persona's accepted agreements.
  - **Profile, left column.**
    - Name, role and character.
    - A `message` button that opens the persona's DM.
    - Stats: active, draft PRs, asks waiting, agreements.
    - Defaults: a model `<select>` (haiku, sonnet, opus, plus the current value if it is not in the list); an effort slider (`<input type="range">` over the 5 levels, labelled with the current level); an active-ticket stepper (− / value / +, 1–20).
    - Traits as button rows: each value is a `<button aria-pressed>`, and `turnsPerTask` is a number input of 1–500.
    - Every change calls `editPersona` at once with only that field. On a 400 it shows the server message and the control shows the persona's real value again.
  - **Profile, right column.** Agreements (as now); the change log (field, old → new, who, date), loaded when the profile opens and refreshed after an edit; tools and uses as mono lists.
  - Profile *clone* and the feedback field are out of scope. Do not render them.
- [ ] **Step 1: Failing tests:**
  - `persona event replaces the persona`.
  - `personaStats counts active tickets, PRs, asks and agreements`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`, `npm run typecheck` and `npm run ui:build`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): editable persona profile with change log`.

### Task 7: README and a browser check

**Files:** Modify `README.md`.

- [ ] **Step 1: README.** Add sections on:
  - the board: stages and how each is derived;
  - run details: where run files come from, `--runs-dir`, and that only runs which use the observer's markers appear;
  - profile editing: what can be edited and the value ranges; edits rewrite `personas/<id>.md` frontmatter, so commit them; the change log location.
- [ ] **Step 2: Browser check, with no persona turns and no subscription spend.**
  - Start the backend on a **copy** of an existing state dir from slice 2b's smoke, if it is still present, or else on a fresh state dir with a ticket created through the store. Use `--runs-dir ~/.northmill-harness/runs`.
  - Open the UI in the browser pane and check each of these:
    - the board shows the ticket in its stage column;
    - the `waits on me` filter works;
    - `g b` and `g i` work;
    - run details open for a key that has runs;
    - a profile edit of effort on a **scratch copy** of the personas folder updates the change log.
  - Do not edit the real `personas/*.md` during the check. Point the backend at a copied personas folder with `--personas-dir` (Task 3).
  - Record the result in the commit message.
- [ ] **Step 3:** Commit: `docs(claude-team): board, run details and profile editing`.

---

## Calls made in this plan (developer to check)

1. **The stage is derived, not stored.** It comes from the PR, the gate, the declared files and the newest handoff, so there is no new state to keep in sync. When a persona hands work back in an unusual order, the card moves backwards.
2. **Card progress is the stage position out of 6**, not the turns used. The turn cap is a loop guard, not progress.
3. **Not shown yet: review rounds and turns per task.** No data source exists for them until the AI Engineer slice. Clone and feedback come in slice 4.
4. **Profile edits apply immediately, one field at a time, with no save button.** Each edit rewrites only that frontmatter key in the committed persona file. Committing it stays the developer's job.
5. **The model dropdown offers haiku, sonnet and opus**, plus whatever the persona has now.
6. **`--personas-dir` is added (Task 3)** so that checks and tests never edit the real persona files.
