# Claude team messenger — design

**Date:** 2026-12-16
**Status:** APPROVED, NOT YET IMPLEMENTED — approved by the developer on 2026-12-16.

## Problem

The harness observer (`northmill-harness-observer`, in the `ai-harness` repo) is a passive recorder:
hooks write one JSON file per pipeline run to `~/.northmill-harness/runs/`, and `render-runs.py` serves
a board and run details over a stdlib Python HTTP server. It shows *what agents did*, but the developer
can only work with Claude as one session that runs a rigid skill sequence (`nm-specify` → `nm-refine` →
`nm-implement`).

The developer wants to work with Claude **as a team**: named people in roles, each with a role,
character, duties and memory, that they can message directly, that coordinate among themselves, and
that can be "hired" as new roles are needed. The observer's board and details stay, but become one
view inside a messenger.

## Intent and goals

What the developer said they want (translated from conversation):

- **One entry point, a self-orchestrating team.** The developer tells the **PM** what they want to
  achieve. The PM brings in the **PO** and **TechLead** for specification and refinement; they come back
  with questions and consult the **Architect** when needed. When everything is ready, work goes to
  implementation. Meanwhile the **QA engineer** watches the tests and analyses critical paths.
- **Direct channels with each person.** The developer can ask anyone about a ticket, ask a developer
  persona about implementation details, or hand a developer persona an extra task (e.g. a refactor)
  directly, without going through the PM.
- **HR persona** that helps "recruit": builds new roles with the developer.
- **Approval gate on the spec only** (option C). The developer approves *what* is built (the spec);
  the plan, code and tests are the team's until it opens a PR.
- **Personas with character and memory of agreements.** Two examples the developer gave:
  - QA should not need reminding every time that E2E covers only critical paths and everything else
    belongs to a lower level of tests.
  - When the developer tells a developer persona that something should be done another way, the
    persona should ask *why* and defend its own decision; once they agree, the agreement holds in later
    pull requests without being re-argued.
- **Board and run details** from the current observer stay available.

### Non-goals (for now)

- Memory compaction/aggregation. Recorded as a TODO owned by an **AI Engineer** persona (below).
- Multi-user use (several developers sharing one running team). Single developer, local machine.
- A native desktop shell. The UI is a local web app; a desktop wrapper (e.g. Tauri) may come later
  around the same backend if notifications or a tray icon turn out to matter.
- Replacing the harness pipeline. Personas *use* the existing skills, agents and knowledge base.

### Anti-goals (would make it a failure even if it technically works)

- Personas that silently obey: a developer persona that changes approach the moment it is told,
  without asking why, defeats the point.
- Agreements that have to be repeated: if QA or a developer persona asks again about something
  already settled, memory has failed.
- Team members stepping on each other: a direct task given to a developer persona that the PM does not
  know about, so the PM plans against stale state.
- A second copy of the harness: persona definitions that restate `Docs/knowledge-base/` or
  `.claude/agents/*` instead of pointing at them (the duplication rule in `CLAUDE.md`).

## Constraints

- **Lives in this repo for now**, as a self-contained module outside `src/`, so it never enters the
  nopCommerce build or the Docker image (`Dockerfile` copies only `./src`). Expected to move to the
  `ai-harness` repo later, so it must not depend on anything Ges-I-Lubczyk-specific beyond reading the
  repo it is pointed at.
- **Everything written into the repo is in English** (`CLAUDE.md`), including persona definitions and
  memory files that end up in the repo.
- **Subscription, not API billing.** The team must run on the developer's Claude subscription; API-key
  billing is not an option. The Agent SDK authenticates with an API key only (its docs do not allow a
  claude.ai login in apps built on it), so personas run as the developer's own Claude Code CLI in
  headless mode (`claude -p`), which uses their existing login. Subscription usage limits are shared
  with the developer's own interactive work, so the team's usage is something to watch.
- **Reuse the harness.** Headless Claude Code loads `.claude/` skills, agents, hooks and memory exactly
  as an interactive session does, so personas get this repo's skills and
  `Docs/ai-harness/00-system-instructions.md` rules without copying them.

