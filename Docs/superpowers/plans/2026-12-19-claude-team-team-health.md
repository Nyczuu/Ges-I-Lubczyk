# Team Health Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "health" rail view in `tools/claude-team` showing what the HR and AI side of the team needs from the developer and how well each persona is tuned, with 7d/30d/all windows backed by new dated stats and per-turn cost.

**Architecture:** `StatsStore` gains dated daily rows, cost counters and a re-ask log. The runner surfaces each turn's `costUsd`, and the router records it. A pure `buildHealth()` in `src/team/health.ts` turns stores into a `HealthView`. `GET /api/health` serves it. The UI adds a `Health` view whose queue is built from stores it already loads. The board's person chips shrink to ticket members.

**Tech Stack:** Node ≥24 with TS type stripping, `node --test`, Preact + Vite UI. Run from `tools/claude-team`: `npm test`, `npm run typecheck`, `npm run ui:build`.

**Spec:** `Docs/superpowers/specs/2026-12-19-claude-team-team-health-design.md`

## Global Constraints

- Everything written into the repo is in English.
- Tests use temp dirs; never write the real `personas/*`, `Docs/knowledge-base` or `~/.claude-team`.
- `node --test` cannot import `.tsx`: anything tested lives in a `.ts` file.
- Daily rows are kept for 30 days and are never backfilled. `day` is `localDay()` from `src/state/gaps.ts`.
- Flag rule:
  - A value is flagged when it is ≥ 2× the median of personas with ≥ 1 turn in the window.
  - Counts (compact, reask, capstop) must also be ≥ 3. `$/turn` has no floor.
  - Nothing is flagged when fewer than 3 personas have turns in the window.
- Near-duplicate agreements use `isReask` from `src/state/stats.ts` on accepted agreements' `rule`.
- Re-ask log: the last 5 per persona, `{ text, ticket, at }`, with text cut to 200 characters and `ticket` holding the ticket key.
- Keys:
  - Movement and windows: `j`/`k`, `enter`, `1`/`2`/`3`.
  - Actions: `a`/`s` (AIE cards with exactly one pending item), `o`, `p`, `r`.
  - Opening the view: chord `g h`.
  - Keys never fire while typing in an input or textarea.
- `r` sends `Review @<id>: memory (agreements) and tuning (stats in Team Health).` to the AI Engineer's `dm-<id>` through `api.send`. If the team has no AI Engineer, nothing is sent and the footer explains why.

## Review Focus

1. A `stats.json` written before this change (no `daily`/`reasks` keys, records without `costed`/`costUsd`) must load and keep counting. Covered by a Task 1 test.
2. A window where no persona or one persona has turns must show `--` or `0`, never `NaN`, and no flags. Covered by a Task 3 test.
3. A persona present in `stats.json` but no longer loaded must not appear as a row. Covered by a Task 3 test.
4. Day rollover and pruning:
   - A turn at 23:59 and one at 00:01 local time land on two days.
   - Rows 31 days old disappear on the next write.
   - Covered by a Task 1 test.
5. Pressing `a`, `r`, `1` or another view key while typing in an input must not act. Covered by a Task 5 test on `healthKey`.

---

### Task 1: Dated stats, cost counters and the re-ask log

**Files:**
- Modify: `tools/claude-team/src/types.ts` (`PersonaStatsRecord`, new `DailyStats`, `ReaskEntry`)
- Modify: `tools/claude-team/src/state/stats.ts`
- Modify: `tools/claude-team/src/team/delivery.ts:31`
- Test: `tools/claude-team/test/stats.test.ts`

**Interfaces:**
- Produces:
  - `interface DailyStats { persona: string; day: string; turns: number; costed: number; costUsd: number; compactions: number; reasked: number; capStops: number; turnsPerTaskStops: number }`
  - `interface ReaskEntry { text: string; ticket: string; at: string }`
  - `PersonaStatsRecord` gains `costed: number; costUsd: number` (both 0 in `blank`).
  - `new StatsStore(file: string, now: () => number = Date.now)`
  - `StatsStore.cost(persona: string, usd: number, turn: boolean): void`. It adds `usd` to all-time and today's `costUsd`, and when `turn` is true it also adds 1 to `costed`.
  - `StatsStore.noteQuestion(persona: string, channel: string, text: string, ticketKey?: string): boolean`. On a re-ask it bumps today's `reasked` and, when `ticketKey` is given, prepends a `ReaskEntry`, keeping 5.
  - `StatsStore.daily(): DailyStats[]` and `StatsStore.reasks(persona: string): ReaskEntry[]`, newest first.
  - `turn`, `compaction`, `capStop` and `turnsPerTaskStop` also bump today's row.
  - Doc keys `daily` and `reasks` (`{ persona, entries }[]`). A missing key reads as empty, and a record missing `costed`/`costUsd` reads them as 0.

