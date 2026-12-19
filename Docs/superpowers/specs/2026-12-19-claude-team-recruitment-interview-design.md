# Claude team: recruitment interview — design

**Date:** 2026-12-19
**Status:** SHIPPED AS DESIGNED — see `tools/claude-team/src/team/interview-desk.ts`, `src/state/interviews.ts` and `ui/src/components/Recruitment.tsx` for current behavior; this doc will not be kept in sync with them.

## Problem

Hania (HR) answers a hiring request with an offer card of 2–3 candidates (`make_candidates`). The developer then
hires one with a `hire` button on the card. He judges a candidate only from its written draft: pitch, character,
duties, traits and skills. He does not like this. He wants to interview a candidate before hiring: test it with
tasks, ask its opinions, and then either hire it or move on to the next one.

## Decisions

### Shape

- **Recruitment channel.** The offer card loses its per-candidate `hire` buttons and gets one `interview` button,
  next to `edit` and `discard`. `interview` opens a recruitment channel `iv-NNN` (key `IV-NNN`), listed in a new
  "recruitment" section of the channel list. A second click opens the existing one.
- **One tab per candidate.** Each tab has its own thread and composer. The developer writes to the candidate of the
  open tab, and that candidate answers in the same tab. A candidate runs no turn until it gets its first message,
  so an unopened tab costs nothing.
- **Per-tab buttons: `hire` and `reject`.** `reject` marks the tab rejected and switches to the next open tab. That
  is "next candidate". The developer may also switch tabs in any order.
- **Hania does not join the interview.** The developer interviews alone.

```
IV-001 · Developer (3)                          [ Hania's offer ↗ ]
 [ Ola ✓ ]  [ Tomek ]  [ Zosia ✗ ]
 ─────────────────────────────────────────────────────────────
 you: how would you add a field to Product?
 Tomek: GenericAttribute, because …
 ─────────────────────────────────────────────────────────────
 [ composer → Tomek ]                          [reject] [hire]
```

### Data model (approach A: one channel, messages tagged by candidate)

- `Message.candidate?: string`: the draft id of the tab a message belongs to. It is set on every developer
  message, candidate reply and per-candidate system line in an `iv-` channel. A message in an `iv-` channel without
  `candidate` is recruitment-wide, for example "Hania revised the offer: 2 new candidates", and shows in every tab.
- New `Recruitment` in `interviews.json`, read and written through a new `InterviewStore` (mirrors `FeedbackStore`):

  ```ts
  interface InterviewCandidate {
    draft: string;            // draft id: the tab's identity within the recruitment
    name: string;             // kept so a withdrawn tab still has a label once its group is gone
    group: string;            // the OfferGroup id that last offered it
    status: 'open' | 'rejected' | 'withdrawn' | 'hired';
    reason?: string;          // reject: optional single line, <= 300 chars
    turnsUsed: number;
  }
  interface Recruitment {
    id: string; key: string;  // 'iv-001' / 'IV-001'
    hr: string;               // the HR persona id
    hrChannel: string;        // the channel the offers are posted in (dm-<hr>)
    role: string;
    groups: string[];         // OfferGroup ids, oldest first; the last one is current
    candidates: InterviewCandidate[];
    status: 'open' | 'hired' | 'closed';
    at: string;
  }
  ```
- A new `InterviewDesk` in `src/team/interview-desk.ts`, mirroring `FeedbackDesk`, holds the rules. The router
  routes `iv-` channels to it the way it routes `fb-` and `sc-`.
- WebSocket event `{ type: 'interview'; recruitment: Recruitment }`. `GET /api/interviews` lists recruitments.

### How a candidate answers

- **The candidate is not a persona.** Nothing is written under `personas/` and it never joins `personas`. A turn
  runs on `draftToPersona(draft)`: the draft's model, effort, character, duties, `uses`, traits and compact focus.
- **Read-only tools.** The turn keeps only these of the draft's tools: `Read`, `Grep`, `Glob`, `Skill`,
  `WebSearch`, `WebFetch`, plus `TodoWrite`. Any pattern suffix is dropped. `Edit`, `Write`, `Bash`, `NotebookEdit`
  and every other tool are removed for the interview. No approvals are granted in an interview, so there are no
  extra tools. The R&D web-only rule still holds, because a web-only draft keeps only its web tools.
- **No team tools.** The candidate gets an MCP config with no servers. `buildArgs` gets an option that leaves out
  `teamTools`. The candidate's final reply is posted into its tab as `kind: 'text'`, author = draft id,
  `candidate` = draft id, the way a direct-channel reply is posted.
- **Its own prompt.** A new `buildInterviewPrompt(persona, ctx)` keeps Character, Duties, How you work, Harness you
  use and a read-only Team roster. It adds an **Interview** section: you are a candidate for `<role>`, not hired
  yet; the developer tests you with tasks and asks your opinions; you can only read the repo; propose a code change
  as a diff in your reply; you cannot message the team; answer in character. It leaves out Agreements, My other
  work and the Team protocol.
- **Where it runs.** The turn runs in the main checkout (`repoRoot`), with no `--add-dir`.
- **Turn cap.** `INTERVIEW_TURN_CAP = 12` turns per candidate, counted in `InterviewCandidate.turnsUsed` when the
  run starts. Compaction runs the normal way and is not counted. At the cap the tab's composer is disabled with
  "turn cap reached: hire or reject".
- **Stats.** No `StatsStore` call for candidate turns. A candidate is not on the team, and the Team Health work owns
  `StatsStore`.
- **Status.** The `status` events carry the draft id as `persona`, so the tab shows "working".

### Offer groups and revisions

