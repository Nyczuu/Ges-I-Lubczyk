# Claude Team: HR as the Team Directory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hania (HR) answers "who knows X / who do I go to" from two HR-only read tools. She names people as
clickable `@id`. The channel list shows each persona's role under the name.

**Architecture:** A pure module builds the directory and one persona's profile from data the router already holds
(personas, teams, skill catalog, agreements, tickets, stats). Two MCP tools reach it through `/internal/directory`
and `/internal/profile`, role-checked in the backend. The UI gets a small mention renderer and a second line in
the channel row.

**Tech Stack:** Same as before (Node ≥24 TS, node:test, Preact UI).

**Spec:** [`Docs/superpowers/specs/2026-12-18-claude-team-hr-directory-design.md`](../specs/2026-12-18-claude-team-hr-directory-design.md)

Paths are relative to `tools/claude-team/` unless they start with `Docs/`.

## Global Constraints

- Both tools are HR only, enforced by the backend (403 otherwise) and offered only to HR in `src/claude/args.ts`.
  They are read-only.
- Reporting line: a member reports to the team lead. A lead, a persona in a team without a lead, or a persona with
  no team reports to the developer (`you`).
- The first sentence of Duties is cut at the first `. ` and is at most 200 characters.
- An unknown persona in `read_profile` returns 400.
- Mention links render only for known persona ids, as text nodes plus a button; no HTML strings.
- The developer's own messages keep today's behaviour.
- Hania's Duties text stays verbatim, with one sentence appended (the spec's quote).
- The backend never commits. Code and tests never write the real `personas/*.md` or `personas/teams.yml`.

## Review Focus

1. **`@id` inside a word or an email.** `mail@ada.com` and `x@ada` must not become links; only `@ada` at a word
   boundary, followed by a non-word character or the end, and naming a known persona. Pinned in Task 2.
2. **Bad team data.** A persona whose `team` is not in `teams.yml`, or a team whose `lead` is not a persona: no
   throw, and the persona reports to `you`. Pinned in Task 1.
3. **`uses` entries that are not in the catalog** (repo paths, globs): listed with `description: null`, never
   dropped. Pinned in Task 1.

---

### Task 1: Directory and profile tools

**Files:**
- Create: `src/team/directory.ts`
- Modify:
  - `src/router.ts`: `directory(persona, channel)` and `profile(persona, channel, subject)` delegates;
  - `src/http/server.ts`: `POST /internal/directory` and `POST /internal/profile`, mirroring `/internal/gaps/*`;
  - `src/mcp/server.ts`: tools `read_directory` (no input) and `read_profile` (`{ persona }`);
  - `src/claude/args.ts`: the HR allowlist gains `mcp__team__read_directory` and `mcp__team__read_profile`.
- Test: `test/directory.test.ts`, `test/claude.test.ts`, `test/http.test.ts`

**Interfaces** (`src/team/directory.ts`):
```ts
export interface DirectoryUse { entry: string; description: string | null }
export interface DirectoryPerson {
  id: string; name: string; role: string; team?: { id: string; name: string }; specialty?: string;
  reportsTo: string;            // persona id or 'you'
  uses: DirectoryUse[]; duty: string;   // first sentence of Duties
}
export interface Directory { teams: { id: string; name: string; lead?: string; members: string[] }[]; people: DirectoryPerson[] }
export interface Profile extends DirectoryPerson {
  model: string; effort: string; tools: string[]; traits: Traits; compactFocus: { keep: string[]; drop: string[] };
  reports: string[];            // persona ids reporting to this one
  character: string; duties: string;
  agreements: { rule: string; why: string }[];
  tickets: { key: string; title: string; status: string }[];
  stats: PersonaStatsRecord;
}
export function buildDirectory(o: { personas: Persona[]; teams: Team[]; catalog: SkillEntry[] }): Directory
export function buildProfile(id: string, o: { personas: Persona[]; teams: Team[]; catalog: SkillEntry[];
  agreements: Agreement[]; tickets: Ticket[]; stats: PersonaStatsRecord }): Profile | undefined
```

- [ ] **Step 1: Write the failing tests** (`test/directory.test.ts`), using a fixture of 4 personas.
  Teams: `eng` (lead `tom`, members `tom`, `ada`, `bob`), `qa` (no lead, member `kim`), and an empty `ana`.
  - "directory lists teams with lead and members":
    - `teams` is in `teams.yml` order;
    - `members` are ids in persona order;
    - the empty team appears with `members: []`.
  - "reporting lines are derived":
    - `ada.reportsTo === 'tom'` and `tom.reportsTo === 'you'`;
    - `kim.reportsTo === 'you'` (team without a lead);
    - a persona with team `ghost` (not in the list) has `team` undefined and reports to `you`;
    - a team whose `lead` is not a persona leaves its members reporting to `you`.
  - "uses carry catalog descriptions": an entry in the catalog gets its description; `.claude/skills` and
    `*-check skills` get `description: null` and are kept.
  - "duty is the first sentence":
    - Duties `Does A. Then B.` gives `Does A.`;
    - a 300-character first sentence is cut to 200.
  - "profile has everything":
    - `buildProfile('ada', …)` returns the frontmatter fields, the full `character` and `duties`, and
      `reports: []`;
    - `buildProfile('tom', …).reports` is `['ada', 'bob']`;
    - `agreements` holds only the accepted ones passed in;
    - `tickets` lists tickets whose `members` include the persona;
    - `stats` is the record passed in;
    - an unknown id returns `undefined`.
  - `claude.test.ts`: HR's allowed tools include both new tools; no other role gets them.
  - `http.test.ts`:
    - `POST /internal/directory` as HR returns 200 with `people`;
    - as a non-HR persona returns 403;
    - `POST /internal/profile` with `{ subject: 'nobody' }` returns 400.
