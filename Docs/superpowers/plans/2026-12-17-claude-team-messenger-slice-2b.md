# Claude Team Messenger, Slice 2b (Spec Gate to Draft PR) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A ticket that reached "ready for the spec gate" waits for the developer's approval. After the
approval the PM brings in a Developer and QA, who work in the ticket's own git worktree, and the PM
opens a draft PR without asking.

**Architecture:** This builds on slices 1 and 2a (`tools/claude-team/`, plans
`2026-12-16-claude-team-messenger-slice-1.md` and `-slice-2a.md`).
- **Worktree per ticket.** `open_ticket` creates a git worktree and branch for the ticket. Every turn
  in a ticket channel runs with that worktree as its working directory, so the spec, the code and the
  commits all land on the ticket's branch.
- **Gate.** The PM's "Ready for the spec gate." status makes the backend post a gate card.
  - Until the developer approves it, Developer and QA personas cannot be brought into the ticket.
  - The approval reopens the ticket and tells the PM to assign a Developer.
- **Backend-owned side effects.** The backend, not a persona, does all of these: the push and the
  draft PR, the overlap check between tickets, tool grants, and the note to the PM about a direct
  task. Personas trigger each one through a team MCP tool, and the backend checks role and state first.
- **Cards.** Every new decision waiting on the developer is a card with buttons: the gate, an overlap,
  and a tool approval. Each card has its own API call, like the cap card in 2a.

**Tech Stack:** Same as slices 1 and 2a, plus the `git` and `gh` CLIs, run with `execFile` (never a
shell).

**Spec:** [`Docs/superpowers/specs/2026-12-16-claude-team-messenger-design.md`](../specs/2026-12-16-claude-team-messenger-design.md).
The relevant sections are "Orchestration and the gate", "The same persona on several tickets", "Load
limit", "Overlap between tickets", "Channels and conversation" (direct tasks) and "UI" (cards).

**Scope.** Everything 2a deferred to 2b:
- the spec gate card;
- per-ticket worktrees and branches;
- Developer and QA on tickets;
- the load limit;
- the overlap check;
- the draft PR;
- `request_approval`;
- the note to the PM about a direct task.

**Out of scope:**
- worktree cleanup (the README tells the developer how to remove a worktree);
- a second Developer persona (hiring comes in slice 4);
- the board (slice 3).

## Global Constraints

Everything in slice 1's and slice 2a's Global Constraints still binds. In addition:

**Gate C:**
- nothing goes to a Developer or QA persona until the developer approves the spec;
- after the approval the team runs to a **draft PR** without asking;
- marking the PR ready for review stays the developer's.

**Load limit:** a persona holds at most `traits.maxActiveTickets` active tickets (default **5**).

**Overlap:** two tickets whose declared files overlap do not run in parallel unless the developer says
so.

**Tool approvals:**
- a tool call outside a persona's allowlist is never granted silently;
- the persona asks with `request_approval`;
- the developer approves or denies it on a card.

**Direct tasks:** when a persona accepts a task in its direct channel, it notes it to the PM.

**Side effects:**
- personas never get `git push`, `gh` or any network tool;
- the backend pushes and opens the PR;
- git and gh run through `execFile` with argument arrays, never through a shell string.

**Repository:**
- nothing Ges-I-Lubczyk-specific goes into code;
- the account and remote details from the developer's setup (pushing over HTTPS as the personal
  account, `GH_TOKEN` per command) are passed in as flags or environment, and documented in the README.

## Review Focus

1. **Worktree creation fails** (the base ref is missing, or the branch already exists).
   - Expected: `open_ticket` returns the git error line, and no ticket is stored.
   - Test: Task 3, `open_ticket stores nothing when the worktree cannot be created`.
2. **A persona hands work to a Developer or QA before the gate is approved.**
   - Expected: 403 naming the gate, and nothing is delivered.
   - Test: Task 4, `developer and QA cannot join before the gate is approved`.
3. **`open_draft_pr` is called when it cannot succeed:** with uncommitted changes, with no commits
   ahead of the base, or the push or `gh` fails.
   - Expected: a tool error carrying the reason, no `pr` recorded, and a system line in the channel.
   - Tests: Task 2, `refuses a dirty worktree`, `refuses a branch with no commits` and `push failure
     surfaces stderr`; Task 7, `failed draft PR records nothing`.
4. **The ticket blocking a held ticket is stopped, or gets its PR.**
   - Expected: the held ticket is released and its Developer is told.
   - Test: Task 6, `held ticket is released when its blocker stops or opens a PR`.
5. **`request_approval` with a tool string that contains a newline, or names an MCP tool.**
   - Expected: 400, and no card is created.
   - Test: Task 8, `request_approval rejects malformed tool strings`.

---

## File structure (new and changed)

