# Claude Team Messenger, Slice 1 (Skeleton) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A local web messenger in which the developer chats 1:1 with two personas, Bartek (Developer)
and Kasia (QA). Each persona runs as headless Claude Code on the developer's subscription, keeps its
character, and remembers the agreements the developer accepted.

**Architecture:** `tools/claude-team/` is a Node/TypeScript backend run directly by Node (type
stripping, no build step). It loads persona files and keeps state under `~/.claude-team/<repo-id>/`.
Each turn of a (persona, channel) pair runs as one `claude -p` process with `--session-id` on the
first turn and `--resume` after that. The backend serves a Preact UI built by Vite, plus an HTTP and
WebSocket API. A stdio MCP server, `team`, gives personas the `propose_agreement` tool, which calls
back into the backend.

**Tech Stack:** Node >= 24 (native TypeScript type stripping), `node:test`, `ws`,
`@modelcontextprotocol/sdk` + `zod`, `yaml`, Vite + Preact + TypeScript for the UI.

**Spec:** [`Docs/superpowers/specs/2026-12-16-claude-team-messenger-design.md`](../specs/2026-12-16-claude-team-messenger-design.md)
(the mockup lives next to it). This plan implements **Delivery order step 1 (Skeleton)** only. Each
later step gets its own plan:
- ticket channels, PM and gate;
- board;
- HR and feedback;
- AI Engineer.

## Global Constraints

- The module lives in `tools/claude-team/` and has nothing under `src/`. It has its own `package.json`, README and tests.
- Every file written into the repo is in English. That includes persona files and UI copy.
- Billing is subscription only. Personas run the developer's own `claude` CLI headless (`claude -p`). No Anthropic SDK and no API key.
- State lives outside the repo in `~/.claude-team/<repo-id>/`. Persona definitions live in the repo under `tools/claude-team/personas/`.
- Persona files point at harness parts (`uses`). They never copy content from `Docs/knowledge-base/`, `.claude/agents/*` or `.claude/skills/*`.
- Traits are concrete settings, never adjectives. Every trait value maps to a CLI flag or to a fixed procedure line (Task 3).
- Personas cannot push. In slice 1 no persona's tools include `git push`, `gh` or network tools.
- The server binds to `127.0.0.1` only. Every `/api` request and the WebSocket need the per-start token, and requests whose `Origin` is not the server's own origin are refused.
- UI tokens:
  - background `#323437`, raised surface `#2C2E31`, secondary text `#646669`, text `#D1D0C5`, accent `#E2B714`, error `#CA4754`;
  - no borders;
  - fonts: Lexend Deca for text, Roboto Mono for metadata;
  - lowercase labels;
  - Rail layout: icon rail, then the channel list, then the conversation.
- Agreements are accepted by the developer before they are written. Personas only propose them.
- Nothing durable relies on compaction. Agreements reach the persona through the appended system prompt
  on every turn. Compaction is backend-triggered at **70%** of the context window (starting value), and
  every compaction is logged in the channel as a `status` message.

## Review Focus

1. **Two messages sent quickly to the same persona.** They must run one after the other on one session, not as two concurrent `claude` processes. Covered in Task 5, `queues turns per channel`.
2. **The `claude` binary fails.** This covers a missing binary, a non-zero exit, a usage limit and an `is_error` result. The channel must show a system message, the persona must go back to idle, and the next message must resume the same session. Covered in Task 5, `failed turn posts system message and keeps session`.
3. **A bad persona file** (missing field, unknown effort or trait value). Startup must fail with the file and the field named, not crash later. Covered in Task 1, `rejects invalid persona with file and field`.
4. **A cross-origin page or a missing token hits the API.** Must return 403 or 401, and no turn may start. Covered in Task 7, `refuses foreign origin` and `refuses missing token`.
5. **Accepting an agreement twice, or one that does not exist.** Must return 409 or 404, with no duplicate in memory. Covered in Task 2, `decide is idempotent-safe`, and Task 7.

---

## File structure

