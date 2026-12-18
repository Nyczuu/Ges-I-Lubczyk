# Claude Team Messenger, Slice 4a (HR Hiring with Candidates) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The developer asks the HR persona for a new team member in one sentence. HR researches the skills that are available and answers with **two or three candidates** for the same role. The candidates differ in skills and work style, and each skill comes with the reason the role needs it. The developer hires one. The backend then writes that persona's file, and the persona can be messaged right away, without a restart.

**Architecture:** This builds on slices 1–3 (`tools/claude-team/`).

- **Skill catalog.** The backend builds a catalog of every skill and agent the personas can use:
  - the repo's `.claude/skills` and `.claude/agents`;
  - the skills and agents of the installed plugins, taken from `installed_plugins.json` so that only the installed version counts.

  HR searches the catalog with a new team tool, `list_skills`.
- **Candidates.** HR proposes all candidates in one `make_candidates` call. The backend validates each draft and the group as a whole:
  - the persona-loader rules;
  - the hiring tool allowlist;
  - a reason for every `uses` entry;
  - distinct ids and names across the group;
  - `uses` checked against the catalog.

  Problems are either **errors**, which reject the whole group, or **warnings**, which the card shows.
- **Card.** One card shows the candidates side by side. *Hire this one* writes that persona's file without overwriting anything, adds the persona to the live persona list, and declines the other candidates in the group. Other actions:
  - *Edit*: reply to HR, who then posts a new group that supersedes the old one.
  - *Discard*: closes the whole group.
  - *Clone*: a profile button that sends HR a clone request.

**Tech Stack:** Same as before (Node ≥ 24 with type stripping, `node:test`, `yaml`, Vite + Preact).

**Spec:** [`Docs/superpowers/specs/2026-12-16-claude-team-messenger-design.md`](../specs/2026-12-16-claude-team-messenger-design.md).
The relevant sections are "HR: hiring a persona", "Skill scouting" (its "On hiring: the offer card lists suggested skills" bullet, limited here to installed skills), "Persona", "Communication control" and "UI" (cards).

**Scope:**
- the skill catalog and `list_skills`;
- HR persona Hania;
- the 2–3-candidate offer group and its card;
- hire one, decline the rest;
- discard;
- edit by reply;
- clone;
- adding the persona live.

**Out of scope:**
- external skill research (GitHub, trending, trust check) and the R&D and AI Engineer collaboration. Those are 4c; R&D gets hired through this slice first.
- the feedback session (4b);
- firing personas.

## Global Constraints

- **Hiring must be cheap.** One request to HR should produce one offer card with name, role, character, traits, duties, tools and model, and the actions *hire / edit / discard*. It must not be a long interview, and HR asks only for what it cannot infer. **Developer decision (2026-12-17):** the card shows **2–3 candidates** for the role. They differ in their skill set and traits, and the developer hires one.
- **Clone** starts from an existing persona: same role and duties, a different name and different traits.
- HR checks two things: `uses` points at existing harness parts and does not restate them, and every trait maps to a concrete knob.
- On hiring, the card lists the suggested skills with what each adds, why this role needs it, and its source. **Installing is the developer's step.** The team never installs plugins.
- Trait and model values (as in slice 3):

  | Field | Allowed values |
  |---|---|
  | `effort` | low, medium, high, xhigh, max |
  | `plan` | none, per-unit |
  | `selfReview` | none, checklist, full-reviewer |
  | `tests` | gates, edge-cases |
  | `asksWhen` | blocked, any-ambiguity |
  | `turnsPerTask` | integer 1–500 |
  | `maxActiveTickets` | integer 1–20 |
  | `model` | haiku, sonnet, opus |

- Personas never get `git push`, `gh` or network tools. A hired persona's `tools` follow the slice 2b approval rules.
- Everything written into the repo is in English. The developer commits persona files; the backend never commits and never overwrites a file.

## Review Focus

