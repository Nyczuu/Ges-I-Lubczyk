# Claude Team Messenger, Slice 5 (AI Engineer: Memory Hygiene and Tuning) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The AI Engineer (Marta) keeps the team's memory and settings in shape. On request she reviews a persona's agreements and proposes a **memory card**: merge, retire, or promote an agreement to a team rule. She also reads stats the backend collects and proposes a **tuning card**: compaction threshold, ticket turn cap, sweep interval, and per-persona `turnsPerTask`, `maxActiveTickets` and `compact_focus`. The developer applies or skips each item.

**Architecture:** Builds on slices 1–4c (`tools/claude-team/`).
- **One store for AI Engineer cards**, of kind `memory` or `tuning`, with per-item *apply / skip*. It has the same shape as the 4c suggestion card.
- **Cards are posted from Marta's direct channel** (`dm-<aie>`), through two AI-Engineer-only team tools. Two read tools feed them: `read_stats` and `list_agreements`.
- **Team settings** live in a state file that overrides the startup flags (`--compact-at`, `--ticket-turn-cap`, `--sweep-hours`). They are read live, so an applied value takes effect without a restart.
- **Stats** are recorded by the router at the points where it already sees the events: turns, questions, compactions and caps.

**Tech Stack:** Same as before.

**Spec:** [`Docs/superpowers/specs/2026-12-16-claude-team-messenger-design.md`](../specs/2026-12-16-claude-team-messenger-design.md). The relevant sections are:
- "Memory: three layers", including Promotion and Growth;
- "Context compaction", including "How the AI Engineer works" and "Verified 2026-12-17";
- "Orchestration and the gate" (the loop guard and the load limit as starting guesses for the AI Engineer);
- "UI" (profile stats as the tuning input; agreements with *promote*).

**Out of scope:**
- the transcript filler review;
- a scheduled run of the reviews (both are on request);
- usage-based caps;
- the multi-project app.

## Global Constraints

- **Promotion.** When an agreement is really a team rule, it is promoted into `Docs/knowledge-base/`, and the developer decides. "Same shape as the harness self-improvement loop."
- **Growth.** The AI Engineer proposes merging and retiring agreements. Nothing changes until the developer applies the item.
- **Tuning.** The AI Engineer tunes the threshold and the focus lists, using the stat "questions re-asked after a compaction" as the signal. The ticket turn cap and the load limit are "a starting guess for the AI Engineer to tune".
- **Traits are concrete settings, never adjectives.** A tuning item sets one named value, within its range, and cites the stat behind it.
- **Value ranges:**

  | Value | Range |
  |---|---|
  | `compactAt` | 0.5–0.9 |
  | `ticketTurnCap` | 10–500 |
  | `sweepHours` | 0–168 |
  | `turnsPerTask` | 1–500 |
  | `maxActiveTickets` | 1–20 |
  | `compact_focus` | `keep` and `drop` each have 1–10 entries of at most 120 characters, single line |

- **The developer decides every change**, item by item. Applied items land in a change log.
- **Promotion writes a repo file the developer commits.** The backend never commits.
- **Unchanged rules:**
  - typed messages, 150-word limit, every message stored;
  - persona text is rendered as text nodes;
  - persona files are changed only through the writers in `src/personas-edit.ts`;
  - code and tests never write the real `personas/*.md`, except the hand edit of `personas/marta.md` in Task 5;
  - a persona holding a web tool holds no other tool (R-F1).

## Review Focus

1. **A promote target outside `Docs/knowledge-base/`.** Paths using `..`, absolute paths, a missing file, a non-`.md` file and a symlinked file are all refused. A file with no `## Team rules` section gets one at the end. CRLF is kept. Pinned in Task 2.
2. **A merge or retire naming an agreement that is not this persona's, not accepted, or already retired.** Refused when the card is proposed. If the agreement changed in between, the apply refuses that item and leaves it pending. Pinned in Tasks 1 and 4.
3. **A tuning item out of range, naming an unknown key, or a no-op.** Refused. An applied team value takes effect on the next turn without a restart. Existing tickets keep their cap, and new tickets take the new one. Pinned in Tasks 3 and 4.
4. **Re-ask detection.** It must not count different questions as re-asks, and must not count anything before the first compaction. It is pinned with exact fixtures in Task 1.
5. **Cross-slice regressions.** Compaction still runs at the (now live) threshold. Ticket turn caps, the scouting sweep, the profile, and the 4b/4c cards keep working. Covered by the existing suite plus Task 3's tests.