```
tools/claude-team/
  package.json, tsconfig.json, README.md, .gitignore (node_modules, ui/dist)
  personas/bartek.md, personas/kasia.md
  src/
    types.ts            shared types (Persona, Message, Agreement, TeamEvent)
    personas.ts         load + validate persona files
    state/paths.ts      repo id + state dir layout
    state/channels.ts   per-channel JSONL message log
    state/sessions.ts   (persona, channel) -> session id, persisted
    state/agreements.ts pending/accepted/rejected agreements per persona
    prompt.ts           system-prompt text for one turn
    claude/args.ts      claude CLI argument list
    claude/stream.ts    stream-json line parser
    claude/runner.ts    spawn claude, feed stdin, emit parsed events
    router.ts           per-(persona,channel) queue, one turn at a time
    mcp/server.ts       stdio MCP server "team": propose_agreement
    http/server.ts      HTTP + WS API, static UI, token/origin checks
    main.ts             CLI entry: wires everything, prints URL
  test/*.test.ts        node:test tests, one file per src module
  test/fixtures/        stream-json sample, fake-claude.mjs
  ui/ (Vite + Preact)   index.html, src/main.tsx, src/state.ts, src/components/*.tsx, src/theme.css
```

## Shared types (`src/types.ts`, created in Task 1, used by all)

```ts
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export interface Traits {
  plan: 'none' | 'per-unit';
  selfReview: 'none' | 'checklist' | 'full-reviewer';
  tests: 'gates' | 'edge-cases';
  asksWhen: 'blocked' | 'any-ambiguity';
  turnsPerTask: number;        // positive integer
  maxActiveTickets: number;    // positive integer, default 5 (unused in slice 1)
}
export interface Persona {
  id: string; name: string; role: string; model: string; effort: Effort;
  tools: string[]; uses: string[]; traits: Traits;
  compactFocus: { keep: string[]; drop: string[] };
  character: string; duties: string; file: string;
}
export interface Message {
  id: string; channel: string; author: string; // 'you' | persona id | 'system'
  kind: 'text' | 'system' | 'status' | 'agreement'; text: string; at: string; agreementId?: string;
}
export interface Agreement {
  id: string; persona: string; rule: string; why: string; withWhom: string;
  channel: string; at: string; status: 'pending' | 'accepted' | 'rejected';
}
export type TeamEvent =
  | { type: 'message'; message: Message }
  | { type: 'status'; persona: string; channel: string; status: 'idle' | 'working' }
  | { type: 'activity'; persona: string; channel: string; text: string }
  | { type: 'agreement'; agreement: Agreement };
```

Direct channel id for a persona: `dm-<personaId>`.

---

### Task 1: Module scaffold and persona loader

**Files:**
- Create: `tools/claude-team/package.json`, `tsconfig.json`, `.gitignore`, `README.md` (stub, filled in Task 9)
- Create: `tools/claude-team/src/types.ts` (content above), `src/personas.ts`
- Create: `tools/claude-team/personas/bartek.md`, `personas/kasia.md`
- Test: `tools/claude-team/test/personas.test.ts`

**Interfaces:**
- Produces: `loadPersonas(dir: string): Persona[]` throws `Error` whose message contains the file name and the field; `parsePersona(text: string, file: string): Persona`.

`package.json` settings:
- `"type": "module"`, `"engines": {"node": ">=24"}`
- scripts:
  - `test`: `node --test test/`
  - `typecheck`: `tsc --noEmit -p . && tsc --noEmit -p ui`
  - `start`: `node src/main.ts`
  - `ui:build`: `vite build ui`
  - `ui:dev`: `vite ui`
- deps: `ws`, `yaml`, `@modelcontextprotocol/sdk`, `zod`
- dev deps: `typescript`, `@types/node`, `@types/ws`, `vite`, `preact`, `@preact/preset-vite`

`tsconfig.json` settings: `allowImportingTsExtensions`, `noEmit`, `module: nodenext`, `erasableSyntaxOnly: true`. Imports use the `.ts` extension.

Persona file format: YAML frontmatter with `id`, `name`, `role`, `model`, `effort`, `tools`, `uses`
`traits` (all six keys) and `compact_focus` (`keep` and `drop`, each a non-empty list of strings). The markdown body has exactly two sections, `## Character` and
`## Duties`, whose text becomes `character` and `duties`.

- **`bartek.md`:**
  - `id: bartek`, Developer, `model: opus`, `effort: high`.
  - traits: `per-unit` / `full-reviewer` / `edge-cases` / `any-ambiguity` / 40 / 5.
  - tools: `Read Grep Glob Edit Write Skill "Bash(dotnet build:*)" "Bash(dotnet test:*)" "Bash(git status:*)" "Bash(git diff:*)" "Bash(git log:*)" "Bash(git add:*)" "Bash(git commit:*)"`.
  - uses: `plan-and-implement`, `unit-implementer`, `*-check skills`, `Docs/ai-harness/00-system-instructions.md`.
  - Character: "Asks why before changing an approach. Defends its decisions with reasons. Accepts a better argument and records the agreement."
  - compact_focus: keep `current plan step`, `files touched`, `failing tests`, `in-progress decisions with their why`; drop `raw tool output`, `full diffs`.
  - Duties: implements and refactors code with tests; does not change specs.
