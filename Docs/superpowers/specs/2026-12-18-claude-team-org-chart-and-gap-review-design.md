# Claude team: org chart and HR gap review — design

**Date:** 2026-12-18
**Status:** SHIPPED AS DESIGNED — see tools/claude-team/src/teams.ts, src/org/gaps.ts, src/state/gaps.ts, src/team/gap-desk.ts and ui/src/components/OrgChart.tsx for current behavior; this doc will not be kept in sync with them.

## Problem

The claude-team messenger (`tools/claude-team/`, see
[2026-12-16-claude-team-messenger-design.md](2026-12-16-claude-team-messenger-design.md)) treats the team as a flat
list of nine personas. A persona has a `role` and nothing else: no team, no reporting line, no specialty. Two needs
follow from that, both raised by the developer while thinking about what the team needs for further work:

1. **No picture of the organisation.** There is no page that shows the departments, who leads each, and who reports
   to whom. The developer plans six departments (HR, AI, Engineering, Product, Analytics, QA); today Analytics has
   nobody, and nothing shows that.
2. **HR only hires when asked.** Hania (HR) builds 2-3 candidates when the developer describes a role in `dm-hania`.
   She never notices on her own that a team is empty, that someone is overloaded, that a kind of knowledge keeps
   escalating to the developer, or that a skill in the harness has no persona using it. She also has no way to propose
   a second, differently specialised profile of a role that already exists (the developer's example: two .NET backend
   developers, one built for DDD specs, one for performance optimisation).

## Intent and goals

- **See the organisation at a glance**: departments, their lead, their members with role and specialty, and the gaps,
  on one page of the messenger.
- **HR acts on gaps without being asked**, at a bounded cost: when the backend detects a new gap, Hania gets one turn
  to turn it into a concrete proposal the developer can accept or dismiss.
- **Specialisation is a first-class attribute**, so the team can hold several personas of one role with different
  specialties, and the PM can pick the right one.
- **Grounded proposals**: every gap and every proposal cites the number that makes it a gap.

### Non-goals (for now)

- No routing change. There is one PM; tickets are still opened by the PM and personas are still called by id. Routing
  by team or specialty is decided when product teams are split further (developer's call).
- No multi-PM, multi-HR or multi-AI-Engineer support: code that picks "the" persona of a role (`find(role === ...)`)
  stays as it is, so those roles stay one person each.
- No UI for creating, renaming or deleting teams; the team list is a hand-edited file in v1.

### Anti-goals (would make it a failure even if it technically works)

- Hania burning turns on a timer, or re-proposing a gap the developer already dismissed when nothing changed.
- Hania changing turn caps, limits or compaction: that is the AI Engineer's (Marta's) job, from the same stats.
- Any persona file written without the developer pressing a button (hire, apply, or a profile edit).
- Specialists added by default "because more specialised is better". Specialisation costs handoffs and turns; it is
  proposed only when the data shows a repeated need.

## Constraints

- Everything from the messenger design still holds: Node ≥24 with TS type stripping, `npm test`, `npm run typecheck`,
  `npm run ui:build`; the backend never commits; tests and smokes never write the real `personas/*.md`,
  `Docs/knowledge-base` or `~/.claude-team`; personas never install plugins; repo artefacts in English.
- Persona files and the new team file are committed by the developer; the backend only says what changed.
- YAML is parsed with the `yaml` package already used by `src/personas.ts`; no new dependencies.

## Approaches considered

- **A. Rules in the backend, Hania only on demand.** The backend computes gaps and flags them on the chart; a
  "Recruit" button opens `dm-hania` with a prefilled request. Zero turn cost and deterministic, but HR never acts on
  its own.
- **B. Hania reviews by herself** (on a schedule or after each ticket) by reading roster, stats and logs. Catches gaps
  no rule knows, but every review costs turns, results vary run to run, and it is hard to test.
