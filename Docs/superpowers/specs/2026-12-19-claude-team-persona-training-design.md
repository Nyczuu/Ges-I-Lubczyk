# Claude team: persona training — design

**Date:** 2026-12-19
**Status:** SHIPPED AS DESIGNED — see `tools/claude-team/src/team/training-desk.ts`, `src/training/` (limits and card
validation), `src/state/training.ts` and `ui/src/components/TrainingCard.tsx`; plan in
`Docs/superpowers/plans/2026-12-19-claude-team-persona-training.md`.

## Problem

The developer wants to grow an existing persona: give it a new function (something it now does, and when) and the
skills or tools that function needs, without hiring someone new. HR must guard the size of the role: past some
point an extension is really a new role, and the right answer is recruitment.

What exists today does not cover this:

- **Skill scouting** (`sc-NNN`, `src/team/scouting-desk.ts`) has the right crew (Hania as HR, Rafał as R&D, Marta as
  AI Engineer), but its card only appends `uses` entries. It cannot add a function to `Duties`, cannot add tools,
  and nobody asks whether the persona is growing too big.
- **Gap review's `retrain` card** changes `specialty` and appends `uses`, but only for gaps the rules detect, never
  for a request from the developer, and with no size check either.
- **Feedback sessions** (`fb-NNN`) can replace `Duties` text, but they correct behaviour; they do not research skills
  and have no size check.
- **Tools** are only granted permanently at hire. `request_approval` grants are per persona and per channel.

## Decisions

### Shape (approach A, chosen by the developer)

A new session kind, **training**: channel `tr-NNN`, key `TR-NNN`, one persona per session. It is built on the
scouting code (routing, member checks, R&D and AI Engineer tools, trust badges, the item validator) but is its own
desk, its own state file and its own card. Skill scouting stays exactly as it is.

### Who takes part

- **Hania (HR)** runs it and posts the card. HR cannot be the subject (as in feedback sessions).
- **Rafał (R&D)** searches for skills when the function needs any. Hania may skip him.
- **Marta (AI Engineer)** checks every skill (overlap and source review, as in scouting) and every new tool.
- **The persona's team lead** (the `lead` of the persona's team in `teams.yml`) judges whether the new function fits
  the persona's specialization context. When the persona has no team, its team has no lead, or the persona is its own
  team's lead, the developer is asked instead. When the lead is already a member by role (Marta for Rafał), she plays
  both parts.
- **The developer** decides the card.
- The persona being trained is not a member; Hania may read its profile with `read_profile`.

Persona turns per session are capped at 30.

### The specialization context is `specialty`

No new concept. The lead's job is to judge the new function against the persona's existing `specialty` field (one
line, up to 120 characters) with one lead-only tool, `record_fit`:

- `fits` — the function is inside the current specialty.
- `sharpen` — it fits once the specialty is restated; the call carries the new `specialty` (still the same role and
  team). The new specialty goes on the card.
- `outside` — it belongs to a different specialty. Training cannot continue; Hania must recommend recruitment.

Each verdict carries a reason (up to 300 characters). A later `record_fit` replaces the earlier one. For the case
with no separate lead, see the calls settled after the builder check, below.

### Hard limits (checked by code)

The card is refused, with an error naming the limit and the words `recruit instead`, when the persona after the
change would exceed any of:

| Limit | Value |
|---|---|
| `Duties` text | 1500 characters (the existing `SECTION_LIMITS.duties`) |
| `uses` entries | 10 |
| tools added by one training | 3 |
| tools in total | 16 |

Every new tool must also pass the hiring check, `validateToolRequest(tool, { hiring: true, holder })`: no network
tools, Bash only with a command pattern, file tools only with repo-relative patterns, no refused git commands.
`WebSearch` and `WebFetch` are never granted by training. A tool the persona already holds is not counted.

Limits are checked when Hania posts the card and again on apply, against the persona file as it is then.

### HR judgement under the limits

Below the limits, Hania still decides whether this is an extension or a new role, and writes one line on the card
saying why (up to 300 characters). Her duties get one appended sentence about training; her existing text stays
verbatim.

### Outcomes

Hania ends a session with exactly one of:

- **`propose_training`** — the training card (below). A new card supersedes the pending one.
- **`recommend_recruit`** — a recruit card: the reason, and the role, team and specialty to recruit for. Required when
  the lead recorded `outside` or a hard limit refused the training card. Its **recruit** button works like the gap card's
  recruit: it asks Hania for candidates with `make_candidates` built from the card. Unlike the gap card it does not
  link the resulting offer: offers land in `dm-<hr>`, where a recruited gap card already claims the next offer, and one
  offer cannot answer two cards. From the offer the developer opens the recruitment interview (`iv-NNN`, merged in PR #16) as usual.
  **dismiss** closes it.
- **`close_training`** — `No change: <reason>`, when nothing should change.

A posted card is the developer's to decide; Hania cannot close a session with a pending card.

### The training card

One card, decided as a whole (a function is a unit: its duty text without its tools makes no sense):

- **Function** — the sentences appended to `Duties` (up to 400 characters). They are inserted before the
  `Handoff contract:` paragraph when there is one, otherwise at the end. Existing `Duties` text is never rewritten.
- **Skills** — `uses` entries, each with what it adds, why, overlap result and trust badge, validated exactly like
  scouting items (only `installed`, `known marketplace` or `reviewed third party`).
- **Tools** — new tool entries, shown in their own highlighted section, each with a reason and Marta's verdict. A tool
  without Marta's `ok` (a new AI Engineer tool, `review_tool { tool, verdict: ok|reject, notes }`) is refused.
- **Specialty** — only when the lead recorded `sharpen`.
- **Fit** — the lead's verdict and reason, and Hania's extension-not-new-role line.
- The limit usage after the change (`uses 7/10`, `tools 9/16 (+2)`, `duties 1210/1500`).

**apply** writes, in order: specialty, the `Duties` addition, the `uses` entries, the tools. Each is logged in the
profile's change log credited to `training TR-NNN`, and the channel says `<file> changed; commit it.` If a step
fails, earlier steps stay written and the card stays pending with the error naming the step (as feedback cards do).
**edit** is a reply to Hania in the channel; her revised card supersedes the old one. **drop** closes the session and
touches nothing.

Install commands for skills follow the scouting rules: the backend builds them, the team never installs.

### Starting a session

- From a persona's profile: a `train` field (what the persona should learn, 1-1000 characters) and a `start training`
  button; while a session is open, the field links to it.
- `POST /api/training {"persona":"<id>","request":"..."}`.
- Hania, from `dm-hania`, with `start_training`.

A persona has at most one live training session. The session needs one HR, one R&D and one AI Engineer persona.

### Routing and visibility

As in scouting: your messages go to Hania unless they answer an open question or start with `@<member-id>`; only HR
addresses you; questions to you show in Needs you and are mirrored into `dm-hania`. Pending training and recruit
cards show in the Team Health "Needs you" queue and put the waiting dot on Hania's row. State lives in
`<state>/training/` (sessions and cards).

### Backend never commits

Commit the changed persona file, as after feedback, scouting and hiring.

### Calls settled after the builder check (designer's calls, not the developer's)

- **Writing tools.** Persona files carry tools as one flow line, `tools: [...]`, written by hiring's
  `renderPersonaFile` (`src/hr/offer.ts`). Apply rewrites that line with the same quoting, skips a tool already held
  (exact string), and refuses any other layout with `UnsupportedLayout`, like the other persona writers.
- **Web-reading personas.** A persona holding `WebSearch` or `WebFetch` (R&D) can be trained in function and skills,
  but a card adding any tool for it is refused with the existing message `<name> reads the web and gets no other
  tools`. That is a hard rule, not a size limit, so the refusal does not say `recruit instead`.
- **Counting `Duties`.** The 1500-character limit applies to the whole `Duties` section as it would be written,
  separator included. The addition goes in as its own paragraph before the first paragraph that starts with
  `Handoff contract:`; with none, at the end. Hania's appended training sentence is a one-off hand edit made while
  building this, not something each session writes.
- **Overlap with feedback.** A feedback card replaces `Duties` text, so it could erase a training addition written
  meanwhile. Training cannot start while the persona has an open feedback session, and a feedback session cannot
  start while the persona has a live training session. Scouting only appends `uses` and can run alongside.
- **No lead to judge fit.** When the developer is the judge, nobody calls `record_fit`: the card shows `Fit: no
  separate team lead; applying confirms the function fits`, and Hania may still propose a sharpened `specialty` on the
  card. This keeps Hania from recording an answer on the developer's behalf.
- **Who may call `record_fit`.** Whoever is the persona's team lead, by persona id, whatever their role: Marta judging
  for Rafał, Hania judging for another HR persona.
- **Tool review binding.** `review_tool` is keyed by the exact tool string within the session. A card tool must match
  a reviewed `ok` string exactly; a changed pattern needs a new review.

## Changes made while building

- A refusal for a fourth tool comes from the hard limit (`tools added would be 4 of 3; recruit instead`), not from a
  shape rule on the list, so it says `recruit instead` like every other limit.
- Apply skips the `Duties` addition when the file already holds it, so a retry after a later step failed does not add
  it twice.
- Rewriting the `tools: [...]` line re-quotes every entry the way hiring writes it (bare words plain, anything else
  double-quoted); the quoting helper is now shared with hiring.
- A recruited recruit card also posts `Recruiting instead: <hr> posts candidates in dm-<hr>.` in the training channel.

## Rejected alternatives

- **Extend skill scouting** with an optional "new function" field. Scouting runs for up to 6 personas at once, so the
  lead, the limits and the card would branch per persona; the card becomes unreadable.
- **Zero new tools.** The developer wants training to be able to grant tools, under a hard cap and the hiring check.
- **Only Hania's judgement, no hard limits.** An LLM tends to agree; personas would grow without bound.
- **Always Tomek (TechLead) as the fit judge.** He cannot judge HR, QA or AI functions; the persona's own team lead
  can.

## Out of scope

- Gap review's `retrain` card keeps working as it does; it is not routed through training.
- Removing a function, skill or tool from a persona (that is a feedback session).
- Testing the persona on a task after training.
- The team brainstorming session (a separate design).