- **`kasia.md`:**
  - `id: kasia`, QA, `model: sonnet`, `effort: medium`.
  - traits: `none` / `checklist` / `edge-cases` / `blocked` / 30 / 5.
  - tools: `Read Grep Glob Skill "Bash(dotnet test:*)" "Bash(git diff:*)" "Bash(git log:*)"`.
  - uses: `testing-standards-check`, `test-engineer`.
  - Character: "Thinks in critical paths and failure modes. Names a missing test precisely, file and case."
  - Duties: reviews and proposes tests; analyses critical paths; does not write production code.
  - compact_focus: keep `critical paths`, `known test gaps`, `flaky tests`; drop `raw tool output`, `full diffs`.

- [ ] **Step 1: Write failing tests** in `test/personas.test.ts`:
  - `loads repo personas`: `loadPersonas('personas')` returns ids `['bartek','kasia']`; `bartek.traits.selfReview === 'full-reviewer'`; `bartek.character` contains `'Asks why'`.
  - `rejects invalid persona with file and field`: `parsePersona` on text with `effort: extreme` throws matching `/bad\.md.*effort/`; with `traits.plan` missing throws `/bad\.md.*traits\.plan/`; with no `## Duties` section throws `/bad\.md.*duties/`; with `compact_focus.keep: []` throws `/bad\.md.*compact_focus\.keep/`.
- [ ] **Step 2:** Run `npm install`, then `npm test` in `tools/claude-team/`. Expected: FAIL, because `personas.ts` is missing.
- [ ] **Step 3:** Implement `parsePersona`/`loadPersonas` with the `yaml` package. Validate every field against the `types.ts` unions, and require positive integers.
- [ ] **Step 4:** Run `npm test`. Expected: PASS. Run `npm run typecheck` with the `ui` part skipped until Task 8: the script runs `tsc --noEmit -p .` only until then.
- [ ] **Step 5:** Commit: `feat(claude-team): module scaffold and persona files`.

### Task 2: State store

**Files:**
- Create: `src/state/paths.ts`, `src/state/channels.ts`, `src/state/sessions.ts`, `src/state/agreements.ts`
- Test: `test/state.test.ts`

**Interfaces:**
- Produces:
  - `repoId(repoRoot: string): string`. Returns `<basename>-<first 12 hex of sha1(absolute path, lowercased on win32)>`.
  - `statePaths(root: string)`. Returns `{ channelsDir, sessionsFile, memoryDir, runDir }`. `root` defaults to `~/.claude-team/<repoId>`.
  - `class ChannelLog(dir)`:
    - `append(m: Omit<Message,'id'|'at'>): Message` assigns `id` (`randomUUID`) and `at` (ISO).
    - `list(channel: string): Message[]` reads `<channel>.jsonl`.
  - `class SessionMap(file)`:
    - `get(persona, channel): { sessionId: string; started: boolean }` creates a new UUID with `started:false` when absent and persists it.
    - `markStarted(persona, channel): void`.
  - `class AgreementStore(memoryDir)`:
    - `propose(a: Omit<Agreement,'id'|'at'|'status'>): Agreement` writes to `<memoryDir>/<persona>/agreements.json`.
    - `decide(id, status: 'accepted'|'rejected'): Agreement` throws `NotFound` or `AlreadyDecided`.
    - `accepted(persona): Agreement[]`.
    - `pending(): Agreement[]`.
