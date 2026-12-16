# AGENTS.md

Map for AI coding agents working in the Ges-I-Lubczyk repository.

This file is intentionally short. It routes; it does not restate rules. Behavioral rules live in
[`Docs/Architecture/rules/00-system-instructions.md`](Docs/Architecture/rules/00-system-instructions.md), factual
reference in [`Docs/Architecture/framework/`](Docs/Architecture/framework/00-index.md). Read the linked doc for the
task at hand — do not copy their content into this file.

## What this repo is

A **hard fork of nopCommerce 5.00** (.NET 10, SDK `10.0.100` pinned in `global.json`) for a B2C store
selling premium jarred and canned food, with planned expansion into confectionery. Hard fork means we do
not track upstream nopCommerce — it does **not** mean core is a free-for-all: see rule 3 of
`00-system-instructions.md`.

> **We are building a SHOP. nopCommerce _is_ a shop, and its vocabulary _is_ our vocabulary. Food is
> only what we happen to sell.**
>
> There is no separate domain layered on top of the platform. Reach for the shop's own concepts first,
> every time. Full framing, and what it rules out:
> [`Docs/Architecture/rules/00-system-instructions.md`](Docs/Architecture/rules/00-system-instructions.md).

| Area | Path |
|---|---|
| Host / storefront / `Areas/Admin` | `src/Presentation/Nop.Web` |
| Shared MVC framework | `src/Presentation/Nop.Web.Framework` |
| Libraries | `src/Libraries/{Nop.Core,Nop.Data,Nop.Services}` |
| Extensions (default home for new functionality) | `src/Plugins/Nop.Plugin.{Group}.{Name}` |
| Tests | `src/Tests/Nop.Tests/{Nop.Core,Nop.Data,Nop.Services,Nop.Web}.Tests` |
| Solution | `src/NopCommerce.sln` |

**Database:** PostgreSQL (native `DataProvider`, not a shim). **Deployment:** Docker to AWS ECS.

**Test stack:** NUnit 4.5.1 + Moq 4.20.72 + **AwesomeAssertions 9.4.0** (`using AwesomeAssertions;`),
base classes `BaseNopTest` / `ServiceTest`. Do not introduce xUnit, MSTest, TUnit, NSubstitute, or
**`FluentAssertions`** — the latter is a paid licence from v8, which is exactly why this repo uses the
`AwesomeAssertions` fork. Details: [`Docs/Architecture/framework/13-testing.md`](Docs/Architecture/framework/13-testing.md).

## Non-negotiable rules

They are **not** duplicated here. Read
[`Docs/Architecture/rules/00-system-instructions.md`](Docs/Architecture/rules/00-system-instructions.md) before any
change — 10 rules covering: no EF Core patterns, no ad-hoc DI registration, plugin-first with core
changes requiring human confirmation, narrowest extension point, PostgreSQL, the Docker publish step,
naming conventions, explicit extensibility choice, verifying doc snippets against source, and no
defensive code the architecture already makes unnecessary.

Red flags that mean *stop and ask a human* are listed at the end of
[`Docs/Architecture/rules/02-extensibility-and-plugins.md`](Docs/Architecture/rules/02-extensibility-and-plugins.md).

## Where to look first

| Need | Start here |
|---|---|
| Behavioral rules (always first) | [`rules/00-system-instructions.md`](Docs/Architecture/rules/00-system-instructions.md) |
| Layers, DI, data, settings, localization, caching, validation, events — cheat sheet | [`rules/01-architecture-and-standards.md`](Docs/Architecture/rules/01-architecture-and-standards.md) |
| Where does new functionality go? | [`rules/02-extensibility-and-plugins.md`](Docs/Architecture/rules/02-extensibility-and-plugins.md) |
| Data access / migrations | [`framework/03-data-access-linq2db-fluentmigrator.md`](Docs/Architecture/framework/03-data-access-linq2db-fluentmigrator.md) + [`rules/03-database-postgres.md`](Docs/Architecture/rules/03-database-postgres.md) |
| Adding data to a core entity | [`framework/04-extending-core-entities.md`](Docs/Architecture/framework/04-extending-core-entities.md) |
| Plugin lifecycle / plugin types | [`framework/05-plugin-system.md`](Docs/Architecture/framework/05-plugin-system.md), [`06-plugin-types-reference.md`](Docs/Architecture/framework/06-plugin-types-reference.md) |
| Events, scheduled tasks | [`framework/07-events-and-scheduled-tasks.md`](Docs/Architecture/framework/07-events-and-scheduled-tasks.md) |
| Settings, permissions, validation | [`framework/08-settings-permissions-validation.md`](Docs/Architecture/framework/08-settings-permissions-validation.md) |
| Themes, widget zones | [`framework/09-theming-and-design.md`](Docs/Architecture/framework/09-theming-and-design.md) |
| Docker / ECS, appsettings, Redis for multi-instance | [`rules/04-deployment-aws-ecs.md`](Docs/Architecture/rules/04-deployment-aws-ecs.md) |
| Code style | [`framework/12-coding-standards.md`](Docs/Architecture/framework/12-coding-standards.md) + `.editorconfig` |
| Tests | [`framework/13-testing.md`](Docs/Architecture/framework/13-testing.md) |
| Gastronomy domain mapped onto nopCommerce entities | [`rules/05-domain-gastronomy-guidelines.md`](Docs/Architecture/rules/05-domain-gastronomy-guidelines.md) |
| Canonical name for a concept, before naming anything new | [`Glossary/shop.md`](Docs/Glossary/shop.md) |
| Refinement checklist, nopCommerce additions to the harness one | [`rules/06-technical-considerations.md`](Docs/Architecture/rules/06-technical-considerations.md) |
| Specs and process (harness pipeline, repo as tracker) | [`Docs/index.md`](Docs/index.md), [`Docs/Specs/`](Docs/Specs/README.md) |
| Claude Code specifics | [`CLAUDE.md`](CLAUDE.md) |