```
tools/claude-team/
  src/types.ts                  + Ticket fields, Message.card, kind 'approval', Approval, TeamEvent 'approval'
  src/state/tickets.ts          + setters for gate/spec/files/hold/pr; isActive, inImplementation
  src/state/approvals.ts        new: ApprovalStore
  src/git/ticket-git.ts         new: TicketGit (worktree, draft PR) over an injectable exec
  src/team/ticket-router.ts     + gate, load limit, overlap, draft PR, direct-task note
  src/team/questions.ts         isCapCard keyed on Message.card
  src/team/digest.ts            + files per ticket
  src/router.ts                 + RouterDeps.git, turn cwd, grants into args, new desk methods
  src/claude/args.ts            + extraTools, team tools by role
  src/prompt.ts                 + tool-approval and worktree lines in the ticket protocol
  src/mcp/server.ts             + open_draft_pr, declare_files, request_approval, note_direct_task
  src/http/server.ts            + internal endpoints for the four tools, /api gate, overlap, approvals
  src/main.ts                   + --base, --push-remote, --pr-repo; TicketGit, ApprovalStore wiring
  personas/piotr.md, bartek.md, kasia.md   duties for the gate, assignment, QA and draft PR
  ui/src/...                    gate, overlap and approval cards; ticket header shows branch, gate, PR
  README.md                     worktrees, flags, account setup, cleanup
  test/git.test.ts, approvals.test.ts (new); router, http, mcp, args, prompt, personas, tickets, ui-state (extended)
```

## Shared types (added to `src/types.ts` in Task 1)

```ts
export interface Message {
  // ...all 2a fields, plus:
  kind: 'text' | 'system' | 'status' | 'agreement' | 'team' | 'activity' | 'approval';
  card?: 'cap' | 'gate' | 'overlap';  // set on system cards (kind 'team', type 'question', to 'you')
  approvalId?: string;                // kind 'approval'
}
export interface Ticket {
  // ...all 2a fields, plus:
  status: 'open' | 'stopped' | 'ready-for-gate' | 'held';
  gate?: 'approved';
  spec?: string;        // the spec path shown on the gate card
  worktree?: string;    // absolute path; absent on tickets opened before 2b
  branch?: string;
  base?: string;        // the PR base branch name, e.g. 'develop'
  files?: string[];     // declared by the Developer before changing code
  heldBy?: string;      // ticket id this one waits for
  pr?: string;          // draft PR url
}
export interface Approval {
  id: string; persona: string; channel: string; tool: string; why: string; at: string;
  status: 'pending' | 'approved' | 'denied';
}
// TeamEvent gains: | { type: 'approval'; approval: Approval }
```

---

### Task 1: Types and ticket state

**Files:** Modify `src/types.ts`, `src/state/tickets.ts`, `src/team/questions.ts`. Test `test/tickets.test.ts` and `test/questions.test.ts`.

**Interfaces:**
- Produces, on `TicketStore`. Each method returns the updated ticket and throws `NotFound` for an
  unknown id:

  | Method | Behaviour |
  |---|---|
  | `open(o: { key; title; openedBy; turnCap; worktree?; branch?; base? }): Ticket` | Also stores the worktree fields. |
  | `setSpec(id, spec: string)` | Sets `spec`. |
  | `approveGate(id)` | Sets `gate 'approved'` and `status 'open'`. |
  | `setFiles(id, files: string[])` | Replaces `files`. |
  | `hold(id, by: string)` | Sets `status 'held'` and `heldBy = by`. |
  | `release(id)` | Sets `status 'open'` and deletes `heldBy`. |
  | `setPr(id, url: string)` | Sets `pr`. |

- Produces pure exported functions in `src/state/tickets.ts`:
  - `isActive(t: Ticket): boolean` is `t.status !== 'stopped' && !t.pr`.
  - `inImplementation(t: Ticket): boolean` is `isActive(t) && t.gate === 'approved' && t.status !== 'held'`.
- Produces `isCapCard(m)` in `src/team/questions.ts`. It is true when `isQuestionToYou(m)`,
  `m.author === 'system'`, and either `m.card === 'cap'` or `m.card === undefined`. Cap cards written
  in 2a have no `card` field, so the `undefined` branch keeps them working.
- [ ] **Step 1: Failing tests:**
  - `open stores worktree fields`.
  - `approveGate reopens a ready ticket with the gate approved`.
  - `hold and release`: `heldBy` is set and then cleared, and the status goes `held`, then `open`.
  - `isActive and inImplementation`: a table of tickets covering stopped, with a PR, held, not
    approved, and approved-and-open. Only the last one is in implementation.
  - `isCapCard ignores gate and overlap cards`: a system question to you with `card: 'gate'` is not a
    cap card; with no `card` it is.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Make `extendCap` keep `gate`, so a continued ticket stays approved.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck` (root and ui). Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): ticket gate, files, hold and PR state`.