- [ ] **Step 1: Write failing tests**, each in a `fs.mkdtempSync` temp dir:
  - `repoId is stable and path-based`: same input gives the same id; two paths give two ids; the id starts with the basename.
  - `channel log round-trips in order`: append 3, `list` returns 3 in order, and a new `ChannelLog` on the same dir sees them.
  - `session map persists across instances`: `get` gives `started:false`; `markStarted`; a new instance returns the same `sessionId` with `started:true`.
  - `decide is idempotent-safe`:
    - `decide(x,'accepted')`, then `decide(x,'rejected')`, throws `AlreadyDecided`;
    - `decide('nope', …)` throws `NotFound`;
    - `accepted('bartek')` has length 1.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Writes go through write-to-temp plus `renameSync`, so a crash never leaves half a file. The JSONL log is the exception: it appends.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): state store for channels, sessions, agreements`.

### Task 3: System prompt builder

**Files:**
- Create: `src/prompt.ts`
- Test: `test/prompt.test.ts`

**Interfaces:**
- Consumes: `Persona`, `Agreement[]`.
- Produces: `buildSystemPrompt(p: Persona, accepted: Agreement[]): string`; `compactInstruction(p: Persona): string`, which returns `/compact Keep: <keep joined by '; '>. Drop: <drop joined by '; '>.`

Prompt sections, in order:
1. `# You are <name>, <role> on the developer's team`.
2. `## Character` with the persona's character text.
3. `## Duties` with the persona's duties text.
4. `## How you work`, one fixed line per trait value. These lines are exact:

| Trait value | Line |
|---|---|
| plan `per-unit` | `Before changing code, post a short plan naming the files you will change.` |
| plan `none` | `For small changes, start without a separate plan.` |
| selfReview `checklist` | `Before reporting work as done, check it against the repo's *-check skills that apply.` |
| selfReview `full-reviewer` | `Before reporting work as done, run the reviewer agent on your diff and fix what it finds.` |
| selfReview `none` | *(no line)* |
| tests `gates` | `Write the tests the repo's testing standards require.` |
| tests `edge-cases` | `Write the tests the repo's testing standards require, plus tests for edge cases you can name.` |
| asksWhen `blocked` | `Ask the developer only when you cannot continue without an answer.` |
| asksWhen `any-ambiguity` | `Ask the developer whenever a requirement can be read more than one way.` |

5. `## Harness you use`, one bullet per `uses` entry, followed by the line `These are pointers; read them, do not restate them.`
6. `## Agreements in force`. One bullet per accepted agreement: `- <rule> (because <why>; agreed with <withWhom> in <channel>, <date YYYY-MM-DD>)`. When there are none: `- none yet`.
7. `## Team protocol`, exact text:
   `When the developer asks you to change an approach you chose, ask why and give your reasons before changing it. When you and the developer settle how something should be done from now on, call the propose_agreement tool with the rule and the reason; the developer accepts or rejects it. Never re-open an agreement listed above. Anything too costly to lose must be a message or an agreement, not only context. Keep replies short and concrete.`

