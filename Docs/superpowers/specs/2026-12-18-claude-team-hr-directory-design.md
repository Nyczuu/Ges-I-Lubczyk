# Claude team: HR as the team directory — design

**Date:** 2026-12-18
**Status:** SHIPPED AS DESIGNED — see `tools/claude-team/src/team/directory.ts`, `tools/claude-team/ui/src/mentions.ts` and `tools/claude-team/ui/src/components/Mentions.tsx` for current behavior; this doc will not be kept in sync with them.

## Problem

The developer does not want to remember which of the nine (and growing) personas knows what. Hania (HR) should
act as a signpost:
- she knows the company structure;
- she says who to go to for a question;
- she checks whether someone has a competence the developer asks about.

Today, she has three limits:
- Her prompt roster lists role, team and specialty, but not team leads or reporting lines.
- She could `Read` the persona files, but nothing tells her to, and reading nine files per question is slow.
- A persona's `@id` in a message is plain text, not something the developer can click.

The channel list also shows names only, so the developer cannot see roles at a glance.

## Intent, goals, non-goals

- **Goal:** ask Hania "who knows X?" or "who do I go to with Y?" in `dm-hania`. She answers with the right persona
  as a clickable `@id` and the reason (role, competence), and can answer follow-up questions about that persona
  in full.
- **Goal:** the role is shown under each name in the channel list.
- **Non-goal:** Hania forwarding the developer's question into another persona's chat. She points; the developer
  clicks and writes. The developer chose this over forwarding: it adds no turns, needs no new cross-persona
  messaging, and nobody speaks for the developer.
- **Anti-goal:** Hania inventing competences. Every claim must come from the directory data.

## Approaches

- **Prompt only.** Tell her to read `personas/*.md`. Rejected: nine file reads per question, and team leads live in
  `teams.yml`.
- **Read tools (chosen).** Two HR-only MCP tools return the data from the code we already have, in one call each.
- **Full directory in every Hania prompt.** Rejected: large, and sent with every turn, including hiring and feedback
  turns that do not need it.

## Design

**Tool `read_directory`** (HR only; backend-enforced; any channel of hers). Returns the whole organisation in one
JSON:
- teams with name, lead and members;
- each persona with id, name, role, team (id and name), specialty, who they report to (derived: the team lead, or
  the developer for a lead or a persona with no lead), the `uses` entries, and the first sentence of their Duties.

Each `uses` entry carries the catalog description where one exists (`buildSkillCatalog`; repo and plugin
entries).

**Tool `read_profile`** `{ persona }` (HR only). Everything about one persona:
- the full frontmatter: role, team, specialty, model, effort, tools, traits, `compact_focus`;
- who they report to and who reports to them;
- the full Character and Duties text;
- `uses` with descriptions;
- the accepted agreements (rule and why);
- the tickets they are a member of (key, title, status);
- their stats record.

Read-only. It shows the developer's own data to HR, which HR can already reach through `Read`; the agreements and
stats are the same values the profile page shows. An unknown persona returns 400.

**Hania's duties.** One sentence appended (hand edit of `personas/hania.md`, verbatim rule as before):

> Answers questions about who does what: uses `read_directory` (and `read_profile` for follow-ups), names the person
> as `@<id>` with the reason from their role, specialty or skills, says when nobody has the competence, and never
> claims a skill the data does not show.

**Clickable mentions (UI).** In a persona's message, any `@<id>` that names a known persona renders as a link that
opens that persona's direct channel. It is rendered as a text node plus a button; there is no HTML injection.
- It applies to every persona's messages, not only Hania's.
- The developer's own messages keep today's leading-`@` addressing behaviour.

**Role under the name (UI).** The channel list shows the role in small text (`--sub-txt`, about 11px) under each
person's name, inside the same button. In the team view, the same row shows the specialty when set.

## Calls made (developer to check)

- `read_profile` includes stats, tickets and agreements as "everything about the person"; it excludes the
  persona's chat history and the change log. Hania can read the persona's chats only where she already can, which
  is not this tool.
- The mention links apply to all personas' messages.
- In the team view, the specialty shows under the name alongside the role.

## Left to the builder

- The exact JSON field names.
- Where the "first sentence of Duties" is cut (first `. `, at most 200 characters).
- The mention regex: `@id` at a word boundary, known ids only.

## Out of scope

- Forwarding questions to other personas.
- Other personas getting the directory tools.
- Search or ranking beyond what Hania does with the data.