- [ ] **Step 1: Write failing tests in `test/stats.test.ts`**

  - `'a turn, a cost and a stop land on today's daily row and the all-time record'`
    - Clock fixed at `2026-12-19T10:00` local.
    - Actions: `turn('ada')`, `cost('ada', 0.5, true)`, `cost('ada', 0.2, false)`, `capStop('ada')`.
    - `daily()` deep-equals one row: `{ persona: 'ada', day: '2026-12-19', turns: 1, costed: 1, costUsd: 0.7, compactions: 0, reasked: 0, capStops: 1, turnsPerTaskStops: 0 }`.
    - `get('ada')` has `costed: 1` and `costUsd: 0.7`.
  - `'turns either side of local midnight go to two days'`
    - Clock at 23:59, then at 00:01 the next day.
    - Expect two rows.
  - `'rows older than 30 days are dropped on the next write'`
    - A turn on day D, then a turn on D+31.
    - Only the D+31 row is left.
  - `'a re-ask on a ticket is logged with the ticket key, newest first, five kept, text cut to 200'`
    - Compaction, then 6 re-asks of the same question with key `'EP-12'`.
    - `reasks('ada').length === 5`.
    - `[0].ticket === 'EP-12'`.
    - A 300-char question is stored with length 200.
    - Today's row has `reasked: 6`.
  - `'a stats file from before daily rows loads and keeps counting'`
    - Write `{ records: [{ persona: 'ada', turns: 4, tickets: {}, asks: {}, compactions: 0, reasked: 0, capStops: 0, turnsPerTaskStops: 0 }], history: [] }`.
    - Then `turn('ada')`.
    - `get('ada').turns === 5` and `costed === 0`.
    - `daily().length === 1`.

- [ ] **Step 2: Run and see them fail**

  Run: `node --test test/stats.test.ts`

  Expected: FAIL. `cost`, `daily` and `reasks` are not functions.

- [ ] **Step 3: Implement in `src/state/stats.ts` and `src/types.ts` per Interfaces**

  - Bump today's row inside the same `update()` write as the record, through a shared helper `today(d: Doc, persona: string): DailyStats`.
  - Prune rows whose `day` is older than `localDay(now - 30 days)` on every write.
  - In `src/team/delivery.ts`, pass `o.ticket.key` as the new 4th argument of `noteQuestion`.

- [ ] **Step 4: Run and see them pass, then the whole suite**

  Run: `node --test test/stats.test.ts`, then `npm test`

  Expected: all pass.

- [ ] **Step 5: Commit**

  `git commit -m "feat(claude-team): dated daily stats, turn cost counters and a re-ask log"`

### Task 2: Record each turn's cost

**Files:**
- Modify: `tools/claude-team/src/claude/runner.ts` (`RunResult`, result handling ~line 73)
- Modify: `tools/claude-team/src/router.ts` (turn ~line 707, compaction ~line 734)
- Test: `tools/claude-team/test/claude.test.ts`, `tools/claude-team/test/router.test.ts`

**Interfaces:**
- Consumes: `StatsStore.cost(persona, usd, turn)` from Task 1.
- Produces: `RunResult.costUsd?: number`, copied from the `result` event's `costUsd`.

- [ ] **Step 1: Write failing tests**

  - `claude.test.ts`: `'the run result carries the result event's total cost'`. A fake child prints a result line with `"total_cost_usd": 0.42`, and `costUsd === 0.42`.
  - `router.test.ts`: `'a turn's cost is recorded once as a costed turn, and a compaction adds cost without another costed turn'`.
    - Fake runner returns `{ ok: true, costUsd: 0.3, contextTokens: <above compactAt> }`, then `{ ok: true, costUsd: 0.1 }` for the compaction.
    - `stats.get(id)` has `costed: 1` and `costUsd` ≈ 0.4.
  - `router.test.ts`: `'a failed turn that reports a cost still records it; one without a cost records none'`.

- [ ] **Step 2: Run and see them fail**

  Run: `node --test test/claude.test.ts test/router.test.ts`

  Expected: FAIL on the new cases.

- [ ] **Step 3: Implement**

  - Runner: copy `result.costUsd` into the returned `RunResult`.
  - Router: after the turn's `exec`, call `if (r.costUsd !== undefined) d.stats.cost(persona.id, r.costUsd, true)`. After the compaction's `exec`, call the same with `false`. This applies whether `ok` is true or false.

