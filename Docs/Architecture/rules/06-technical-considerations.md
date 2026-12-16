# Technical Considerations — nopCommerce additions

**Type:** Rulebook · **Status:** Living

## At a glance

- Governs: the nopCommerce-specific technical aspects a Task's refinement must address before it reads `Ready`, on top of the harness checklist.
- Deviates from: `AUDIT-1` and `AUDIT-3` (audit trail), narrowed by aspect 11 to the shop's money records; the other aspects have no shared counterpart.
- The one thing to remember: each aspect gets either how it is addressed or `N/A` with a one-line reason, never silence.

Cross-cutting technical aspects a Task in this repo must also address before its refinement reads
`Ready`, **in addition to** the harness checklist (`$PIPELINE/templates/technical-considerations-checklist.md`).
They hold because this is a multi-store, multi-instance nopCommerce shop; `refinement-verifier` checks
each against the approach and the real code, and `reviewer` against the diff.

This list only covers aspects **not already owned by another document**. For those, it points at the
owner instead of restating the rules:

| Aspect | Owned by |
|---|---|
| Layering, DI, where new code goes | [`rules/01`](01-architecture-and-standards.md), [`02`](02-extensibility-and-plugins.md) |
| Entities, repositories, migrations | [`framework/03`](../framework/03-data-access-linq2db-fluentmigrator.md) |
| Adding data to a core entity | [`framework/04`](../framework/04-extending-core-entities.md) |
| Plugin lifecycle, plugin types | [`framework/05`](../framework/05-plugin-system.md), [`06`](../framework/06-plugin-types-reference.md) |
| Events, scheduled tasks | [`framework/07`](../framework/07-events-and-scheduled-tasks.md) |
| Settings, permissions, validation | [`framework/08`](../framework/08-settings-permissions-validation.md) |
| Themes, widget zones | [`framework/09`](../framework/09-theming-and-design.md) |
| PostgreSQL specifics (`citext`, provider syntax) | [`rules/03`](03-database-postgres.md) |
| Docker / ECS | [`rules/04`](04-deployment-aws-ecs.md) |
| Tests | [`framework/13`](../framework/13-testing.md) |

## Aspects to check here

1. **Concurrency & idempotency.** Can two requests touching the same entity race? Is a retried operation
   safe to replay? For an `IScheduleTask`: ECS can run more than one instance of the app, so a task that
   assumes it is the only runner is a bug, not a risk.
2. **Authorization.** Who may call this? Is the permission enforced at the right layer — an
   `[AuthorizeAdmin]` attribute plus an explicit `IPermissionService` check, not an assumption that the
   caller is already trusted? Does the change expose data this customer/role could not previously reach?
   ACL and store mapping (`IAclService`) where applicable.
3. **Consistency across an operation.** If the change writes more than one entity, or writes and then
   publishes an event, what happens if a later step fails after an earlier one committed? Note that
   `IEventPublisher` is **synchronous and in-process** — a consumer that throws propagates back into the
   publisher's call, which is a consistency property, not just an error-handling detail.
4. **Caching & invalidation.** Is anything cached (`IStaticCacheManager`, `IShortTermCacheManager`, a
   built product/category cache) that this change makes stale? Is invalidation explicit, or is it left to
   a TTL — and is that TTL actually acceptable here? Multi-instance: without `DistributedCacheConfig`
   pointing at Redis, in-process caches diverge across ECS tasks.
5. **Installation & upgrade path.** Does this run correctly on an **existing** installation, not only a
   fresh one? Forward-only migrations, new settings needing a default for stores that never saw them,
   new locale resources for stores installed before this change, new permissions not granted to existing
   roles. `UninstallAsync` must remove everything `InstallAsync` added.
6. **Dependency failure / degraded mode.** If an external dependency (payment provider, carrier, SMTP,
   Redis) is down or slow, what does the customer-facing behavior become?
7. **Multi-store / multi-language variation.** nopCommerce supports several stores and languages in one
   installation. Does this behave the same across all of them, or does it need to differ — and if it
   differs, is that implemented or assumed? Every user-visible string must be a locale resource.
8. **Cost or load on a downstream dependency.** Could this be invoked in a way that hammers an external
   API or the database (a per-request external lookup, an N+1 in a listing page, an unbounded query
   without `IPagedList`)?
9. **Configuration/environment differences.** Does behavior differ between the local
   `postgresql-docker-compose.yml` environment and ECS? Is that difference covered by a test, or just
   assumed equivalent?
10. **Existing mechanism vs new code.** Does this add a table, column, or branch where nopCommerce already
    ships the mechanism — `ProductTag`, `SpecificationAttribute`, `ProductAttribute`, `GenericAttribute`,
    an existing widget zone? Catching this at refinement is the point; `reviewer` catches the same pattern
    at PR review, but by then it is already implemented.

11. **Financial records.** In this shop a financial record is an order, its items and totals, a
    payment, a refund or a gift-card balance: they are never physically deleted, and a change to one
    is traced through the order notes or the activity log. Catalog prices, discounts and settings are
    configuration, edited in place as nopCommerce does; a change to them is not `financial` for the
    pipeline profile, though a refinement still says whether past orders keep the value they were
    placed with (they do, since an order copies its prices).

For each item the refinement's `## Technical considerations` states either how it is addressed, or an explicit `N/A` with a one-line
reason — not silence. Silence is what `refinement-verifier` flags as a gap.