### Task 2: Ticket git (worktree and draft PR)

**Files:** Create `src/git/ticket-git.ts`. Test `test/git.test.ts`.

**Interfaces:**
- Produces:

```ts
export type Exec = (cmd: string, args: string[], cwd: string) => Promise<{ code: number; stdout: string; stderr: string }>;
export class GitError extends Error {}   // message: the first non-empty stderr line, or a stated reason
export interface TicketGit {
  /** `git worktree add -b team/<ticketId> <root>/<ticketId> origin/<base>`; synchronous (execFileSync). */
  create(ticketId: string): { worktree: string; branch: string; base: string };
  /** Checks clean + ahead of origin/<base>, pushes, runs `gh pr create --draft`; resolves to the PR url. */
  openDraftPr(o: { worktree: string; branch: string; base: string; title: string; body: string }): Promise<string>;
}
export function createTicketGit(o: {
  repoRoot: string; root: string; base: string; pushRemote: string; prRepo?: string;
  gh: string; exec?: Exec;
}): TicketGit;
/** The base branch name: `--base` when given, else `origin/HEAD` with `origin/` stripped, else `main`. */
export function resolveBase(repoRoot: string, flag?: string): string;
```

- The exact commands, each run as `execFile(cmd, args)` in the worktree:
  1. `git status --porcelain`. Any output throws `GitError('uncommitted changes in <worktree>; commit them first')`.
  2. `git rev-list --count origin/<base>..HEAD`. A result of `0` throws `GitError('no commits ahead of <base>')`.
  3. `git push <pushRemote> <branch>`. There is no `-u`: `pushRemote` may be a URL rather than a
     remote name.
  4. `gh pr create --draft --base <base> --head <branch> --title <title> --body <body>`, plus
     `--repo <prRepo>` when `prRepo` is set. The PR url is the last line of stdout matching
     `^https://\S+$`.

  A non-zero exit throws `GitError` with the first non-empty stderr line.
- `create` refuses a `ticketId` that does not match `^[a-z][a-z0-9]*-\d{3,}$` (it becomes a path and a
  branch name). It runs `git worktree add` with `execFileSync` and throws `GitError` with the first
  stderr line.
- [ ] **Step 1: Failing tests.** Each test builds a temp bare repo `remote.git` and a clone of it with
  one commit on `develop`, with `origin/HEAD -> origin/develop`. Real `git` runs everywhere; `gh` is
  faked through `exec`.
  - `resolveBase reads origin/HEAD`: `'develop'`; with a flag the flag wins.
  - `create makes a worktree on a new branch`: the path exists, `git -C <path> branch --show-current`
    is `team/gil-009`, and the base is `develop`.
  - `create fails when the branch exists`: throws `GitError`, and its message contains `already exists`.
  - `create rejects an unsafe ticket id`: `'../x'` throws, and nothing is created.
  - `refuses a dirty worktree`.
  - `refuses a branch with no commits`.
  - `opens a draft PR`: after a commit in the worktree, the branch is on `remote.git`, the faked gh
    received exactly `['pr','create','--draft','--base','develop','--head','team/gil-009','--title','GIL-009 x','--body','b']`,
    and the result is the url the fake printed.
  - `push failure surfaces stderr`: `pushRemote` is a path that does not exist; the call throws
    `GitError`, and gh is never called.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement. The default `exec` wraps `child_process.execFile` with `windowsHide: true`
  and a 120 s timeout. Async `exec` is used for the PR steps only.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): ticket worktrees and draft PRs over git and gh`.

### Task 3: Worktree at ticket open, turns in the worktree, flags

**Files:** Modify `src/router.ts`, `src/team/ticket-router.ts`, `src/main.ts`. Test `test/router.test.ts`.

**Interfaces:**
- Consumes `TicketGit` (Task 2) and `TicketStore.open` (Task 1).
- Produces:
  - `RouterDeps.git: TicketGit`. Router tests pass a fake whose `create` returns a temp dir.
  - `TicketDesk.open` calls `git.create(key.toLowerCase())` **before** `tickets.open`, and stores the
    result on the ticket. A `GitError` propagates, so nothing is stored.
  - `turn()` uses `cwd = ticket?.worktree ?? d.repoRoot`. When `ticket.worktree` is set but the
    directory is gone, the turn does not run, and the channel gets the system line
    `<Name> could not start: the worktree <path> is missing.`
  - HTTP: a `GitError` from `/internal/tickets` maps to **409** with the error message.
  - `main.ts`:
    - flags `--base`, `--push-remote` (default `origin`), `--pr-repo` (optional);
    - `GH_BIN` env, default `gh`;
    - worktrees go in `<stateRoot>/worktrees`;
    - the resolved base is printed at startup (`claude-team: base develop`).
- [ ] **Step 1: Failing tests:**
  - `ticket turns run in the ticket worktree`: the run's `cwd` equals the fake worktree; a `dm-` turn
    still runs in `repoRoot`.
  - `open_ticket stores nothing when the worktree cannot be created`: the fake `create` throws
    `GitError('fatal: a branch named team/gil-001 already exists')`. `openTicket` throws it, and
    `tickets.list()` is empty.
  - `a ticket from before 2b runs in the repo root`: a ticket with no `worktree` runs with
    `cwd === repoRoot`.
  - `missing worktree drops the turn with a line`.
  - In `test/http.test.ts`: `open ticket returns 409 on a git error`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): one worktree and branch per ticket`.