---

### Task 1: Types and stores (cards, settings, stats, agreement statuses)

**Files:**
- Modify: `src/types.ts`, `src/state/agreements.ts`
- Create: `src/state/aie-cards.ts`, `src/state/settings.ts`, `src/state/stats.ts`
- Test: `test/aie-cards.test.ts`, `test/settings.test.ts`, `test/stats.test.ts`, `test/state.test.ts` (agreements)

**Interfaces:**
- **Types** in `src/types.ts`:
  - `Agreement.status` gains `'retired' | 'promoted'`, and `Agreement` gains `retiredBy?: string`. That is the card id or `'promote'`.
  - `TeamSettings { compactAt: number; ticketTurnCap: number; sweepHours: number }`.
  - `MemoryItem` is one of:
    - `{ id; action: 'merge'; agreements: string[]; rule: string; why: string; status }`
    - `{ id; action: 'retire'; agreement: string; why: string; status }`
    - `{ id; action: 'promote'; agreement: string; file: string; why: string; status }`
  - `TuningItem` is one of:
    - `{ id; target: 'team'; key: keyof TeamSettings; value: number; from: number; why: string; status }`
    - `{ id; target: 'persona'; persona: string; key: 'turnsPerTask' | 'maxActiveTickets'; value: number; from: number; why: string; status }`
    - `{ id; target: 'persona'; persona: string; key: 'compactFocus'; value: { keep: string[]; drop: string[] }; from: { keep: string[]; drop: string[] }; why: string; status }`
  - In each item, `status` is `'pending' | 'applied' | 'skipped'`.
  - `AieCard { id; key /* 'MC-001' or 'TC-001' */; kind: 'memory' | 'tuning'; by: string; channel: string; persona?: string /* memory only */; evidence: string; items: (MemoryItem | TuningItem)[]; status: 'pending' | 'decided' | 'superseded'; at }`.
  - `PersonaStatsRecord { persona: string; turns: number; tickets: Record<string, number>; asks: Record<string, number>; compactions: number; reasked: number; capStops: number; turnsPerTaskStops: number }`.
  - `Message.kind` gains `'aie'`, and `Message.aieCardId?: string`. `TeamEvent` gains `{ type: 'aie'; card: AieCard }` and `{ type: 'settings'; settings: TeamSettings }`.
- **`AgreementStore`** gains:
  - `accepted(persona): Agreement[]`. If an equivalent already exists, reuse it.
  - `addAccepted(o: { persona; rule; why; withWhom; channel }): Agreement`.
  - `retire(persona, id, by: string, status: 'retired' | 'promoted'): Agreement`. It throws `NotFound` and `AlreadyDecided` unless the agreement is `accepted`.
  - The prompt and the digest keep reading only `accepted` agreements.
- **`AieCardStore(file)`:**
  - `propose(o)`: numbering per kind, `MC-` or `TC-`. A pending card of the same kind for the same `persona`, or for the team in the case of tuning, becomes `superseded`. Items are forced to `pending`.
  - `get(id)`, `all()`, `pending()`.
  - `decideItem(cardId, itemId, status: 'applied' | 'skipped')`: same-status repeat returns the card unchanged, the opposite status throws `AlreadyDecided`, and the card becomes `decided` when no item is pending. Mirror `ScoutingStore.decideItem`.
- **`SettingsStore(file, defaults: TeamSettings)`:** `get(): TeamSettings` merges the file over the defaults. `set(key, value)` validates the range and returns the new settings.
- **`StatsStore(file)`:**
  - `turn(persona, ticket?)`.
  - `ask(persona, ticket?)`.
  - `compaction(persona, channel, questionsBefore: string[])`: stores the questions this persona asked in that channel before the compaction.
  - `question(persona, channel, text): boolean`. It returns true and increments `reasked` when `isReask(text, before)` holds for any stored pre-compaction question of that persona and channel.
  - `capStop(persona)`, `turnsPerTaskStop(persona)`.
  - `get(persona)`, `all()`.