- [ ] **Step 4: Run them and the suite**

  Run: `npm test`

  Expected: all pass.

- [ ] **Step 5: Commit**

  `git commit -m "feat(claude-team): record the cost of every persona turn"`

### Task 3: `buildHealth`, the health view model

**Files:**
- Create: `tools/claude-team/src/team/health.ts`
- Modify: `tools/claude-team/src/types.ts` (health types)
- Test: `tools/claude-team/test/health.test.ts`

**Interfaces:**
- Consumes: `DailyStats`, `ReaskEntry`, `PersonaStatsRecord` (Task 1); `Persona`, `Team`, `Agreement`, `Change`, `GapRecord`, `TeamSettings`.
- Produces (in `src/types.ts`):
  - Supporting types:
    - `type HealthWindow = '7d' | '30d' | 'all'`
    - `type HealthMetric = 'compactions' | 'reasked' | 'capStops' | 'perTurnUsd'`
  - `HealthRow`, one per loaded persona:
    - Identity: `persona: string; name: string; role: string; model: string; effort: Effort`.
    - Counts for the window, `null` when the persona had no turns in it: `turns: number | null; compactions: number | null; reasked: number | null; capStops: number | null`.
    - `capStops` adds `capStops` and `turnsPerTaskStops` together.
    - Cost: `perTurnUsd: number | null; costUsd: number | null; costed: number`.
    - Trend and memory: `spark: number[]; agreements: number; nearDuplicates: number`.
    - Flags and history: `flags: HealthMetric[]; tunedAt: string | null; reasks: ReaskEntry[]; changes: Change[]`.
    - `changes` holds the last 3, newest first.
  - `interface HealthTeam { id: string | null; name: string; lead?: string; gaps: GapRecord['kind'][]; rows: HealthRow[] }`
    - `id: null` with `name: 'no team'` collects personas without a known team.
  - `HealthView`:
    - `window: HealthWindow; teams: HealthTeam[]`.
    - `medians: Record<HealthMetric, number | null>`.
    - `costUsd: number; prevCostUsd: number | null`.
    - `settings: { key: keyof TeamSettings; value: number; overridden: boolean }[]`.
- `buildHealth(input): HealthView` in `src/team/health.ts`. The input is:
  - `window: HealthWindow; now: number`.
  - Personas and teams: `personas: Persona[]; teams: Team[]`.
  - Stats: `records: PersonaStatsRecord[]; daily: DailyStats[]; reasks: (persona: string) => ReaskEntry[]`.
  - Other stores: `agreements: (persona: string) => Agreement[]; changes: (persona: string) => Change[]; gaps: GapRecord[]`.
  - Settings: `settings: TeamSettings; defaults: TeamSettings`.

**Rules the tests pin:**
- Windows:
  - `7d` and `30d` cover the last 7 or 30 local days including today.
  - `all` uses the all-time records.
  - `spark` has one entry per day of the window, oldest first, and is `[]` for `all`.
- Cost:
  - `prevCostUsd` sums the same-length window before the current one.
  - It is `null` for `all` and when the previous window has no rows.
  - `perTurnUsd` is `costUsd / costed`, and is `null` when `costed` is 0.
- Rows:
  - Teams appear in `teams` order, personas within a team in `personas` order, and "no team" last.
  - Team `gaps` are the kinds of `open` gaps whose `team` matches.
- Flags: the Global Constraints flag rule. `tunedAt` is the newest `Change.at`, or `null`.

- [ ] **Step 1: Write failing tests in `test/health.test.ts`**

  - `'7d sums the last seven local days and draws one spark bar per day'`
  - `'all uses the all-time counters and has no spark and no previous cost'`
  - `'per-turn cost divides by costed turns, null with none'`
  - `'a count is flagged at twice the median and at least 3; $/turn needs only twice the median'`
    - Reask values `[0, 0, 0, 3]` flag the 3.
    - Reask values `[1, 1, 2]` flag nothing.
    - perTurn values `[0.1, 0.1, 0.25]` flag 0.25.
  - `'no flags and no NaN when fewer than three personas have turns'`
    - Medians are `null`.
    - Rows with no turns hold `null` counts.
  - `'rows follow teams.yml order, a persona of an unknown team goes under no team, and stats of an unloaded persona are ignored'`
  - `'near-duplicates count accepted agreements similar to another of the same persona'`
  - `'team header carries open gap kinds; settings mark overrides'`