- **C. Rules detect, Hania responds (chosen).** Everything in A, plus: when a rule finds a **new** gap, Hania gets one
  turn and posts a gap card with a proposal. Cost grows with the number of new gaps, not with time, and rules stay
  testable. The developer picked C.

## Design

### Data model

**Team file.** `<personas-dir>/teams.yml` (next to the persona files, committed like them):

```yaml
teams:
  - id: product
    name: Product
    lead: piotr
  - id: engineering
    name: Engineering
    lead: tomek
  - id: ai
    name: AI
    lead: marta
  - id: qa
    name: QA
    lead: kasia
  - id: hr
    name: HR
    lead: hania
  - id: analytics
    name: Analytics
```

`id` is lowercase `[a-z0-9-]{1,30}`, `name` up to 40 characters, `lead` an optional persona id. A missing file means
no teams (the chart shows every persona under "No team"). A file that does not parse is logged and treated as missing;
the backend never rewrites it.

**Persona frontmatter** gains two optional fields:

- `team: <team id>` — the department.
- `specialty: <one line, up to 120 characters>` — e.g. `.NET backend, DDD and aggregate design`.

**Reporting lines are derived, not stored**: a member reports to their team's lead; a lead reports to the developer;
a persona in a team without a lead, or with no team, reports to the developer. No `reportsTo` field.

**Initial assignment** (the implementation sets these by hand in the nine persona files and writes `teams.yml`):

| Team | Lead | Members |
|---|---|---|
| Product | Piotr (PM) | Ola (PO) |
| Engineering | Tomek (TechLead) | Ada (Architect), Bartek (Developer) |
| AI | Marta (AI Engineer) | Rafał (R&D) |
| QA | Kasia (QA) | — |
| HR | Hania (HR) | — |
| Analytics | — | — (empty) |

Specialties start empty; the developer or a gap card fills them in.

### Where team and specialty show up

- **Roster in every prompt** (`src/prompt.ts`): `- bartek: Bartek, Developer, Engineering (.NET backend, DDD)`. This
  is what lets the PM choose between two personas of one role without any routing change.
- **Profile**: team and specialty shown and editable through the existing profile edit (validated: team must exist in
  `teams.yml`; specialty single line ≤120). Changes land in the profile's change log like other knobs.
- **Hiring** (`make_candidates`): a candidate draft gains `team` (required, must exist) and `specialty` (optional).
  Two candidates of the same role may now differ by specialty. A hire writes both fields. A clone keeps role and team
  and asks Hania for a different specialty.

### Org chart page

Lives in the existing **team** view of the rail. With no profile selected the main pane shows the chart; selecting a
person opens their profile as today.

```
                         You (developer)
   ┌───────────┬────────────┬──────┴──────┬───────────┬──────────┐
 Product    Engineering     AI           QA          HR       Analytics
 Piotr PM ★ Tomek TL ★    Marta AIE ★  Kasia QA ★  Hania ★    ┄ empty ┄
 Ola PO     Ada Arch      Rafał R&D
            Bartek Dev
```