- [ ] **Step 1: Write failing tests:**
  - `includes trait lines for bartek`: the prompt contains the `full-reviewer` line and the `any-ambiguity` line, and does not contain `For small changes`.
  - `lists accepted agreements with reason and source`: the prompt contains `- Plugin entities carry StoreId (because overrides leaked; agreed with you in dm-bartek, 2026-12-16)`.
  - `empty agreements say none yet`.
  - `compact instruction uses the persona focus`: for Bartek it equals `/compact Keep: current plan step; files touched; failing tests; in-progress decisions with their why. Drop: raw tool output; full diffs.`
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement `buildSystemPrompt`.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): persona system prompt`.

### Task 4: Claude runner (args, stream parser, process)

**Files:**
- Create: `src/claude/args.ts`, `src/claude/stream.ts`, `src/claude/runner.ts`
- Create: `test/fixtures/stream-ok.jsonl`, `test/fixtures/stream-error.jsonl`, `test/fixtures/fake-claude.mjs`
- Test: `test/claude.test.ts`

**Interfaces:**
- Produces:
  - `buildArgs(o: { persona: Persona; sessionId: string; started: boolean; promptFile: string; mcpConfigFile: string }): string[]`
  - `parseLine(line: string): RunEvent[]`, where:
    ```ts
    type RunEvent =
      | {kind:'init'}
      | {kind:'activity'; text:string}
      | {kind:'assistant-turn'}
      | {kind:'usage'; contextTokens:number}
      | {kind:'result'; ok:boolean; text:string; costUsd?:number}
    ```
  - `runTurn(o: { bin: string; args: string[]; cwd: string; input: string; maxTurns: number; onEvent: (e: RunEvent) => void }): Promise<{ ok: boolean; text: string; sessionCreated: boolean; contextTokens: number }>`

`buildArgs` returns, in this order:
1. `-p`
2. `--output-format stream-json --verbose`
3. `--session-id <id>` when `started` is false, `--resume <id>` when it is true
4. `--append-system-prompt-file <promptFile>`
5. `--model <model> --effort <effort>`
6. `--permission-mode dontAsk`
7. `--mcp-config <mcpConfigFile> --strict-mcp-config`
8. `--allowedTools` followed by each persona tool, then `mcp__team__propose_agreement`

The message goes to stdin, never into argv.

How `parseLine` reads the stream:
- A `system` line with `subtype:'init'` emits `init`. Other `system` lines emit nothing.
- An `assistant` line emits `usage` with `contextTokens = input_tokens + cache_read_input_tokens + cache_creation_input_tokens` from `message.usage` (missing fields count as 0), then `assistant-turn`, plus one `activity` per `tool_use` block. The activity text is the tool `name` and the first 60 characters of its JSON input.
- A `result` line emits `result`, with `ok = subtype === 'success' && !is_error`, `text = result`, and `costUsd = total_cost_usd`.
- A line that is not valid JSON returns `[]`.

How `runTurn` behaves:
- It spawns with `shell:false` and writes `input` to stdin, then closes it.
- It parses stdout line by line.
- It counts `assistant-turn` events. When the count passes `maxTurns`, it kills the child and resolves `{ok:false, text:'Stopped: turn cap of <n> reached.'}`.
- On a non-zero exit with no `result` event, it resolves `{ok:false}` with the last 500 characters of stderr.
- When the spawn fails (`ENOENT`), it resolves `{ok:false, text:'Cannot start claude: <message>'}`.
- `contextTokens` in the result is the last `usage` value seen (0 if none).
- It never rejects. `sessionCreated` is true once an `init` event was seen.

`fake-claude.mjs` replays the fixture named in the env var `FAKE_STREAM` to stdout, then exits with `FAKE_EXIT` (default 0). It echoes its argv to the file named in `FAKE_ARGV_OUT`, if set.

- [ ] **Step 1: Write failing tests:**
  - `first turn uses session-id, later resume`: the args contain `--session-id`/`--resume` respectively, never both, and `--allowedTools` ends with `mcp__team__propose_agreement`.
  - `parses fixture stream`: `stream-ok.jsonl` yields activities, then a `result` with `ok:true` and `text:'Hi, I am Bartek.'`.
  - `runner returns result text`: run via `process.execPath` with `[fake-claude.mjs, ...]`; resolves `{ok:true, text:'Hi, I am Bartek.', sessionCreated:true}`.
  - `runner reports error result`: `stream-error.jsonl` (`is_error:true`, result `'usage limit reached'`) resolves `{ok:false, text:/usage limit/}`.
  - `parses context usage`: an assistant line with usage `{input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 5}` yields `{kind:'usage', contextTokens: 1015}`.
  - `runner stops at turn cap`: `maxTurns: 1` on a fixture with 3 assistant lines resolves `{ok:false, text:'Stopped: turn cap of 1 reached.'}`.
  - `runner survives missing binary`: bin `'definitely-not-claude'` resolves `{ok:false, text:/Cannot start claude/, sessionCreated:false}`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement the three modules.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): headless claude runner`.

### Task 5: Router (queue, turns, failures)

**Files:**
- Create: `src/router.ts`
- Test: `test/router.test.ts`

**Interfaces:**
- Consumes: Tasks 2 to 4.
- Produces:
  - `class Router`, with constructor (it calls `buildArgs` and `buildSystemPrompt` itself) `(deps: { personas: Persona[]; log: ChannelLog; sessions: SessionMap; agreements: AgreementStore; runDir: string; repoRoot: string; mcpConfig: (persona: string, channel: string) => string; run: typeof runTurn; bin: string; contextWindow: number; compactAt: number; emit: (e: TeamEvent) => void })`.
  - `send(channel: string, text: string): Message` records the developer's message and enqueues a turn.
  - `idle(): Promise<void>` resolves when every queue is empty. Tests use it.

Each turn does the following:
1. Resolve the persona from `dm-<id>`. An unknown channel throws.
2. Emit `status working`.
3. Write `buildSystemPrompt(persona, agreements.accepted(id))` to `<runDir>/<persona>-<channel>.prompt.md`.
4. Call `run` with `cwd = repoRoot`, `maxTurns = persona.traits.turnsPerTask`, and `onEvent` mapping `activity` to a `TeamEvent` activity.
5. Read the result:
   - `ok`: `markStarted`, append a `text` message authored by the persona, and emit it.
   - not `ok`: append a `system` message `<name> could not finish: <text>`. If `sessionCreated` is true, `markStarted` as well, so the next turn resumes instead of reusing `--session-id`.
