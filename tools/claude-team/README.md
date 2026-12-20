# claude-team

A local web messenger for chatting with Claude personas: PM Piotr, PO Ola, TechLead Tomek, Architect Ada, Bartek
(developer), Kasia (QA), Hania (HR, who hires new personas), Rafał (R&D) and Marta (AI Engineer), who scout skills
with Hania. Each persona is a headless `claude -p` run with its
own system prompt, tools and memory. You chat 1:1 in direct channels, and the personas work together in ticket channels. Design:
[`Docs/superpowers/specs/2026-12-16-claude-team-messenger-design.md`](../../Docs/superpowers/specs/2026-12-16-claude-team-messenger-design.md).

## Prerequisites

- Node >= 24 (the server runs TypeScript directly).
- A logged-in `claude` CLI on `PATH` (run `claude` once and sign in). No API key and no Anthropic SDK are used.

## Run

```
cd tools/claude-team
npm install
npm run ui:build
npm start -- --repo ../..
```

The server prints `claude-team: http://127.0.0.1:4870` and binds to `127.0.0.1` only. Open that URL in a browser.
Every `/api` call and the WebSocket need a per-start token (embedded in the served page) and a same-origin `Origin`.

Options: `--repo <path>` (default: the enclosing git repo), `--port` (default 4870), `--state <dir>`,
`--ticket-prefix` (default: inferred from `Docs/Specs/<PREFIX>-<NNN>-*` folder names; overrides the inferred
prefix), `--ticket-turn-cap` (default 60; persona turns per ticket before the team stops and asks you),
`--context-window` (default 200000), `--compact-at` (default 0.7; backend-triggered `/compact` at that fraction of the
window, logged in the channel as a status message), `--turn-timeout-min` (default 20; a turn running longer is
killed, with its whole process tree, and reported in the channel), `--base` (default: the branch `origin/HEAD`
points at, else `main`; ticket worktrees are cut from `origin/<base>` and draft PRs target `<base>`),
`--push-remote` (default `origin`; a remote name or URL the backend pushes ticket branches to), `--pr-repo
<owner>/<repo>` (passed to `gh pr create --repo`; default: whatever `gh` infers from the worktree),
`--runs-dir` (default `~/.northmill-harness/runs`; where run details are read from, not where they are written: see [Run details](#board-run-details-and-profile-editing-slice-3)) and `--personas-dir` (default:
the repo's `personas/`; point it at a copy to try profile edits without touching the real files).
`--gap-turns-per-day` (default 3, an integer 0-20; Hania's gap-review turns per local day, 0 = rules only: see
[Org chart and gap review](#org-chart-and-gap-review)). `--plugins-dir`,
`--scout-cache`, `--scout-max-kb`, `--sweep-hours` and `--scout-topics`: see [Hiring](#hiring-through-hr-slice-4a) and
[Skill scouting](#skill-scouting-slice-4c). `--compact-at`, `--ticket-turn-cap` and `--sweep-hours` are defaults the AI Engineer can
tune; see [AI Engineer](#ai-engineer-memory-and-tuning-slice-5).

Environment: `CLAUDE_BIN` overrides the `claude` executable; `GH_BIN` overrides the `gh` executable.

> Windows: `CLAUDE_BIN` and `GH_BIN` must point at real executables (e.g. `claude.exe`, `gh.exe`). Spawning uses
> `shell: false`, so `.cmd` shims and scripts do not work.

## Where state lives

Outside the repo, in `~/.claude-team/<repo-id>/`: `channels/` (message logs), `sessions.json` (persona session ids),
`memory/` (agreements and change logs), `notes.json` (queued one-line notes about decided agreements, delivered with the persona's next
turn), `feedback.json` (feedback sessions and their change cards), `scouting/` (`sessions.json`, `cards.json`, `skips.json`,
`fetches.json`, `reviews.json` and the star snapshots `snapshots.json`), `training/` (`sessions.json` and `cards.json`), `brainstorm/` (`sessions.json` and `cards.json`), `settings.json` (tuned team values), `preferences.json` (your language),
`stats.json` (persona stats), `aie-cards.json` (AI Engineer cards), `gaps.json` and `gap-cards.json` (gap review), `scout-cache/` (fetched third-party clones;
it stays at this path when `--state` moves the rest; `--scout-cache` moves it) and `run/` (generated MCP configs and prompt
files). Persona definitions live in the repo under `personas/`.

## Subscription limits

Personas run your own `claude` CLI, so every turn counts against your Claude subscription limits, the same as if you
typed it yourself. Opus personas with high effort use them quickly.

## Ticket channels (slice 2a)

Say what you want in `dm-piotr`. Piotr (PM) opens a ticket, which gets its own channel `<key lower-cased>` (for example
`gil-006`), and hands it to Ola (PO). Personas join the ticket as they are addressed (Tomek, TechLead, and Ada, Architect, among them); the ticket
key is `<PREFIX>-<NNN>`, one more than the highest number among `Docs/Specs` folders and existing tickets.

- **Messages are typed.** Personas talk only through `post_message`, with one of `question`, `answer`, `handoff`,
  `proposal`, `decision`, `status`. There is no acknowledgement type, and a handoff points at an artefact (`ref`)
  rather than summarising it. A question, handoff, or a proposal or decision with `to`, runs the addressed persona's
  turn; every message carries an id that replies (`replyTo`) point at. Every message is stored and visible in the
  channel; a persona's final reply text is transcript only and reaches nobody.
- **Limits.** A message over 150 words (all free-text fields together) is rejected. A question still unresolved
  after two rounds between personas escalates to you.
- **Your messages** in a ticket channel go to the PM unless they start with `@<persona-id>` (any case; a trailing `,`
  or `:` is fine, as in `@Ola, ...`).
- **Questions to you** show in the ticket channel and in the Needs you list (`GET /api/questions?status=open`). A mirror
  line, tagged with the asking persona and the ticket, also appears in `dm-piotr`. Answer with a reply to the
  question (`replyTo`); the asking persona runs next.
- **Cap card.** At `--ticket-turn-cap` persona turns the ticket stops and the channel gets a cap question from
  `system`. Answer it with `continue` (adds 30 turns and gives the PM a turn to hand the work on) or `stop`, via the card in the UI or
  `POST /api/tickets/<id>/cap {"action":"continue"|"stop"}`. A normal reply to it is refused. Like other questions to
  you, it is mirrored into `dm-piotr`.
- **Stop and continue.** The ticket header has a `stop` button (click it again, as `stop ticket`, to confirm); a
  stopped ticket's queued turns are dropped, as at the cap. A stopped ticket shows `continue` in its header, which
  calls the same cap API. A ticket's waiting dot shows only while a cap card or a question to you is open.
- **Per-turn limit.** A persona turn also stops at its `turnsPerTask` (CLI max turns). The channel then gets a `system`
  line ("could not finish") and, in a ticket, the persona gets one automatic continuation turn (counted against the
  ticket cap). If that continuation hits the limit too, nothing else happens until you message the persona, for
  example `@ola continue`.
- **Idle ticket.** When a ticket turn ends without the persona posting any typed message and no other turn of the
  ticket is queued or running, the channel gets a `system` line saying the ticket is idle; `@mention` a persona to
  resume.
- **Renaming.** When you change a ticket's scope, the PM renames it with `retitle_ticket` (PM only, from the ticket
  channel), so the board and the header show the new goal; the channel gets a `system` line with the old title.
- **Refinement ends at the gate.** Once Tomek hands back a refined ticket, Piotr posts `Ready for the spec gate.` and
  the ticket becomes `ready-for-gate` (see below).

## Gate, worktree and draft PR (slice 2b)

- **Worktrees.** A ticket gets its own worktree when it opens: `<state>/worktrees/<ticket>`, on branch
  `team/<ticket>`, cut from `origin/<base>`. Ola's spec, Bartek's code and their commits all land there, never in
  your working tree. The backend does not fetch, so run `git fetch` yourself to start tickets from a current base.
  Tickets opened before 2b keep running in the repo root.
  A direct channel runs in the main checkout, so a persona's DM turn also gets read access (`--add-dir`) to the
  worktrees of its own tickets, and "My other work" in its prompt names each one, so it can open a spec or diff there.
- **The gate.** At `ready-for-gate` a gate card appears. Approving it (the card, or
  `POST /api/tickets/<id>/gate {"action":"approve"}`) is the **only approval you give before the draft PR**; a reply
  to the card asks for changes and goes back to Piotr. Until then nothing reaches the Developer or QA (an `@mention`
  from you overrides this). After it, Piotr assigns a Developer with a `decision`, Bartek implements and commits, Kasia
  checks, and Piotr calls `open_draft_pr`: the backend pushes `team/<ticket>` to `--push-remote` and runs
  `gh pr create --draft`. Marking the PR ready is yours. A failure shows as `Draft PR failed: ...` in the channel.
- **Load and overlap.** A persona holds at most `traits.maxActiveTickets` active tickets (the PM is exempt). When
  Bartek calls `declare_files` and the files overlap a running ticket, the ticket is held and an overlap card asks
  `parallel` or `hold`; answer it only through the card or `POST /api/tickets/<id>/overlap`. A held ticket is released
  when its blocker gets a PR or is stopped.
- **Tool approvals.** A persona that needs a tool it lacks calls `request_approval`; you approve or deny the card
  (`POST /api/approvals/<id> {"decision":"approved"|"denied"}`). A grant applies to that persona in that channel only;
  in a direct channel it runs in the main checkout. The request is refused outright for anything other than `Read`,
  `Grep`, `Glob`, `Edit`, `Write`, `NotebookEdit` or `Bash(<pattern>)`; for network tools; for bare `Bash`, wildcards
  other than a trailing `:*`, quotes, shell operators and `NAME=value` tokens; for `gh`, `curl`, `wget`, shells,
  wrappers (`env`, `xargs`, `timeout`, ...), `find`, `awk` and `git-*` helpers anywhere in the command; and for any
  `git` subcommand outside a local allowlist (`status diff log show add commit restore switch branch stash rev-parse
  ls-files blame mv rm`). A persona that holds `WebSearch` or `WebFetch` is granted nothing at all
  (`<name> reads the web and gets no other tools`). Widen anything else by editing the persona file.
- **The validator is not a sandbox.** It limits what you can be asked to approve. A granted command that runs repo
  code (an `npm test` script, a git hook) can still do anything that code does, network included, and the validator
  cannot see the global git aliases or config already on your machine.
- **Account setup.** If `gh` or git default to another account, start the backend with `GH_TOKEN` set for the right
  account and pass `--push-remote https://<user>@github.com/<owner>/<repo>.git --pr-repo <owner>/<repo>`.
- **Removing a finished ticket's worktree:** `git worktree remove <path>` and `git branch -D team/<ticket>`.

## Board, run details and profile editing (slice 3)

Switch views with `g b` (board), `g h` (team health) and `g i` (inbox): press `g`, then the letter within a second, while not typing in a field.

- **Board.** One column per stage: `spec`, `refine`, `plan`, `build`, `review`, `draft pr`. The stage is **derived**, not
  stored, from the first matching rule: the ticket has a PR -> `draft pr`; else, if the gate is approved: the newest
  handoff goes to QA -> `review`, the Developer has declared files -> `build`, otherwise `plan`; else, if the ticket is
  `ready-for-gate` or the newest handoff goes to the TechLead or Architect -> `refine`; else `spec`. When a persona hands
  work back in an unusual order, the card moves backwards. Card progress is the stage position out of 6, not turns used.
  The person chips list only personas who are members of some ticket (any status), so HR and AI personas, who never
  work tickets, get no always-empty chip; their work is in the health view.
  The `waits on me` filter shows only tickets that wait on you (an open question, gate, cap or overlap card, or a pending tool approval); stopped and held tickets are
  flagged on the card whether or not they wait.
- **Run details.** For a ticket key, the UI lists the harness runs recorded for it: a units table and an agents table (`in` is input
  plus cache reads plus cache writes tokens, `out` is output tokens). Run files are read fresh on every
  request from `<runs-dir>/**/<KEY>.runs/*.json`; the default `<runs-dir>` is `~/.northmill-harness/runs`. Only runs that
  used the observer's markers and hooks show up, and malformed files are skipped. Symlinks are not followed.
  The observer plugin writes every persona turn's run to `~/.northmill-harness/runs` whatever `--runs-dir` says: it
  takes the folder from the home directory, and claude-team does not change the observer. A scratch server that must
  leave the real runs folder alone has to move the files it produced afterwards.
  A `running` file is shown the way the observer's page shows it: the last session's presence file
  (`<runs-dir>/../sessions/<id>.json`) says `ended without closing` once that session ended or went silent for 90
  seconds; without one, a file not written for 3 minutes is `waiting at gate` and one older than its `staleAfterMs`
  (12 hours by default) is `abandoned`. A stopped turn never closes its run, so the written status alone would stay
  `running`.
  The observer keeps one open run per working directory and ticket, and a persona's `run start` joins that open run
  instead of starting its own. Persona turns in a ticket share its worktree, so the ticket protocol tells each persona
  to close its run with `mark` `run` `end` before it hands off or asks for its gate.
- **Profile editing.** In a persona's profile you can change `model` (`haiku`, `sonnet`, `opus`, or its current value),
  `effort` (`low`, `medium`, `high`, `xhigh`, `max`) and the traits `plan` (`none | per-unit`), `selfReview`
  (`none | checklist | full-reviewer`), `tests` (`gates | edge-cases`), `asksWhen` (`blocked | any-ambiguity`),
  `turnsPerTask` (integer 1-500) and `maxActiveTickets` (integer 1-20). Each change is saved immediately, one field at a time,
  with no save button, and applies from the persona's next turn. It rewrites only that line of the frontmatter in
  `personas/<id>.md` (flow-style `traits: {...}` is not supported and the edit fails), so **commit the changed file**;
  the backend never commits it. Every edit is also logged to `<state>/memory/<persona>/changes.json`, shown as the
  profile's change log.

## Hiring through HR (slice 4a)

- **Ask Hania.** In `dm-hania`, describe the role you need in a line (for example `We need an AI Engineer: tunes the
  team's prompts, turn caps and compaction.`). Hania (HR, sonnet, read-only plus `Skill`) asks only what she cannot
  infer, researches with `list_skills`, and posts **one card of 2-3 candidates** for that role with `make_candidates`.
  The candidates share the role and differ in their skill set (no two may have the same `uses`) and in their traits.
  With the card she writes a **brief** (required, at most 2000 characters): why the team hires the role, the problem
  it solves and what success looks like, from the whole conversation. It shows on the card above the candidates.
- **What a candidate shows.** Name, role, a one-line pitch (what sets it apart), character, duties, model and effort,
  traits, tools, and every `uses` entry with its reason and where it resolves (`repo`, `plugin:<key>`, or
  `not installed`), plus any warnings.
- **Interview, edit, discard.** The card has no hire button. `interview` opens a recruitment channel `iv-<NNN>`
  (listed under "recruitment"; a second click opens the same one), `edit` means replying to Hania in `dm-hania`, and
  `discard` closes the card (and its recruitment). API: `GET /api/offers?status=pending`,
  `POST /api/offers/<id> {"action":"interview"}` or `{"action":"discard"}`; `"hire"` there is refused with
  `hire from the interview`.
- **The interview.** The recruitment channel has one tab per candidate. What you write in a tab goes to that candidate
  only, and it answers there; a candidate runs nothing until its tab gets a message. A candidate is not a persona yet:
  its turn runs on the draft's model, effort, character, duties, `uses` and traits, with **read-only tools** (only
  `Read`, `Grep`, `Glob`, `Skill`, `WebSearch`, `WebFetch` of its draft, plus `TodoWrite`), no team tools,
  no approvals and no stats, in the main checkout. Its prompt carries Hania's brief, its own pitch and specialty, the
  other candidates' names and pitches, and what the interview is for: whether it understands the goal and how it would
  approach it within its scope, answered at the depth you ask, with no file lists or full plans unless asked. It
  proposes code changes as diffs in its reply when asked. Each candidate has 12 turns. Each tab has `hire` and
  `reject` (with an optional one-line reason); `reject` moves to the next open tab, and Hania gets the verdict (name,
  id and reason) with her next turn. API: `GET /api/interviews`,
  `POST /api/channels/iv-<NNN>/messages {"text":"...","candidate":"<draft id>"}`,
  `POST /api/interviews/iv-<NNN> {"action":"hire"|"reject","candidate":"<draft id>","reason":"..."}`.
- **Revisions.** When Hania posts a revised card for the same role, it joins the open recruitment: new candidates
  get new tabs, a candidate she re-offers under the same id keeps its tab and session (reopened, turns reset), and
  open candidates she left out are withdrawn. A card for another role closes the recruitment.
- **Skill catalog.** `uses` may name this repo's skills and agents (`.claude/skills/*/SKILL.md`, `.claude/agents/*.md`),
  any repo path, and the skills and agents of every plugin installed in `--plugins-dir` (default `~/.claude/plugins`;
  read-only, newest install per plugin in `installed_plugins.json`), named `<plugin>:<skill>` as Claude Code invokes
  them. The catalog is reread on every call, so a plugin you install shows up without a restart. Installing plugins is
  yours; the team never installs.
- **Errors vs. warnings.** A group that breaks a rule (field limits, trait values outside the knobs listed under
  [Profile editing](#board-run-details-and-profile-editing-slice-3), a `uses` entry with no reason, duplicate ids, names
  or skill sets, mixed roles, an id already taken, a forbidden tool) is refused and Hania has to fix it. Warnings do
  not block a hire: a `uses` entry that is not installed, duties over 800 characters, duties without a
  `Handoff contract:` line, a bare `Edit`, `Write` or `NotebookEdit` on a role other than `Developer`.
  **Hiring tool allowlist:** the [tool approval](#gate-worktree-and-draft-pr-slice-2b) rules plus `Skill`, `Agent` and
  `TodoWrite`; never `git push`, `gh` or network tools, except bare `WebSearch` and `WebFetch` for an R&D hire, who
  then holds no other tool (see [Skill scouting](#skill-scouting-slice-4c)). File-tool patterns must be repo-relative (no leading `/`, `~`,
  `\` or drive letter, no `..` segment), for hires and approvals alike.
- **The file.** A hire (from the interview) writes `<personas-dir>/<id>.md` (never overwriting an existing file), adds the persona live
  with its `dm-<id>` channel, and posts which candidates were not hired. Nothing is written for the others. The hired
  persona's first direct turn resumes its interview session, so it remembers the interview. The backend does not
  commit: **commit the new persona file** to keep it.
- **Clone.** The `clone` button on a persona's profile sends Hania a clone request and opens her channel; the
  candidates keep the persona's role and duties and get a different name and different traits. The button shows only
  when an HR persona exists and the profile is not HR itself.

## Feedback sessions (slice 4b)

- **Start one.** In a persona's profile, write what should change in the `feedback` field and press `start feedback
  session` (or `POST /api/feedback {"persona":"<id>","text":"..."}`, 1-1000 characters). This opens a channel `fb-<NNN>`
  (key `FB-<NNN>`) with Hania (HR), the persona and you, and wakes Hania with your text. A persona has at most one
  open session, HR cannot be the subject, and the field needs an HR persona. A feedback session cannot start while the
  persona has a live training session (`<name> has training session TR-<NNN> live`): its card replaces Duties text and
  could erase what training adds. While the session is open, the field
  links to it, and Hania may read the persona's direct and ticket channels to find a situation.
- **SBI, two rounds.** Hania works in situation, behaviour, impact, not praise-criticism-praise: she asks you for one
  concrete situation, or offers one from the channel history, then asks the persona, who may push back in character.
  She can address the persona at most twice; after that she has to propose or close. Your own `@<persona-id>` message
  is not counted. Your messages go to Hania unless they answer an open question (to its asker) or start with
  `@<persona-id>`. A session stops at 16 persona turns.
- **The change card.** Hania ends with one card: the situation, behaviour and impact, plus at least one of: knob
  changes (`model`, `effort` and the traits listed under
  [Profile editing](#board-run-details-and-profile-editing-slice-3)), replacement `Character` (up to 600 characters)
  or `Duties` (up to 1500) text, and at most one agreement (rule and why). Every change must land on a knob, the text
  or an agreement; feedback that maps to nothing ends without a card.
- **Apply, edit, drop.** `apply` writes the knobs, then the Character/Duties text, then accepts the agreement. It
  compares against the persona's current values, so a knob that already matches is skipped. If a step fails, the
  earlier steps stay written and logged, the card stays pending and the error names the failed step; apply again
  after fixing it. `edit` means replying to Hania in the session; her revised card supersedes the old one. `drop`
  closes the session and touches nothing. API: `GET /api/feedback/proposals?status=pending`,
  `POST /api/feedback/proposals/<id> {"action":"apply"|"drop"}`.
- **No change.** When the feedback maps to nothing, Hania closes the session with a reason, posted as `No change: ...`.
  She can only do this before she posts a card; a posted card is yours to apply or drop.
- **Change log.** Knob and text changes appear in the profile's change log credited to `feedback FB-<NNN>`; the
  agreement appears with the persona's agreements, already accepted.
- **The file.** Knob and text changes rewrite `<personas-dir>/<id>.md`, and the channel says `<file> changed; commit
  it.` The backend does not commit: **commit the changed persona file**. An agreement-only card changes no file.

## Skill scouting (slice 4c)

- **Start one.** In a persona's profile, write the gap in `scout skills` and press `start scouting` (tick
  `include skipped` to allow earlier skips again), or `POST /api/scouting {"personas":["<id>",...],"request":"..."}`
  (1-6 personas, 1-1000 characters, optional `"includeSkipped":true`). Hania can also start one herself
  (`start_scouting`) from `dm-hania`, or from a feedback session when the gap is that the persona does not know how to
  do something. This opens `sc-<NNN>` (key `SC-<NNN>`) with Hania (HR), Rafał (R&D) and Marta (AI Engineer); it needs
  one persona of each role. The personas being scouted for are not members. A persona can be in one live (`open` or
  `proposed`) session at a time; a second start for it is refused with `<name> already has scouting session SC-<NNN>`.
- **Routing.** HR runs the session: she asks R&D for candidates, asks the AI Engineer to check them, and posts the
  card. Messages are typed as in ticket channels. Your messages go to Hania unless they answer an open question (to its
  asker) or start with `@<member-id>`. Only HR addresses you; a message from R&D or the AI Engineer to you is refused
  (an unresolved question still escalates to you after two rounds). Questions to you are in Needs you and mirrored
  into `dm-hania`. A session stops at 30 persona turns; pending cards stay yours to decide. Once every persona in the
  session has a card and you have decided every item on them, the session closes itself with `Scouting done.`
- **Tools.** Every call to GitHub is made by the backend, never by a persona, and each tool checks the caller's role
  and session again.
  - R&D: `search_marketplaces` (the plugins of every marketplace in `<plugins-dir>/known_marketplaces.json`; local,
    no network), `search_github` (`gh search repos` by one topic or query, sorted by stars, with star growth),
    `search_marketplace_repos` (`gh search code` for repositories carrying `.claude-plugin/marketplace.json`), and the
    built-in `WebSearch` and `WebFetch`.
  - AI Engineer: `list_skills` for the overlap check, `fetch_source` and `record_review`. `fetch_source` makes a
    shallow clone into the scout cache: at most `--scout-max-kb` (a positive integer, default 20000) KB by GitHub's
    size, hooks off, symlinks checked out as plain files, the `ext` transport and LFS off, and nothing from it is
    run. It returns the clone's path and sha, the marketplace it carries, its external plugins and links, and the
    files a reviewer must read (hooks, `.mcp.json`, `.claude-plugin/plugin.json` and `marketplace.json`,
    `package.json` with scripts, scripts, markdown with a `` !` `` shell command, links, `.gitmodules`).
    `record_review` stores `ok` or `reject` with notes for exactly the latest fetched sha.
  - HR: `propose_skills` (one card per persona; a new card supersedes the previous one) and `close_scouting`
    (`No suggestions: <reason>`).
- **The card.** Each item shows the `uses` entry, what it adds, why the role needs it, the overlap result, a trust
  badge, its source and the install command. The backend sets the trust; anything else is refused, so an unreviewed
  source never reaches the card.
  - `installed`: already in the skill catalog (this repo or an installed plugin). No install command.
  - `known marketplace`: `<plugin>@<marketplace>` from a known marketplace. Command
    `claude plugin install <plugin>@<marketplace>`, or none when it is already installed.
  - `reviewed third party`: a plugin from a GitHub repository's marketplace that this session's AI Engineer fetched and
    reviewed `ok` at its latest fetched sha. Command: `claude plugin marketplace add <owner>/<repo>`, then
    `claude plugin install <plugin>@<marketplace>`. The card says `reviewed at <sha7>` and warns that the install
    takes the repository's current default branch: `marketplace add` cannot pin a commit, so check it still matches.
    A review vouches only for plugins whose `source` is a `./` directory inside the clone. A plugin sourced anywhere
    else (another repository or URL, a path through or containing a symlink or gitlink, the root `./` of a clone
    with any link, or any clone with `.gitmodules`) is external and refused.
- **Install commands** are built by the backend from names matching `[A-Za-z0-9][A-Za-z0-9._-]{0,99}` (and
  `owner/name` of two such names); anything else is refused, never escaped. The team never installs: you run the
  command.
- **Add, skip.** Decide each item on the card, or `POST /api/scouting/cards/<card>/items/<item>
  {"action":"add"|"skip"}` (`GET /api/scouting/cards` for every card, decided and superseded ones included, or
  `?status=pending`; `GET /api/scouting`). `add` appends the entry to
  `uses` in `<personas-dir>/<id>.md` (once), logs it in the profile's change log credited to `scouting SC-<NNN>`, and
  posts `<file> changed; commit it.`; **commit the changed persona file**. `skip` is remembered per persona: later cards
  for that persona cannot suggest it unless the session was started with `include skipped`.
- **Star growth.** Trending means star growth, not star count: growth is the change between the newest snapshot and
  one at least a day older. Every `search_github` call records snapshots. `--sweep-hours <n>` (default 0, off) also
  scouts each of `--scout-topics` (comma-separated GitHub topics, default
  `claude-code-plugin,claude-code-skills,claude-skills`) at start and every `n` hours.
- **Scout cache.** `--scout-cache <dir>` (default `~/.claude-team/<repo-id>/scout-cache`) must be outside the repo, or
  the server refuses to start. Clones land in `repos/<owner>/<name>@<sha>` (the full 40-character sha) and are not
  cleaned up. A cached folder is reused only when `git rev-parse HEAD` there is that sha; otherwise a fresh clone
  replaces it.
- **The network rule.** Personas never run `gh` or `git` against remotes; the backend does, from fixed argument
  lists with no shell and no prompts. The one exception: the R&D role, and only it, may hold `WebSearch` and
  `WebFetch`, because the subscription has no other web search. A persona file giving them to another role fails to
  load, and Hania may give them, bare, only to an R&D hire. A persona holding either holds no other tool (its file
  fails to load otherwise, a hire is refused, and no approval is granted to it), so R&D (`tools: [WebSearch,
  WebFetch]`) can neither write, run a shell, nor read local files to send out through a URL. What it reads is
  untrusted and can only name candidates, which still go through the AI Engineer's review and your card.

## Persona training

Training grows an existing persona: a new function (something it now does, and when), with the skills and tools that
function needs, under hard limits. Past the limits, or outside the persona's specialty, the answer is recruitment.

- **Start one.** In a persona's profile, write what it should learn in `train` and press `start training`, or
  `POST /api/training {"persona":"<id>","request":"..."}` (1-1000 characters). Hania can start one herself with
  `start_training` from `dm-hania`. This opens `tr-<NNN>` (key `TR-<NNN>`). HR cannot be trained. A persona has at
  most one live (`open` or `proposed`) training session, and none while it has an open feedback session (`<name> has
  feedback session FB-<NNN> open`). Scouting can run alongside. While a session is live, the field links to it.
- **Members.** Hania (HR) runs it and posts the card; Rafał (R&D) searches for skills when the function needs any;
  Marta (AI Engineer) checks every skill (overlap and source review, as in scouting) and every new tool; the persona's
  team lead (the `lead` of its team in `teams.yml`) judges fit. When the lead is already a member (Marta for Rafał),
  she plays both parts. When the persona has no team, its team has no lead, or it leads its own team, there is no
  separate lead and you judge fit by applying. The trained persona is not a member. Routing is as in scouting: your
  messages go to Hania unless they answer an open question or start with `@<member-id>`; only HR addresses you. A
  session stops at 30 persona turns.
- **Fit.** The lead calls `record_fit` against the persona's `specialty`: `fits`, `sharpen` with a restated specialty
  (it goes on the card), or `outside` (training cannot continue; Hania recommends recruitment). A later verdict
  replaces the earlier one. Every persona has the tool; the backend accepts it only from the session's lead.
- **Tools on the card.** Marta reviews each tool by its exact string with `review_tool` (`ok` or `reject`); a changed
  pattern needs a new review. Every tool also passes the hiring check: no network tools, Bash only with a command
  pattern, file tools only with repo-relative patterns, no refused git commands. `WebSearch` and `WebFetch` are never
  granted, and a persona that reads the web (R&D) gets no tool at all (`<name> reads the web and gets no other tools`).
- **Hard limits.** After the change: `Duties` at most 1500 characters, at most 10 `uses` entries, at most 3 tools
  added by one training, at most 16 tools in total. Entries and tools already held do not count. A card past a limit is
  refused with the limit and `recruit instead`, e.g. `uses would be 11 of 10; recruit instead`. Limits are checked
  when Hania posts the card and again on apply, against the persona file as it is then.
- **The card.** One card, decided as a whole: the function (up to 400 characters, added to `Duties` as its own
  paragraph before the `Handoff contract:` paragraph, else at the end; existing text is never rewritten), the skills
  (as on a scouting card), the new tools in a highlighted block with why and Marta's notes, the specialty (only after
  `sharpen`), the fit line (`Fit: no separate team lead; applying confirms the function fits` without a lead), Hania's
  extension-not-new-role line, and the usage after the change (`uses 7/10 · tools 9/16 (+2) · duties 1210/1500`). A
  new card supersedes the pending one.
- **Apply, drop.** `apply` writes the specialty, the `Duties` addition, the `uses` entries and the tools, in that
  order, logs each in the profile's change log credited to `training TR-<NNN>`, and posts `<file> changed; commit
  it.`; **commit the changed persona file**. If a step fails, earlier steps stay written and the card stays pending with
  the failed step named. `drop` closes the session and touches nothing. To change a card, reply to Hania; her revised
  card supersedes it. Install commands for skills are built as in scouting; the team never installs.
- **Recruit instead.** Hania posts a recruit card (`recommend_recruit`: why, role, team, specialty) when the lead
  judged the function outside the specialty or a limit said recruit instead. `recruit` asks Hania for candidates in
  `dm-hania` (`make_candidates`); the offer is not linked to the training card. Interview them as usual. `dismiss`
  closes it. With nothing to change, Hania closes the session (`No change: <reason>`) before posting a card.
- **API.** `GET /api/training`, `GET /api/training/cards` (every card) or `?status=pending`,
  `POST /api/training/cards/<id> {"action":"apply"|"drop"|"recruit"|"dismiss"}`. Pending cards show in Needs you and
  in Team Health, and put the waiting dot on Hania's row.

## Team brainstorm

A brainstorm is for a topic with no obvious answer: the team thinks it through together and you decide the outcome.

- **Who takes part.** Ola (the PO) leads: she proposes the line-up, leads the discussion and writes the outcome. Tomek
  (the TechLead) is always a member. Up to 4 more personas join, proposed by Ola and confirmed by you. Only Ola talks
  to you; your messages in the session go to her. A session needs a PO and a TechLead persona.
- **Start one.** Three ways, each needing your yes:
  - the `new` button in the channel list's brainstorms group (a topic up to 300 characters, optional context up to
    2000), or `POST /api/brainstorms {"topic","context?"}`: the outcome becomes a new ticket, so a PM persona is needed;
  - the `brainstorm` button on an open persona question to you in a ticket (`question: {"ticket","message"}` in the
    API): the outcome answers that question. While the session is live the question shows `in BS-<NNN>` instead;
  - a persona's `propose_brainstorm`: a proposal card in the ticket or direct channel it came from, with the topic, why
    and suggested members; `start` or `decline`. From a ticket the persona must first ask you the question and
    propose with its id, so the result comes back there; from its own channel the outcome is a new ticket.
  It opens `bs-<NNN>` (key `BS-<NNN>`). One live session per question.
- **Phases.** `lineup` (Ola calls `set_lineup`; you confirm the line-up card, or tick other members in it),
  `ideas`, `discussion`, `proposed` (an outcome card waits on you), `closed`.
- **The ideas round is hidden.** Every member, Ola included, submits 0 to 5 ideas with `submit_ideas` before seeing
  anyone else's: they go to the store, not the channel, and posting in the session is refused until the round ends.
  A member whose ideas turn ends without ideas has passed. When everyone is in, all ideas are posted at once and Ola
  starts the discussion.
- **Turns.** One shared pool: 6 while the line-up is open, then 6 per member. The last turn is Ola's, so she can
  always post a card. At the cap with no card waiting, the session closes (`No outcome: turn cap reached`).
- **The outcome card.** A summary, 2 to 4 options with pros, cons and the members who support each, Ola's
  recommendation and why, and consensus, or no consensus with the dissent. Pick an option (the recommendation is
  preselected):
  - `accept` writes the note and then, for a ticket outcome, asks Piotr (the PM) in `dm-piotr` to open a ticket for
    the chosen option, or, for a question, answers it in its ticket as your reply (`Answer from BS-<NNN> (...)`),
    which wakes the persona that asked;
  - `drop` writes the note with the decision dropped and closes the session;
  - to change the card, reply to Ola; her revised card supersedes it.
- **The note.** `Docs/Brainstorms/BS-<NNN>-<slug>.md`: topic, origin, members, every idea, the options, the
  recommendation and your decision. The channel says `<path> written; commit it.`; **commit the note**.
- **Closing.** Ola closes a session that produced nothing useful (`No outcome: <reason>`), never with a card waiting.
  You can close any live session from its header. Answering a bound question by hand closes its session.
- **API.** `GET /api/brainstorms`, `POST /api/brainstorms/<id>/close`, `GET /api/brainstorms/cards` (every card)
  or `?status=pending`, `POST /api/brainstorms/cards/<id> {"action":"start"|"decline"|"confirm"|"accept"|"drop",
  "members?":[...],"option?":n}`. Pending cards show in Needs you and in Team Health, and put the waiting dot on the
  proposer's row (proposals) or Ola's (line-up and outcome).

## AI Engineer: memory and tuning (slice 5)

- **Ask Marta.** In `dm-marta` (the AI Engineer's own direct channel; the tools below work nowhere else), ask
  `Review <name>'s agreements.` or for a tuning pass, for example `Tune the compaction threshold from the stats.` The
  `review memory with <AI Engineer>` button on a persona's profile sends the first message and opens her channel. She
  reads with `list_agreements` (one persona's accepted agreements, with ids) and `read_stats` (every stats record, the
  team settings and each persona's tunable values), then posts one card with `propose_memory` or `propose_tuning`. A
  card carries `evidence` (1-600 characters, the numbers she used). A new card supersedes the pending card of the same
  kind for the same persona (memory) or the team (tuning).
- **Memory card** (`MC-<NNN>`, one persona, 1-10 items). Each item names only that persona's accepted agreements, and
  each agreement appears in one item at most. Rule and why are single lines of up to 300 characters.
  - `merge` 2-5 agreements into one rule: apply adds one new accepted agreement (with `you`, in her channel) and retires
    the old ones (`retired`, `retiredBy` the card id).
  - `retire` one agreement.
  - `promote` one agreement into a knowledge-base file (see below).

  Retired and promoted agreements leave the persona's prompt; the profile shows them dimmed with their status. An
  agreement that changed since the card was posted makes apply fail with `ask for a new card`.
- **Tuning card** (`TC-<NNN>`, 1-8 items). Each item sets one value, differs from the current value (shown as `from`),
  appears once per target and key, and its `why` must hold a number (the stat behind it); otherwise the card is refused.

  | Target | Key | Range | Written to |
  |---|---|---|---|
  | team | `compactAt` | 0.5-0.9 | `settings.json` |
  | team | `ticketTurnCap` | integer 10-500 (tickets opened afterwards) | `settings.json` |
  | team | `sweepHours` | integer 0-168 (0 is off; a change restarts the sweep) | `settings.json` |
  | persona | `turnsPerTask` | integer 1-500 | `personas/<id>.md` |
  | persona | `maxActiveTickets` | integer 1-20 | `personas/<id>.md` |
  | persona | `compactFocus` | `keep`, `drop`: 1-10 single lines, 120 characters each | `personas/<id>.md` |

  A persona item rewrites the persona file and posts `<file> changed; commit it.`; **commit the changed persona file**.
- **Apply, skip.** Decide each item on the card, or `POST /api/aie/cards/<card>/items/<item>
  {"action":"apply"|"skip"}` (`GET /api/aie/cards` for every card, `?status=pending` for the open ones). Apply changes
  what the item names first and marks the item afterwards, so a failed apply leaves it pending. Every applied item is
  logged: agreement and persona changes in the persona's change log, team values in the team change log
  (`GET /api/settings/changes`), credited to the card key.
- **Settings and the flags.** `--compact-at`, `--ticket-turn-cap` and `--sweep-hours` are the defaults. An applied team
  item writes only its own key to `<state>/settings.json`, which overrides the flag live, without a restart; every
  other key keeps following its flag. Invalid or out-of-range values in the file are ignored. At startup the backend
  logs one line per persisted value that differs from its flag: `settings.json overrides --<flag> (<file value>
  instead of <flag value>)`. A `settings.json` it cannot read is never overwritten (the apply fails and the item stays
  pending); one that does not parse is moved aside to `settings.json.corrupt-<ms>` before the next write.
  `GET /api/settings` returns the current values plus `defaults`; the settings view (rail button, or `g s`) shows both
  and the team change log. A `--compact-at` outside 0.5-0.9 still starts, with a warning.
- **Language** (`<state>/preferences.json`; `GET`/`PATCH /api/preferences {"language":"Polish"}`, or the settings
  view's language field): the language personas and interview candidates write to you in, from their next turn;
  default English. Everything they write into the repository (specs, code, comments, commit messages, docs) stays in
  English. It is yours alone: no persona tunes it. A name of 1-40 letters, spaces or hyphens.
- **Stats** (`<state>/stats.json`; `GET /api/stats`, `GET /api/personas/<id>/stats`, and on the profile): per persona,
  turns (per ticket too), questions to you per ticket, compactions, re-asked questions, ticket-cap stops and
  `turnsPerTask` stops. **Re-ask rule:** a re-ask is a question a persona posts in a ticket, feedback or scouting
  channel that matches one it asked in an earlier compaction window of the same channel (near-identical: Jaccard
  similarity of 0.6 or more over the words of 3+ letters, both having at least 3 such words). Questions before the
  first compaction never count; direct-channel questions are not tracked. Per persona and channel the history keeps up
  to 50 question texts from before the last compaction and 50 since it. A `stats.json` that does not parse is moved
  aside to `stats.json.corrupt-<ms>` and stats start empty; stats failures never stop a turn. Each persona also has
  all-time `costed` (turns whose result reported a cost) and `costUsd` (turns and compactions), one dated row per local
  day (kept 60 days, so 30d can compare with the 30 days before; never backfilled) with the same counters, and its last 5 re-asked ticket questions with the
  ticket key.
- **Compaction.** After a turn whose context reaches `compactAt` of `--context-window`, the backend sends
  `/compact Keep: <keep>. Drop: <drop>.` (the persona's `compact_focus`) into the same session, and the channel says
  `Compacted <name>'s context at <n>%.` Verified 2026-12-17: `/compact <instructions>` works under `claude -p
  --resume`, the stream reports a `compact_boundary` event, and a fact in the keep list survives.
- **Promotion.** A promote target is an existing `Docs/knowledge-base/NN-name.md` file directly in that folder (a
  regular file, not a symlink; `GET /api/knowledge-files` lists them). Promotion appends one line,
  `- <rule> (because <why>; promoted from <name>'s agreement, <date>)`, at the end of the `## Team rules` section
  (created at the end of the file when missing; headings inside code fences do not count), keeps the file's line
  endings, and marks the agreement `promoted`. Only an accepted agreement can be promoted, and a file whose code fence
  never closes is refused. The card's promote row shows the line before you apply it. The backend does not commit:
  **commit the changed knowledge-base file**.
- **Promote from the profile.** Each accepted agreement on a persona's profile has a file picker and `promote`
  (`POST /api/personas/<id>/agreements/<agreement>/promote {"file":"Docs/knowledge-base/..."}`), the same path as a
  promote item, credited to `you`. The profile then shows `<file> changed; commit it.` until you dismiss it.

## Org chart and gap review

- **Teams file.** `<personas-dir>/teams.yml` lists the teams. It is **hand-edited and committed** like the persona
  files; the backend never rewrites it.

  ```yaml
  teams:
    - id: engineering      # lowercase letters, digits and dashes, 1-30 characters
      name: Engineering    # up to 40 characters
      lead: tomek          # optional persona id
  ```

  A missing file means no teams (every persona shows under "No team"). A file that does not parse is logged once and
  treated as missing; the chart shows a warning line.
- **Team and specialty.** A persona's frontmatter takes `team: <team id>` and `specialty: <one line, up to 120
  characters>`, both optional. They show in the roster every persona gets in its prompt (`bartek: Bartek, Developer,
  Engineering (.NET backend)`), on the profile (both editable there; the team must exist in `teams.yml`, and edits land
  in the profile's change log), and in hiring: a `make_candidates` draft needs a `team` and may carry a `specialty`,
  a hire writes both, and a clone keeps the role and team and asks Hania for a different specialty. Routing is
  unchanged: the PM still picks by role, and the roster lets it choose between two personas of one role.
- **Org chart.** The `team` rail button shows the chart: you at the top, then each team with its lead first, its
  members with role and specialty, and gap badges: red and linking to Hania's channel for a gap she reviews (open or
  proposed), muted for a chart-only flag; dismissed gaps are left off. `GET /api/org` returns the same data (teams
  with members, personas with no team, gaps, an optional warning). **Reporting lines are derived**, not stored: a
  member reports to the lead of their team, a lead reports to you, and a persona in a team without a lead, or with no
  team, reports to you.
- **Gap rules.** Detection is plain code over the personas, `teams.yml`, tickets, ticket channel logs and the skill
  catalog. It runs at startup, on `GET /api/org`, and (debounced by 5 seconds) after a hire, a profile edit, a card
  apply, a ticket opening or changing, and an escalation.

  | Kind | Key | Fires when | Measure | Wakes Hania |
  |---|---|---|---|---|
  | empty team | `empty-team:<team>` | a team in `teams.yml` has no persona | 0 | yes |
  | overload | `overload:<persona>` | the persona is on at least `maxActiveTickets` tickets with status `open`, `ready-for-gate` or `held` | the ticket count | yes |
  | escalations | `escalations:<team>` | 3 or more ticket questions rerouted to you in the last 30 days, counted against the team of `escalatedFrom` (the persona who was asked and could not settle it) | the count | yes |
  | unowned skills | `skills-unowned` | a repo skill or agent is named by no persona's `uses` | the number unowned | yes |
  | single member | `single:<team>` | a team has exactly one persona | 1 | chart only |
  | no lead | `no-lead:<team>` | a team has members but no lead | 0 | chart only |
  | lead outside | `lead-outside:<team>` | a team's lead is not one of its members | 0 | chart only |
  | no team | `no-team:<persona>` | a persona has no team, or one not in `teams.yml` | 0 | chart only |

  Only ticket channels count for escalations (feedback and scouting questions do not). A skill or agent is "named"
  only by an exact `uses` entry: `<name>`, `.claude/skills/<name>`, `.claude/skills/<name>/SKILL.md`,
  `.claude/agents/<name>` or `.claude/agents/<name>.md`. A folder pointer (`.claude/skills`) or a glob does not count,
  and plugin skills are not part of the rule.
- **Gap state.** `<state>/gaps.json` keeps one record per key (`G-NNN`, `open`, `proposed`, `dismissed` or `resolved`).
  A key seen for the first time, or again after it resolved, is new. A key no longer detected becomes `resolved`. A
  `dismissed` gap stays dismissed while detected, and comes back as new only when its measure rises above the one it
  was dismissed at; an empty team therefore does not return after a dismissal. A `proposed` gap is not offered again
  while its card is pending. Once you decide its card (recruit or apply) the gap stays `proposed` at the measure it had
  then, and comes back as new (`open`, offered again) only when its measure rises above that one. There is no baseline
  pass: the first start treats every detected gap as new. `GET /api/gaps` lists the current ones,
  `?status=open|proposed|dismissed|resolved` filters, and `?status=all` lists every record, resolved ones included.
- **Hania's gap turn.** New gaps from one pass are batched into **one** `[gap review]` turn for Hania in `dm-hania`,
  with each gap's data (the last 5 escalated questions, the unowned names with descriptions, the overloaded persona's
  tickets) and the roster. The review turn itself adds no read access; she answers each gap with `propose_gap` (a card) or
  `close_gap` (`{ gap, reason }`, reason up to 300 characters, which dismisses the gap with a status line). A gap she
  leaves unanswered stays `open` and is offered again, at most twice until its measure changes; after that it waits
  silently on the chart. The review input names each team with its id (`Analytics (analytics)`), since her tools take
  team ids. No review runs while she is busy or has no turn to spare.
  `--gap-turns-per-day` caps these turns per local calendar day; the day and its count live in
  `gaps.json`, so a restart does not reset it, and gaps found at the cap wait for the next allowed turn. `0` means
  rules only: gaps show on the chart and nobody is woken. The settings view shows the value as the "HR gap reviews per
  day" row, next to its default; it is not editable there, and the AI Engineer's tuning cards do not change it.
- **Gap card.** `propose_gap` posts a card in `dm-hania` (a new one for the same gap supersedes the pending one); a
  pending card also shows in the inbox and puts the waiting dot on Hania's row. It
  carries the gap, a `proposal`, `role`, `team`, `specialty` (up to 120 characters), `uses` suggestions with reasons,
  and a single-line `why` of up to 300 characters that must contain the gap's measure.
  - `hire` (a new role, or a second profile of a role with a different specialty): **recruit** asks Hania for
    candidates with `make_candidates` built from the card, and the card links the resulting offer.
  - `retrain` (change an existing persona's specialty and add `uses`): **apply** writes the `specialty` and appends the
    missing `uses` entries to the persona file, credited to `gap G-NNN` in the change log, and the channel says
    `<file> changed; commit it.` A retrain keeps the persona's role and team. If a step fails, earlier steps stay
    written and the card stays pending.
  - **dismiss** (either kind) closes the card and dismisses the gap at its current measure.

  Decide on the card, or `GET /api/gaps/cards` and `POST /api/gaps/cards/<card> {"action":"recruit"|"apply"|"dismiss"}`.
- **Directory.** Ask Hania in `dm-hania` who knows something or who to go to. She has two HR-only read tools (the
  backend refuses anyone else): `read_directory` returns every team with its lead and members, and each person's role,
  team, specialty, who they report to, `uses` entries with their catalog descriptions, and the first sentence of their
  duties; `read_profile {persona}` returns everything about one persona (settings, tools, traits, character, full
  duties, skills, accepted agreements, tickets and stats). She names people as `@<id>`: in any persona's message a
  known `@id` is a link that opens that persona's chat.
- **Forwarding.** When you ask her to pass something on, Hania uses `forward_message` (HR only, from `dm-hania`): the
  text lands in that persona's chat as `Forwarded by Hania at the developer's request: ...`, the persona gets a turn
  there and answers you in its own chat, and `dm-hania` shows `Forwarded to <name>.`
- **Roles in the list.** The channel list shows each persona's role in small text under the name; in the team view the
  line reads `role · specialty` when a specialty is set.
- **The backend never commits.** Commit `teams.yml` and any persona file a hire or a retrain changed.

## Team health

The health view (rail icon between board and team, `g h`) shows what the HR and AI side of the team needs from you and
how well each persona is tuned. Its data comes from `GET /api/health?window=7d|30d|all` (default `7d`).

- **Needs you.** Every pending AI Engineer card, suggestion card, gap card, candidate group and feedback change card,
  newest first, with the persona it is about. The inbox still lists them too.
- **Table.** One row per persona, grouped by team in `teams.yml` order (unknown or missing team last, as "no team"),
  each team header with its lead and open gap kinds. Columns: model/effort, turns with a per-day sparkline, `$/turn`,
  compactions, re-asks, cap stops (ticket cap and `turnsPerTask` together), accepted agreements and when the persona was
  last changed. `--` means no turns in the window. `all` reads the all-time counters and shows no sparkline.
- **Cost.** Every persona turn's cost is recorded from the CLI's result (`total_cost_usd`), failed turns included; a
  compaction adds its cost to the turn without counting as another turn. `$/turn` divides by the turns that reported a
  cost. Turns from before this was recorded have no cost.
- **Flags.** A value turns red with `!` when it is at least twice the median of the personas with turns in the window
  and, for the counts, at least 3; `$/turn` needs a median above 0. No flags while fewer than three personas have turns.
- **Keys.** `j`/`k` move, `enter` expands a row (flagged values against the median, last re-asked questions, near-
  duplicate agreements, last changes, cost), `1`/`2`/`3` pick 7d / 30d / all, `o` opens the card's chat scrolled to the
  card (or the persona's chat), `p` opens the profile, `a`/`s` apply or skip an AI Engineer card that has one pending
  item (more items: open the card), `r` sends the AI Engineer `Review @<id>: memory (agreements) and tuning (stats in
  Team Health).` and wakes her turn.

## Limits

- Direct channels (`dm-<persona>`) keep working as in slice 1: edits by Bartek land in the **current working tree** of
  `--repo` and he can `git add` and `git commit` onto its current branch. Personas cannot push (no `git push`, `gh` or
  network tools; R&D's `WebSearch` and `WebFetch` are the only exception).
- Personas only *propose* agreements. A proposal is stored when it is made and takes effect (reaches the persona's
  system prompt) once you accept it in the UI.
- The "a persona cannot accept its own agreement" boundary holds at the tool-permission level only: personas get just
  the propose tool, not the decide endpoint. A persona able to run arbitrary code could still call the local API.

## Adding a persona

Create `personas/<id>.md` with YAML frontmatter and two sections:

```
---
id: dana
name: Dana
role: Reviewer
model: opus            # CLI --model
effort: high           # low | medium | high | xhigh | max
tools: [Read, Grep, Glob, "Bash(git diff:*)"]   # the only built-in tools the persona has; see below
uses: [Docs/ai-harness/00-system-instructions.md] # pointers to harness parts, never copies
traits:
  plan: per-unit             # none | per-unit
  selfReview: checklist      # none | checklist | full-reviewer
  tests: gates               # gates | edge-cases
  asksWhen: blocked          # blocked | any-ambiguity
  turnsPerTask: 20           # positive integer
  maxActiveTickets: 5        # positive integer (unused in slice 1)
compact_focus:
  keep: [current plan step]
  drop: [raw tool output]
---

## Character
...
## Duties
...
```

`tools` is a real limit, not only a pre-approval. Each entry is an `--allowedTools` value (a `(pattern)` such as
`Bash(git diff:*)` narrows what runs without asking), and the entries' names with the pattern stripped, plus
`TodoWrite`, form `--tools`: the only built-in tools the run can see. Give `Agent` to a persona that should dispatch
subagents. `WebSearch` and `WebFetch` are for the R&D role only, and a persona that holds either holds no other
built-in tool. The team MCP tools (`post_message`, `read_channel`, `propose_agreement`, `request_approval`, `record_fit`, `propose_brainstorm`,
`submit_ideas`; `set_lineup`, `propose_outcome` and `close_brainstorm` for the PO; `open_ticket`
and `open_draft_pr` for the PM, `note_direct_task` for everyone else, `declare_files` for the Developer, `list_skills`,
`make_candidates`, `propose_change`, `close_feedback`, `start_scouting`, `propose_skills`, `close_scouting`, `propose_gap`,
`close_gap`, `start_training`, `propose_training`, `recommend_recruit`, `close_training`, `read_directory`, `read_profile`
and `forward_message` for HR,
`search_marketplaces`, `search_github` and `search_marketplace_repos` for R&D, `fetch_source`, `record_review`, `review_tool`,
`list_skills`, `read_stats`, `list_agreements`, `propose_memory` and `propose_tuning` for the AI Engineer) are added by role. Hania can also write this file for you; see Hiring through HR.

Restart the server to pick it up; the persona gets a `dm-<id>` channel.

## Tests

`npm test` and `npm run typecheck`.