- **Pure function** `isReask(a: string, b: string): boolean`: lowercase both, keep `[a-z0-9]+` words of 3 or more characters, and return true when the Jaccard similarity of the word sets is at least 0.6 and both sets have at least 3 words.

- [ ] **Step 1: Write failing tests.**
  - `isReask`:
    - `'Which test framework do we use for plugins?'` vs `'which test framework do we use for the plugins'` gives true;
    - `'Which test framework?'` vs `'Which database?'` gives false;
    - a 2-word question gives false.
  - A question before any compaction is never counted.
  - After `compaction(p, ch, ['Which test framework do we use for plugins?'])`, a near-identical question in the same channel counts once. The same question in another channel does not count.
  - Settings:
    - the defaults apply;
    - `set('compactAt', 0.95)` throws;
    - `set('ticketTurnCap', 120)` persists, and a new store reading the file sees it.
  - Agreements:
    - `retire` on a pending agreement throws;
    - `addAccepted` appears in `accepted(persona)`;
    - a retired agreement leaves `accepted`.
  - Card store: supersede per kind and persona, the `decideItem` state machine, and a single-item repeat.
- [ ] **Step 2: Run and verify the tests fail.**
- [ ] **Step 3: Implement.** Use atomic JSON writes. Mirror `src/state/scouting.ts` and `src/state/feedback.ts`.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** with `feat(claude-team): AI Engineer cards, team settings and stats stores`.

### Task 2: Writers (compact_focus and knowledge-base promotion)

**Files:**
- Modify: `src/personas-edit.ts`
- Create: `src/kb/promote.ts`
- Test: `test/personas-edit.test.ts`, `test/promote.test.ts`

**Interfaces:**
- `applyCompactFocus(file: string, focus: { keep: string[]; drop: string[] }): { changed: boolean }`. It replaces the block-style `compact_focus:` mapping in the frontmatter.
  - The entries are quoted with the same rule as `appendPersonaUse`.
  - It parses with `parsePersona` before an atomic write.
  - A flow style or a missing block throws `UnsupportedLayout`.
  - CRLF is kept.
- `promoteRule(o: { repoRoot: string; file: string; rule: string; why: string; persona: string; at: string }): { file: string /* repo-relative */ }`.
  - `file` must match `^Docs/knowledge-base/[0-9]{2}-[a-z0-9-]+\.md$`.
  - The file must exist and be a regular file (`lstat`, not a symlink). It must resolve under `<repoRoot>/Docs/knowledge-base`.
  - It appends `- <rule> (because <why>; promoted from <persona>'s agreement, <YYYY-MM-DD>)` under a `## Team rules` heading. The heading is created at the end of the file if it is missing; an existing section gets the line appended at its end.
  - The file's EOL is kept. Rule and why must be single lines of at most 300 characters.
  - Anything else throws `BadRequest` with the reason.
  - `listKnowledgeFiles(repoRoot): string[]` returns the allowed targets, sorted.

- [ ] **Step 1: Write failing tests.**
  - `applyCompactFocus`:
    - it replaces the block and round-trips through `parsePersona`;
    - a second identical call gives `changed: false` with the bytes unchanged;
    - a flow-style fixture gives `UnsupportedLayout`;
    - CRLF is kept.
  - `promoteRule`, on a temp repo:
    - it creates `## Team rules` when missing;
    - it appends under an existing section that is followed by another `##` section, not at the end of the file;
    - it refuses `Docs/knowledge-base/../CLAUDE.md`, `/etc/x`, `Docs/knowledge-base/99-missing.md`, a `.txt` file and a symlinked `.md` file;
    - a CRLF file stays CRLF;
    - `listKnowledgeFiles` lists only matching regular files.
- [ ] **Step 2: Run and verify the tests fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** with `feat(claude-team): compact_focus writer and knowledge-base promotion`.

### Task 3: Live settings and stats recording in the router

**Files:**
- Modify: `src/router.ts`, `src/main.ts`, `src/team/ticket-router.ts`, `src/team/messages.ts` (or wherever the team-message `question` is stored), `src/scout/github.ts` (sweep restart)
- Test: `test/router.test.ts`, `test/http.test.ts`

