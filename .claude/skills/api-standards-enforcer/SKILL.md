---
name: api-standards-enforcer
description: >-
  Router that shadows the Northmill harness's Minimal API skill of the same name. The pipeline
  loads it for a Task with the `api` scope label; in this nopCommerce repo (MVC controllers in
  Areas/Admin, plugin controllers, storefront routes; no Minimal API) it sends you to the local
  admin-UI, security and localization skills instead. Load each skill it names that the change
  touches, BEFORE writing the code.
---

# API standards enforcer (nopCommerce router)

This repo has no Minimal API endpoints. The shared skill's checklist does not apply here; the
shadowing is recorded in `.harness/overrides.md`.

Load, with the `Skill` tool, every one of these that the change touches, and apply its
checklist as written:

| The change... | Load |
|---|---|
| adds or changes a controller, view model, validator, view, admin menu entry or route | `admin-ui-standards-check` |
| touches authorization, admin actions, customer- or store-scoped data, or external input | `security-permissions-check` |
| introduces or edits any text a user can see | `localization-standards-check` |
| changes a plugin's configuration page or route provider | `plugin-standards-check` |

Run after implementation too: re-check the diff against the same skills. Report each one
loaded, or why it does not apply.