## Task reading paths

- **New plugin** → rules 02 (8-step procedure) + framework 05, 06 + skill `plugin-standards-check`
- **New/changed service** → rules 01 + framework 03 + skill `data-access-standards-check`
- **Schema change** → framework 03 + skill `migration-standards-check`
- **New field on a core entity** → framework 04 + rules 05 + skill `entity-extension-check`
- **Admin page / controller** → framework 08 + rules 02 (steps 6-8) + skill `admin-ui-standards-check`
- **Event consumer / scheduled task** → framework 07 + skill `event-consumer-standards-check`
- **Theme / widget** → framework 09 + skill `theming-standards-check`
- **Docker / ECS / config** → rules 04 + skill `deployment-standards-check`
- **Change to an installed plugin's SystemName, settings, locale keys, permissions, schema or public
  service** → skill `upgrade-safety-detector` before merging

### Hard constraints for pipeline roles

Every harness role (refinement, design, implementation, test check, review) applies these, whatever
its brief carries:

1. **The deviations in [`.harness/overrides.md`](.harness/overrides.md) are in force.** A shared rule
   it replaces or disables is never a finding here. In particular, tests build entities inline
   (`new Ingredient { ... }`) and through private `Create*` helpers on the test class; there is no
   builder library and no `*.Tests.Unit` / `*.Tests.Integration` split (`TEST-2`, `TEST-6`,
   [`framework/13-testing.md`](Docs/Architecture/framework/13-testing.md)).
2. **Skills:** load the skill each path above names for every area the change touches. The scope
   labels select most of them (`persistence` and `api` through the routers `database-standards-check`
   and `api-standards-enforcer`, the rest through `scope.skills` in
   [`.harness/config.yml`](.harness/config.yml)). The plugin-namespaced
   `northmill-engineering-harness:database-standards-check`, `:api-standards-enforcer` and
   `:testing-standards-check` (EF Core, Minimal API, TUnit/xUnit) are never loaded here.
3. **Scope labels in nopCommerce shapes:** `persistence` = a `*Builder.cs` under `Data/Mapping`, a
   migration, a service writing through `IRepository<T>`; `api` = an MVC controller, model, view or
   `RouteProvider`. A `*CacheEventConsumer` alone is cache invalidation, not `events`.
4. **Refinement and review also check
   [`rules/06-technical-considerations.md`](Docs/Architecture/rules/06-technical-considerations.md)**,
   the nopCommerce additions to the harness checklist.