### Task 4: Spec gate

**Files:** Modify `src/team/ticket-router.ts`, `src/router.ts`, `src/http/server.ts`. Test `test/router.test.ts` and `test/http.test.ts`.

**Interfaces:**
- Produces:
  - **Gate card.** When the PM's status sets `ready-for-gate` (2a logic), the desk also:
    - sets `spec` to the `ref` of the newest `handoff` in the channel whose `ref` starts with
      `Docs/Specs/`;
    - posts a card: `{ author: 'system', kind: 'team', type: 'question', to: 'you', blocking: true, card: 'gate', ref: spec, options: ['approve'] }`,
      with the text `<KEY> is ready for the spec gate. Approve the spec, or reply with what to change.`
      When no such handoff exists, the card has no `ref`, and the text ends `(no spec handoff found)`;
    - mirrors the card into the PM's channel, as for any question to the developer.
  - **`Router.approveGate(id): Ticket`.** Throws `Conflict` unless the status is `ready-for-gate` and
    a gate card is open. It then:
    - calls `approveGate`;
    - posts the system status `Spec approved by the developer.` with `replyTo` set to the card;
    - emits the ticket;
    - enqueues the PM with `[<KEY> · team note] The developer approved the spec (<spec>). Assign a Developer with a decision, then hand the work on.`
  - **A developer reply to an open gate card.** It routes to the PM (2a routing, since the card's
    author is not a persona) and sets the status back to `open`.
  - **Gated roles.** `const GATED_ROLES = ['Developer', 'QA']`. In `postTeam`, a target persona in a
    gated role, on a ticket without `gate === 'approved'`, gets
    `{ ok: false, status: 403, error: 'the spec gate of <KEY> is not approved yet' }`. Nothing is
    stored. A developer `@mention` is not gated, because the developer may override.
  - **HTTP `POST /api/tickets/:id/gate` `{ action: 'approve' }`** returns 200 with the ticket.
    Another action is 400; an unknown ticket is 404; `Conflict` is 409.
  - **HTTP `POST /api/channels/:id/messages`** keeps refusing a reply to a cap card (2a). A reply to a
    gate card is allowed.
- [ ] **Step 1: Failing tests:**
  - `ready status posts a gate card with the spec ref`: first Ola's handoff with
    `ref: 'Docs/Specs/GIL-001-x/spec.md'`, then Piotr's `Ready for the spec gate.` The card has
    `card: 'gate'` and that `ref`, and `ticket.spec` is set.
  - `approving the gate reopens the ticket and wakes the PM`: the PM's input starts with
    `[GIL-001 · team note] The developer approved the spec`.
  - `approve without an open gate card is a conflict`.
  - `replying to the gate card goes to the PM and reopens the ticket`.
  - `developer and QA cannot join before the gate is approved`: `piotr → bartek` handoff gives 403,
    and no run happens; after `approveGate` it is delivered.
  - In `test/http.test.ts`: `gate API approves, rejects bad actions, 404s unknown tickets`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): spec gate card and gated roles`.

### Task 5: Load limit

**Files:** Modify `src/team/ticket-router.ts`. Test `test/router.test.ts`.

**Interfaces:**
- Consumes `isActive` (Task 1).
- Produces: in `postTeam`, before delivering to a target persona that is not yet a member:
  - when the target's role is not `PM`, and the count of tickets where the target is a member and
    `isActive(t)` is at least `target.traits.maxActiveTickets`, the result is
    `{ ok: false, status: 403, error: '<Name> already holds <n> active tickets (limit <max>); give it to another <role> or wait' }`;
  - the PM is exempt, because it is a member of every ticket;
  - a target that is already a member always gets the message;
  - a developer `@mention` is not limited.
- [ ] **Step 1: Failing tests:**
  - `a persona at its ticket limit is refused`: Tomek is a member of 5 active tickets, and a handoff to
    him in a 6th gives 403 with that text.
  - `stopped tickets and tickets with a PR do not count`.
  - `a member of the ticket is never refused`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): active ticket limit per persona`.