- One box per team: name, lead (marked), members with role and specialty, and a "No team" box when needed.
- An empty team is drawn dashed with an `empty` badge.
- A gap shows as a badge on its team or person; the badge links to its gap card in `dm-hania` (or says "no HR
  persona" when there is none).
- Keyboard-first like the rest of the UI: arrow keys move between people, Enter opens the profile.
- Data: `GET /api/org` → `{ teams: [{ id, name, lead?, members: [personaId] }], noTeam: [personaId], gaps: [Gap] }`.

### Gap rules

Detection is pure backend code over personas, `teams.yml`, tickets, channel logs and the skill catalog. Each gap has
a stable `key`, a `kind`, an integer `measure` and a human-readable `detail` that contains the measure.

**Gaps that wake Hania:**

| Kind | Key | Fires when | Measure |
|---|---|---|---|
| empty team | `empty-team:<team>` | a team in `teams.yml` has no persona | 0 (fires once; see Dismissal) |
| overload | `overload:<persona>` | the persona is a member of at least `maxActiveTickets` tickets with status `open`, `ready-for-gate` or `held` | that ticket count |
| escalations | `escalations:<team>` | ticket-channel questions rerouted to the developer number ≥3 in the last 30 days, counted against the team of the persona in `escalatedFrom` (the one who was asked and could not settle it in two rounds — the team that lacked the answer) | that count |
| unowned skills | `skills-unowned` | a skill or agent in this repo's `.claude/skills/*/SKILL.md` or `.claude/agents/*.md` is named by no persona's `uses` | number of unowned entries |

"Named" for unowned skills means an exact `uses` entry equal to the name, `.claude/skills/<name>`,
`.claude/skills/<name>/SKILL.md`, `.claude/agents/<name>` or `.claude/agents/<name>.md`. Directory pointers
(`.claude/skills`) and globs (`*-check skills`) do not count — HR and the AI Engineer point at the whole folder for
research, and that must not mark everything owned. Hania judges in her turn whether a glob-covered skill is a real
gap. Plugin skills are not part of this rule. Escalations in feedback (`fb-*`) and scouting sessions do not count:
they are process questions, not missing knowledge.

**Gaps shown on the chart only** (no Hania turn): a team with exactly one persona (`single:<team>`, no backup), a team
with members but no lead (`no-lead:<team>`), a persona with no team or a team id not in `teams.yml`
(`no-team:<persona>`), a `lead` that is not a member of its team (`lead-outside:<team>`).

**When detection runs:** at startup, and debounced (5 s) after a hire, a profile edit, a feedback card apply, a gap
card apply, a ticket being opened or changing status or members, and an escalation. Also on every `GET /api/org`.

### Gap state and dismissal

`<state-dir>/gaps.json` holds one record per key: `{ id: 'G-NNN', key, kind, measure, detail, firstSeen, status:
'open' | 'proposed' | 'dismissed' | 'resolved', dismissedAt?, dismissedMeasure?, reason?, cardId? }`.

- A key detected for the first time, or detected again after it was `resolved`, is **new**.
- A key no longer detected becomes `resolved`.
- A `dismissed` gap stays dismissed while detected, unless its measure rises above `dismissedMeasure`; then it is new
  again. (An empty team therefore never comes back after dismissal unless it first gets a member and later empties.)
- A `proposed` gap is not re-offered while its card is pending, even if its measure rises; the card's detail is
  refreshed to the current measure.
- There is no baseline pass: the first start (no `gaps.json`) treats every detected gap as new and wakes Hania once,
  batched, within the daily cap. With today's repo that is the empty Analytics team and the unowned-skills gap.

### Hania's gap turn

- New gaps from one detection pass are batched into **one** turn for the HR persona in `dm-hania`, input
  `[gap review] ...` listing each gap's id, kind, detail and data: for escalations, up to the last 5 escalated question
  texts; for unowned skills, the list of names with their one-line descriptions; for overload, the persona's tickets.
- A new team setting `gapTurnsPerDay` (integer 0-20, default 3, CLI flag `--gap-turns-per-day`) caps these turns per
  local calendar day; `0` means rules only (approach A). The day and its count are persisted in `gaps.json`, so a
  restart does not reset the cap. Gaps found when the cap is reached stay `open` and go into the next allowed turn.
- No HR persona, or HR busy in a turn: the gaps stay `open` and wait for the next pass.
- **No new read access.** Hania works from what the `[gap review]` input carries (the data listed above, plus the
  roster with teams and specialties) and from `list_skills`, which she already has. She does not get `read_stats` or
  read access to ticket channels she is not a member of; `canRead` and `teamTools` are unchanged for her.
- She must answer each gap with exactly one of two new MCP tools (HR only, backend-enforced):
  - `propose_gap` — posts a gap card (below); the gap becomes `proposed`.
  - `close_gap` — `{ gap, reason }` (reason ≤300 characters): not a real gap; the gap becomes `dismissed` with the
    reason, posted as a status line.
  A gap she leaves unanswered stays `open` and is offered again in the next turn.

### Gap card

Posted by `propose_gap` in `dm-hania` (`kind: 'gap'` message with `gapCardId`), stored in `<state-dir>/gap-cards.json`.

- Fields: the gap id and detail; `proposal: 'hire' | 'retrain'`; `role`; `team`; `specialty` (≤120); for `retrain`,
  the `persona`; `uses` suggestions (each with a one-line reason, same rules as hiring); `why` (single line ≤300 that
  must contain the gap's measure, as the AI Engineer's cards must cite their number).
- **`hire`** — a new persona: a new role, or a second profile of an existing role with a different specialty.
  Action **recruit** enqueues Hania a hiring request in `dm-hania` built from the card (role, team, specialty, uses);
  she answers with `make_candidates` as today, and the card links the resulting offer.
- **`retrain`** — change an existing persona's specialty and add `uses` entries. Action **apply** writes `specialty`
  and appends the `uses` entries through the existing persona-edit helpers, credited in the change log to
  `gap G-NNN`; the channel says `<file> changed; commit it.`
- Action **dismiss** on either kind closes the card and dismisses the gap (`dismissedMeasure` = current measure).
- A new `propose_gap` for a gap that already has a pending card supersedes it, as revised offers do.
- API: `GET /api/gaps?status=...`, `POST /api/gaps/cards/<id> { "action": "recruit" | "apply" | "dismiss" }`.

### Hania's duties

`personas/hania.md` Duties gain one sentence (the implementation edits it by hand; code never writes it): she runs gap
reviews — answers each gap with `propose_gap` or `close_gap`, proposes specialists only when the data shows a repeated
need, and never proposes cap, limit or compaction changes (the AI Engineer's).

### Failure handling

- `teams.yml` invalid: logged once, treated as missing, chart shows a warning line; nothing is rewritten.
- A persona's `team` not in `teams.yml`: persona loads, shown under "No team" with the `no-team` flag.
- `gaps.json` / `gap-cards.json` unreadable: same pattern as the stats store (move aside on parse error, read-only on
  other errors, never overwrite what could not be read).
- Apply on a retrain card fails mid-way: earlier steps stay written and logged, the card stays pending, the error names
  the failed step (same rule as the feedback change card).
- Recruit when HR no longer exists: refused with an error; the card stays pending.

## Calls made while writing this (developer to check)

- Reporting lines are derived from the team lead instead of a per-persona `reportsTo` field (one source of truth; the
  conversation first mentioned a `reportsTo` field).
- The chart lives in the existing team view rather than a new rail entry.
- Rafał (R&D) is in AI, not Engineering, because he works with Marta on skill scouting.
- Thresholds: escalations ≥3 in 30 days; overload at `maxActiveTickets`; daily turn cap default 3. To be tuned after
  the first real tickets — the team has not done one yet.
- Single-member teams, missing leads and unknown teams are chart-only flags, not Hania turns.
- Teams are edited by hand in `teams.yml` in v1.
- Escalations count against the team of the persona who was asked and could not answer (`escalatedFrom`), and only in
  ticket channels.
- Hania gets no new read access: the gap review input carries the data she needs.
- First start has no baseline: existing gaps (empty Analytics, unowned skills) wake Hania once.
- The daily turn counter is persisted, local time; a proposed gap is not re-offered while its card is pending.

## What is left to the builder

- Chart layout and styling within the existing theme tokens and keyboard model.
- How the debounced detection is wired into the existing router/desk events.
- Exact field limits not pinned above, following the hiring and feedback cards' conventions.

## Out of scope

- Routing tickets by team or specialty, and several PMs, HRs or AI Engineers.
- UI to create, rename or delete teams.
- Gap rules over plugin skills, run costs, or ticket outcomes (revisit after real tickets).
- Hania proposing to merge or remove underused personas.