## Approaches considered

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| A | **Claude desktop sessions as the team.** Each persona is a named session in the Claude desktop app; channels are sessions; the PM messages others through cross-session messaging. | Zero UI code, works now. But it is a session list, not a messenger: no board inside a chat, no visible persona-to-persona conversation, no HR flow, and everything depends on what the app exposes. | Rejected |
| B | **Local backend + web UI.** A local Node/TypeScript process that drives headless Claude Code (`claude -p`) owns one session per persona, routes messages, keeps memory, and reads observer run files; a web UI on `localhost` shows channels, board and details. | Full control over the messenger; natural evolution of `render-runs.py`, which already serves a page and an API. Cost: a server and UI to maintain. | **Chosen** |
| C | **Desktop app from day one** (Tauri/Electron) around the same core as B. | Native notifications and tray, but packaging, updates and signing from day one — none of which tells us whether the team works. | Deferred: a thin shell over B later |

## Design

### Module location and shape

`tools/claude-team/` at the repo root (own `package.json`, own README, own tests). Two parts:

- **Backend** (Node, TypeScript): persona registry, session manager, message router, memory store,
  observer reader, HTTP + WebSocket API. The session manager spawns `claude -p` per turn with
  `--output-format stream-json` (streamed to the UI), `--resume <session-id>` (continuity),
  `--append-system-prompt` (persona file + its agreements) and `--allowedTools` (the persona's tools).
- **Team MCP server** (part of the backend, passed to each session with `--mcp-config`): the tools
  personas use to work as a team — `post_message`, `read_channel`, `propose_agreement`,
  `request_approval`.
- **Web UI** (served by the backend on `localhost`): channel list, chat view, board, run details,
  persona profile.

State lives outside the repo by default in `~/.claude-team/<repo-id>/` (channels, sessions, personal
memory), so nothing personal is committed. What is shared with the team lives in the repo (persona
definitions, promoted rules).

### Persona

A persona is a file `tools/claude-team/personas/<id>.md` (committed, English) with frontmatter and body:

- `name`, `role` (PM, PO, TechLead, Architect, Developer, QA, HR, AI Engineer, …), `model`, `effort`
- `character`: how it behaves — e.g. Developer: "asks why before changing an approach, defends its
  decisions with reasons, accepts a better argument and records the agreement".
- `duties`: what it owns and what it must not do (e.g. QA does not write production code).
- `tools`: allowed tool list, passed as the session's `--allowedTools`.
- `compact_focus`: what to keep and what to drop when this persona's working context is compacted
  (see "Context compaction").
- `traits`: the persona's work style, as **concrete settings and procedure steps**, never as adjectives.
  "Be careful" or "make no mistakes" in a prompt changes nothing; each trait must change something the
  backend or the persona's procedure actually does. A trait sets values for these knobs: `model` and
  `effort`; plan granularity (one step or a written plan per unit); self-review pass before handoff
  (none / checklist / full `reviewer` run); test depth (required gates only / plus edge cases); when to
  ask instead of assume (any ambiguity / only blocking ambiguity); turn budget per task.
- `uses`: pointers to existing harness parts it relies on — skills (`nm-specify`, `plan-and-implement`,
  `*-check`), agents (`spec-intake`, `ddd-modeler`, `reviewer`, `test-engineer`), docs. **Pointers only,
  never copied content.**

**Several personas per role.** A role can have more than one persona with different traits, for
parallel work and for matching work to style. Example: two Developers, **Bartek** (detail: higher
effort, a written plan per unit, full `reviewer` run before handoff, edge-case tests, asks on any
ambiguity) and **Filip** (fast: lower effort, no separate plan for small units, checklist self-review,
required test gates only, asks only when blocked). The PM picks between them (see Orchestration).

Initial roster and what each maps onto today:

| Persona | Builds on |
|---|---|
| PM | orchestration (today's main session running `nm-*` skills) |
| PO | `spec-authoring` / `nm-specify`, `spec-intake` |
| TechLead | `refinement-check` / `nm-refine`, `refinement-verifier` |
| Architect | `ddd-modeler`, `implementation-planner` |
| Developer | `plan-and-implement`, `unit-implementer`, `*-check` skills |
| QA | `testing-standards-check`, `test-engineer`, `nm-test` |
| HR | `.claude/agents` / skill conventions, `lint-ai-harness.py` rules |
| AI Engineer | harness self-improvement loop; owns the memory-compaction TODO |
| R&D | scouting: plugin marketplaces and catalogs, Claude Code docs, web search for new skills and practices |

### Memory: three layers

1. **Team knowledge** — already in the repo (`Docs/knowledge-base/`, `Docs/ai-harness/`, `CLAUDE.md`).
   Read by every persona through the normal Claude Code loading; never copied.
2. **Personal memory = agreements.** Per persona, local (`~/.claude-team/<repo-id>/memory/<persona>/`).
   Each agreement records *what* was agreed, *why*, *with whom*, *when*, and the channel/ticket it came
   from. Loaded into the persona's context on every session start. Only agreements, not conversation
   notes. **The persona proposes an agreement (`propose_agreement`); the developer accepts it on a card
   in the UI before it is written.**
3. **Channel history** — the transcript of each channel, used for "what did we say about GIL-005?".

**Promotion.** When a persona notices that an agreement is really a team rule (the E2E-only-critical-paths
example), it proposes promoting it into `Docs/knowledge-base/`; the developer decides. Same shape as the
harness self-improvement loop.

**Growth (TODO, AI Engineer).** No aggregation of personal memory in the first version; agreements grow
unbounded.

### Context compaction (per persona session)

Long-lived sessions fill their context window. The rule: **nothing durable depends on compaction.**
Agreements come in through the appended system prompt on every turn, and that prompt is never
compacted. The "my other work" digest is rebuilt every turn. Channel history is on disk and reachable
through `read_channel`. Compaction therefore only ever touches the working context of the current
channel.

- **`compact_focus` per persona**: a keep-list and a drop-list, by role. Starting values:
  - Developer keeps the current plan step, files touched, failing tests, and in-progress decisions
    with their why.
  - QA keeps critical paths, known test gaps and flaky tests.
  - PM keeps who holds what, questions waiting on the developer, gate state and turn caps.
  - Architect keeps decisions plus the alternatives it rejected.
  - PO and TechLead keep open questions, ACs and out-of-scope items.
  - Everyone drops raw tool output and full diffs.
- **The backend triggers compaction, not auto-compact.** It reads context usage from the stream-json
  output. At a threshold (starting value **70%** of the window) it runs a `/compact <compact_focus>`
  turn on that session before the next queued turn. Every compaction is logged in the channel as a
  `status` message.
- **Persona rule:** anything too costly to lose must be a message or an agreement, not only context.
- **To verify during implementation:** that `/compact <instructions>` works under
  `claude -p --resume`. If it does not, fall back to a PreCompact hook or to rotation (below).
- **Alternative to evaluate: session rotation.** Start a fresh session seeded from the ticket digest,
  with the plan on disk, instead of compacting.
- **Tuning (AI Engineer).** The AI Engineer tunes the threshold and the focus lists. The signal is a
  stat: questions re-asked after a compaction.
- **Verified 2026-12-17.** `/compact <instructions>` works under `claude -p --resume`. The stream
  reports a `compact_boundary` event, and a fact named in the keep-list survives. Rotation is not needed.

**How the AI Engineer works (decided with the developer, 2026-12-17, slice 5).** Two cards in the AI
Engineer's direct channel, with the same propose-then-decide shape as every other card:

- **Memory card** (per persona). Each item:
  - merges 2–5 accepted agreements into one;
  - retires one agreement;
  - or promotes one into an existing `Docs/knowledge-base/` file.

  The developer applies or skips each item. A merged or retired agreement leaves the prompt. A promoted
  one is appended to the chosen file under `## Team rules`, and the developer commits the file. The
  profile also gets a *promote* action on a single agreement.
- **Tuning card.** Each item sets one value and cites the stat behind it. The values it can set:
  - team values: the compaction threshold, the ticket turn cap and the sweep interval, kept in a team
    settings file in the state dir that overrides the startup flags;
  - persona values: `turnsPerTask`, `maxActiveTickets` and `compact_focus`, written to the persona file.

  Every applied item lands in a change log.
- **Stats** are collected by the backend:
  - compactions;
  - questions re-asked after a compaction (the same persona and channel, a near-identical question);
  - turns per ticket;
  - questions to the developer per ticket;
  - turn-cap and `turnsPerTask` stops.

  They are shown in the profile, and the AI Engineer reads them through a team tool.

### Channels and conversation

- **Direct channel** per persona (developer ↔ persona).
- **Ticket channel** per ticket, where the PM and the personas it brings in talk; the developer can read
  and post. This is how persona-to-persona work stays visible.
- **Direct tasks bypassing the PM.** When a persona accepts a task from the developer directly, it posts
  a short note to the PM (and the board) so the PM does not plan against stale state.

### Orchestration and the gate

- The developer writes to the PM. The PM decides whom to bring in and posts into the ticket channel; each
  persona runs in its own Claude Code session with its persona file as system-prompt addition and its
  agreements loaded.
- Questions for the developer surface in the developer's channel with the PM (or the asking persona's
  direct channel — decided below: the PM channel), clearly marked as waiting.
- **Gate C:** the spec is posted for approval; nothing goes to the Architect/Developer until the
  developer approves it. After approval the team runs to a **draft PR** without asking (pushing
  branches and opening the draft PR are allowed); the reviewer and QA personas are the checks. Marking
  it ready for review stays the developer's.
- **Tool calls outside a persona's allowlist** are not denied silently: the persona asks the developer
  through `request_approval`, shown as a card in its channel.
- **Loop guard (draft).** A simple per-ticket cap on persona turns; on reaching it the PM stops the
  ticket and asks the developer. The value is a first guess; tuning it, and any usage-based cap, is the
  AI Engineer persona's work.
- Runs go through the existing harness skills, so the observer keeps recording them unchanged.
- **Assignment.** The PM picks the persona for each piece of work from the ticket's profile and the
  personas' traits and load: a small, low-risk unit goes to a fast persona, a complex or risky one to a
  detail persona. The developer can override the pick in the ticket channel. The pick and its reason
  are posted as a `decision`, so they are visible.
- **The same persona on several tickets.** Allowed. Each (persona, ticket) is its own session, so the
  tickets' working detail does not mix, but the persona's memory is **shared across all its sessions**:
  - its agreements, re-read at the start of every turn, so an agreement accepted in one ticket applies in
    every other from that session's next turn;
  - a short **"my other work" digest**, rebuilt by the backend at the start of every turn: for each other
    active ticket of this persona, the id, stage, the last decision or handoff, and the files its plan
    touches. The persona knows what else it is doing without carrying the other contexts;
  - `read_channel` to pull the detail of another of its tickets on demand. Each ticket
  works in its own git worktree and branch, so two sessions of the same persona never write to the same
  files.
- **Load limit (draft).** A persona holds at most **5 active tickets**; further work queues, or the PM
  gives it to another persona of the same role. The value is a starting guess for the AI Engineer to tune.
- **Overlap between tickets.** Before starting a ticket's implementation, the PM compares the files its
  plan touches with the plans of tickets already in implementation. On an overlap it does not run them
  in parallel: it asks the developer which goes first.

### Communication control

The developer must always be able to see what personas pass to each other, and sessions must not
produce filler. Four mechanisms, enforced by the team MCP server rather than only by prompts:

1. **No hidden channels.** Sessions have no direct link to each other. The only way to pass anything is
   `post_message` into a channel; every message is stored and visible in the UI. What is not in a
   channel was not passed.
2. **Typed messages, not free chat.** `post_message` accepts only these types, each with required
   fields (more types may be added later):
   - `question` — addressee, the exact question, whether it blocks work, optional answer options;
   - `answer` — the question it answers (link), the answer;
   - `handoff` — what is done, where it is (path to spec/plan/commit), what is still open;
   - `proposal` / `decision` — what, why, which alternative was rejected;
   - `status` — ticket state change.

   There is no acknowledgement type, so "ok, thanks" cannot be sent. A handoff *points at* an artefact
   instead of summarising it.
3. **Hard limits in the tool.** A message over a word limit (starting value 150 words, to be tuned) is
   rejected and the persona must shorten it. A question still unresolved after two rounds between
   personas escalates to the developer. The per-ticket turn cap (below) applies on top.
4. **Handoff contracts per role.** Each persona's `duties` names what it must deliver when it hands
   work on (e.g. PO → TechLead: spec at Status Ready plus the list of open questions), pointing at the
   existing harness templates rather than restating them.

The ticket view has an **event timeline** (handoffs, decisions, questions to the developer only) and the
**full transcript** on demand. Reviewing transcripts for filler is part of the AI Engineer persona's work.

### Board and details

The backend reads the observer's run files (`~/.northmill-harness/runs/**/<TICKET>.runs/*.json`, or the
folder `.harness/config.yml` names) using the same discovery rules as `render-runs.py`, and the UI shows
them as a board and a run-details view, linked from ticket channels. The observer plugin itself is not
changed.