### Task 6: Declared files and the overlap check

**Files:** Modify `src/team/ticket-router.ts`, `src/router.ts`, `src/team/digest.ts`, `src/http/server.ts`, `src/mcp/server.ts`, `src/claude/args.ts`. Tests `test/router.test.ts`, `test/digest.test.ts`, `test/http.test.ts`, `test/mcp.test.ts`.

**Interfaces:**
- Consumes `inImplementation`, `hold` and `release` (Task 1).
- Produces:
  - **`Router.declareFiles(persona, channel, files: unknown)`.** It returns
    `{ ok: true; held: boolean; overlap: { ticket: string; files: string[] }[] } | { ok: false; status: 400 | 403; error: string }`.
    - Allowed only for a Developer-role member of an approved ticket; anyone else gets 403.
    - Validation (400 on failure): 1 to 200 entries; each is a string of 1 to 300 characters with no
      `\r`, `\n` or `..` segment, and is not absolute. Backslashes become `/` and a leading `./` is
      dropped.
    - The files are stored, then compared with every other ticket that is `inImplementation` and has
      `files`. Two entries overlap when they are equal, or when one ends with `/` and is a prefix of
      the other.
    - On an overlap with ticket `B`, the ticket goes `hold(id, B.id)` and an overlap card is posted:
      `{ card: 'overlap', options: ['parallel', 'hold'] }`, with the text
      `<KEY> touches files <B.KEY> is changing: <first 5 shared, comma-separated>. Run both in parallel, or hold <KEY> until <B.KEY> has its draft PR?`
      The card is mirrored into the PM's channel. Only the first overlapping ticket holds it.
  - **Posting into a held ticket** is still allowed; only turns are dropped.
  - **`admit()`** drops turns of a `held` ticket like a stopped one, with the line
    `Dropped a turn for <Name>: <KEY> is held until <B.KEY> has its draft PR.`
  - **`Router.resolveOverlap(id, action: 'parallel' | 'hold'): Ticket`.** Throws `Conflict` unless an
    overlap card is open. It posts a status line with `replyTo` set to the card.
    - `parallel`: calls `release`, then enqueues every Developer-role member with
      `[<KEY> · team note] The developer let <KEY> run in parallel with <B.KEY>. Continue.`
    - `hold`: only answers the card.
  - **Release.** When a ticket gets its PR (Task 7) or is stopped (`stopTicket`, or the cap stop),
    every ticket with `heldBy` equal to its id is released, and its Developer members get
    `[<KEY> · team note] <B.KEY> is done or stopped; <KEY> is released. Continue.` This applies even
    while its overlap card is still open; the card then gets the system line `Released: <B.KEY> no longer blocks.`
  - **Digest** lines gain `; files: <first 5, comma-separated>` when the ticket has `files`.
  - **Internal endpoint.** `POST /internal/files` `{ persona, channel, files }` returns 200 with the
    result or the error status.
  - **API.** `POST /api/tickets/:id/overlap` `{ action }`.
  - **MCP tool `declare_files`** `{ files: string[] }` for the current channel. It returns
    `Declared <n> files.`, or
    `Held: <KEY> overlaps <B.KEY> on <files>. The developer decides; stop here.` when the ticket is held.
  - **`teamTools`** adds `mcp__team__declare_files` for the Developer role.
