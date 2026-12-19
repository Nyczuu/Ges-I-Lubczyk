# Claude team: Team Health view — design

**Date:** 2026-12-19
**Status:** SHIPPED AS DESIGNED — see `tools/claude-team/src/team/health.ts`, `src/state/stats.ts` and `ui/src/components/Health.tsx` for current behavior; this doc will not be kept in sync with them.

## Problem

The board (`ui/src/components/Board.tsx`) is the engineering funnel: spec → refine → plan → build → review →
draft pr. It also offers a filter chip for every persona, so Hania (HR), Marta (AI Engineer) and Rafał (R&D) get
chips that always show an empty board: they are never members of a ticket.

Their work exists but is scattered. Offers, feedback sessions (`FB-`), skill scouting sessions (`SC-`), gap cards,
memory and tuning cards (`MC-`/`TC-`) and skill reviews live in the chat list groups, the inbox, and cards inside
chats. Nothing answers the question the developer actually has about the non-ticket side of his team: **is each
persona well-tuned, and what does the team need from me?**

All three brainstorm perspectives agreed that HR and AI work is not a funnel. It is decisions waiting on the
developer, short sessions in flight, and personas whose health drifts. A kanban would invent stages and leave most
columns empty. The developer chose the AI lead's concept in full, trends and cost included.

The code was checked before this doc. Three things the concept needs do not exist yet:

1. **No cost per persona turn.** `src/claude/stream.ts` parses `total_cost_usd` into the `result` event, but
   `RunResult` (`src/claude/runner.ts`) drops it and nothing stores it. Run files (`RunStore`) come from the
   ticket pipeline's observer, so HR and AI turns have no cost anywhere.
2. **No dates in the stats.** `PersonaStatsRecord` (`src/state/stats.ts`, file `stats.json`) holds all-time
   counters only, so there is nothing to window (7d/30d) or trend.
3. **No review request for Marta.** She reviews memory and tuning "on request", which today means the developer
   writing to her by hand.

## Decisions

### Where it lives

A new rail view, **health**, between board and team, with the `g h` chord beside the existing `g b`, `g i` and
`g s`. The rail dot stays the inbox's alone. The board stays the engineering funnel.

**Board, same change.** The board's person chips list only personas who are members of at least one ticket in
the UI state, whatever its status, so the always-empty HR and AI chips disappear. `all` and `waits on me` stay.
If the active chip disappears, the filter resets to `all`.

### The screen

```
TEAM HEALTH   [7d] 30d all     cost $41.20 ▲12%     compactAt 60k*  ticketTurnCap 40     * overridden
NEEDS YOU (4)
 TC-002 tuning  kasia  turnsPerTask 30->20 (3 stops)      [a]pply [s]kip [o]pen
 MC-004 memory  tomek  merge 3 agreements -> 1 rule        [a] [s] [o]
 SC-003 skills  hania  2 of 5 suggestions pending          [o]
 GC-001 gap     qa     escalations (6)                     [o]
ENGINEERING ─────────────────────────────────────────── lead tomek
 tomek   opus/high   turns 212 ▁▃▅▇  $/turn 0.42  compact 14  reask 9!  capstop 3!  agree 31  tuned 2d
 ada     opus/high   turns  40 ▁▁▃▂  $/turn 0.38  compact  2  reask 1   capstop 0   agree  8  tuned --
HR ──────────────────────────────────────────────────── lead hania
 hania   sonnet/med  turns  18 ▁▂▁▁  $/turn 0.12  ...
ANALYTICS ───────────────────────────────── no lead · empty team
> tomek: reask 9 vs team median 2
  last re-asked: "which migration timestamp…" (EP-12, 2d) · "where does the seed…" (EP-12, 2d)
  agreements 31 (7 near-duplicates) · changes: turnsPerTask 40->30 (TC-001, 5d)
  cost 7d $8.90 over 21 turns · model opus · effort high
```

**Top bar.** Window toggle (7d, 30d, all), total cost in the window with the change against the previous window
of the same length (no change shown in `all`, which has no previous window), and the team settings from `SettingsStore`, starred where `overrideNotes()` reports an
override.

**NEEDS YOU.** Every HR and AI item that waits on the developer, newest first:
- pending `AieCard`s (memory and tuning), one line per card;
- pending `SuggestionCard`s with at least one pending item;
- pending `GapCard`s;
- pending `OfferGroup`s and pending `ChangeProposal`s (feedback change cards).

