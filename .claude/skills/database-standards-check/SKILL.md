---
name: database-standards-check
description: >-
  Router that shadows the Northmill harness's EF Core skill of the same name. The pipeline loads
  it for a Task with the `persistence` scope label; in this nopCommerce repo (Linq2DB +
  FluentMigrator, not EF Core) it sends you to the local persistence skills instead. Load each
  skill it names that the change touches, BEFORE writing the code.
---

# Database standards check (nopCommerce router)

This repo has no EF Core. The shared skill's checklist does not apply here; the shadowing is
recorded in `.harness/overrides.md`.

Load, with the `Skill` tool, every one of these that the change touches, and apply its
checklist as written:

| The change... | Load |
|---|---|
| reads or writes through `IRepository<T>`, adds a plugin-owned entity, or writes a listing/report query | `data-access-standards-check` |
| adds or alters a table, column or index, or a plugin's install migration | `migration-standards-check` |
| adds a field or data to an existing core entity (Product, Order, Customer, ...) | `entity-extension-check` |
| caches something, invalidates a cache, or writes data another cache holds | `caching-standards-check` |
| changes a plugin's schema, SystemName, settings or a public service signature other plugins call | `upgrade-safety-detector` (before merging) |

Report each one loaded, or why it does not apply, under the unit's standards-check list.