- [ ] **Step 1: Failing tests:**
  - `declared files are stored and normalised`: `['.\\src\\a.cs', 'src/b/']` becomes `['src/a.cs', 'src/b/']`.
  - `declare_files rejects bad input and non-developers`: `'../x'`, `'/etc/x'`, an empty list,
    201 entries, Ola, and a ticket that is not approved.
  - `overlap holds the ticket and asks the developer`: GIL-001 is approved with `files ['src/a.cs']`,
    and GIL-002 declares `['src/']`. GIL-002 is held by GIL-001, and the card text names `src/a.cs`.
  - `turns of a held ticket are dropped`.
  - `parallel releases and wakes the developer persona`.
  - `held ticket is released when its blocker stops or opens a PR`: covers both paths (the PR path
    uses the Task 7 method and may be added in Task 7).
  - In `test/digest.test.ts`: `digest lists declared files`.
  - In `test/mcp.test.ts`: `declare_files posts to /internal/files and reports a hold`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): declared files and overlap holds between tickets`.

### Task 7: Draft PR

**Files:** Modify `src/team/ticket-router.ts`, `src/router.ts`, `src/http/server.ts`, `src/mcp/server.ts`, `src/claude/args.ts`. Tests `test/router.test.ts`, `test/http.test.ts`, `test/mcp.test.ts`, `test/claude.test.ts`.

**Interfaces:**
- Consumes `TicketGit.openDraftPr` (Task 2), `setPr` (Task 1), and the release in Task 6.
- Produces:
  - **`Router.openDraftPr(persona, channel, body: unknown)`.** It returns
    `Promise<{ ok: true; url: string } | { ok: false; status: 400 | 403 | 409; error: string }>`.
    - 403 unless the persona is the ticket's PM (`members[0]`) and the gate is approved.
    - 409 when the ticket has no `worktree`, or already has a `pr`.
    - 400 unless `body` is a string of 1 to 2000 characters.
    - Otherwise it calls `git.openDraftPr` with the title `<KEY> <title>` and the body
      `<body>\n\nSpec: <spec>`. The `Spec:` line is left out when `spec` is unset.
    - On success it calls `setPr`, posts the system status `Draft PR opened: <url>`, emits the ticket,
      and runs the release from Task 6.
    - A `GitError` gives `{ ok: false, status: 409, error }` plus the system line
      `Draft PR failed: <error>`, and records nothing.
  - **Internal endpoint.** `POST /internal/pr` `{ persona, channel, body }`.
  - **MCP tool `open_draft_pr`** `{ body: string }`. It returns `Draft PR opened: <url>`, or the error.
  - **`teamTools`** adds `mcp__team__open_draft_pr` for the PM role.
- [ ] **Step 1: Failing tests:**
  - `PM opens a draft PR after the gate`: the fake `openDraftPr` receives the title and the body with
    the `Spec:` line, `ticket.pr` is set, and the status line is posted.
  - `only the PM of an approved ticket may open the PR`.
  - `a second draft PR is a conflict`.
  - `failed draft PR records nothing`: the fake throws `GitError('uncommitted changes in /w; commit them first')`.
    The result is 409, `pr` is unset, and there is a `Draft PR failed:` line.
  - In `test/claude.test.ts`: `team tools by role`: the PM gets `open_draft_pr`, and a Developer gets
    `declare_files` (from Task 6). Tasks 8 and 9 each add their own assertion to this test:
    `request_approval` for everyone, and `note_direct_task` for every non-PM.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): PM opens the draft PR through the backend`.

### Task 8: Tool approvals (`request_approval`)

**Files:** Create `src/state/approvals.ts`. Modify `src/router.ts`, `src/claude/args.ts`, `src/http/server.ts`, `src/mcp/server.ts`, `src/state/paths.ts` (`approvalsFile: <base>/approvals.json`), `src/main.ts`. Tests `test/approvals.test.ts`, `test/router.test.ts`, `test/http.test.ts`, `test/mcp.test.ts`, `test/claude.test.ts`.

**Interfaces:**
- Produces:
  - **`class ApprovalStore(file)`** with:
    - `request(o: { persona; channel; tool; why }): Approval`;
    - `decide(id, status: 'approved' | 'denied'): Approval`, which throws `NotFound`, or
      `AlreadyDecided` (reused from `state/agreements.ts`) when the approval is not pending;
    - `pending(): Approval[]`;
    - `granted(persona, channel): string[]`, the tools of approved entries.
  - **Validation**, `const TOOL = /^[A-Z][A-Za-z]*(\([^\r\n()]{1,200}\))?$/`. An `mcp__` name never
    matches, and `why` uses the single-line field rule of 2a.
  - **`buildArgs` input `extraTools: string[]`.** The extra tools are added to `--allowedTools`, and
    their stripped names to `--tools`. `turn()` passes `approvals.granted(persona.id, channel)`.
  - **Internal endpoint `POST /internal/approvals`** `{ persona, channel, tool, why }`. The channel must
    be the persona's own `dm-` or a ticket it is a member of (403 otherwise). It stores the request,
    appends `{ kind: 'approval', author: persona, text: tool, why, approvalId }` to the channel, and
    emits the `message` and the `approval`.
  - **API.**
    - `GET /api/approvals?status=pending`.
    - `POST /api/approvals/:id` `{ decision: 'approved' | 'denied' }`. A bad id is 404; a second
      decision is 409.
    - Both decisions enqueue the persona in that channel: approved gives
      `[team note] The developer approved <tool> for this channel. Retry what needed it.`, and denied
      gives `[team note] The developer denied <tool>. Continue without it or ask why.` In a ticket
      channel the prefix is `[<KEY> · team note]`.
  - **MCP tool `request_approval`** `{ tool: string, why: string }`. It returns
    `Asked the developer for <tool>; wait for the answer.`
  - **`teamTools`** adds `mcp__team__request_approval` for everyone.
  - **Prompt.** The team protocol gains:
    `If a tool you need is not allowed, call request_approval with the exact tool pattern and why; never work around a denied tool.`