6. **Compaction check.** If the turn returned `contextTokens / contextWindow >= compactAt`, run one more turn on the same session (`--resume`) with input `compactInstruction(persona)` before the queue moves on. Then:
   - on success, append a `status` message `Compacted <name>'s context at <pct>%.` (pct rounded to an integer);
   - on failure, append a `system` message `<name> could not compact: <text>`.

   A failed compaction never blocks the queue.
7. Emit `status idle`.

There is one promise chain per `(persona, channel)` key. Different keys run in parallel.

- [ ] **Step 1: Write failing tests** with a fake `run`, a temp state dir, and `personas` from Task 1:
  - `queues turns per channel`: two `send` calls on `dm-bartek` with a slow fake run (each waits 50 ms and records its start and end times). The second start comes at or after the first end, and the log ends `you, bartek, you, bartek`.
  - `different personas run in parallel`: `dm-bartek` and `dm-kasia` overlap in time.
  - `failed turn posts system message and keeps session`:
    - the fake returns `{ok:false, text:'usage limit reached', sessionCreated:true}` once;
    - the log has the system message `Bartek could not finish: usage limit reached`;
    - status goes back to `idle`;
    - the next turn's args include `--resume`.
  - `compacts above threshold`: `contextWindow: 200000`, `compactAt: 0.7`; the fake returns `contextTokens: 150000`. The next `run` input starts with `/compact Keep:`, and the log ends with the status message `Compacted Bartek's context at 75%.`
  - `no compaction below threshold`: `contextTokens: 100000` gives exactly one `run` call.
  - `failed compaction does not block`: the compaction run returns `ok:false`; a system message is logged and the next `send` still runs.
  - `accepted agreements reach the next turn's prompt`: accept one agreement, then `send`. The prompt file contains the rule.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement `Router`.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): router with per-channel turn queue`.

### Task 6: Team MCP server

**Files:**
- Create: `src/mcp/server.ts`
- Test: `test/mcp.test.ts`

**Interfaces:**
- Produces:
  - A stdio MCP server named `team` that reads `TEAM_API`, `TEAM_TOKEN`, `TEAM_PERSONA` and `TEAM_CHANNEL` from env.
  - Tool `propose_agreement({ rule: string (1..300 chars), why: string (1..300 chars) })`:
    - it POSTs `{persona, channel, rule, why}` to `${TEAM_API}/internal/agreements`, with header `x-team-token`;
    - it returns the text `Proposed; the developer will accept or reject it.`;
    - when the HTTP call fails, it returns an MCP tool error with the status.
  - `mcpConfigFor(o: {api: string; token: string; persona: string; channel: string; serverPath: string}): object`. Returns `{ mcpServers: { team: { command: process.execPath, args: [serverPath], env: {...} } } }`. Task 5's `mcpConfig` writes it to `<runDir>/<persona>-<channel>.mcp.json` and returns that path.
- [ ] **Step 1: Write failing tests:**
  - `config points at server with env`: shape and env values.
  - `propose_agreement posts to backend`:
    - start a `node:http` stub that records the request;
    - connect with the SDK `Client` + `StdioClientTransport` (`command: process.execPath`, `args: ['src/mcp/server.ts']`, env set);
    - `callTool('propose_agreement', {rule:'r', why:'w'})`;
    - the stub received `{persona:'bartek', channel:'dm-bartek', rule:'r', why:'w'}` and the correct token;
    - the tool text matches.
  - `rejects empty rule`: `callTool` with `rule:''` returns `isError`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement with `McpServer` + `StdioServerTransport` and a zod schema.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(claude-team): team MCP server with propose_agreement`.

### Task 7: HTTP + WebSocket API and entry point

**Files:**
- Create: `src/http/server.ts`, `src/main.ts`
- Test: `test/http.test.ts`