1. **Group conflicts.**
   - Cases: a candidate whose id belongs to an existing persona; two candidates sharing an id or a name; a hire whose file appeared in the meantime.
   - Expected: the group is rejected, or the hire answers 409. Nothing is overwritten.
   - Tests: Task 2, `group errors: taken id, duplicate id, duplicate name`; Task 4, `hire refuses an existing file`.
2. **A candidate with a forbidden tool** (`Bash`, `WebFetch`, `Bash(git push:*)`, `mcp__team__open_ticket`, `PowerShell`).
   - Expected: the group is rejected with an error naming the candidate and the tool.
   - Test: Task 2, `candidate tools follow the hiring allowlist`.
3. **A broken or missing plugin manifest or skill file** (`installed_plugins.json` absent or malformed; a `SKILL.md` without frontmatter).
   - Expected: the catalog skips what it cannot read, keeps the rest, and never throws.
   - Test: Task 1, `catalog survives a missing or broken manifest and bad skill files`.
4. **The hired persona is used right away.**
   - Expected: its DM accepts a message and a turn runs with its MCP config, with no restart. The other candidates are declined.
   - Test: Task 4, `hiring one candidate declines the rest and the hire can be messaged`.
5. **Persona text with YAML-special content** (`: `, `#`, quotes, a leading `-`, non-ASCII).
   - Expected: the file written for the hire parses back to the same draft.
   - Test: Task 2, `rendered file round-trips special text`.

---

## File structure (new and changed)

```
tools/claude-team/
  src/types.ts                 + SkillEntry, PersonaDraft, Candidate, OfferGroup, Message kind 'offer' + offerGroup, TeamEvent 'offer'
  src/hr/skills.ts             new: buildSkillCatalog, searchSkills
  src/hr/offer.ts              new: validateCandidates, renderPersonaFile, draftToPersona
  src/state/approvals.ts       validateToolRequest(tool, { hiring })
  src/state/offers.ts          new: OfferStore (offers.json)
  src/router.ts                + makeCandidates, hireCandidate, discardGroup
  src/http/server.ts           + GET /internal/skills, POST /internal/offers, GET /api/offers, POST /api/offers/:id
  src/mcp/server.ts            + list_skills, make_candidates
  src/claude/args.ts           + both tools for role HR
  src/main.ts                  + --plugins-dir; wiring
  personas/hania.md            new: HR persona
  ui/src/...                   OfferGroupCard, reducer (offer upsert, persona upsert adds), Needs you, Profile clone
  README.md                    hiring
  test/skills.test.ts, offer.test.ts, offers.test.ts (new); router, http, mcp, claude, personas, ui-state (extended)
```

## Shared types (added to `src/types.ts` in Task 1)

```ts
export interface SkillEntry {
  name: string;            // what a persona puts in `uses`: '<skill>' for repo, '<plugin>:<skill>' for plugins
  kind: 'skill' | 'agent';
  source: string;          // 'repo' or 'plugin:<plugin>@<marketplace>'
  description: string;     // frontmatter description, single line, max 300 chars
}
export interface PersonaDraft {
  id: string; name: string; role: string; model: string; effort: Effort;
  tools: string[]; uses: string[]; traits: Traits;
  compactFocus: { keep: string[]; drop: string[] };
  character: string; duties: string;
}
export interface Candidate {
  draft: PersonaDraft;
  pitch: string;                    // one line: how this candidate differs from the others
  reasons: Record<string, string>;  // uses entry -> why this role needs it (one per uses entry)
  skills: { name: string; source: string | null; installed: boolean }[];  // one per uses entry, filled by the backend from the catalog
  warnings: string[];
}
export interface OfferGroup {
  id: string; by: string; channel: string; request: string;  // request: the developer message it answers (<= 300 chars)
  candidates: Candidate[];          // 2..3
  status: 'pending' | 'hired' | 'discarded' | 'superseded';
  hired?: string;                   // draft id of the hired candidate
  at: string;
}
// Message: kind gains 'offer'; new field offerGroup?: string
// TeamEvent gains: | { type: 'offer'; group: OfferGroup }
```

---

### Task 1: Skill catalog