### UI

Direction chosen with the developer after a first, rejected mockup (too heavy and technical: it read as
an IDE, not a messenger) and three messenger directions in the visual companion: **soft dark chat,
styled after monkeytype** (minimal, calm, one accent colour, no borders, lots of space), with the
**Rail** layout. Icons and buttons matter: every action is a labelled button with an icon, every
navigation target an icon. Mockup:
[`2026-12-16-claude-team-messenger-mockup.html`](2026-12-16-claude-team-messenger-mockup.html) (throwaway,
open in a browser): ticket chat, hiring offer, board, profile, feedback session.

- **Tokens.** Background `#323437`, raised surface `#2C2E31`, secondary text `#646669`, text `#D1D0C5`,
  one accent `#E2B714` (waiting on you, primary action, unread, busy), error `#CA4754`. No borders;
  surfaces separate by tone and space. Type: Lexend Deca (light/regular) for everything people read;
  Roboto Mono only for small metadata (times, ids, key hints). Lowercase UI labels.
- **Layout (Rail).** Far left, an icon rail: inbox (Needs you, accent dot when something waits), chats,
  board, team, settings. Next to it, a quiet channel list: tickets, then people with a status dot (accent
  = busy) and, for a busy persona, the tickets it works on in mono (`gil-005 · gil-006`). Unread = accent
  dot. Then the conversation.
