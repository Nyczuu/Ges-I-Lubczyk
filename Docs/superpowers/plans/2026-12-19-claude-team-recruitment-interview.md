# Claude team: recruitment interview — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the instant `hire` button on Hania's offer cards with a recruitment channel (`iv-NNN`). The
channel has one tab per candidate. The developer interviews each candidate there (read-only turns), then hires one
or rejects them.

**Architecture:**
- A new `InterviewStore` (`interviews.json`) and `InterviewDesk`, mirroring the feedback store and desk.
- One `iv-` channel per recruitment. Its messages carry `candidate` (the draft id).
- A candidate turn runs through `Router.turn` as `draftToPersona(draft)`, with read-only tools, no MCP servers, and
  its own interview prompt.
- Revisions arrive through the existing `makeCandidates` supersede path.

**Tech Stack:** Node ≥24 (TS type stripping), `node --test`, Preact + Vite UI. All work is under `tools/claude-team/`.

**Spec:** `Docs/superpowers/specs/2026-12-19-claude-team-recruitment-interview-design.md`

## Global Constraints

- Never write the real `personas/*.md` or `personas/teams.yml` from code or tests. Tests use temp dirs and never
  touch `~/.claude-team` or the real `Docs/knowledge-base`.
- Do not change `StatsStore` or `ui/src/components/Board.tsx`. Another branch owns them. Candidate turns make no
  `d.stats.*` call.
- The backend never commits. Personas never install plugins.
- Everything written into the repo is in English.
- Spec values:
  - `INTERVIEW_TURN_CAP = 12` per candidate.
  - Reject reason: optional, single line, ≤ 300 characters.
  - Interview tools: keep only `Read`, `Grep`, `Glob`, `Skill`, `WebSearch`, `WebFetch` (pattern stripped), plus
    `TodoWrite`.