**Interfaces:**
- Consumes: Router, stores, `loadPersonas`, `mcpConfigFor`.
- Produces:
  - `createServer(deps: { token: string; personas: Persona[]; log: ChannelLog; agreements: AgreementStore; router: Router; uiDir: string | null; emitter: EventEmitter }): http.Server`, with this API. Every `/api/*` route requires header `x-team-token`:
    - `GET /api/personas` returns `Persona[]` without `file`, plus `channel: 'dm-<id>'`.
    - `GET /api/channels/:id/messages` returns `Message[]`.
    - `POST /api/channels/:id/messages` with `{text}` returns 202 and the `Message`.
    - `GET /api/agreements?status=pending` returns `Agreement[]`, and `GET /api/personas/:id/agreements` returns the accepted ones.
    - `POST /api/agreements/:id` with `{decision:'accepted'|'rejected'}` returns 200 and the `Agreement`, 404 for an unknown id, or 409 when it is already decided. On success it emits an `agreement` event.
    - `POST /internal/agreements` (header `x-team-token`) calls `propose`, appends a `kind:'agreement'` message to that channel, and emits both events.
    - `GET /ws?token=…` upgrades to a WebSocket that sends every `TeamEvent` as JSON.
    - `GET /` serves `uiDir/index.html` with `__TEAM_TOKEN__` replaced by the token. Other paths are static files from `uiDir`.
  - The guards:
    - a request with an `Origin` header that differs from `http://127.0.0.1:<port>` and `http://localhost:<port>` gets 403;
    - a request with a missing or wrong token gets 401, and so does a WS upgrade.
- `main.ts`:
  - It parses `--repo <path>` (default: `git rev-parse --show-toplevel`), `--port` (default `4870`), `--state <dir>`, `--context-window` (default `200000`) and `--compact-at` (default `0.7`). `CLAUDE_BIN` (default `claude`) selects the binary.
  - It creates the token with `randomBytes(24).toString('hex')`.
  - It wires the stores and the Router, listens on `127.0.0.1`, and prints `claude-team: http://127.0.0.1:<port>`.
- [ ] **Step 1: Write failing tests** against `createServer` on port 0, with a fake router that records `send`:
  - `refuses missing token`: GET `/api/personas` without the header returns 401.
  - `refuses foreign origin`: a POST with `Origin: http://evil.test` and a valid token returns 403, and the router got no `send`.
  - `posting a message starts a turn`: 202, and the router received `('dm-bartek','hi')`.
  - `internal propose shows a card and accept writes memory`:
    - POST `/internal/agreements`;
    - pending has 1 and the channel has a `kind:'agreement'` message;
    - POST accept returns 200, then a second accept returns 409, and an unknown id returns 404;
    - `/api/personas/bartek/agreements` has length 1.
  - `ws delivers events`: a WS client with the token receives an emitted `status` event.
  - `index gets token injected`: a temp `uiDir` with `__TEAM_TOKEN__`. `GET /` returns a body containing the token and not the placeholder.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement `createServer` (`node:http` + `ws` `WebSocketServer({noServer:true})`) and `main.ts`.
- [ ] **Step 4:** Run `npm test`. Expected: PASS. Run `node src/main.ts --port 0` and expect the URL line, then stop it.
- [ ] **Step 5:** Commit: `feat(claude-team): HTTP and WebSocket API with token and origin guard`.

### Task 8: Web UI (Rail, chat, agreement card, profile)

**Files:**
- Create: `ui/index.html` (with `<meta name="team-token" content="__TEAM_TOKEN__">`), `ui/vite.config.ts` (`@preact/preset-vite`, `build.outDir: 'dist'`, dev proxy for `/api` and `/ws` to 4870), `ui/tsconfig.json`
- Create: `ui/src/main.tsx`, `ui/src/state.ts`, `ui/src/api.ts`, `ui/src/theme.css`
- Create: `ui/src/components/Rail.tsx`, `ChannelList.tsx`, `Chat.tsx`, `AgreementCard.tsx`, `Composer.tsx`, `Profile.tsx`, `icons.tsx`
- Modify: `package.json` (`typecheck` includes `-p ui`)
- Test: `test/ui-state.test.ts` (imports `../ui/src/state.ts`, which has no JSX)

**Interfaces:**
- Consumes: the Task 7 API and `TeamEvent`.
- Produces:
  - `reduce(s: UiState, e: TeamEvent | {type:'loaded'; ...}): UiState`.
  - `UiState = { personas; messages: Record<channel, Message[]>; status: Record<persona, {status; channel}>; activity: Record<channel, string>; pending: Agreement[]; unread: Record<channel, boolean>; open: string }`.

What the UI shows, following the spec's UI section and the mockup's "Ticket channel" and "Persona profile" screens, in slice-1 scope:
- **Rail icons:**
  - inbox, with an accent dot when `pending.length > 0`; it lists pending agreement cards;
  - chats;
  - team;
  - board and settings, rendered but disabled with the title `coming in a later slice`.