- [ ] **Step 2:** Run `node --test test/directory.test.ts test/claude.test.ts test/http.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `buildDirectory` and `buildProfile` are pure.
  - The router delegates read `loadTeams(d.personasDir).teams`, `buildSkillCatalog`, `d.agreements.accepted(id)`,
    `d.tickets.list()` and `d.stats.get(id)`.
  - The role check is in the router: the caller must hold role `HR`; it may call from any of its channels.
  - Each MCP tool returns the JSON as text.
  - Tool descriptions:
    - `read_directory`: "The whole team: teams with their lead and members, and each person's role, team,
      specialty, who they report to, skills with descriptions and first duty sentence. Use it to point the
      developer to the right person."
    - `read_profile`: "Everything about one persona: settings, tools, traits, character, full duties, skills,
      accepted agreements, tickets and stats."
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(claude-team): HR reads the team directory and any persona's profile`

### Task 2: Clickable mentions and the role under each name

**Files:**
- Create: `ui/src/components/Mentions.tsx`
- Modify:
  - `ui/src/components/Chat.tsx`: the plain `.body` at about line 155, persona messages only;
  - `ui/src/components/TeamMessage.tsx`: `.body` at about line 104, persona authors only;
  - `ui/src/components/ChannelList.tsx`: the persona row;
  - `ui/src/main.tsx`: pass `onOpenPersona`, the same handler as `openChat(p.channel)`;
  - `ui/src/theme.css`.
- Test: `test/ui-state.test.ts`, or a new `test/mentions.test.ts` for the pure splitter.

**Interfaces:**
- `splitMentions(text: string, known: (id: string) => boolean): ({ text: string } | { id: string })[]`, exported
  from `ui/src/components/Mentions.tsx` (pure).
- `Mentions({ text, personas, onOpen })` renders the parts.

- [ ] **Step 1: Write the failing tests** for `splitMentions`, with known ids `ada` and `tom`:
  - `'ask @ada about it'` gives `[{text:'ask '},{id:'ada'},{text:' about it'}]`.
  - `'@Tom, then @ada.'` gives `[{id:'tom'},{text:', then '},{id:'ada'},{text:'.'}]` (ids are case-insensitive and
    lower-cased).
  - `'mail@ada.com'`, `'x@ada'` and `'@adam'` give one text part each (not at a word boundary, or an unknown id).
  - `''` gives `[]`.
- [ ] **Step 2:** Run the test. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The splitter matches `(?<![\w@])@([a-z0-9][a-z0-9-]*)(?![\w-])`, case-insensitive.
  - `Mentions` renders each id part as `<button type="button" class="mention" onClick={() => onOpen(id)}>@{name}</button>`
    and each text part as a text node.
  - Chat and TeamMessage use it when `m.author` is a persona id; the developer's and system messages keep
    `{m.text}`.
  - ChannelList row: `{p.name}` becomes `<span class="nm">{p.name}<small class="role">{p.role}</small></span>`. The
    `small` is a block element, about 11px, in `--sub-txt`. In the team view, pass `showSpecialty` so the line reads
    `role · specialty` when a specialty is set.
  - CSS: `.mention` styled as an inline link, using existing tokens only.
- [ ] **Step 4:** Run `npm test`, `npm run typecheck` and `npm run ui:build`. Expected: PASS, clean build.
- [ ] **Step 5: Commit.** `feat(claude-team): clickable @mentions and the role under each name`

### Task 3: Hania's duties and the README

**Files:**
- Modify:
  - `personas/hania.md`: append the spec's sentence to the end of the Duties paragraph, before the
    `Handoff contract:` paragraph. Hand edit only; the existing text stays verbatim.
  - `README.md`: in "Org chart and gap review", add a "Directory" bullet: the two tools, HR only, what each
    returns, clickable `@id`, and the role under the name.
  - `Docs/superpowers/specs/2026-12-18-claude-team-hr-directory-design.md`: Status `SHIPPED AS DESIGNED`, pointing
    at `src/team/directory.ts` and `ui/src/components/Mentions.tsx`.

- [ ] **Step 1:** Make the edits.
- [ ] **Step 2:** Run `npm test` (the personas tests assert Hania's sentences). Expected: PASS.
- [ ] **Step 3: Commit.** `docs(claude-team): Hania points the developer to the right person`