- [ ] **Step 1: Failing tests:**
  - `approval store round-trips; granted returns approved tools only`.
  - `request_approval rejects malformed tool strings`: `'Bash(x)\nRead'`, `'mcp__team__open_ticket'`,
    `'bash(x)'` and `''` each give 400, and nothing is stored.
  - `approved tools reach the next turn's args`: after the approval, the run's args contain
    `Bash(npm test:*)` after `--allowedTools`, and `--tools` contains `Bash`.
  - `deciding enqueues a note to the persona in that channel`.
  - In `test/http.test.ts`: `approvals API lists pending, decides once`.
  - In `test/mcp.test.ts`: `request_approval posts to /internal/approvals`.
  - In `test/prompt.test.ts`: `team protocol names request_approval`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): request_approval cards and per-channel tool grants`.

### Task 9: Direct-task note to the PM

**Files:** Modify `src/router.ts`, `src/http/server.ts`, `src/mcp/server.ts`, `src/claude/args.ts`. Tests `test/router.test.ts`, `test/mcp.test.ts`.

**Interfaces:**
- Produces:
  - **`Router.noteDirectTask(persona, summary: string)`.**
    - It is allowed only for a non-PM persona, and is otherwise `Forbidden`. `summary` uses the
      single-line field rule.
    - The PM is the first loaded persona with role `PM`; with none, the call is a no-op that returns
      `false`.
    - It posts the system status `<Name> took a direct task from you: <summary>` in `dm-<pm>`.
    - It adds the note `[team note] <Name> took a direct task from the developer: <summary>.` to the
      PM's direct-channel `NoteStore` key, so the PM's next turn there starts with it.
  - **Internal endpoint `POST /internal/direct-tasks`** `{ persona, channel, summary }`. The channel
    must be the persona's own `dm-`, else 403.
  - **MCP tool `note_direct_task`** `{ summary }`. It returns `Noted to the PM.`
  - **`teamTools`** adds `mcp__team__note_direct_task` for every non-PM role.
- [ ] **Step 1: Failing tests:**
  - `a direct task is noted to the PM`: the line is in `dm-piotr`, and Piotr's next direct turn input
    starts with the note.
  - `the PM cannot note a direct task to itself`.
  - In `test/mcp.test.ts`: `note_direct_task posts to /internal/direct-tasks`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): note direct tasks to the PM`.

### Task 10: Persona duties for the gate, assignment, QA and the draft PR

**Files:** Modify `personas/piotr.md`, `personas/bartek.md`, `personas/kasia.md`, `src/prompt.ts`. Tests `test/personas.test.ts`, `test/prompt.test.ts`.

**Interfaces:**
- Produces the persona duties. Each ends with its handoff contract, as in 2a.
- **Piotr** keeps his 2a duties, and adds the following.
  - After "Ready for the spec gate." he waits for the developer's approval.
  - On the approval note, he picks a Developer from the roster by traits and current load. He posts
    the pick as a `decision` with `why`, then a `handoff` to that Developer with `ref` set to the spec.
  - When QA hands back, he calls `open_draft_pr` with a body that summarises the change in two or
    three lines, and stops.
  - He never pushes or merges.
  - The `Ready for the spec gate.` sentence and his handoff contract stay unchanged.
- **Bartek** adds the following.
  - In a ticket, before changing code, he calls `declare_files` with the files his plan touches. When
    the ticket is held, he stops.
  - He commits on the ticket branch; the working directory is the ticket's worktree.
  - When the developer gives him a task in his direct channel, he calls `note_direct_task` first.
  - Handoff contract: to QA, the commits (`ref` = the branch or commit range) plus the tests run.
- **Kasia** adds the following.
  - On a Developer handoff, she checks the change against `testing-standards-check` and the critical
    paths. She sends a gap back to the Developer as a `question` naming the file and the case.
  - Handoff contract: to PM, what was checked and the verdict.
- **Ticket protocol** (`src/prompt.ts`) adds:
  `Your working directory is this ticket's own git worktree and branch; commit there, never push.`
  The line appears only when `ticket.worktree` is set.