- [ ] **Step 2: Run and see them fail**

  Run: `node --test test/health.test.ts`

  Expected: FAIL, module not found.

- [ ] **Step 3: Implement `buildHealth`**

  - Median of an even-sized list is the mean of the middle two.
  - Medians use only personas with `turns > 0` in the window.

- [ ] **Step 4: Run and pass**

  Run: `node --test test/health.test.ts`, then `npm test`

  Expected: all pass.

- [ ] **Step 5: Commit**

  `git commit -m "feat(claude-team): build the team health view model"`

### Task 4: `GET /api/health`

**Files:**
- Modify: `tools/claude-team/src/router.ts` (new `health(window: HealthWindow): HealthView`)
- Modify: `tools/claude-team/src/http/server.ts` (route beside `GET /api/stats`, ~line 487)
- Modify: `tools/claude-team/ui/src/api.ts` (`health: (w: HealthWindow) => call<HealthView>('GET', `/api/health?window=${w}`)`)
- Test: `tools/claude-team/test/http.test.ts`

**Interfaces:**
- Consumes: `buildHealth` (Task 3), `StatsStore.daily/reasks/all` (Task 1).
- Produces:
  - `Router.health(window)`. It feeds `buildHealth` with:
    - `loadTeams(personasDir).teams`, `deps.gaps.current()`;
    - `deps.agreements.accepted`, `deps.changes.list`;
    - `deps.settings.get()` and `deps.settings.defaults()`;
    - `Date.now()`.
  - The `api.health` client.

- [ ] **Step 1: Write failing tests in `test/http.test.ts`**

  - `'GET /api/health returns the view for 7d by default, 30d and all'`: `window` echoes the request.
  - `'GET /api/health with another window is 400'`: the error is `window must be 7d, 30d or all`.

- [ ] **Step 2: Run and see them fail**

  Run: `node --test test/http.test.ts`

  Expected: FAIL, 404.

- [ ] **Step 3: Implement the router method, the route and the client**

- [ ] **Step 4: Run and pass**

  Run: `npm test && npm run typecheck`

  Expected: all pass, no type errors.

- [ ] **Step 5: Commit**

  `git commit -m "feat(claude-team): serve team health over GET /api/health"`

### Task 5: The health view in the UI

**Files:**
- Create: `tools/claude-team/ui/src/health.ts` (pure helpers)
- Create: `tools/claude-team/ui/src/components/Health.tsx`
- Modify: `tools/claude-team/ui/src/components/Rail.tsx` (`View` gains `'health'`, button between board and team, icon `pulse` in `icons.tsx`)
- Modify: `tools/claude-team/ui/src/main.tsx` (render the view, `g h` chord beside `g b`/`g i`/`g s`, `o` navigation to a channel)
- Modify: `tools/claude-team/ui/src/theme.css` (health styles; reuse `.mono`, `.sub`, `--main`, `--err` for `!`)
- Test: `tools/claude-team/test/ui-state.test.ts`

**Interfaces:**
- Consumes:
  - `api.health` (Task 4).
  - The UI state selectors `pendingAie`, `pendingCards`, `pendingGaps`, `pendingOffers`, `pendingProposals` (`ui/src/state.ts`).
  - `api.decideAieItem` and `api.send`.
- Produces, in `ui/src/health.ts`:
  - `type QueueLine = { kind: 'aie' | 'skills' | 'gap' | 'offer' | 'change'; id: string; key: string; persona?: string; text: string; channel: string; at: string; pendingItems?: string[] }`
  - `healthQueue(s: UiState): QueueLine[]`. Newest first. AIE lines carry `pendingItems`, which hold the pending item ids.
  - `healthKey(e: { key: string; typing: boolean; ctrl: boolean }, ctx: { cursor: number; lines: number; rows: number; onQueue: QueueLine | null; onRow: HealthRow | null }): HealthAction | null`
    - `type HealthAction = { type: 'move'; to: number } | { type: 'toggle' } | { type: 'window'; window: HealthWindow } | { type: 'aie'; action: 'apply' | 'skip'; card: string; item: string } | { type: 'many'; count: number } | { type: 'open'; channel: string } | { type: 'profile'; persona: string } | { type: 'review'; persona: string }`
  - `reviewText(id: string): string` returns the Global Constraints text.
  - `aiEngineer(personas: PersonaView[]): PersonaView | undefined` returns the persona whose `role === 'AI Engineer'`.

