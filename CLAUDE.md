# CLAUDE.md

Instructions for Claude Code when working in this repository.

## Read this first, unconditionally

**Before any change, read
[`Docs/Architecture/rules/00-system-instructions.md`](Docs/Architecture/rules/00-system-instructions.md).** Claude Code
auto-loads this file, not that one — so without this pointer the ten non-negotiable rules never reach
your context, and the failure mode is silent: plausible, well-formed ASP.NET Core code that is wrong
for this codebase.

Then see [AGENTS.md](AGENTS.md) for the repo map (where to look, task reading paths, the harness and
its precedence, process constraints, verification). Everything below is specific to Claude Code itself.

## Harness

The pipeline is the `northmill-engineering-harness` plugin, with `northmill-harness-observer` recording
runs; neither is copied into this repository. This repo holds only its configuration
([`.harness/config.yml`](.harness/config.yml)), its deviations
([`.harness/overrides.md`](.harness/overrides.md)) and the nopCommerce skills under `.claude/skills/`.
Do not add repo-local copies of pipeline roles, stages or templates: change the plugin, or record a
deviation in the overrides file.

After the developer approves an output of any harness stage, follow the plugin's
`references/self-improvement-loop.md`: ask whether the setup needs patching for a gap or for
duplication this task surfaced, and keep any fix scoped to what it surfaced.

## Harness file conventions

**Everything written into this repository is in English** — docs, specs, glossary entries, code comments,
commit messages. Conversation happens in whatever language the developer is using; the artefacts do not
follow it. In particular, do not quote the developer verbatim in a document when they wrote in another
language — translate the point and attribute it instead.

When creating or editing any `.claude/skills/*/SKILL.md`, write the frontmatter `description` as a
**folded block scalar** (`description: >-` followed by indented lines wrapped at ~96 columns) — never a
plain single-line scalar. A plain scalar silently breaks the entire frontmatter as soon as the text
contains `: ` (YAML parses it as a new mapping), which makes Claude Code drop the skill's description
**without any error**. If a skill you just wrote does not appear in the available list after a session
restart, this is the first thing to check.

CI enforces this via `.github/scripts/lint-ai-harness.py` (`05.lint-ai-harness.yml`), which also checks
name-to-filename match, tool validity, that every skill or agent named in prose resolves, that every `Docs/` path
referenced from `AGENTS.md`, `CLAUDE.md`, `.claude/` and `.harness/` exists, and that every hook file exists.
It does not run the plugin's `lint-config.py` (rule IDs in `.harness/overrides.md`): run that locally.

## Skills are gates, not references

Load the matching `*-check` skill **before** writing the code it covers, not after. A skill is the cheap
write-time checklist; the `Docs/` file it points at is the source of truth when the two disagree.
The harness's `unit-implementer` is required to do this; the main session should do the same when
implementing directly.

## Code navigation

Shared rule: prefer LSP over Grep for symbol navigation — see
[AGENTS.md — Code navigation](AGENTS.md#code-navigation).

**Claude Code note:** this setup may not expose LSP-backed tools; check your actual tool list rather
than assuming. Use Grep when LSP is unavailable, with the exclusions listed in AGENTS.md.
