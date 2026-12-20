# Claude team: interview brief — design

**Date:** 2026-12-20
**Status:** SHIPPED AS DESIGNED — see `tools/claude-team/src/prompt.ts` (`buildInterviewPrompt`),
`src/team/interview-desk.ts` (`briefing`), `src/hr/offer.ts` and `src/mcp/server.ts` (`make_candidates`) for current
behavior; this doc will not be kept in sync with them.

Follow-up to `2026-12-19-claude-team-recruitment-interview-design.md`.

## Problem

In the first real recruitment (IV-001, Test Architect) the candidates did not know what the interview was about:

- They never saw why the team was hiring. The developer had discussed the role with Hania and pasted R&D's research
  into her channel, but the candidate's prompt carried only its own Character and Duties. The offer's stored
  `request` is the developer's last message, cut to 300 characters. Asked whether it had seen the original
  requirements, one candidate said yes and reconstructed them from its Duties.
- They did not know what the interview was for. All three answered the first question with a full implementation
  plan, file lists and "questions I need answered before I finish", as if already hired. The developer had to tell
  each of them that he wanted a high-level answer showing they understood the goal.
- They did not know their own pitch or that other candidates covered other scopes, so the narrow candidates were
  asked about the whole role without knowing they were narrow by design.
- They did not know the turn cap, and their long first answers used up turns.

## Decisions

- **Hania writes a brief.** `make_candidates` takes a required `brief` (1 to 2000 characters, may span lines): why
  the team hires the role, the problem it solves, what success looks like and the facts the developer gave, from the
  whole conversation. The tool description says every candidate reads it before its interview. It is stored as
  `OfferGroup.brief`.
- **Optional in the backend.** `validateCandidates` checks `brief` only when present (`group: brief ...`), because a
  hire revalidates the stored group and offers made before this change have none. The MCP tool's schema is what makes
  it required for Hania.
- **The candidate's Interview section** (`buildInterviewPrompt`) now carries, in order: the recruitment key and "not
  hired yet"; the brief, from the candidate's own offer group; how HR offered it (its pitch and specialty); the other
  candidates of that group, with name and pitch; what the developer wants to learn (whether it understands the goal
  and how it would approach it within its scope, at the depth asked, no file lists or full plans unless asked, and to
  say when a question is outside its scope); the rules (read-only, a diff only when asked for a code change, no team,
  at most `INTERVIEW_TURN_CAP` turns, the conversation continues in its direct channel if hired). Parts with no data
  are left out.
- **The offer card shows the brief** above the candidates, so the developer sees what the candidates are told.
  *(Builder's call.)*
- **Hania's Duties are unchanged.** The tool description carries the rule, as with keeping draft ids in a revision.
  *(Builder's call.)*
- `OfferGroup.request` is unchanged.

## Rejected alternatives

- **Pass Hania's raw channel history to the candidate.** Noisy and long: it includes forwards, research dumps and
  Hania's own questions, and it costs every candidate turn.
- **The developer writes the brief when opening the interview.** Extra work for the developer, who already
  explained the role to Hania.
- **Leave out the other candidates.** Without them a narrow candidate cannot tell that its narrow scope is by design.

## Out of scope

- Changing how Hania gathers requirements.
- A brief for a revised offer that differs from the first: each group carries its own, and a candidate reads its
  current group's.