**Interfaces:**
- `RouterDeps` gains `settings: SettingsStore` and `stats: StatsStore`.
  - Replace the uses of `d.compactAt` with `d.settings.get().compactAt`.
  - Replace the uses of `d.ticketTurnCap` with `d.settings.get().ticketTurnCap`, at ticket open only.
  - Keep the flags as the `SettingsStore` defaults.
- **Stats hooks:**
  - Each persona turn records `stats.turn(persona, ticketKey?)`.
  - Each stored question by a persona to `you` records `stats.ask`.
  - Each stored team question by a persona records `stats.question(...)`.
  - A successful compaction records `stats.compaction(persona, channel, <that persona's question texts in that channel since its previous compaction>)`.
  - A ticket stopped at its cap records `capStop` for the persona whose turn hit it.
  - A turn ended by `turnsPerTask` records `turnsPerTaskStop`.
- **Sweep.** `startSweep` takes `everyHours` from settings at start. When `sweepHours` changes, main.ts stops the current sweep and starts a new one, through a `settings` event listener or a callback.
- **Routes:**
  - `GET /api/settings` returns the settings plus `defaults`.
  - `GET /api/stats` returns the records of all personas.
  - `GET /api/personas/:id/stats` returns one record.

- [ ] **Step 1: Write failing tests.**
  - Changing `compactAt` in the store makes the next turn compact at the new ratio.
  - A ticket opened after `ticketTurnCap` changes gets the new cap, and an existing ticket keeps its old one.
  - A persona's question re-asked after a compaction increments `reasked`, and the stats route returns it.
  - A `turnsPerTask` stop and a cap stop are counted.
  - Changing `sweepHours` restarts the sweep. Test through an injected start function.
- [ ] **Step 2: Run and verify the tests fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** with `feat(claude-team): live team settings and persona stats`.

### Task 4: AI Engineer cards (validation, tools, apply, routes)

**Files:**
- Create: `src/aie/cards.ts` (validation), `src/team/aie-desk.ts`
- Modify: `src/router.ts`, `src/http/server.ts`, `src/mcp/server.ts`, `src/claude/args.ts`, `src/main.ts`
- Test: `test/aie-cards-validate.test.ts`, `test/aie-desk.test.ts`, `test/http.test.ts`, `test/claude.test.ts`, `test/mcp.test.ts`

**Interfaces:**
- **Validation.** Both validators throw `BadRequest` with the first problem; unknown keys are refused.
  - `validateMemoryCard(input, ctx: { persona: Persona; accepted: Agreement[]; kbFiles: string[] }): MemoryItem[]`:
    - 1–10 items;
    - `merge`: 2–5 distinct ids, all in `accepted`;
    - `retire` and `promote`: an id in `accepted`;
    - `promote`: `file` in `kbFiles`;
    - the same agreement may not appear in two items;
    - `rule`, `why`: single line, 1–300 characters.
  - `validateTuningCard(input, ctx: { settings: TeamSettings; personas: Persona[] }): TuningItem[]`:
    - 1–8 items;
    - each key and value within the Global Constraints ranges;
    - `from` filled by the backend from current values;
    - a value equal to the current one is refused with `<key> is already <value>`;
    - one item per (target, persona, key);
    - `why` 1–300 characters and must contain a number (the stat it cites), otherwise refused with `cite the stat behind <key>`.
  - Every card has an `evidence` field of 1–600 characters.