5. **Build and test** with the commands under [How to verify](#how-to-verify); there is no
   `test.ps1`. One plugin's tests:
   `dotnet test src/Tests/Nop.Tests --filter "FullyQualifiedName~Nop.Tests.Nop.Services.Tests.<Plugin>"`.
6. **A Task's `Docs/Specs/<KEY>/` files travel in that Task's PR**, unlike other `Docs/*` changes.
7. **Pull requests** go to the personal account's repository `Nyczuu/Ges-I-Lubczyk`; `gh` may default
   to another account, so check the author before creating one.

## Harness and precedence

Work runs through the Northmill engineering harness plugin (`nm-specify`, `nm-refine`, `nm-spike`,
`nm-implement`), configured in [`.harness/config.yml`](.harness/config.yml) with this repository as the
tracker. Where rules disagree, the stronger wins, in this order:

1. This repo's own rules — this file's hard constraints, `Docs/Architecture/rules/`, established code patterns.
2. The declared deviations in [`.harness/overrides.md`](.harness/overrides.md).
3. The shared engineering standards (`$STANDARDS`, synced from `common-docs`).
4. The harness pipeline (`$PIPELINE`).

Documents under `Docs/` follow the harness's `references/documentation-standard.md`, are written
through its `templates/docs/`, and `docs-standards-check` is the gate.

## Code navigation

Prefer **LSP / language-server tools** (`go_to_definition`, `find_references`, `find_implementations`)
over Grep when locating a symbol's definition or its real usages. Semantic lookup follows interfaces
and base types a literal-name search misses. Use Grep for comments, config values, string literals and
docs, or when no LSP-backed tool is available — check what you actually have rather than assuming.

When text-searching, exclude the noise that matches nearly every domain term:
`src/Presentation/Nop.Web/App_Data/Localization/**` (`defaultResources.nopres.xml` contains every UI
string in the product), `src/Presentation/Nop.Web/wwwroot/lib/**`, `**/*.min.js`, `**/*.min.css`, and
`src/Presentation/Nop.Web/Plugins/**` (plugin build output, a duplicate of compiled plugin assemblies).

### Never conclude a mechanism does not exist from a filename search

Deciding that nopCommerce has no mechanism for something is a **design-changing claim**, and it needs a
higher standard of evidence than finding one. A file listing or a `grep` over file names does not meet it:
nopCommerce carries load-bearing semantics in places that have no file of their own.

- **Properties on an existing entity** — `Product.ParentGroupedProductId` is a product-to-product
  relation living inside `Product.cs`.
- **Enum members** — `AttributeValueType.AssociatedToProduct` *is* nopCommerce's bundling mechanism; the
  enum file is named after the type, not the capability.
- **String-encoded relations** — `Product.RequiredProductIds` is a comma-separated list of product ids,
  invisible even to a correct typed search for `int *ProductId`.

Before writing "there is no X in this codebase": search at the **member** level, not the file level; read
the XML comments on what you find (they are generally accurate and name the concept); and check
[`Docs/Architecture/framework/14-product-relations-map.md`](Docs/Architecture/framework/14-product-relations-map.md),
which is a reverse index built for exactly this question. Then state what you searched, so the next
reader can judge the claim rather than inherit it.

This rule exists because the first spec written under this harness concluded "no bill-of-materials
mechanism exists" from a filename search, and named two of the six product-to-product relations.

## Process constraints

1. **One PR, one concern — split, and stack when it is all one task.** Order that works: harness/docs
   changes (`.claude/*`, `Docs/*`) first, since they are orthogonal and mergeable alone; then one PR per
   plugin/layer in dependency order; **behaviour docs (`Docs/BusinessLogic/*`, `Docs/Glossary/*`)
   travel with the code they describe, never ahead of it.** Every PR in the stack must be green alone.
   **Push each unit's branch and open its PR as soon as it's done — don't batch several finished units
   in local history before the first push.** A stale `origin/develop` means the next PR's diff drags in
   every unpushed unit, defeating the split (confirmed 2026-09-04: 8 already-shipped units sat unpushed
   with zero PRs ever opened, so the first real PR showed ~104 files instead of 5).
2. **Verify a subagent's work, not its summary.** A subagent's final report is a claim, not evidence.
   Run the build and tests yourself; read the diff it actually wrote. Pay particular attention to
   claims about the *environment* or an *external package* — neither the compiler nor the test suite
   checks those. This repo already shipped one: the knowledge base named `FluentAssertions` as the
   assertion library while the actual package reference was `AwesomeAssertions`, and every build and
   test stayed green throughout.
3. **Doc updates in the same change.** If a change touches user-facing behavior, a plugin's public
   contract, the schema, or anything already described under `Docs/`, update the affected doc in the
   same commit — not as follow-up work.
4. **`Docs/Architecture/framework/` is reference, not gospel.** Rule 9 of `00-system-instructions.md` (verify a
   snippet against `src/` when its correctness is load-bearing) applies to harness agents too.

## How to verify

```bash
dotnet build src/NopCommerce.sln --configuration Release
```

```bash
dotnet test src --configuration Release
```

Local environment mirroring the ECS target: `postgresql-docker-compose.yml` at repo root (prefer it
over the SQL-Server-oriented `docker-compose.yml`).

When this map grows past ~120 lines or starts restating `Docs/`, move detail into `Docs/` and keep this
file as pointers.
