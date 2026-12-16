# Ges-I-Lubczyk Documentation

**Type:** Index · **Status:** Living

A B2C shop for premium jarred and canned food, built as a hard fork of nopCommerce 5. Living
documents change in the same change as their code. Documentation rules: the harness plugin's
`references/documentation-standard.md`; `docs-standards-check` is the gate.

## Architecture

Shared conventions live in common-docs (`$STANDARDS`); these pages map them onto **this** repository,
deviations included ([`../.harness/overrides.md`](../.harness/overrides.md)).

- [Architecture hub](Architecture/README.md) — this repo's binding rules and the nopCommerce framework reference

## Domain

- [Business logic hub](BusinessLogic/README.md) — what the mechanisms we built do, corner cases included
- [Product ingredients](BusinessLogic/product-ingredients.md) — ingredient lists with composite ingredients and nutrition
- [Product serving suggestions](BusinessLogic/product-serving-suggestions.md) — a serving suggestion per product
- [Production batches and labels](BusinessLogic/product-production-labels.md) — batches and printable product labels

## Glossary

- [Glossary hub](Glossary/README.md) — how entries are grown and the entry schema
- [Shop](Glossary/shop.md) — canonical shop terms and aliases to avoid

## Specs

One folder per Task, Epic or Spike, its fields and stage attachments, written by the harness pipeline
(`nm-specify`, `nm-refine`, `nm-spike`, `nm-implement`) with this repository as the tracker.

- [Specs](Specs/README.md) — found by ticket ID

## Conventions

- [Rules](Architecture/README.md#rules) — this repo's binding conventions, each the local rule an overrides entry points at

Repo map, task reading paths and verification commands: [`../AGENTS.md`](../AGENTS.md).