These are the same items the inbox shows; the inbox does not change. Health is the one place that shows them
next to the persona they are about.

**The table.** One row per persona, grouped by team in `teams.yml` order, team header showing the lead. A team
with an open gap (`empty-team`, `no-lead`, `lead-outside`) shows it in its header. Personas with no team come
last under "no team". Columns:

| Column | Source | In the `all` window |
|---|---|---|
| model/effort | `Persona.model`, `Persona.effort` | same |
| turns + sparkline | daily rows (new) | all-time counter, no sparkline |
| $/turn | daily rows (new): window cost ÷ turns with a recorded cost | all-time `costUsd` ÷ `costed` (new counters) |
| compact | daily rows (new) | all-time counter |
| reask | daily rows (new) | all-time counter |
| capstop | daily rows (new): cap stops + turns-per-task stops | all-time counters summed |
| agree | `AgreementStore`, current count | same |
| tuned | latest `Change` for the persona (`changes.list(persona)`), as age | same |

**The flag `!`.** A value is flagged when it is at least twice the median of all personas with at least one turn
in the window, and, for the counts (compact, reask, capstop), at least 3; $/turn has no floor of its own. No flag when fewer than three
personas have turns in the window (the median means nothing then). A median of 0 is intended to flag a value
of 3 or more: three re-asks where everyone else has none is the signal this view exists for.

**Empty rows.** A persona with no turns in the window still has its row, with `--` in the counted columns.

**The sparkline.** Turns per day over the window (7 or 30 bars); hidden in `all`.

**The detail.** `enter` on a row expands it under the row:
- the persona's value against the team median for each flagged column;
- the last re-asked questions (up to 5) with channel and age;
- agreements: count, and how many are near-duplicates of another agreement of the same persona, using the same
  similarity as `isReask` (Jaccard ≥ 0.6 on 3+-letter words);
- the last 3 changes to the persona (from `Change`), with who made them;
- cost in the window, turns with a cost, model and effort.

### Keys

| Key | Where | Does |
|---|---|---|
| `j` / `k` | anywhere | move one cursor through NEEDS YOU lines, then table rows |
| `enter` | table row | expand or collapse the detail; the cursor stays on the row |
| `a` / `s` | AIE card line with exactly one pending item | apply or skip that item, through `POST /api/aie/cards/:id/items/:item` |
| `o` | any line or row | open the item's channel (below), or the persona's direct chat |
| `p` | table row | open the persona's profile |
| `r` | table row | ask Marta for a review (below) |
| `1` / `2` / `3` | anywhere | window 7d / 30d / all, whatever the cursor is on |

`a`/`s` on an AIE card with several pending items does nothing but say in the footer how many items wait and
that `o` opens the card: merges and tuning changes are decided one by one, in the card, never in bulk. An item
already decided elsewhere, or a 4xx from the endpoint, is shown in the footer and the line refreshes from state.
Cards other than AIE open with `o` only: their decisions need the full card (candidates, SBI text, items).