- An offer group stays `pending` while it is being interviewed. `hire` and `discard` still decide it.
- When Hania posts a new group, `OfferStore.create` supersedes the old pending group in the same HR channel,
  whatever its role (unchanged). If an open recruitment's current group is among the superseded ones:
  - **Same role: a revision.** The new group is appended to `groups`, and its candidates become tabs. A
    recruitment-wide line `Hania revised the offer: <names>.` is posted.
  - **Different role:** the old group could no longer be hired anyway, so the recruitment becomes `closed` with
    the line `Closed: Hania posted candidates for <new role>.` *(Builder's call: the alternatives were refusing
    `make_candidates` or changing which groups supersede. Both change existing offer behaviour.)*
- In a revision, the tab identity is the draft id:
  - A candidate of the old group that is not in the new group and is still `open` becomes `withdrawn`: a grey,
    read-only tab.
  - A candidate whose draft id is in the new group keeps its tab and its session, whatever its status was
    (`open`, `rejected` or `withdrawn`). Its `group` and draft are replaced, its status goes back to `open` and its
    `turnsUsed` resets to 0. A per-candidate line says `<name> was re-offered by Hania.` So the developer cannot
    undo a reject, but Hania can re-offer the candidate when he asks.
  - `rejected` tabs that are not re-offered stay rejected and grey.
- **Hania keeps ids on purpose.** The `make_candidates` tool description gains one sentence: "When revising a
  candidate the developer interviewed, keep its `id`, so the interview continues with it; give a new id to a new
  candidate." The rejection note names the draft id (below). Her Duties are not used for this. *(Builder's call.)*
- When every candidate of the current group is `rejected`, the recruitment stays `open`. The tab area shows: all
  rejected; reply to Hania with changes (`edit` on the offer card), or `discard`.
- **Hania hears the outcome.** Every reject adds a note to Hania's own direct-channel queue:
  `[IV-001] The developer rejected <name> (id <draft id>): <reason or "no reason given">.` The note does not wake her. It arrives
  with her next turn, so a revision request reaches her with the interview's verdicts.
- **Discard** of the current group closes the recruitment (`closed`) with a line `Offer discarded.`

### Hire

- `POST /api/interviews/<id> { action: 'hire', candidate }`. The candidate must be `open` and in the current
  pending group. It calls the existing `hireCandidate(group, draft)`, which writes the file, never overwrites, and
  reopens on failure. On success:
  - the candidate becomes `hired`, every other `open` candidate becomes `rejected`, and the recruitment becomes
    `hired`;
  - **the session carries over.** A new `SessionMap.copy(from, to)` copies `<draft>::iv-NNN` to
    `<draft>::dm-<draft>`, so the hired persona's first direct turn resumes the interview. Both run in `repoRoot`,
    so the CLI finds the session. That first direct turn uses the normal system prompt and the persona's full
    tools.
  - The existing "Hired … commit it …" line still goes to Hania's channel, and a line goes to the recruitment.
- If `hireCandidate` throws, the recruitment is unchanged and the error goes back to the UI, as today.
- The offer API stops hiring: `POST /api/offers/<id>` accepts `interview` (opens or returns the recruitment) and
  `discard`. `hire` returns 400 with the message "hire from the interview".

### Reject

- `POST /api/interviews/<id> { action: 'reject', candidate, reason? }`. The reason is optional, a single line of at
  most 300 characters. A rejected tab is read-only, and there is no "undo" button. Only a re-offer from Hania
  reopens it.
- A hire or reject while that candidate's turn is running returns 409. *(Builder's call.)*

### Hania's duties

Hand edit, appended to her Duties and keeping the existing text verbatim (approval of this doc approves it):

> When the developer rejects interviewed candidates, revises the group with `make_candidates` using the reasons
> the rejection notes give.

### UI

- `OfferGroupCard`: removes the per-candidate `hire` buttons and adds an `interview` button. Once a recruitment
  exists, the button reads `open IV-NNN`.
- New "recruitment" section in `ChannelList` and a recruitment view in `Chat`: tab strip, thread filtered to the
  tab (plus recruitment-wide lines), composer bound to the tab, `reject` (with an optional reason) and `hire`.
- A candidate's author name is resolved from the recruitment's drafts, since the draft id is not in `personas`.
- The `iv-` channel is valid for the log and unread routes, and counts toward unread like `fb-`/`sc-`.

### Failure handling

- A candidate turn that fails posts a system line in its tab, as other turns do.
- A message to a `rejected`, `withdrawn` or `hired` tab, a capped tab, or a recruitment that is not `open`
  returns 409. So does a message to a candidate whose draft keeps no read-only tool.
- A restart keeps everything: recruitments, logs and sessions are on disk.

## Rejected alternatives

- **Tasks in a scratch worktree with the draft's full tools.** This is a real test of edits and test runs, but
  each interview has to create and clean up a git worktree of a large repo, and costs more. The developer rarely
  goes that low-level.
- **One channel per candidate.** Comparing answers means switching between channels.
- **A real channel per candidate grouped as tabs (approach B).** It multiplies channel validation, unread and
  in-flight bookkeeping, and the recruitment would have to add up status across channels.
- **A temporary persona file during the interview.** It breaks "code never writes `personas/*.md` before a hire".
- **A new recruitment per revised offer.** The developer wants one recruitment per role, with the whole history in
  one place.

## Out of scope

- Repeating the developer's earlier questions to another candidate automatically. He can paste them.
- Hania taking part in or summarising the interview.
- Changing a candidate's draft during the interview. Only Hania revises, through a new group.
- Interviewing for a retrain or a clone outside an offer card.
