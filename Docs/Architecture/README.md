# Architecture

**Type:** Index · **Status:** Living

How the shared engineering standards map onto this nopCommerce fork. `rules/` holds this repo's binding
conventions, each the local rule a `.harness/overrides.md` entry points at; `framework/` holds the
verified reference on how nopCommerce itself works.

## Rules

- [System instructions](rules/00-system-instructions.md) — the ten non-negotiable rules; read before any change
- [Architecture & standards cheat sheet](rules/01-architecture-and-standards.md) — layers, DI, data, settings, caching, events
- [Extensibility & plugins](rules/02-extensibility-and-plugins.md) — where new functionality goes, step by step
- [PostgreSQL](rules/03-database-postgres.md) — provider specifics and what to avoid
- [Deployment on AWS ECS](rules/04-deployment-aws-ecs.md) — container image, configuration, storage, scaling
- [Domain guidelines](rules/05-domain-gastronomy-guidelines.md) — the food domain mapped onto shop entities
- [Technical considerations](rules/06-technical-considerations.md) — refinement checklist additions for this shop

## Framework

- [Framework reference hub](framework/00-index.md) — how nopCommerce 5 works, one file per subsystem