- **`AieDesk`.** Each method returns a `{ ok: false, status, error }` Failure for caller errors.
  - **Shared rule.** Callers must be a persona with role exactly `AI Engineer`, and the channel must be that persona's own `dm-<id>`. Otherwise 403.
  - `readStats(aie, channel)` returns all stats records, the settings and each persona's current tunables.
  - `listAgreements(aie, channel, persona)` returns the accepted agreements with their ids.
  - `proposeMemory(aie, channel, { persona, evidence, items })` and `proposeTuning(aie, channel, { evidence, items })` store the card, post a `kind: 'aie'` message with `aieCardId`, and emit.
  - `decideItem(cardId, itemId, action: 'apply' | 'skip'): AieCard` (developer). On apply:
    - **merge:** re-check that every agreement is still accepted; otherwise 409 `agreement <id> changed; ask for a new card` and the item stays pending. Then `addAccepted({ rule, why, withWhom: 'you', channel: card.channel })` and `retire` each merged agreement with `retiredBy: card.id`. Emit the agreement events.
    - **retire:** re-check, then `retire`.
    - **promote:** re-check, then `promoteRule` and `retire(..., 'promote', 'promoted')`. The status line is `<file> changed; commit it.`
    - **team tuning:** `settings.set`. Change log entry `{ persona: 'team', field: key, from, to, by: '<card key>', at }`. Emit `settings`.
    - **persona tuning:** `applyPersonaEdit` for the traits and `applyCompactFocus` for the focus. Change log credited `<card key>`. Update the in-memory persona and emit the persona event.
    - **On every failure the item stays pending.** `UnsupportedLayout` gives 422.
  - `promoteOne(agreementId, persona, file)` (developer, from the profile). Same path as the promote item, without a card. `by: 'you'`.
- **MCP tools** for the `AI Engineer` role (in `teamTools`): `read_stats`, `list_agreements`, `propose_memory`, `propose_tuning`. Marta keeps her 4c tools.
- **Routes:**
  - `POST /internal/aie/{stats,agreements,memory,tuning}`;
  - `GET /api/aie/cards[?status=pending]`: no status returns every card, `pending` returns the pending ones, anything else gives 400;
  - `POST /api/aie/cards/:id/items/:itemId {action}`;
  - `GET /api/knowledge-files`;
  - `POST /api/personas/:id/agreements/:aid/promote {file}`.

- [ ] **Step 1: Write failing tests.**
  - **Validation tables:**
    - a merge naming another persona's agreement is refused, and so is one naming a pending one;
    - promote to a file not in the list is refused;
    - an agreement used twice is refused;
    - `compactAt: 0.95` is refused;
    - a no-op value is refused;
    - a `why` without a number is refused;
    - an unknown key is refused.
  - **Desk:**
    - a non-AI-Engineer caller gives 403;
    - Marta calling from a ticket channel gives 403;
    - a memory card posts one `aie` message;
    - merge apply leaves one new accepted agreement, and the old ones are `retired` with `retiredBy` set;
    - an agreement retired between propose and apply gives 409 and the item stays pending;
    - promote apply appends to the temp KB file and marks the agreement `promoted`;
    - team tuning apply changes the settings, and the next ticket gets the new cap;
    - persona `compactFocus` apply writes the temp persona file and logs the change;
    - a repeated apply is a no-op.
  - **HTTP:**
    - the routes, including 400 for `?status=all`;
    - `knowledge-files`;
    - the profile promote.
- [ ] **Step 2: Run and verify the tests fail.**
- [ ] **Step 3: Implement.** Mirror `ScoutingDesk` and its wiring.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** with `feat(claude-team): AI Engineer memory and tuning cards`.

### Task 5: Prompt and Marta's duties

**Files:**
- Modify: `src/prompt.ts`, `personas/marta.md` (the Duties and `uses` lines only, hand-edited), `test/prompt.test.ts`, `test/personas.test.ts`

**Interfaces:**
- **The AI Engineer section.** In her own `dm-` channel only, an AI Engineer persona's prompt gets a `## AI Engineer protocol` section with this text, verbatim:

  ```
  On request you review a persona's agreements or the team's settings. For agreements: call list_agreements, then propose_memory with items that merge agreements saying the same thing, retire ones that no longer apply, or promote one that is really a team rule into the knowledge-base file it belongs to. For settings: call read_stats, then propose_tuning with items that each set one value and cite the number behind it in why; the signal for compaction is questions re-asked after a compaction. Propose nothing the stats or the agreements do not support, and never describe a persona with adjectives. Put the numbers you used in evidence.
  ```

- **`personas/marta.md` Duties.** Add one sentence: `Marta keeps memory and settings in shape: on request she reviews a persona's agreements and the team's stats, and proposes memory and tuning cards for the developer to decide.`
- **`personas/marta.md` uses.** Add the entry `Docs/knowledge-base/00-index.md`.