- [ ] **Step 1: Write failing tests in `test/ui-state.test.ts`**

  - `'the health queue lists pending AIE, suggestion, gap, offer and change cards newest first with their channels'`
  - `'health keys: j/k clamp to the list, 1/2/3 pick windows, enter toggles a row'`
  - `'a and s act only on an AIE line with exactly one pending item; with more they report the count'`
  - `'o opens the line's channel or the row's dm, p the row's profile, r a review of the row's persona'`
  - `'no health key fires while typing or with ctrl held'`
  - `'the review text names the persona'`, which checks the exact string from Global Constraints.

- [ ] **Step 2: Run and see them fail**

  Run: `node --test test/ui-state.test.ts`

  Expected: FAIL, module not found.

- [ ] **Step 3: Implement `ui/src/health.ts`, then `Health.tsx`, Rail and main wiring**

  - `Health.tsx` holds `window`, `cursor`, `open` (the expanded row id) and `footer` state.
  - It fetches `api.health(window)` on mount and on a window change. It refetches when a `TeamEvent` that changes its data arrives (there is no stats event):
    - a `status` event with `status: 'idle'`, since a turn just ended and its stats and cost are written;
    - `settings`;
    - `agreement`;
    - `aie`;
    - `org`.
  - `o` switches to the chats view on the line's channel, or on the row's `dm-<id>`. When the channel's message carrying the card is found in state, its id goes to the existing `focusId` (`ui/src/main.tsx`) so the chat scrolls to the card.
  - It renders the screen from the spec:
    - top bar;
    - NEEDS YOU;
    - team groups with the lead and gap kinds;
    - rows with the sparkline and `!`;
    - the expanded detail.
  - Footer messages for keys that act:
    - `review sent to Marta`;
    - `no AI Engineer on the team`;
    - `3 items wait: press o to open the card`;
    - API errors.

- [ ] **Step 4: Run tests, typecheck and build**

  Run: `npm test && npm run typecheck && npm run ui:build`

  Expected: all pass, build succeeds.

- [ ] **Step 5: Check it in the dashboard**

  - Restart the `claude-team` preview and open health with `g h`.
  - Confirm `1`/`2`/`3` switch windows and `j`/`k`/`enter` move and expand.
  - Confirm `o` opens a chat.
  - Do not press `r` or `a`/`s` against real state unless the developer asks.

- [ ] **Step 6: Commit**

  `git commit -m "feat(claude-team): team health view"`

### Task 6: Board chips only for ticket members

**Files:**
- Modify: `tools/claude-team/ui/src/state.ts` (new `boardPeople(s: UiState): PersonaView[]`)
- Modify: `tools/claude-team/ui/src/components/Board.tsx`
- Test: `tools/claude-team/test/ui-state.test.ts`

**Interfaces:**
- Produces: `boardPeople(s)`. It returns the personas, in `s.personas` order, that are in `members` of any ticket in `s.tickets`, whatever its status.

- [ ] **Step 1: Write failing tests**

  - `'board people are only personas on some ticket, in persona order'`
  - `'a persona whose only ticket is stopped still has a chip'`

- [ ] **Step 2: Run and see them fail**

  Run: `node --test test/ui-state.test.ts`

  Expected: FAIL, `boardPeople` is not exported.

- [ ] **Step 3: Implement**

  - `Board.tsx` builds its person chips from `boardPeople(state)`.
  - A `useEffect` resets the filter to `{ kind: 'all' }` when the active person is no longer in that list.

- [ ] **Step 4: Run and pass**

  Run: `npm test && npm run typecheck`

  Expected: all pass.

- [ ] **Step 5: Commit**

  `git commit -m "fix(claude-team): board offers person chips only for ticket members"`

### Task 7: Docs

**Files:**
- Modify: `tools/claude-team/README.md`. Add a "Health" bullet covering the view, keys, windows, cost recording and `r`. Also add a note in the board bullet that chips list ticket members only.
- Modify: `Docs/superpowers/specs/2026-12-19-claude-team-team-health-design.md`. Set Status to `SHIPPED AS DESIGNED — see tools/claude-team/src/team/health.ts, src/state/stats.ts and ui/src/components/Health.tsx for current behavior; this doc will not be kept in sync with them.`, and record any ruling that changed behaviour.

- [ ] **Step 1: Edit both files**

- [ ] **Step 2: Verify**

  Run: `grep -n "Health" tools/claude-team/README.md` and `grep -n "SHIPPED AS DESIGNED" <spec>`

  Expected: both match.

- [ ] **Step 3: Commit**

  `git commit -m "docs(claude-team): team health in the README; design shipped"`