- Exact copy:
  - `Hania revised the offer: <names>.` (the HR persona's name in place of Hania)
  - `<name> was re-offered by <hr name>.`
  - `Closed: <hr name> posted candidates for <role>.`
  - `Offer discarded.`
  - `[IV-NNN] The developer rejected <name> (id <draft>): <reason | no reason given>.`
  - `turn cap reached: hire or reject`
  - offers API `hire` → 400 `hire from the interview`
- Commands, run in `tools/claude-team`: `npm test`, `npm run typecheck`, `npm run ui:build`.

## Review Focus

1. **Hire while the candidate's turn is still running:** 409, and nothing is written. Test in Task 3.
2. **A message to a rejected, withdrawn or capped tab, or after the recruitment closed:** 409, and no turn runs.
   Test in Task 3.
3. **`interview` clicked twice, or on a revised group whose predecessor already has a recruitment:** returns the
   same recruitment and does not open a second one. Test in Task 3.
4. **A restart between interview and hire:** the session still carries over, because state is on disk. Test in
   Task 3: a hire after `new InterviewStore` on the same file copies the session.
5. **A candidate's draft id is not in `personas`:** the server's channel check, the `/internal/*` routes and
   `mcpConfig` must not throw for a candidate turn. Test in Task 3: a candidate turn runs, and its MCP file holds
   `{"mcpServers":{}}`.

---

## File Structure

- `src/types.ts`: `Message.candidate`, `InterviewCandidate`, `Recruitment`, and the `interview` `TeamEvent`.
- `src/state/interviews.ts` (new): `InterviewStore`.
- `src/state/paths.ts`: `interviewsFile`.
- `src/state/sessions.ts`: `SessionMap.copy`.
- `src/claude/args.ts`: `interviewTools`, and the `team` option of `buildArgs`.
- `src/prompt.ts`: `buildInterviewPrompt`.
- `src/team/interview-desk.ts` (new): `InterviewDesk`.
- `src/router.ts`: `interviews` dep, `iv-` routing, the turn branch, and the hooks in `makeCandidates` and
  `discardGroup`.
- `src/mcp/server.ts`: one sentence in the `make_candidates` description.
- `src/http/server.ts`: the `iv-` channel, `/api/interviews`, and the offers `interview` action.
- `src/main.ts`: the store wiring, and `IV` as a reserved ticket prefix.
- `ui/src/state.ts`, `ui/src/api.ts`, `ui/src/main.tsx`, `ui/src/components/OfferGroupCard.tsx`,
  `ui/src/components/ChannelList.tsx`, `ui/src/components/Inbox.tsx`, `ui/src/components/Chat.tsx`,
  `ui/src/components/Recruitment.tsx` (new), `ui/src/theme.css`.
- `README.md`, `personas/hania.md` (one appended sentence, approved), and the design doc status.

---

### Task 1: Types, store, session copy

**Files:**
- Modify: `src/types.ts`, `src/state/paths.ts`, `src/state/sessions.ts`
- Create: `src/state/interviews.ts`, `test/interviews.test.ts`
- Test: `test/interviews.test.ts`, `test/state.test.ts`

**Interfaces:**
- Produces:
  - `Message.candidate?: string`.
  - `interface InterviewCandidate { draft: string; name: string; group: string; status: 'open' | 'rejected' | 'withdrawn' | 'hired'; reason?: string; turnsUsed: number }`.
    `name` is stored so that withdrawn tabs keep a label after their group leaves the pending list.
  - `interface Recruitment { id: string; key: string; hr: string; hrChannel: string; role: string; groups: string[]; candidates: InterviewCandidate[]; status: 'open' | 'hired' | 'closed'; at: string }`.
  - `TeamEvent` gains `{ type: 'interview'; recruitment: Recruitment }`.
  - `StatePaths.interviewsFile` (`interviews.json`).
  - `class InterviewStore`:
    - `constructor(file: string)`
    - `open(o: { hr: string; hrChannel: string; role: string; group: string; candidates: { draft: string; name: string }[] }): Recruitment`:
      ids `iv-001`, `iv-002`, … (same numbering as `FeedbackStore.open`); key upper-cased; candidates start
      `open`, `turnsUsed: 0`.
    - `get(id: string): Recruitment | undefined`
    - `list(): Recruitment[]`
    - `forGroup(group: string): Recruitment | undefined`: any recruitment whose `groups` contains it.
    - `update(id: string, change: (r: Recruitment) => void): Recruitment`: read, mutate, write atomically, return
      a copy. `NotFound` when the id is unknown.
  - `SessionMap.copy(from: { persona: string; channel: string }, to: { persona: string; channel: string }): void`:
    copies the entry, `sessionId` and `started`. It does nothing when the source has no entry.

- [ ] **Step 1: Write failing tests** in `test/interviews.test.ts` (temp dir):
  - `open numbers recruitments iv-001, iv-002 and starts candidates open`: asserts `id`, `key: 'IV-001'`,
    `groups: [g]`, `candidates[0]` equal to `{ draft, name, group: g, status: 'open', turnsUsed: 0 }`, and
    `status: 'open'`.
  - `forGroup finds a recruitment by any of its groups`.
  - `update persists and returns a copy`: a second `new InterviewStore(file)` sees the change.
  - `update of an unknown id throws NotFound`.

  In `test/state.test.ts`:
  - `SessionMap.copy carries session id and started`.
  - `SessionMap.copy of a missing entry does nothing`.
- [ ] **Step 2: Run** `node --test test/interviews.test.ts test/state.test.ts`. Expected: FAIL, module not found
  or `copy` is not a function.
- [ ] **Step 3: Implement** the types, `interviewsFile`, `InterviewStore` (mirror `src/state/feedback.ts`) and
  `SessionMap.copy`.
- [ ] **Step 4: Run** the same command. Expected: PASS. Then `npm run typecheck`. Expected: clean.
- [ ] **Step 5: Commit** `feat(claude-team): recruitment store and session copy`.

### Task 2: Read-only candidate args and interview prompt

**Files:**
- Modify: `src/claude/args.ts`, `src/prompt.ts`
- Test: `test/claude.test.ts`, `test/prompt.test.ts`

**Interfaces:**
- Produces:
  - `interviewTools(tools: string[]): string[]`: keeps entries whose name, with any `(pattern)` stripped, is one
    of `Read`, `Grep`, `Glob`, `Skill`, `WebSearch`, `WebFetch`. It returns the stripped names, de-duplicated.
  - `ArgsInput.team?: boolean`, default `true`. When `false`, `--allowedTools` has no `teamTools(...)` entries.
  - `buildInterviewPrompt(p: Persona, ctx: { key: string; role: string; team: Persona[]; teams: Team[] }): string`.
    - Its sections:
      - `# You are <name>, a candidate for <role> on the developer's team`
      - `## Character`, `## Duties`, `## How you work`, `## Harness you use` (same text as `buildSystemPrompt`)
      - `## Team`: the roster, read-only (reuse `team(...)` with no group)
      - `## Interview`
    - The `## Interview` body (exact copy): `This is <key>, a recruitment interview. You are not hired yet. The
      developer tests you with tasks and asks your opinions. You can only read the repository: propose any code
      change as a diff in your reply. You cannot message the team or use team tools. Answer in your own character.`
    - No `## Agreements in force`, no `## My other work`, no `## Team protocol`.

- [ ] **Step 1: Write failing tests:**
  - `interviewTools keeps read and web tools only`:
    `interviewTools(['Read', 'Edit(src/**)', 'Bash(npm test:*)', 'Grep', 'Glob', 'Skill', 'Write', 'WebFetch'])`
    deep-equals `['Read', 'Grep', 'Glob', 'Skill', 'WebFetch']`.
  - `buildArgs with team false leaves out team tools`: no arg starts with `mcp__team__`. With the default, the
    args contain `mcp__team__post_message`.
  - `interview prompt names the role and the read-only rule and has no team protocol`: it contains
    `a candidate for QA`, `You are not hired yet` and `## Character`, and it does not contain `## Team protocol`,
    `## Agreements in force` or `post_message`.
- [ ] **Step 2: Run** `node --test test/claude.test.ts test/prompt.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** both, in the files above.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(claude-team): read-only candidate args and interview prompt`.

### Task 3: InterviewDesk, candidate turns, hire and reject

**Files:**
- Create: `src/team/interview-desk.ts`
- Modify: `src/router.ts`, `src/main.ts`, and every `new Router({...})` in `test/router.test.ts`,
  `test/http.test.ts`, `test/gap-desk.test.ts`, `test/scouting-desk.test.ts`, `test/aie-desk.test.ts` (add
  `interviews: new InterviewStore(<temp>/interviews.json)`)
- Test: `test/router.test.ts` (append, reusing `setup`, `hr`, `group`, `pendingGroup`)

**Interfaces:**
- Consumes: Task 1 (`InterviewStore`, `Recruitment`, `SessionMap.copy`) and Task 2 (`interviewTools`,
  `buildInterviewPrompt`, `ArgsInput.team`).
- Produces:
  - `RouterDeps.interviews: InterviewStore`.
  - `export const INTERVIEW_TURN_CAP = 12;` in `interview-desk.ts`.
  - `class InterviewDesk`, `constructor(host: DeskHost, o: { busy: (draft: string) => boolean; note: (key: string, line: string) => void; hire: (group: string, draft: string) => Persona })`. Methods:
    - `session(id: string): Recruitment | undefined`
    - `list(): Recruitment[]`
    - `start(groupId: string): Recruitment`: returns `forGroup(groupId)` when there is one. `NotFound` for an
      unknown group. `Conflict` unless the group is pending. Otherwise it opens a recruitment with `hr = group.by`,
      `hrChannel = group.channel` and `role = candidates[0].draft.role`, emits `interview`, and posts a
      recruitment-wide status line `Interview for <role>: <names>.`
    - `candidatePersona(r: Recruitment, draft: string): Persona | undefined`: the candidate's draft from
      `offers.get(c.group)`, through `draftToPersona(draft, '')` with `tools: interviewTools(draft.tools)`.
    - `developerMessage(r: Recruitment, text: string, candidate: string): Message`. `Conflict` unless all hold:
      `r.status === 'open'`, the candidate is `open`, and `turnsUsed < INTERVIEW_TURN_CAP`. It posts
      `{ author: 'you', kind: 'text', text, candidate, to: candidate }` and enqueues the candidate persona with the
      raw text.
    - `admit(id: string, draft: string): boolean`: the same checks as `developerMessage` (backstop).
    - `countTurn(id: string, draft: string): void`
    - `reject(id: string, draft: string, reason?: unknown): Recruitment`:
      - `BadRequest` when the reason is not a single line of 1 to 300 characters.
      - `Conflict` when the candidate is not `open` or `busy(draft)`.
      - Sets `rejected` and `reason`, posts `<name> rejected.` with `candidate`, calls
        `note(`${r.hr}::dm-${r.hr}`, '[IV-NNN] The developer rejected …')`, and emits.
    - `hire(id: string, draft: string): Persona`:
      - `Conflict` unless the candidate is `open` and in the last group, and not `busy`.
      - Calls `o.hire(lastGroup, draft)`. If it throws, nothing changes.
      - On success: the candidate becomes `hired`, other `open` candidates become `rejected`, and the recruitment
        becomes `hired`.
      - Copies the session `{draft, r.id}` → `{draft, 'dm-'+draft}`, posts `Hired <name>.`, and emits.
  - In `Router`:
    - `send(channel, text, replyTo?, candidate?: string)` routes `iv-` channels to `developerMessage`. A missing
      `candidate` throws `BadRequest('candidate must be a draft id')`.
    - New public methods: `interviewSession(id)`, `interviews()`, `startInterview(groupId)`,
      `rejectCandidate(id, draft, reason?)`, `hireFromInterview(id, draft)`.
  - In `Router.turn`, when `channel.startsWith('iv-')`:
    - `admit`/`countTurn` go through the desk.
    - The prompt comes from `buildInterviewPrompt`.
    - The MCP config is the file `<runDir>/<draft>-<channel>.mcp.json`, holding `{"mcpServers":{}}` and written by
      the router. It does not go through `d.mcpConfig`.
    - `buildArgs({..., team: false, extraTools: [], addDirs: []})`.
    - No `d.stats.*` call, and an empty digest.
    - Every line the turn posts carries `candidate: persona.id`. The final reply is `kind: 'text'`, authored by
      the draft id.
  - Desk options from the router: `busy: (d) => (this.personaInFlight.get(d) ?? 0) > 0`,
    `note: (k, l) => this.notes.add(k, l)`, `hire: (g, d) => this.hireCandidate(g, d)`.
  - `src/main.ts`: constructs `InterviewStore(paths.interviewsFile)`, and adds `'IV'` to the reserved ticket
    prefixes (and its comment).

- [ ] **Step 1: Write failing tests** in `test/router.test.ts`:
  - `interview opens one recruitment per group and returns it again`: two `startInterview(g.id)` calls give the
    same id `iv-001`. Both candidates are `open`. One `interview` event.
  - `a candidate answers in its tab with read-only tools and no team tools`. The group's draft gets
    `tools: ['Read', 'Edit(src/**)']`. `send('iv-001', 'hi', undefined, 'qa-two')`, then `idle()`.
    - `calls[0].args` has `--tools` `Read,TodoWrite` and `--model` `sonnet`, and no `mcp__team__` entry.
    - The MCP file named by `--mcp-config` parses to `{ mcpServers: {} }`.
    - The log's last message is `{ author: 'qa-two', kind: 'text', candidate: 'qa-two', text: 'done' }`.
    - No `personas/` file exists. The persona list does not contain `qa-two`.
  - `candidate turns do not touch stats`: pass a `StatsStore` through the `stats` option and assert that
    `stats.list()` (or the existing read method) is unchanged after a candidate turn.
  - `the turn cap stops a candidate at 12`: set `turnsUsed` to 12 through `interviews.update`, then `send` throws
    `Conflict` and `calls.length` stays 0.
  - `reject marks the tab, notes HR, and refuses further messages`:
    - `rejectCandidate('iv-001', 'qa-two', 'too slow')` sets status `rejected` and reason `too slow`.
    - The notes file holds `[IV-001] The developer rejected Zosia (id qa-two): too slow.` under `hania::dm-hania`.
    - `send` to `qa-two` throws `Conflict`.
    - A reason with a newline throws `BadRequest`.
  - `hire from the interview writes the persona and carries the session`:
    - Run one candidate turn first, so the session is started.
    - `hireFromInterview('iv-001', 'qa-two')`: the recruitment is `hired`, `qa-three` is `rejected`,
      `personas/qa-two.md` exists (temp dir), and `sessions.get('qa-two', 'dm-qa-two')` has the interview session
      id with `started: true`.
    - A following `send('dm-qa-two', 'x')` passes `--resume <same id>`.
    - Restart case: build a fresh `new InterviewStore(sameFile)` before the hire. It still works.
  - `hire or reject while the candidate is working is a conflict`: the fake runner awaits a gate promise, and both
    calls throw `Conflict` while it is pending.
  - `a failed hire leaves the recruitment open`: create `personas/qa-two.md` first. `hireFromInterview` throws
    `Conflict`, and the recruitment and candidate stay `open`.
- [ ] **Step 2: Run** `node --test test/router.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** `InterviewDesk` (mirror `FeedbackDesk`'s structure), then the router and `main.ts`
  wiring. Add `interviews` to every test `new Router`.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: all PASS, clean.
- [ ] **Step 5: Commit** `feat(claude-team): recruitment interviews with read-only candidate turns`.

### Task 4: Revisions, discard, and Hania's id hint

**Files:**
- Modify: `src/team/interview-desk.ts`, `src/router.ts` (`makeCandidates`, `discardGroup`),
  `src/mcp/server.ts` (the `make_candidates` description)
- Test: `test/router.test.ts`

**Interfaces:**
- Produces:
  - `InterviewDesk.noteGroup(group: OfferGroup, superseded: string[]): void`, called in `makeCandidates` after the
    superseded events are emitted, with the ids from `before`. For the open recruitment whose last group is in
    `superseded`:
    - **Same role:**
      - Push `group.id`. For each new candidate:
        - Existing draft id: set `group`, `name` and `status: 'open'`, delete `reason`, set `turnsUsed: 0`, and
          post `<name> was re-offered by <hr name>.` with `candidate`.
        - Otherwise: append it as `open`.
      - Old `open` candidates not in the new group become `withdrawn`.
      - Post `<hr name> revised the offer: <new names>.` and emit.
    - **Different role:** `status: 'closed'`, post `Closed: <hr name> posted candidates for <role>.` and emit.
  - `InterviewDesk.noteDiscard(groupId: string): void`, called in `discardGroup`. An open recruitment whose last
    group is `groupId` becomes `closed`, with `Offer discarded.` posted and emitted.
  - The `make_candidates` description gets, appended: `When revising a candidate the developer interviewed, keep
    its id, so the interview continues with it; give a new id to a new candidate.`

- [ ] **Step 1: Write failing tests:**
  - `a same-role revision adds tabs, re-offers kept ids and withdraws the rest`:
    - Start an interview on `group('qa-two', 'qa-three')` and reject `qa-two`.
    - Post `group('qa-two', 'qa-four')`.
    - Expect `groups.length === 2`, `qa-two` `open` with `turnsUsed: 0` and no reason, `qa-three` `withdrawn`,
      and `qa-four` `open`.
    - The log has `Hania revised the offer: Zosia, Basia.` and `Zosia was re-offered by Hania.`
  - `a revision keeps the candidate's session`: `sessions.get('qa-two', 'iv-001').sessionId` is unchanged after
    the revision.
  - `a group for another role closes the recruitment`: post a group whose drafts have `role: 'PM'`. The
    recruitment is `closed`, and the log has `Closed: Hania posted candidates for PM.`
  - `discarding the interviewed group closes the recruitment`: `discardGroup` gives `closed` and `Offer discarded.`
  - `hire after a revision uses the new group`: `hireFromInterview('iv-001', 'qa-four')` succeeds. The new group is
    `hired`.
  - In `test/mcp.test.ts`, if it already checks descriptions: `make_candidates description asks to keep revised
    ids`.
- [ ] **Step 2: Run** `node --test test/router.test.ts test/mcp.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** `noteGroup`, `noteDiscard`, the two router hooks and the description.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(claude-team): offer revisions continue the recruitment`.

### Task 5: HTTP routes

**Files:**
- Modify: `src/http/server.ts`
- Test: `test/http.test.ts`

**Interfaces:**
- Consumes: the Task 3 router methods.
- Produces:
  - `channelExists`: an `iv-` channel is valid when `router.interviewSession(id)` exists (and update its comment).
  - `POST /api/channels/iv-NNN/messages { text, candidate }`: passes `candidate` to `router.send`. A missing
    `candidate` gives 400.
  - `GET /api/interviews`: `router.interviews()`.
  - `POST /api/interviews/<iv-NNN> { action: 'hire' | 'reject', candidate, reason? }`:
    - Unknown id: 404.
    - `hire` returns the persona without `file`, plus `channel: 'dm-<id>'` (as the old offers hire did).
    - `reject` returns the recruitment.
    - `Conflict` gives 409 and `BadRequest` gives 400, through the existing catch.
  - `POST /api/offers/<id>` accepts `{ action: 'interview' }` (returns the recruitment) and `discard`.
    `hire` returns 400 `hire from the interview`. Any other action: 400 `action must be interview or discard`.
  - `/api/questions` is unchanged (interviews have no questions).

- [ ] **Step 1: Write failing tests** in `test/http.test.ts`, with the existing harness:
  - `offers interview opens a recruitment and hire on offers is refused`: 200 with `id: 'iv-001'`. `hire` gives
    400 with `hire from the interview`.
  - `interview messages need a candidate`: 400 without, 202 with.
  - `GET /api/channels/iv-001/messages` gives 200. `iv-999` gives 404.
  - `interview hire and reject over HTTP`:
    - reject gives 200 with `candidates[0].status === 'rejected'`, and a second reject gives 409.
    - hire gives 200 with `channel: 'dm-qa-three'` and no `file` key.
    - An unknown recruitment gives 404.
- [ ] **Step 2: Run** `node --test test/http.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the routes.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(claude-team): recruitment interview API`.

### Task 6: UI state and API client

**Files:**
- Modify: `ui/src/state.ts`, `ui/src/api.ts`
- Test: `test/ui-state.test.ts`

**Interfaces:**
- Produces:
  - `UiState.interviews: Record<string, Recruitment>`. The `loaded` action gets `interviews?: Recruitment[]`, and
    `reduce` handles `{ type: 'interview' }` by upserting.
  - `tabMessages(list: Message[], draft: string): Message[]`: messages with `candidate === draft` or with no
    `candidate`.
  - `nextOpenTab(r: Recruitment, after: string): string | undefined`: the first `open` candidate after `after` in
    `r.candidates` order, wrapping around, never `after` itself.
  - `recruitmentFor(s: UiState, groupId: string): Recruitment | undefined`
  - In `api`:
    - `interviews()`
    - `startInterview(groupId)`: `POST /api/offers/<id> {action:'interview'}`
    - `rejectCandidate(id, candidate, reason?)`
    - `hireCandidate(id, candidate)`
    - `send(channel, text, replyTo?, candidate?)`
    - Remove `api.hire`.

- [ ] **Step 1: Write failing tests:**
  - `interview event upserts a recruitment`.
  - `tabMessages keeps the tab's and recruitment-wide lines`.
  - `nextOpenTab skips rejected and wraps`: with candidates `[a open, b rejected, c open]`,
    `nextOpenTab(r, 'c') === 'a'` and `nextOpenTab(r, 'a') === 'c'`. When only `a` is open, the result is
    `undefined`.
- [ ] **Step 2: Run** `node --test test/ui-state.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: PASS. Typecheck errors in components that
  still call `api.hire` are fixed in Task 7, so run the full typecheck at the end of Task 7 if needed.
- [ ] **Step 5: Commit** `feat(claude-team): recruitment state in the UI`.

### Task 7: UI components

**Files:**
- Create: `ui/src/components/Recruitment.tsx`
- Modify: `ui/src/components/OfferGroupCard.tsx`, `ui/src/components/Inbox.tsx`, `ui/src/components/Chat.tsx`,
  `ui/src/components/ChannelList.tsx`, `ui/src/main.tsx`, `ui/src/theme.css`
- Verify: `npm run typecheck`, `npm run ui:build`

**Interfaces:**
- Consumes: Task 6.
- Produces:
  - `OfferGroupCard` props: `onHire` is replaced by
    `interview?: Recruitment; onInterview: (groupId: string) => void | Promise<void>`.
    - The per-candidate `hire` buttons are gone.
    - The pending footer is `[interview | open IV-NNN] [edit] [discard]`.
    - A hired outcome still shows `hired: <name>`.
  - `Recruitment.tsx`: `export function RecruitmentView(props: { recruitment: Recruitment; messages: Message[]; working: Record<string, boolean>; onSend: (text: string, candidate: string) => Promise<void>; onReject: (candidate: string, reason?: string) => Promise<void>; onHire: (candidate: string) => Promise<void> })`.
    - **Tab strip:** names, with `✓` for hired, `✗` for rejected and grey for withdrawn. `aria-selected` on the
      active tab.
    - **Thread:** `tabMessages`, rendered as text nodes only (persona-written content).
    - **Composer:** the existing `Composer`. It is disabled when the tab is not `open`, when the recruitment is not
      `open`, or at the cap; at the cap it shows `turn cap reached: hire or reject`.
    - **`reject`:** an inline reason input (optional), then confirm. After it, the active tab moves to
      `nextOpenTab`.
    - **`hire`:** a single click (busy-guarded, like `OfferGroupCard.decide`).
    - **When every candidate of the last group is rejected:** the line `All candidates rejected: reply to <hr name>
      with changes, or discard the offer.`
    - **Author names:** from `recruitment.candidates[].name`.
  - `ChannelList`: a `recruitment` section listing `<key> · <role>` and status. It is filtered like the scouting
    section, and has an unread dot.
  - `main.tsx`:
    - loads `api.interviews()` and adds `iv-` ids to the channels it fetches;
    - resolves `s.interviews[channel]` as the open view and renders `RecruitmentView` in place of `Chat` for it;
    - `startInterview`, then `open('iv-NNN')`;
    - wires reject and hire with the existing error-toast pattern (`decideOffer`).

- [ ] **Step 1: Implement** the components and wiring above.
- [ ] **Step 2: Run** `npm run typecheck`. Expected: clean, with no reference to `api.hire` or `onHire` left
  (`grep -rn "onHire\|api.hire" ui/src` gives nothing).
- [ ] **Step 3: Run** `npm run ui:build`. Expected: build succeeds.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(claude-team): recruitment tabs replace the hire button`.

### Task 8: Docs and Hania's duties

**Files:**
- Modify: `README.md` (the HR hiring section around lines 170–200, plus the API list), `personas/hania.md`, and
  `Docs/superpowers/specs/2026-12-19-claude-team-recruitment-interview-design.md` (status)

- [ ] **Step 1: Update `README.md`.**
  - Replace the "Hire, edit, discard" bullet and the offers curl line with:
    - `interview`;
    - the `iv-` channel with its tabs;
    - read-only candidate turns with a 12-turn cap;
    - `hire` and `reject`, with rejection notes going to HR;
    - revisions, which keep the recruitment and re-offer kept ids;
    - the session carrying over on hire.
  - Add `GET /api/interviews` and `POST /api/interviews/<id>`.
  - Change "The file. A hire writes…" so the hire comes from the interview.
- [ ] **Step 2: Edit `personas/hania.md`.** This is a hand edit and is approved. In Duties, append this sentence
  right after `…unless a tool confirmed it.` and before the blank line, keeping all existing text verbatim:
  `When the developer rejects interviewed candidates, revises the group with \`make_candidates\` using the reasons
  the rejection notes give.`
  Verify with `git diff personas/hania.md`, which must show only that sentence added.
- [ ] **Step 3: Set the design doc status** to `SHIPPED AS DESIGNED — see tools/claude-team/src/team/interview-desk.ts,
  src/state/interviews.ts and ui/src/components/Recruitment.tsx for current behavior; this doc will not be kept in
  sync with them.`
- [ ] **Step 4: Run** `npm test`, `npm run typecheck` and `npm run ui:build`. Expected: all pass.
- [ ] **Step 5: Commit** `docs(claude-team): recruitment interview in README and Hania's duties`.