**Files:** Create `src/hr/skills.ts`. Modify `src/types.ts` (all the shared types above). Test `test/skills.test.ts`, with fixtures in temp dirs built by the test.

**Interfaces:**
- Produces:
  - **`buildSkillCatalog(o: { repoRoot: string; pluginsDir: string }): SkillEntry[]`.** Rebuild it on every call; there is no cache.
    - **Repo skills:** read `<repoRoot>/.claude/skills/*/SKILL.md`. The entry's name is the frontmatter `name`, or the folder name when there is none. Its source is `'repo'`.
    - **Repo agents:** read `<repoRoot>/.claude/agents/*.md`. The name is the frontmatter `name`, or the file name without `.md`. The kind is `agent`.
    - **Plugins:** read `<pluginsDir>/installed_plugins.json` (`{ plugins: { "<plugin>@<marketplace>": [{ installPath, lastUpdated }] } }`).
      - For each key, take the entry with the newest `lastUpdated`. Read `<installPath>/skills/*/SKILL.md` and `<installPath>/agents/*.md` from it.
      - The name is `<plugin>:<name>`, and the source is `plugin:<plugin>@<marketplace>`.
    - **Descriptions:** use the frontmatter `description` with whitespace collapsed to single spaces, cut to 300 chars.
    - **Robustness:** a missing or malformed manifest, a missing folder, or a skill file without valid frontmatter is skipped. The function never throws.
    - **Order:** sorted by name. When a name repeats, the first one wins.
  - **`searchSkills(catalog: SkillEntry[], query: string, limit = 40): SkillEntry[]`.** It does a case-insensitive match of every whitespace-separated term against name plus description. An empty query returns the first `limit` entries.