- **Messages.** Author name, role in secondary text, the message type as a small icon + word
  (`decision`, `handoff`, `asks you`), time in mono. No bubbles, no avatars. The developer's own messages
  are in secondary text.
- **Cards.** Anything waiting on the developer (gate, question, agreement, tool approval) is marked by an
  accent left edge, with buttons: primary filled accent, secondary on the raised surface, tertiary text
  only; each with an icon.
- **Composer.** A single line with an accent caret and key hints (`enter` send, `@` mention).
- **Ticket channel.** Header with the ticket's stage and progress in mono; **Timeline** (typed messages
  only) and **Transcript** (adds tool activity), toggled with `T`.
- **Keyboard first.** `Ctrl K` jump to anything, `G I` Needs you, `G B` Board, `J`/`K` move between
  messages, `A`/`R`/`P` accept / reject / accept-and-promote on the focused card, `T` feed mode.
- **Board.** One column per stage (spec, refine, plan, build, review, draft pr). A card shows the id,
  title, who works on it and a progress bar; an accent edge and a flag (`1 ask`, `gate`) appear only
  when it waits on the developer. Filters: all / waits on me / by person.
- **Persona profile.** Left: name, role, character; *message / edit traits / clone*; stats (tickets
  done, review rounds, turns per task, asks per ticket — the AI Engineer's tuning input); defaults
  (model dropdown, effort slider, active-ticket limit, default 5); traits as button rows; the feedback
  field. Right: agreements (rule, why, with whom, ticket, date; *promote to team rule*), the change log
  (what changed, old value, who or which feedback session, when), tools and the harness parts it uses.
- **Accessibility.** 4.5:1 text contrast (secondary text is used only for metadata, which is checked
  separately), visible focus ring, labelled icon buttons, semantic landmarks, the feed as a polite live
  region, `prefers-reduced-motion` respected (the caret stops blinking).

### HR: hiring a persona

HR runs a conversation with the developer (what should this person watch, own, refuse; character; tools;
model), then posts an "offer": a complete persona file. On approval the file is written to
`tools/claude-team/personas/` and the persona appears in the channel list. HR checks that `uses` points at
existing harness parts and does not restate them, and that every trait maps to a concrete knob.

Hiring will be frequent early on, so it must be cheap: one request to HR ("a second developer, fast,
for small units") should produce one **offer card** (name, role, character, traits, duties, tools,
model) with *hire / edit / discard*, not a long interview. HR asks only for what it cannot infer.
**Clone** an existing persona as a starting point (same role and duties, different name and traits).

### Skill scouting (HR with AI Engineer and R&D)

The developer wants the team to find and suggest which skills each role should have installed, instead
of the developer tracking that alone.

- **Who does what.**
  - **R&D** searches for candidates: the plugin marketplaces and catalogs available to the developer,
    Claude Code docs, and the web.
  - **AI Engineer** judges each candidate against the harness. It checks whether the candidate overlaps
    an existing skill or agent (the duplication rule), whether it fits the repo's stack and rules, and
    its token and usage cost.
  - **HR** maps the survivors to roles and personas, and owns the conversation with the developer.
- **When it runs.**
  - On hiring: the offer card lists suggested skills.
  - In a feedback session, when the gap is "doesn't know how to X".
  - On request ("what skills is QA missing?").
  - Optionally as a periodic sweep, which the AI Engineer tunes.
- **Output: one suggestion card per persona**, listing each skill with:
  - what it adds;
  - why this role needs it;
  - the overlap check result;
  - its source (marketplace and plugin);
  - *add / skip*.
- **Sources beyond installed marketplaces.** R&D searches these in addition to the developer's
  installed marketplaces:
  - GitHub repositories tagged with plugin and skill topics (e.g. `claude-code-plugin`), and
    repositories that carry `.claude-plugin/marketplace.json`, searched read-only with `gh search`;
  - the organisation's plugin catalog, where available;
  - curated lists and articles found by web search.
- **Trending is measured, not read off a page.** Each sweep stores star and last-push snapshots per
  repository. "Trending" is the growth between sweeps; an absolute star count alone is not trending.
- **Trust check before anything is suggested.** Stars can be gamed, and plugins from outside the known
  marketplaces are untrusted code that runs with the developer's permissions.
  - The AI Engineer reads the plugin's source (hooks, scripts, MCP servers, requested permissions) before
    suggesting it.
  - The card shows a trust level: known marketplace / reviewed third party / unreviewed. Unreviewed
    plugins are never suggested.
- **Accepting a card.** An added skill becomes a `uses` pointer in the persona file, and the change log
  records it.
- **Installing is the developer's step.** Installing third-party plugin code changes the developer's
  Claude settings, so the card gives the exact install command. The team never installs plugins itself.
- **Skipped suggestions.** They are remembered per persona, so they are not suggested again unless the
  developer asks.

**How the network is reached (decided with the developer, 2026-12-17).** Personas still never run `gh`,
`git` against remotes, or any shell with network access. Every call to GitHub is made by the backend,
from a fixed command template, behind a team tool:

- **R&D's tools.**
  - A search of the local marketplace catalogs. These are the `marketplace.json` files of the
    marketplaces the developer added, the organisation's catalog among them, and the search needs no network.
  - A GitHub repository search. The backend runs `gh search repos` read-only with fixed arguments and
    stores a star and last-push snapshot per repository.
- **AI Engineer's tools.**
  - A source fetch. The backend makes a shallow clone into a cache outside the repo, with hooks and
    symlinks off and a size limit, and runs nothing from it. The AI Engineer reads the files there.
  - A review record. It stores the AI Engineer's verdict per repository and commit. "Reviewed third
    party" means such a record exists with verdict *ok*.
- **The one exception to "no network tools".** R&D, and only R&D, also gets the built-in `WebSearch` and
  `WebFetch`, because on the subscription there is no other way to search the web. R&D has no write or
  shell tools. What it reads is untrusted, so it can only name candidates. Each one still goes through the
  AI Engineer's review and the developer's card.
- **The install command on a card is built by the backend from the candidate's source.** A persona never
  writes it.

### Feedback session

The developer writes feedback about a persona in the profile's feedback field; that opens a **feedback
session**: a channel with HR, the persona and the developer, run by an HR skill `feedback-session`.

- **Form: SBI (situation, behaviour, impact)**, not the "sandwich": praise around criticism is noise to a
  model and blurs the point. HR asks for one concrete situation, and offers one from the channel
  history when it can find it ("gil-005, three naming questions in one unit").
- **The persona takes part** and may push back in character ("private names yes, public SDK names stay a
  question"). Two rounds at most, then HR proposes.
- **It ends in one change card**: the diff to the persona's traits, character or duties, plus an
  agreement where one came out of it, with the situation and impact as the reason. *apply / edit /
  drop*. Applied changes are written to the persona file and appear in the profile's change log.
- Every change must land on a concrete knob or an agreement (same rule as traits); feedback that maps to
  nothing is said back to the developer instead of being written as an adjective.

### Failure handling

- A persona session that errors or hits a subscription usage limit posts a system message in its channel
  and stays resumable (`--resume`); the PM is told and the ticket pauses until the limit resets.
- Backend restart: channels and personal memory are on disk; sessions resume from stored session ids.
- Two personas editing the same files: only one Developer persona may hold a write task on a worktree at
  a time; other personas are read-only unless their persona file grants write tools.

## Delivery order (proposed)

1. **Skeleton:** backend + UI, persona files, direct channels with one or two personas (Developer, QA),
   personal memory of agreements. Proves the "team member with character and memory" idea.
2. **Ticket channels + PM orchestration + spec gate** over the existing harness skills.
3. **Board and details** from observer run files.
4. **HR**: hiring flow, the feedback session, and skill scouting with the AI Engineer and R&D.
5. **AI Engineer** persona and memory compaction.

## Calls made while writing this (developer to check)

- **Personas are peer sessions, not subagents.** Each persona posts to channels through the team MCP
  server's `post_message` tool; the router delivers it. Only peer sessions keep the
  persona-to-persona conversation visible and give each persona its own memory. The PM is a peer too.
- **One Claude Code session per (persona, channel).** A persona's direct channel and each ticket channel it
  works in are separate sessions, so channels do not block each other or mix contexts. What carries over
  between them is the persona's agreements, plus a `read_channel` tool to look at another channel's
  history on demand. Messages to the same (persona, channel) are queued, one turn at a time.
- **A ticket is a `Docs/Specs/<GIL-NNN-slug>/` folder** (this repo has no `.harness/config.yml` and no
  tracker). Ticket channels are keyed by the `GIL-NNN` id. Personas use this repo's own skills
  (`spec-authoring`, `refinement-check`, `plan-and-implement`, `*-check`), not the plugin's Jira-backed
  `nm-*` skills, so "the spec" at Gate C is the ticket's spec file reaching Status Ready.
- **Board data.** The observer records only `nm-*` runs, so for repo-local runs the board is built from
  the team's own channel/ticket state; observer run files are shown in addition where they exist.
- **Questions from the team surface in the PM channel**, tagged with the asking persona and linked to the
  ticket channel; the developer can answer there or in the ticket channel.

## Decided with the developer

- **Billing:** subscription only, so headless Claude Code CLI instead of the Agent SDK.
- **Agreements:** proposed by the persona, accepted by the developer.
- **UI direction:** soft dark chat styled after monkeytype, Rail layout; icons and buttons are important.
- **Several personas per role** with different traits (e.g. a detail developer and a fast developer);
  traits must be concrete settings, not adjectives. The same persona may work on up to 5 tickets at
  once, with its memory (agreements plus a digest of its other work) shared across those sessions.
- **Context compaction** is per persona, backend-triggered at 70% with a role-specific `compact_focus`;
  nothing durable relies on it (agreements and digest come through the system prompt every turn).
- **Skill scouting:** R&D finds candidate skills, the AI Engineer checks fit and overlap, HR suggests
  them per persona on a card; the developer installs plugins themselves.
- **Feedback** on a persona goes through an HR feedback session in SBI form, ending in one change card.
- **Autonomy after Gate C:** draft PR without asking; out-of-allowlist tool calls are asked of the
  developer; a draft per-ticket turn cap now, optimisation owned by the AI Engineer persona.
- **Hiring offers candidates** (2026-12-17). One request to HR produces 2–3 candidates for the role. They
  differ in their skill set and traits, and each skill carries the reason the role needs it. HR researches the
  installed skills (repo and plugins) before offering. The developer hires one, and the rest are declined.
- **PO spec intake is capped at two rounds** (found in the 2a smoke: the PO kept asking the developer
  and never handed off). After two rounds the PO hands off a Draft with the gaps in `open`. Before
  asking, the PO looks for a precedent (earlier specs, the knowledge base, the closest case in code),
  follows the convention and records it as `Assumed (verify later)` instead of asking.

## What is left to the builder

UI framework and styling; wire format between backend and UI; exact on-disk layout under
`~/.claude-team/`; how the repo id is derived; test setup for the module.

## Out of scope

Changes to the observer plugin or the `ai-harness` repo; moving the module to `ai-harness`; multi-user;
desktop packaging; memory compaction.

**Later, to consider (raised by the developer on 2026-12-17):** a standalone app holding several
**projects**, each with its own memory, where one project may span **several repositories**. That would
need:
- a project registry;
- per-project state (agreements, channels, tickets);
- a ticket model where one ticket can touch more than one repo (a worktree and a draft PR per repo);
- persona `uses` resolved per repo, because each repo has its own harness.

Personas themselves (character, traits) can stay global.