**What `o` opens.** Every card already names its channel: an `AieCard`, `GapCard` and `OfferGroup` its `channel`
(the author's direct chat), a `ChangeProposal` its feedback session channel (`fb-…`), a `SuggestionCard` its
scouting session channel (`sc-…`). The view jumps to the chats view on that channel and scrolls to the card.
Every persona has a direct chat (`dm-<id>`), so `o` on a row always has somewhere to go.

### New backend state

**1. Turn cost.** `RunResult` gains `costUsd?: number`, set from the `result` event. The router, where it already
calls `d.stats.turn(...)`, records the cost after the turn returns: `d.stats.cost(persona.id, costUsd)`.
- A turn's cost is recorded whether the turn succeeded or failed, as long as the result carried one; such a
  turn bumps the `costed` counter once.
- A compaction is a second run inside the same turn: its cost is added to the persona's cost, but it does not
  bump `costed` again. $/turn is therefore what a turn cost, compactions included.
- A turn without a cost (stopped, crashed, older CLI) records nothing; it still counts as a turn, which is why
  $/turn divides by `costed`, not by `turns`.
- `PersonaStatsRecord` gains all-time `costed` and `costUsd`, so the `all` window has a coherent $/turn.

**2. Daily rows.** `StatsStore` keeps, beside the all-time records, one row per persona per local day:

```ts
interface DailyStats {
  persona: string; day: string;        // 'YYYY-MM-DD', local, same localDay() as the gap store
  turns: number; costed: number; costUsd: number;
  compactions: number; reasked: number; capStops: number; turnsPerTaskStops: number;
}
```

Every existing counter method (`turn`, `compaction`, `noteQuestion` when it counts a re-ask, `capStop`,
`turnsPerTaskStop`) also bumps today's row, and `cost` adds to it. Rows older than 60 days are dropped on write.
The file stays `stats.json` (new key `daily`); a file without it reads as no daily rows. Nothing is backfilled:
the 7d and 30d windows fill up from the day this ships.

**3. Re-asked questions.** `noteQuestion` keeps, per persona, the last 5 questions it counted as re-asks:
`{ text, ticket, at }`, text cut to 200 characters. It is only ever called for ticket questions
(`src/team/delivery.ts` passes the ticket id), so `ticket` holds the ticket key, resolved at write time; the
key survives the ticket being removed. This feeds the detail.

`stats.json` keeps its single writer (the one backend process) and its read-modify-write per event; the extra
`cost` write per turn and the daily rows (at most 30 × personas small objects) do not change that.

**4. One read endpoint.** `GET /api/health?window=7d|30d|all` returns the table rows, the team groups with their
open gap kinds, the medians, the flags, the settings line and the total cost with the previous window. The
NEEDS YOU strip is built in the UI from the stores it already loads (`aieCards`, `cards`, `gapCards`, `offers`,
`proposals`), the way the inbox builds its sections. Window arithmetic and flags live in one pure function in a
new `src/team/health.ts`, tested on its own.

### Asking Marta for a review

`r` on a row posts, as the developer, into Marta's direct chat:

> Review @tomek: memory (agreements) and tuning (stats in Team Health).

and wakes her turn, exactly as if the developer had typed it. This uses the developer's existing direct-message
path, `POST /api/channels/dm-<marta>/messages` with `{ text }` (`router.send`), which posts as `you` and enqueues
her turn; if she is already working, the turn queues behind the current one like any message. No new route or
tool. The AI Engineer is found by role (`AI Engineer`); if there is none, `r` does nothing and the footer says so. Her answer is MC/TC cards, which appear in NEEDS YOU. Her duties already cover
this ("on request she reviews a persona's agreements and the team's stats"), so her persona file does not change.

## Changes made while building

- `$/turn` is flagged only when the team median is above 0 (a zero median would flag every costed persona).
- The second key of a `g` chord (`g s`, `g b`, `g i`, `g h`) never acts in the health view, so `g s` cannot also
  skip a card item.
- A candidate-group line is keyed by its first candidate's role, not the word "offer".
- The channel list is hidden in the health view, as on the board.
- The profile already had a "review agreements" message to the AI Engineer; it stays, and `r` sends the memory and
  tuning text above.
- The view refetches when persona status, settings, agreements, AI Engineer cards or the org change in the UI state.
- Daily rows are kept 60 days, not 30: the 30d window's cost change needs the 30 days before it.
- The cursor follows its item, not a position, and a held key never applies, skips, sends a review or opens; `a`/`s`/`r`
  wait for the previous request to finish.

## Rejected alternatives

- **An "upkeep" lane in the inbox** (the developer advocate's concept). Cheapest, and right for the decision
  queue alone, but the per-persona health table has no place in the inbox, and the table is the new value.
- **People desk** (the HR lead's concept): the same queue plus a per-persona ledger of feedback, scouting and gaps.
  Close to this design; the developer preferred the AI lead's health columns and trends.
- **A per-team kanban.** HR and AI items have no shared lifecycle (an offer is pending/hired/discarded, a feedback
  session open/proposed/applied/closed, a gap open/proposed/dismissed/resolved). Columns would be invented.
- **Cost from run files only.** They cover the ticket pipeline, not HR or AI turns, and not direct chats.
- **Backfilling the daily rows** from the all-time counters. There is no way to spread them over days honestly.

## Out of scope

- Any change to the inbox, the team view (org chart, profiles) or the cards themselves.
- Charts beyond one sparkline per row; history beyond 30 days.
- Editing personas or settings from this view: `p` and the settings view do that.
- Automatic reviews: Marta reviews only when the developer presses `r` or writes to her.
- Token counts per persona turn (only cost is recorded).

## Left to the builder

Exact layout widths, sparkline glyphs, how the footer shows a key's result, empty states (no daily rows yet,
no pending items), and where the health view keeps its selected window between visits.