- [ ] **Step 1: Failing tests:**
  - In `test/personas.test.ts`, extend `handoff contracts end the duties`:
    - Bartek ends with `Handoff contract: to QA, the commits (\`ref\` = the branch or commit range) plus the tests run.`
    - Kasia ends with `Handoff contract: to PM, what was checked and the verdict.`
    - Piotr's duties include `open_draft_pr`.
    - Bartek's include `declare_files` and `note_direct_task`.
  - In `test/prompt.test.ts`: `ticket protocol names the worktree only when there is one`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): duties for the gate, QA and the draft PR`.

### Task 11: UI

**Files:** Modify `ui/src/state.ts`, `ui/src/api.ts`, `ui/src/components/TeamMessage.tsx`, `ui/src/components/Chat.tsx`, `ui/src/components/Inbox.tsx`, `ui/src/components/TicketHeader.tsx`. Create `ui/src/components/ApprovalCard.tsx`. Test `test/ui-state.test.ts`.

**Interfaces:**
- Consumes the gate, overlap and approval APIs (Tasks 4, 6 and 8), and the `approval` event.
- Produces the following.
  - **`api`** gains:
    - `gate(id, 'approve')`;
    - `overlap(id, action)`;
    - `approvals()`;
    - `decideApproval(id, decision)`.
  - **`UiState.approvals: Record<string, Approval>`.** The `approval` event upserts an entry, and Needs
    you lists pending approvals next to pending agreements.
  - **`TeamMessage`** chooses buttons by `m.card`:
    - `cap`: continue / stop (2a);
    - `gate`: approve (primary, `check` icon) and reply;
    - `overlap`: parallel (primary) and hold;
    - otherwise: the options plus reply (2a).
  - **`ApprovalCard`** follows the shape of `AgreementCard`. It shows the tool in mono, the why, and
    approve (primary) / deny. It renders as decided when the approval is no longer pending.
  - **`TicketHeader`** shows these in mono when they are set:
    - `branch`;
    - `gate approved` or `gate waiting`;
    - `held by <KEY>`;
    - `pr`, as a link with `rel="noreferrer"`.
  - Every persona-written value renders as a text node, as in 2a. The PR link's `href` is used only
    when it starts with `https://`.
- [ ] **Step 1: Failing tests** (`test/ui-state.test.ts`):
  - `approval events upsert and count in Needs you`;
  - `a decided approval leaves Needs you`;
  - `gate and overlap cards count as waiting until answered`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`, `npm run typecheck` and `npm run ui:build`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): gate, overlap and approval cards in the UI`.

### Task 12: README and live smoke

**Files:** Modify `README.md`.

- [ ] **Step 1: README.** Add:
  - **Worktrees** live in `<state>/worktrees/<ticket>`, on branch `team/<ticket>`, cut from
    `origin/<base>`. The backend does not fetch; run `git fetch` yourself.
  - **Flags.** `--base`, `--push-remote` and `--pr-repo`, plus the `GH_BIN` env.
  - **Account setup** when `gh` or git default to another account. Start the backend with `GH_TOKEN`
    set for the right account, and pass `--push-remote https://<user>@github.com/<owner>/<repo>.git`
    and `--pr-repo <owner>/<repo>`.
  - **Removing a finished ticket's worktree:** `git worktree remove <path>` and
    `git branch -D team/<ticket>`.
  - **The gate.** It is the only approval the developer gives before the draft PR.
- [ ] **Step 2: Smoke** through the HTTP API, as in slice 2a. Use `--ticket-turn-cap 60` and a state
  dir in the scratchpad. In `dm-piotr`, send:
  `We want a "gift message" text field at checkout. Get it specified, refined and implemented.`
  Expected:
  - Piotr opens a ticket, and the worktree and `team/<ticket>` branch exist;
  - Ola's spec is in the worktree, not the main checkout;
  - a gate card appears; approve it through `/api/tickets/:id/gate`;
  - Piotr posts a `decision` naming Bartek, and a handoff;
  - Bartek calls `declare_files`, commits, and hands off to Kasia;
  - Kasia hands back to Piotr.

  **Do not let the smoke push**: start the backend with `--push-remote` pointing at a local bare repo
  and `GH_BIN` pointing at a stub script that prints `https://example.invalid/pr/1`. Expected: `Draft
  PR opened: https://example.invalid/pr/1`.

  Record the result, including anything that needed a nudge, in the commit message.
- [ ] **Step 3:** Commit: `docs(claude-team): worktrees, gate and draft PR setup`.

---

## Calls made in this plan (developer to check)

1. **The worktree is created when the ticket opens, not at the gate.** The PO's spec then lands on the
   ticket branch next to the code, and the draft PR carries both. The alternative of moving an
   uncommitted spec from the main checkout into a worktree at the gate was rejected as fragile.
2. **The base is `origin/<default branch>`** (`develop` here), and the backend never fetches. Starting
   from `origin/` avoids carrying unpushed local commits into a PR. Fetching over SSH fails in these
   sessions.
3. **The backend pushes and opens the PR; personas never get `git push` or `gh`.** The PM triggers it
   through `open_draft_pr`.
4. **The gate blocks only the Developer and QA roles.** The Architect stays reachable during refinement,
   as in 2a.
5. **The PM is exempt from the load limit**, and a developer `@mention` overrides both the limit and the
   gate.
6. **The backend runs the overlap check when the Developer declares files, not the PM.** A held ticket
   is released automatically when its blocker gets a PR or is stopped.
7. **A tool grant applies to one persona in one channel**, for as long as that channel exists.
8. **Tickets opened before 2b** keep running in the repo root; no worktree is created for them.