- [ ] **Step 1: Failing tests** (`test/skills.test.ts`):
  - `catalog lists repo skills and agents`.
  - `catalog lists plugin skills under plugin-prefixed names from the newest install`: two installs of one plugin; only the newer install's skills appear, named `<plugin>:<skill>`.
  - `catalog survives a missing or broken manifest and bad skill files`.
  - `descriptions are single-line and capped at 300 chars`.
  - `search matches every term in name or description`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Parse the frontmatter with `yaml` inside try/catch.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): skill catalog from the repo and installed plugins`.

### Task 2: Candidate validation and persona file rendering

**Files:** Create `src/hr/offer.ts`. Modify `src/state/approvals.ts`. Test `test/offer.test.ts`.

**Interfaces:**
- Consumes `SkillEntry` and `buildSkillCatalog` (Task 1).
- Produces:
  - **`validateToolRequest(tool: unknown, opts?: { hiring?: boolean }): string | null`.** With `hiring: true`, `Skill`, `Agent` and `TodoWrite` become grantable. Every other rule stays as it is today, so a non-Bash pattern such as `Write(Docs/Specs/**)` is still allowed. Without `opts` the behaviour does not change.
  - **`validateCandidates(input: unknown, ctx: { existingIds: string[]; repoRoot: string; catalog: SkillEntry[] }): { ok: true; candidates: Candidate[] } | { ok: false; errors: string[] }`.**
    - **Input shape:** `{ candidates: [{ draft, pitch, reasons }] }` with 2–3 candidates. It collects **every** error. Each error is prefixed with `candidate <n> (<id>): `, or `group: ` for errors that concern the whole group.
    - **Per draft:**
      - `id` matches `^[a-z0-9-]{2,30}$` and is not in `existingIds`;
      - `name` is 1–40 chars and `role` is 1–30 chars, both single-line;
      - `model` and `effort` follow the value table;
      - `traits` has exactly the six knobs in range. An unknown trait gives `unknown trait: <k>`;
      - `tools` has 1–30 entries, each passing `validateToolRequest(t, { hiring: true })`. The error is `tool <t>: <reason>`;
      - `uses` has 1–12 single-line entries, each 1–200 chars;
      - `compactFocus.keep` and `compactFocus.drop` have 1–10 entries each, single-line, each ≤ 120 chars;
      - `character` is 1–600 chars and `duties` is 1–1500 chars, and neither has a line starting with `#`;
      - unknown keys give `unknown field: <k>`.
    - **Per candidate:**
      - `pitch` is 1–160 chars, single-line;
      - `reasons` has exactly one entry per `uses` entry, each 1–200 chars, single-line. A missing reason gives `no reason for uses "<u>"`.
    - **Group:**
      - 2–3 candidates;
      - every candidate has the same `role`;
      - ids and names are distinct;
      - no two candidates have the same set of `uses` (`candidates <a> and <b> have the same skills`).
    - **Warnings, stored per candidate:**
      - for each `uses` entry, it is fine if it is in the catalog, or if it is a path (it contains `/` or ends in `.md`) that exists under `repoRoot`, or if it contains `*` and matches at least one catalog name. Otherwise warn `uses "<u>" is not installed; install it or drop it`;
      - `duties` over 800 chars: `duties are long; point at the harness instead of restating it`;
      - `duties` without `Handoff contract:`: `duties have no handoff contract`.
    - **Skills:** each candidate's `skills` gets one row per `uses` entry. `source` is the catalog entry's source, `'repo'` for an existing path, or `null`. `installed` is true when `source` is not null.
  - **`renderPersonaFile(d: PersonaDraft): string`.** Same layout as the existing `personas/*.md`:
    - frontmatter keys in this order: id, name, role, model, effort, tools, uses, traits (6 keys), compact_focus (keep, drop);
    - `tools` as a flow list. An item matching `^[A-Za-z]+$` stays bare; any other item is double-quoted, with `"` and `\` escaped;
    - every other scalar goes through `yaml` `stringify` for safe quoting;
    - then `\n## Character\n\n<character>\n\n## Duties\n\n<duties>\n`;
    - LF line endings.
  - **`draftToPersona(d: PersonaDraft, file: string): Persona`.**
- [ ] **Step 1: Failing tests** (`test/offer.test.ts`):
  - `a valid group of two passes, with a warning for an uninstalled skill`: drafts based on `personas/kasia.md`, with a fixture catalog. Each candidate's `skills` marks the uninstalled entry as `installed: false, source: null` and the catalog entry with its source.
  - `group errors: taken id, duplicate id, duplicate name`.
  - `every error is collected and prefixed with its candidate`: in one group, a bad effort in candidate 1 and a missing reason in candidate 2.
  - `group size and role must match`: 1 candidate, 4 candidates, and two different roles are each rejected.
  - `candidates with the same skills are rejected`.
  - `candidate tools follow the hiring allowlist`. `Skill`, `Agent`, `Read` and `Write(Docs/Specs/**)` pass. `Bash`, `WebFetch`, `Bash(git push:*)`, `mcp__team__open_ticket` and `PowerShell` each give an error naming the candidate and the tool.
  - `validateToolRequest without hiring is unchanged`: `Skill` is still refused.
  - `rendered file round-trips special text`: with `character: 'Says: "no" # often'`, `duties: '- leads with a dash. Ünïcode. Handoff contract: to PM, x.'` and a `uses` entry containing `: `, the result of `parsePersona(renderPersonaFile(d), d.id + '.md')` deep-equals `draftToPersona(d, …)`.
  - `rendered layout matches an existing persona`: parse `personas/kasia.md`, render it, and parse it again; the two parses are equal.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): validate HR candidates and render persona files`.

### Task 3: Offer store, `list_skills`, `make_candidates`

**Files:** Create `src/state/offers.ts`. Modify `src/router.ts`, `src/http/server.ts`, `src/mcp/server.ts`, `src/claude/args.ts`, `src/state/paths.ts` (`offersFile: <base>/offers.json`) and `src/main.ts`. Test `test/offers.test.ts`, `test/router.test.ts`, `test/http.test.ts`, `test/mcp.test.ts` and `test/claude.test.ts`.

**Interfaces:**
- Consumes `buildSkillCatalog` and `searchSkills` (Task 1), and `validateCandidates` (Task 2).
- Produces:
  - **`main.ts`:** a `--plugins-dir` flag, default `path.join(os.homedir(), '.claude', 'plugins')`. `RouterDeps` gains `pluginsDir`.
  - **`class OfferStore(file)`:**
    - `create(o: Omit<OfferGroup, 'id' | 'at' | 'status'>): OfferGroup` first sets every `pending` group with the same `by` and `channel` to `superseded`, then stores the new group;
    - `get(id)`, `pending()`;
    - `decide(id, status: 'hired' | 'discarded', hired?: string)` throws `NotFound`, or `AlreadyDecided` when the group is not pending.
  - **`Router.makeCandidates(persona: string, channel: string, input: unknown): { ok: true; group: OfferGroup } | { ok: false; status: 400 | 403; error: string }`.**
    - Returns 403 unless the persona's role is `HR` and `channel === 'dm-' + persona`.
    - `existingIds` is the loaded persona ids plus the draft ids of pending groups from **other** HR channels.
    - `request` is the text of the newest developer message in the channel, cut to 300 chars.
    - On success it stores the group and posts `{ kind: 'offer', author: persona, text: '<n> candidates for <role>', offerGroup: id }`. It emits `{ type: 'offer', group }` for the new group and for each superseded group.
    - On failure it returns 400 with `errors.join('; ')`, and posts nothing.
  - **`Router.skills(query: string): SkillEntry[]`** uses `searchSkills(buildSkillCatalog(...), query)`.
  - **HTTP:**
    - `GET /internal/skills?persona=<id>&q=<query>` returns 403 unless the persona's role is HR. It returns `SkillEntry[]`.
    - `POST /internal/offers` takes `{ persona, channel, candidates }`.
  - **MCP tools** (registered only for HR through `TEAM_TOOLS`):
    - `list_skills { query?: string }` returns one line per entry: `<name> (<kind>, <source>): <description>`, or `No skills match.`
    - `make_candidates { candidates: [{ draft: {...}, pitch, reasons }] }` uses zod schemas with short descriptions of the allowed values. On success it returns `Posted <n> candidates (group <id>); the developer will hire one, ask for changes, or discard.`, followed by any warnings per candidate. On failure it returns the backend's error text.
  - **`teamTools`:** the role `HR` gets `mcp__team__list_skills` and `mcp__team__make_candidates`.
- [ ] **Step 1: Failing tests:**
  - `offer store supersedes the previous pending group from the same HR channel`.
  - `a new group supersedes the previous one`: in the router, the second group may reuse the first group's draft ids.
  - `only HR can make candidates, in its own channel`.
  - `invalid candidates post nothing`.
  - `list_skills is HR-only and searches the catalog`, over HTTP with a fixture plugins dir.
  - In `test/mcp.test.ts`: `make_candidates and list_skills call the backend`.
  - In `test/claude.test.ts`: add the HR line to `team tools by role`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): HR searches skills and posts candidate groups`.

### Task 4: Hire one candidate, or discard the group

**Files:** Modify `src/router.ts`, `src/http/server.ts` and `src/main.ts` (`RouterDeps.personasDir`, from the same `--personas-dir`). Test `test/router.test.ts` and `test/http.test.ts`.

**Interfaces:**
- Consumes `OfferStore` (Task 3), and `renderPersonaFile`, `draftToPersona`, `validateCandidates` and `buildSkillCatalog` (Tasks 1–2).
- Produces:
  - **`Router.hireCandidate(groupId: string, draftId: string): Persona`.**
    1. It throws `Conflict` unless the group is pending and `draftId` is one of its candidates.
    2. It re-validates the whole group against the current persona ids. Validating only the chosen candidate is not enough. A failure throws `Conflict('offer is no longer valid: …')`.
    3. It writes `path.join(personasDir, draftId + '.md')` with `{ flag: 'wx' }`. `EEXIST` throws `Conflict('personas/<id>.md already exists')`.
    4. It re-reads the file with `parsePersona`. If that fails, it deletes the file and throws.
    5. It **pushes** the parsed persona into `deps.personas`, which is the shared live array.
    6. It calls `decide(groupId, 'hired', draftId)`, then emits `offer` and `persona` (`persona` carries the view: no `file`, plus `channel`).
    7. It posts a system status in HR's channel: `Hired <Name> (<role>). personas/<id>.md is written; commit it to keep <Name>. Not hired: <other names>.`
  - **`Router.discardGroup(groupId): OfferGroup`.** It throws `Conflict` unless the group is pending, then decides `discarded`, emits the event, and posts `Candidates for <role> discarded.`
  - **HTTP:**
    - `GET /api/offers?status=pending`.
    - `POST /api/offers/:id` with `{ action: 'hire', candidate: '<draftId>' }` or `{ action: 'discard' }`. It returns 200; 404 for an unknown group; 409 for `Conflict`; 400 for a bad body.
- [ ] **Step 1: Failing tests** (temp personas folders only):
  - `hiring one candidate declines the rest and the hire can be messaged`. Check four things:
    - only the chosen file exists;
    - `deps.personas` contains the hired persona;
    - after the hire, `router.send('dm-<id>', 'hi')` runs a turn whose args carry the hired persona's model;
    - the group status is `hired`, with `hired: '<id>'`.
  - `hire refuses an existing file`: the existing file's content is unchanged and the group stays pending.
  - `hiring a superseded group is a conflict`.
  - `discard closes the group`.
  - In `test/http.test.ts`: `offers API lists pending, hires one, discards, 404s and 409s`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): hire one candidate or discard the group`.

### Task 5: The HR persona

**Files:** Create `personas/hania.md`. Modify `test/personas.test.ts`, which asserts the exact ids and roles.

**Interfaces:**
- Produces `personas/hania.md`:
  - **Frontmatter:**
    - `id: hania`, `name: Hania`, `role: HR`, `model: sonnet`, `effort: medium`;
    - `tools: [Read, Grep, Glob, Skill]`;
    - `uses: [.claude/agents, .claude/skills, Docs/ai-harness/00-system-instructions.md, CLAUDE.md]`;
    - traits: plan none, selfReview checklist, tests gates, asksWhen blocked, turnsPerTask 40, maxActiveTickets 5;
    - compact_focus: keep the open offer and the developer's stated needs; drop raw tool output.
  - **Character:** quick and practical. Hania turns a one-line request into candidates the developer can compare, and asks only for what she cannot infer.
  - **Duties**, as short sentences:
    - read the existing personas and use `list_skills` to research which skills and agents fit the role before offering;
    - propose 2 or 3 candidates for the role, and make them differ in their skill set and in their traits; for example, one candidate built for depth and one for speed;
    - give every `uses` entry a one-line reason, and write each candidate's pitch as the one thing that sets it apart;
    - map every work-style wish to the concrete knobs, never to adjectives;
    - keep `uses` as pointers, never as copied content;
    - give tools by the hiring rules: no `git push`, `gh` or network tools, and Bash only with a command pattern;
    - for a clone, keep the source persona's role and duties, and change the name and traits;
    - post with `make_candidates`, and when the developer replies with changes, post a revised group;
    - suggest a skill that is not installed only when nothing installed fits, and say so in its reason;
    - never write files.
  - The duties end with: `Handoff contract: to the developer, one card of 2-3 candidates per request, revised until one is hired or the card is discarded.`
- [ ] **Step 1: Failing tests:** update the id list and the roles map (`hania: 'HR'`). Hania's duties end with the handoff contract and include `make_candidates` and `list_skills`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Write the file.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): the HR persona`.

### Task 6: UI — candidate card, live persona add, clone

**Files:** Create `ui/src/components/OfferGroupCard.tsx`. Modify `ui/src/state.ts`, `ui/src/api.ts`, `ui/src/main.tsx`, `ui/src/components/Chat.tsx`, `ui/src/components/Inbox.tsx` and `ui/src/components/Profile.tsx`. Test `test/ui-state.test.ts`.

**Interfaces:**
- Consumes the offers API and the `offer` and `persona` events.
- Produces:
  - **`api`:** `offers()`, `hire(groupId, draftId)`, `discardOffer(groupId)`.
  - **State:** `UiState.offers: Record<string, OfferGroup>`, upserted by the `offer` event and loaded on startup and reconnect. Pending groups count in Needs you.
  - **Reducer `persona` case:** becomes an upsert. A new id appends the persona with `channel: 'dm-' + id` and an empty `messages[channel]`.
  - **`OfferGroupCard`**, rendered for `kind: 'offer'` messages:
    - **Header:** the request it answers.
    - **One column per candidate**, side by side, wrapping to rows on narrow windows. Each column shows, top to bottom:
      - name, the pitch, and character;
      - model and effort;
      - traits as `knob: value`;
      - **skills**: one row per entry of `candidate.skills`, showing the name in mono, the reason from `reasons[name]`, and the source. An entry that is not installed shows `not installed`;
      - tools in mono;
      - warnings in the error colour;
      - a primary *hire* button.
    - **Under the columns:** *edit*, which focuses the composer in HR's channel, and *discard*.
    - **A decided group** shows `hired: <Name>`, `discarded` or `superseded`, with no buttons. The hired column is marked.
  - **Profile:** a *clone* button, shown when a persona with role `HR` exists. It sends this text to HR's channel and opens that chat: `Clone <Name> (<role>): same role and duties, a new name and different traits. Ask me only what you cannot infer.`
  - Every value from a draft renders as a text node.
- [ ] **Step 1: Failing tests:**
  - `offer events upsert and pending groups count in Needs you`.
  - `a decided group leaves Needs you`.
  - `a persona event for a new id adds the persona and its channel`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`, `npm run typecheck` and `npm run ui:build`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): candidate card, live hires and clone`.

### Task 7: README and live smoke

**Files:** Modify `README.md`.

- [ ] **Step 1: README.** Add a Hiring section:
  - asking Hania, and the 2–3 candidates;
  - what a candidate shows;
  - hire one, edit by reply, discard;
  - the skill catalog's sources and `--plugins-dir`;
  - validation errors vs. warnings, and the hiring tool allowlist;
  - the file is written to `personas/` and you commit it;
  - clone.
- [ ] **Step 2: Live smoke.** It spends a few HR turns.
  - Start the backend with `--personas-dir` set to a **scratch copy** of `personas/`, plus a fresh scratch state dir. Use the real `--plugins-dir`, which is read-only.
  - In `dm-hania`, send: `We need an AI Engineer: tunes the team's prompts, turn caps and compaction.`
  - Expected:
    - one card with 2–3 candidates for the role, whose skill sets differ;
    - every `uses` entry has a reason, and most resolve to installed skills;
    - no forbidden tools.
  - Hire one through `/api/offers/:id`.
  - Expected: `<copy>/<id>.md` exists and parses; the others are not written; the persona appears in `/api/personas`; a message to its DM gets a reply.
  - Record the candidates' pitches, their warnings, and any nudges in the commit message.
- [ ] **Step 3:** Commit: `docs(claude-team): hiring through HR with candidates`.

---

## Calls made in this plan (developer to check)

1. **Slice 4 is split.** 4a is hiring with candidates (this plan), 4b the feedback session, and 4c external skill research with R&D and the AI Engineer. 4a comes first so that 4c's personas can be hired through it.
2. **Candidates per request: 2–3 (developer decision).** They share the role and differ in skills and traits. Hiring one declines the others.
3. **Research in 4a covers only what is installed:** the repo's skills and agents, plus the installed plugins (newest install per plugin). A suggestion that is not installed is allowed only when nothing installed fits, and it shows as `not installed`. GitHub, trending and the trust check belong to 4c.
4. **Plugin skills are named `<plugin>:<skill>` in `uses`,** the same way Claude Code invokes them.
5. **HR is Hania**, model sonnet, read-only plus Skill. Offers live in her direct channel. *Edit* means replying to her, and she posts a revised group.
6. **Hired personas get the slice 2b tool rules, plus `Skill`, `Agent` and `TodoWrite`.**
7. **The backend writes only the hired file into `personas/`, never overwriting anything; you commit it.** No firing in this slice.