- [ ] **Step 1: Write failing tests.** An exact-text test for the section. It appears in `dm-marta` but not in a scouting or ticket channel. Marta parses with the new duty and use.
- [ ] **Step 2: Run and verify the tests fail.**
- [ ] **Step 3: Implement**, and hand-edit `marta.md`.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** with `feat(claude-team): AI Engineer protocol and duties`.

### Task 6: UI

**Files:**
- Modify: `ui/src/api.ts`, `ui/src/state.ts`, `ui/src/main.tsx`, `ui/src/components/{Chat,Inbox,Profile,ChannelList}.tsx`, `ui/src/theme.css`
- Create: `ui/src/components/AieCard.tsx`, `ui/src/components/Settings.tsx`
- Test: `test/ui-state.test.ts`

**Interfaces:**
- **State.** Add `aieCards`, `settings` and `stats`.
  - Load every card on start and on reconnect.
  - Upsert from `aie`, `settings` and `agreement` events.
  - `pendingAie` counts a card while its status is `pending` and it has a pending item.
  - Needs you and the rail dot include these cards.
- **`AieCard`.**
  - **Memory items:**
    - a merge shows the rules being merged and the new rule;
    - a retire shows the rule;
    - a promote shows the rule and the target file.
  - **Tuning items:** `key: from → value` (for a persona, `<name> · key`), or keep and drop lists for `compactFocus`.
  - **Every item** shows `why` and has *apply* / *skip*, guarded while busy. A decided item shows `applied` or `skipped`.
  - **The card** shows its evidence.
  - **Errors:** 409 or 404 reloads; 422 and other errors show the server message.
- **Profile.**
  - **Stats.** Add compactions, re-asked, average turns per ticket, asks per ticket, and cap stops.
  - **Promote.** Each accepted agreement gets *promote*, with a select of `knowledge-files`. A retired or promoted agreement is shown dimmed with its status.
  - **Review with Marta.** A *review memory with Marta* button posts `Review <name>'s agreements.` to `dm-<aie>` and opens it. It appears only when an AI Engineer exists.
- **Settings.** A view with the current values, their defaults and the `team` change log, opened by `g s`.
- **Text.** All persona text is rendered as text nodes.

- [ ] **Step 1: Write failing tests:**
  - reducer upserts;
  - the pending count (decided, superseded and live cases);
  - the stats shape helper;
  - average turns per ticket from a record.
- [ ] **Step 2: Run and verify the tests fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`, `npm run typecheck` and `npm run ui:build`. Expect PASS.
- [ ] **Step 5: Commit** with `feat(claude-team): AI Engineer cards, stats and settings in the UI`.

### Task 7: README and live smoke

- [ ] **Step 1: README section "AI Engineer: memory and tuning".** It covers:
  - the cards and their items;
  - the ranges;
  - the stats and the re-ask rule;
  - the settings file and the flags as defaults;
  - promotion: target files, the `## Team rules` section, the developer commits;
  - the profile *promote* action;
  - the verified `/compact` behaviour.

  Also add the new state files and tools to their lists.
- [ ] **Step 2: Live smoke**, on scratch copies of `personas` and the state.
  - **Setup.** Seed Bartek's scratch memory with 4 accepted agreements, two of which say the same thing. Seed a stats file with a re-ask count.
  - **Run.**
    - In `dm-marta`, ask `Review Bartek's agreements.`. Expect a memory card with a merge.
    - Apply the merge. Verify the agreements file: one new accepted agreement, and the two old ones retired.
    - Then ask `Tune the compaction threshold from the stats.`. Expect a tuning card citing the numbers.
    - Apply one item and verify `GET /api/settings`.
    - Promote one agreement from the profile route. Verify that the scratch knowledge-base file gains exactly one line under `## Team rules`.
    - **Never write the real `Docs/knowledge-base/`.** Run this smoke with `--repo` pointing to a scratch git repository: `git init` it and copy `CLAUDE.md`, `.claude/` and `Docs/` into it. No tickets are needed.
  - **Limits.** Time-box it to about 40 minutes.
- [ ] **Step 3: Commit** only the README, with `docs(claude-team): AI Engineer memory and tuning`. The body summarises the smoke.