- **Channel list:** a `people` group, one row per persona with a status dot (accent while working), plus an unread accent dot.
- **Chat:**
  - Each message shows the author name, the role in secondary text, and the time in Roboto Mono.
  - The developer's own messages are in secondary text, `system` messages are in error colour, and `status` messages are one line in secondary mono.
  - While the persona works, the last activity text shows under the feed in mono.
- **AgreementCard:**
  - It has an accent left edge, the rule, `because <why>`, and the buttons *accept* (primary, check icon) and *reject* (secondary, x icon).
  - It renders inline for `kind:'agreement'` messages and in the inbox. After a decision it shows `accepted` or `rejected` in mono.
- **Composer:** a single line with an accent caret and the hints `enter send` and `shift+enter newline`.
- **Profile** (team icon, then a persona):
  - name, role and character;
  - traits as read-only button rows, with the active value in the accent;
  - model and effort;
  - the accepted agreements: rule, why, channel, date.
- **Keyboard:** `ctrl+k` focuses a channel filter, `a`/`r` accept or reject the focused card, `esc` blurs the composer.
- **Accessibility:**
  - every icon button has an `aria-label`;
  - the feed is `aria-live="polite"`;
  - the focus ring uses the accent at 2 px;
  - `prefers-reduced-motion` stops the caret blink.
- [ ] **Step 1: Write failing tests** in `test/ui-state.test.ts`:
  - `message event appends and marks unread when not open`.
  - `status working then idle clears activity`.
  - `agreement event moves card out of pending once decided`.
- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement `state.ts`, `api.ts` (token from the meta tag, fetch wrapper, WS with reconnect every 2 s), the components, and `theme.css`. Fonts come from Google Fonts in `index.html`, with `system-ui` and `monospace` as fallbacks.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS. Run `npm run ui:build`. Expected: `ui/dist/index.html` exists.
- [ ] **Step 5:** Commit: `feat(claude-team): messenger UI in the Rail direction`.

### Task 9: README and end-to-end smoke with real Claude Code

**Files:**
- Modify: `tools/claude-team/README.md`

**Interfaces:**
- Consumes: everything above.

README content:
- what the module is, with a link to the spec;
- prerequisites (Node >= 24, a logged-in `claude` CLI);
- `npm install`, `npm run ui:build`, `npm start -- --repo ../..`;
- where state lives;
- that personas share the developer's subscription limits;
- the slice-1 scope and its limits: direct channels only; edits land in the current working tree, because worktree isolation arrives with ticket channels;
- how to add a persona file.

- [ ] **Step 1:** Write the README.
- [ ] **Step 2:** Start the server for real: `npm start -- --repo ../..`. Expected: the URL line.
- [ ] **Step 3:** In the browser, open the URL. In `dm-bartek` send `Who are you and what do you do?`. Expected:
  - the status dot turns accent while he works;
  - a reply from Bartek that matches his character;
  - the session file appears under `~/.claude-team/<repo-id>/`.

  If `--append-system-prompt-file` is rejected by the installed CLI, switch `buildArgs` to `--append-system-prompt <content>`. Update its test, then re-run Task 4's tests.
- [ ] **Step 4:** Check memory. In `dm-bartek` send: `From now on, plugin entities always carry StoreId, because per-store overrides leaked across stores. Agree?`. Expected:
  - Bartek asks why or pushes back once, in character;
  - after you insist, an agreement card appears;
  - accept it, and Bartek's profile lists it;
  - restart the server and ask `What did we agree about plugin entities?`; the answer cites the rule. That proves memory survives a restart and the session resumes.
- [ ] **Step 5:** Verify `/compact` under `claude -p --resume`. Restart with `--compact-at 0.01`, then send Bartek a short task (`Plan how you would add a StoreId column to one plugin entity.`). Expected:
  - the status message `Compacted Bartek's context at …%.`;
  - a follow-up question (`Which files were in your plan?`) gets an answer naming the files.

  If the CLI treats `/compact …` as a plain prompt or errors, **stop and report to the developer**. The fallbacks are a PreCompact hook or session rotation (design doc, "Context compaction"); choosing between them is the developer's call.
- [ ] **Step 6:** Run the failure path. Stop the server, set `CLAUDE_BIN=definitely-not-claude`, start it again and send a message. Expected: the system message `Bartek could not finish: Cannot start claude: …`, and the dot back to idle.
- [ ] **Step 7:** Commit: `docs(claude-team): README and smoke-tested slice 1`.
