# Harness overrides

Deliberate deviations from the shared harness and standards, for this repository only.
Read at step 0b of every pipeline entry point. Not checked in CI: run
`$PIPELINE/scripts/lint-config.py` locally after editing (rule IDs resolve only where the
standards are synced).

Two levels:

- **A single rule.** Address it by rule ID (`TEST-3`) — the prefix registry lives in
  `$STANDARDS/overview.md`. The repo never has to copy a whole standard to change one line.
- **A whole skill.** A skill file of the same name inside this repo already replaces the
  shared one; record it here so it reads as a decision rather than as drift.

Every entry needs a `Reason:`. An entry without one is a defect, and the shared rule stays
in force.

Why so many: `$STANDARDS` is written for Northmill .NET services (EF Core, Minimal API, DDD
aggregates, handlers, outbox, SDK packages, AWS AppConfig, CodeArtifact). This repository is a hard
fork of nopCommerce 5 (Linq2DB + FluentMigrator, `IRepository<T>` services, MVC controllers, plugins,
NUnit). Rules that hold as written are not listed. A rule marked for another `architecture.profile`
(ENT-6, HND-6) is out of force by the profile and needs no entry.

## whole-skill

- database-standards-check — SHADOWED by .claude/skills/database-standards-check — Reason: no EF Core; the router loads the Linq2DB/FluentMigrator skills (data-access, migration, entity-extension, caching, upgrade-safety).
- api-standards-enforcer — SHADOWED by .claude/skills/api-standards-enforcer — Reason: no Minimal API; the router loads the MVC admin-UI, security, localization and plugin skills.
- testing-standards-check — SHADOWED by .claude/skills/testing-standards-check — Reason: NUnit 4 + AwesomeAssertions + Moq, a framework the testing.profile axis (tunit | xunit) does not offer; Docs/Architecture/framework/13-testing.md is the mechanics document.

## $STANDARDS — LAYER (layering)

- LAYER-1 (General architecture overview) — REPLACE: Docs/Architecture/rules/01-architecture-and-standards.md#Layer map (dependencies point inward only); Docs/Architecture/framework/01-architecture-and-source-layout.md#Onion architecture — Reason: layers are Nop.Core, Nop.Data, Nop.Services, Nop.Web.Framework, Nop.Web plus plugins, not Domain/Application/Infrastructure modules.
- LAYER-2 (Golden rules) — REPLACE: Docs/Architecture/rules/01-architecture-and-standards.md#Layer map (dependencies point inward only) — Reason: inward dependencies hold; no outbox or request-scoped transaction; entities are plain records and invariants live in services.
- LAYER-3 (Core building blocks) — REPLACE: Docs/Architecture/rules/01-architecture-and-standards.md#Layer map (dependencies point inward only) — Reason: Entity<TId>, handlers, outbox, Minimal API and endpoint filters do not exist here.
- LAYER-4 (Class type allocation) — REPLACE: Docs/Architecture/rules/02-extensibility-and-plugins.md#Decision tree: where does new functionality go? — Reason: no Modules/*.Common layout; plugin-first placement under src/Plugins/Nop.Plugin.{Group}.{Name}.
- LAYER-5 (Where do I put this) — REPLACE: Docs/Architecture/rules/02-extensibility-and-plugins.md#Decision tree: where does new functionality go? — Reason: nopCommerce extension points decide placement.
- LAYER-6 (Behaviour placement (profile-dependent)) — REPLACE: Docs/Architecture/rules/01-architecture-and-standards.md#Layer map (dependencies point inward only) — Reason: the service-orchestrated half holds, but there is no pipeline behaviour owning the transaction and no outbox; services save through IRepository<T>, which publishes the entity events after the write.

## $STANDARDS — CORE (core concepts)

- CORE-2 (What "configuration" means concretely) — REPLACE: Docs/Architecture/rules/00-system-instructions.md (the shop framing); Docs/Architecture/rules/05-domain-gastronomy-guidelines.md#What to reuse before building new — Reason: configuration dimensions are nopCommerce's own (ISettings, product attributes and specifications, store mapping, ACL).

## $STANDARDS — ENT (entities & aggregates)

- ENT-1 (Entity<TId> base class) — REPLACE: Docs/Architecture/framework/03-data-access-linq2db-fluentmigrator.md#Core building blocks — Reason: entities derive from BaseEntity (int Id); no domain-event collection or audit timestamps.
- ENT-2 (Invariants and domain exceptions) — REPLACE: Docs/Architecture/rules/01-architecture-and-standards.md#Layer map; Docs/Architecture/framework/08-settings-permissions-validation.md#Validation — Reason: entities carry no behaviour; rules are enforced in Nop.Services and validators.
- ENT-3 (State mutation methods) — REPLACE: Docs/Architecture/framework/03-data-access-linq2db-fluentmigrator.md#Core building blocks — Reason: entities expose public get/set properties mapped by NopEntityBuilder; services mutate them.
- ENT-4 (Typed IDs) — DISABLE — Reason: int identity Ids from BaseEntity; no typed GUIDs.
- ENT-7 (External I/O from the application layer) — REPLACE: Docs/Architecture/rules/01-architecture-and-standards.md#Layer map (dependencies point inward only) — Reason: services do the I/O, as the rule says, but entities have no methods or domain events to call; the outbox order does not apply.
- ENT-8 (Examples) — DISABLE — Reason: examples built on Entity<TId> and provider method injection.

## $STANDARDS — HND (application handlers)

- HND-1 (Keep handlers thin) — REPLACE: .claude/skills/admin-ui-standards-check/SKILL.md#Controller — Reason: no MediatR handlers; thin controller, model factory, service.
- HND-2 (Data access: inject the DbContext) — REPLACE: Docs/Architecture/framework/03-data-access-linq2db-fluentmigrator.md#Core building blocks — Reason: no DbContext; inject IRepository<T>.
- HND-3 (Transaction boundary) — DISABLE — Reason: no unit of work or pipeline behaviour; IRepository writes commit per call.
- HND-4 (Query handlers) — DISABLE — Reason: Linq2DB has no change tracker; AsNoTracking is moot.
- HND-5 (One aggregate per transaction) — DISABLE — Reason: no aggregates or eventual consistency; events are synchronous in-process.
- HND-7 (Examples) — DISABLE — Reason: MediatR and DbContext examples.

## $STANDARDS — OUTBOX

- OUTBOX-1 (Use the shared outbox package) — DISABLE — Reason: no outbox; IEventPublisher is in-process (Docs/Architecture/framework/07-events-and-scheduled-tasks.md).
- OUTBOX-2 (How an event reaches the outbox) — DISABLE — Reason: no outbox.
- OUTBOX-3 (Asserting emission in tests) — DISABLE — Reason: no outbox.
- OUTBOX-4 (Examples) — DISABLE — Reason: no outbox.

## $STANDARDS — EP (endpoints)

- EP-1 (Binding request data) — REPLACE: .claude/skills/admin-ui-standards-check/SKILL.md#Models and validation — Reason: MVC model binding to BaseNopModel view models.
- EP-2 (File placement) — REPLACE: Docs/Architecture/framework/05-plugin-system.md#Project skeleton — Reason: controllers live in a plugin's Controllers/ or in Nop.Web Areas/Admin.
- EP-3 (Declared API behaviour) — DISABLE — Reason: no OpenAPI endpoint metadata on MVC actions.
- EP-4 (No business logic in an endpoint) — REPLACE: .claude/skills/admin-ui-standards-check/SKILL.md#Controller — Reason: same intent, as a thin MVC controller.
- EP-5 (Minimal APIs, not MVC controllers) — REPLACE: Docs/Architecture/framework/05-plugin-system.md#Handling requests (Controllers / Models / Views) — Reason: MVC controllers are the only request mechanism.
- EP-6 (Examples) — DISABLE — Reason: Minimal API examples.

## $STANDARDS — FILT (endpoint filters)

- FILT-1 (What a filter is for) — DISABLE — Reason: no endpoint filters; structural validation is BaseNopValidator.
- FILT-2 (Separate the validator from the filter) — REPLACE: Docs/Architecture/framework/08-settings-permissions-validation.md#Validation — Reason: validators are BaseNopValidator<TModel>, run automatically.
- FILT-3 (Apply filters declaratively) — REPLACE: .claude/skills/admin-ui-standards-check/SKILL.md#Controller — Reason: MVC filter attributes ([AuthorizeAdmin], [AutoValidateAntiforgeryToken], [CheckPermission]).
- FILT-4 (What a filter returns on failure) — DISABLE — Reason: invalid input re-renders the view with ModelState; no ProblemDetails.
- FILT-5 (Examples) — DISABLE — Reason: endpoint-filter examples.

## $STANDARDS — PROV (providers)

- PROV-1 (The interface belongs to the domain) — REPLACE: Docs/Architecture/rules/00-system-instructions.md rule 4; Docs/Architecture/framework/06-plugin-types-reference.md — Reason: outbound integrations are plugins implementing the narrowest nopCommerce extension interface.
- PROV-2 (Naming) — REPLACE: Docs/Architecture/rules/00-system-instructions.md rule 7 — Reason: names follow nopCommerce; the interface is fixed by the extension point.
- PROV-5 (Error translation) — REPLACE: Docs/Architecture/framework/12-coding-standards.md#Conventions the shared engineering standards would get wrong here (Errors) — Reason: no HTTP 502 mapping; plugins report errors in the extension point's result object or throw NopException.
- PROV-7 (Examples) — DISABLE — Reason: typed-ID domain models.

## $STANDARDS — SDKC (SDK contracts)

- SDKC-1 (What lives in the SDK) — DISABLE — Reason: no SDK or contracts project; nothing is consumed by other services.
- SDKC-2 (Independent of the domain) — DISABLE — Reason: no SDK.
- SDKC-3 (Naming) — DISABLE — Reason: no SDK.
- SDKC-4 (Forward compatibility) — DISABLE — Reason: no SDK.
- SDKC-5 (No behaviour in a DTO) — DISABLE — Reason: no SDK.
- SDKC-6 (Examples) — DISABLE — Reason: no SDK.

## $STANDARDS — API (API design)

- API-1 (API Versioning) — DISABLE — Reason: no REST API owned here; MVC storefront and admin.
- API-2 (Endpoint Conventions) — REPLACE: .claude/skills/admin-ui-standards-check/SKILL.md#Routes — Reason: routes via IRouteProvider and {Name}Defaults constants, not REST resources.
- API-3 (Pagination) — REPLACE: .claude/skills/data-access-standards-check/SKILL.md#Queries — Reason: IPagedList; admin grids via search models.
- API-4 (Filtering) — REPLACE: .claude/skills/data-access-standards-check/SKILL.md#Queries — Reason: filters composed on IRepository<T>.Table from search-model fields.
- API-5 (HTTP Methods & Status Codes) — DISABLE — Reason: MVC GET/POST actions return views or grid JSON.
- API-6 (Request & Response DTOs) — REPLACE: .claude/skills/admin-ui-standards-check/SKILL.md#Models and validation — Reason: BaseNopModel view models.
- API-7 (Error Responses) — DISABLE — Reason: no ProblemDetails.
- API-8 (Validation) — REPLACE: Docs/Architecture/framework/08-settings-permissions-validation.md#Validation — Reason: no endpoint filters.
- API-9 (Authorization & Security) — REPLACE: .claude/skills/security-permissions-check/SKILL.md#Permissions — Reason: [CheckPermission] and IPermissionService, not RequireAuthorization.
- API-10 (Endpoint Checklist) — REPLACE: .claude/skills/admin-ui-standards-check/SKILL.md#Before calling admin work done — Reason: the MVC equivalent.
- API-11 (OpenAPI / Swagger Integration) — DISABLE — Reason: no OpenAPI.
- API-12 (References) — DISABLE — Reason: links only to disabled standards.

## $STANDARDS — DB (EF Core / PostgreSQL)

- DB-1 (EF Core Setup) — DISABLE — Reason: no EF Core; Linq2DB.
- DB-2 (Entity Type Configuration) — REPLACE: Docs/Architecture/framework/03-data-access-linq2db-fluentmigrator.md#Core building blocks — Reason: mapping via NopEntityBuilder<T>.
- DB-3 (Database Schema Naming) — REPLACE: Docs/Architecture/framework/03-data-access-linq2db-fluentmigrator.md#Database schema at a glance; Docs/Architecture/rules/03-database-postgres.md — Reason: PascalCase names plus INameCompatibility, not snake_case; strings are citext.
- DB-4 (Migrations) — REPLACE: .claude/skills/migration-standards-check/SKILL.md#Shape — Reason: hand-written FluentMigrator [NopMigration] classes.
- DB-5 (Performance Optimization) — REPLACE: .claude/skills/data-access-standards-check/SKILL.md#Queries — Reason: Include/AsNoTracking do not exist; N+1 and paging rules are there.
- DB-6 (Transactional Safety) — DISABLE — Reason: no unit of work or SaveChanges.
- DB-7 (Schema Changes, Zero-Downtime) — REPLACE: .claude/skills/migration-standards-check/SKILL.md#Idempotency and re-runs — Reason: the same expand/contract rule; migrations run at startup.
- DB-8 (Database Checklist) — REPLACE: .claude/skills/data-access-standards-check/SKILL.md; .claude/skills/migration-standards-check/SKILL.md — Reason: the local checklists.
- DB-9 (References) — DISABLE — Reason: EF links.

## $STANDARDS — EFM (EF Core migrations)

- EFM-1 (Never do this) — REPLACE: .claude/skills/migration-standards-check/SKILL.md#Shape — Reason: FluentMigrator migrations are hand-written by design; no generator or snapshot.
- EFM-2 (Always do this) — REPLACE: Docs/Architecture/framework/03-data-access-linq2db-fluentmigrator.md#Creating a brand-new plugin-owned entity (full walkthrough) — Reason: the local procedure.
- EFM-3 (Command shape) — DISABLE — Reason: no dotnet-ef.
- EFM-4 (Verification) — REPLACE: AGENTS.md#How to verify; .claude/skills/migration-standards-check/SKILL.md#Tests — Reason: the SQLite test provider runs migrations.
- EFM-5 (Allowed manual edits) — REPLACE: .claude/skills/migration-standards-check/SKILL.md#Hard boundaries — Reason: never edit a shipped migration; never touch UpgradeTo*/.

## $STANDARDS — DDB (DynamoDB)

- DDB-1 — DISABLE — Reason: no DynamoDB.
- DDB-2 — DISABLE — Reason: no DynamoDB.
- DDB-3 — DISABLE — Reason: no DynamoDB.
- DDB-4 — DISABLE — Reason: no DynamoDB.
- DDB-5 — DISABLE — Reason: no DynamoDB.
- DDB-6 — DISABLE — Reason: no DynamoDB.
- DDB-7 — DISABLE — Reason: no DynamoDB.
- DDB-8 — DISABLE — Reason: no DynamoDB.
- DDB-9 — DISABLE — Reason: no DynamoDB.
- DDB-10 — DISABLE — Reason: no DynamoDB.

## $STANDARDS — TEST (testing)

- TEST-1 (Test Project Structure) — REPLACE: Docs/Architecture/framework/13-testing.md#Project layout — Reason: per-layer Nop.*.Tests projects under src/Tests/Nop.Tests.
- TEST-2 (Fixtures and Builders) — REPLACE: Docs/Architecture/framework/13-testing.md#Canonical shape — Reason: entities are plain records built inline; no builder or fixture library.
- TEST-3 (Mocking External Dependencies) — REPLACE: AGENTS.md#What this repo is (test stack); Docs/Architecture/framework/13-testing.md#Unit Testing — Reason: Moq plus the ServiceTest container over SQLite; no NSubstitute or WebApplicationFactory.
- TEST-4 (Test Naming Convention) — REPLACE: Docs/Architecture/framework/13-testing.md#Rules (test names) — Reason: the repo's tests use MethodName_Outcome_Condition, not When/Should.
- TEST-5 (Coverage Requirements) — REPLACE: .claude/skills/testing-standards-check/SKILL.md#Coverage gates (part of the change, not follow-up) — Reason: gates keyed to services, consumers, migrations and controllers, not handlers.
- TEST-6 (Suite Hygiene) — REPLACE: Docs/Architecture/framework/13-testing.md#Rules; .claude/skills/testing-standards-check/SKILL.md#Shape — Reason: AAA holds; Moq, not NSubstitute; delete-before-assert and try/finally cleanup on the shared SQLite database.
- TEST-8 (Framework Mechanics) — REPLACE: Docs/Architecture/framework/13-testing.md#Canonical shape — Reason: NUnit 4 + AwesomeAssertions, neither the TUnit nor the xUnit profile.

## $STANDARDS — TUNIT / XUNIT (testing mechanics)

- TUNIT-1 — DISABLE — Reason: NUnit 4; no tunit profile.
- TUNIT-2 — DISABLE — Reason: NUnit 4; no tunit profile.
- TUNIT-3 — DISABLE — Reason: NUnit 4; no tunit profile.
- TUNIT-4 — DISABLE — Reason: NUnit 4; no tunit profile.
- TUNIT-5 — DISABLE — Reason: NUnit 4; no tunit profile.
- TUNIT-6 — DISABLE — Reason: NUnit 4; no tunit profile.
- XUNIT-1 — DISABLE — Reason: NUnit 4; no xunit profile.
- XUNIT-2 — DISABLE — Reason: NUnit 4; no xunit profile.
- XUNIT-3 — DISABLE — Reason: NUnit 4; no xunit profile.
- XUNIT-4 — DISABLE — Reason: NUnit 4; no xunit profile.
- XUNIT-5 — DISABLE — Reason: NUnit 4; no xunit profile.
- XUNIT-6 — DISABLE — Reason: NUnit 4; no xunit profile.

## $STANDARDS — ERR (error handling)

- ERR-1 (Exception Hierarchy) — REPLACE: Docs/Architecture/framework/12-coding-standards.md#Conventions the shared engineering standards would get wrong here (Errors) — Reason: NopException is the service-layer exception; no abstract base carrying HttpStatusCode.
- ERR-2 (Creating Custom Exceptions) — REPLACE: Docs/Architecture/framework/12-coding-standards.md#Conventions the shared engineering standards would get wrong here (Errors) — Reason: services throw NopException with a localized message; no custom exception types.
- ERR-3 (HTTP Status Code Mapping) — DISABLE — Reason: MVC; no exception-to-status mapping layer.
- ERR-4 (Exception Handling Middleware) — REPLACE: Docs/Architecture/framework/12-coding-standards.md#Conventions the shared engineering standards would get wrong here (Errors); Docs/Architecture/rules/00-system-instructions.md rule 10 — Reason: the framework's global handling owns unexpected failures.
- ERR-5 (ProblemDetails Response Format) — DISABLE — Reason: no ProblemDetails; nopCommerce error page.
- ERR-6 (Throwing in Domain & Application Layers) — REPLACE: Docs/Architecture/framework/12-coding-standards.md#Conventions the shared engineering standards would get wrong here (Errors) — Reason: throw from services; entities have no methods; no defensive try/catch.
- ERR-7 (Logging Strategy) — REPLACE: Docs/Architecture/framework/12-coding-standards.md#Conventions the shared engineering standards would get wrong here (Logging) — Reason: Nop ILogger takes plain strings; log identifiers, not payloads.
- ERR-8 (Examples by Module) — DISABLE — Reason: sample hierarchy.
- ERR-9 (Testing Exceptions) — REPLACE: Docs/Architecture/framework/13-testing.md#Rules — Reason: Assert.ThrowsAsync<T> as the existing tests do.
- ERR-10 (Checklist: New Exception) — DISABLE — Reason: no custom exception hierarchy to extend.
- ERR-11 (References) — DISABLE — Reason: links only.

## $STANDARDS — EVT (event design)

- EVT-1 (Event Naming Convention) — REPLACE: Docs/Architecture/framework/07-events-and-scheduled-tasks.md#Publishing an event — Reason: plain event classes plus the free EntityInserted/Updated/DeletedEvent<T>.
- EVT-2 (Event Type Classification) — DISABLE — Reason: no DomainEvent/IEvent split or EventBridge.
- EVT-3 (Event Base Structure) — DISABLE — Reason: no DomainEvent base.
- EVT-4 (CorrelationId Propagation) — DISABLE — Reason: the platform's events carry no correlation id.
- EVT-5 (Event Versioning Strategy) — REPLACE: .claude/skills/upgrade-safety-detector/SKILL.md — Reason: events are in-process public types other plugins consume.
- EVT-6 (Publishing & Outbox) — REPLACE: .claude/skills/event-consumer-standards-check/SKILL.md — Reason: synchronous IEventPublisher, no outbox.
- EVT-7 (Event Examples) — DISABLE — Reason: DomainEvent examples.
- EVT-8 (Immutability & Audit) — DISABLE — Reason: events are never persisted.
- EVT-9 (Checklist: New Event) — REPLACE: .claude/skills/event-consumer-standards-check/SKILL.md — Reason: the local checklist.
- EVT-10 (References) — DISABLE — Reason: links only.

## $STANDARDS — OBS / LOG (observability, logging)

- OBS-1 (Setup) — DISABLE — Reason: no OpenTelemetry; nopCommerce's database logger.
- OBS-2 (Correlation) — DISABLE — Reason: no trace-context plumbing.
- OBS-3 (Metrics) — DISABLE — Reason: no Meter or OTel exporter.
- OBS-4 (Monitoring Checklist) — DISABLE — Reason: built on the OTel setup.
- OBS-5 (References) — DISABLE — Reason: links only.
- LOG-2 (Structured Logging in Code) — DISABLE — Reason: Nop.Services.Logging.ILogger takes plain message strings.
- LOG-3 (Log Output) — DISABLE — Reason: logs are rows in the database Log table, not JSON console output.
- LOG-4 (Logging Best Practices) — REPLACE: Docs/Architecture/framework/12-coding-standards.md#Conventions the shared engineering standards would get wrong here (Logging) — Reason: structured-property advice is moot; the no-PII, no-payload rule is kept.
- LOG-5 (References) — DISABLE — Reason: links only.

## $STANDARDS — CFG / ACP (configuration)

- CFG-1 (Config stack resources) — DISABLE — Reason: no AWS AppConfig.
- CFG-2 (Environment variables) — REPLACE: Docs/Architecture/rules/04-deployment-aws-ecs.md#Configuration via environment variables, not baked-in appsettings — Reason: appsettings sections overridden by Section__Key variables.
- CFG-3 (ECS tasks) — REPLACE: Docs/Architecture/rules/04-deployment-aws-ecs.md#Configuration via environment variables, not baked-in appsettings — Reason: task-definition environment and secrets lists.
- CFG-4 (Consuming configuration in code) — REPLACE: Docs/Architecture/framework/08-settings-permissions-validation.md#Settings — Reason: no IOptions binding; ISettings via ISettingService.
- ACP-1 — DISABLE — Reason: no AppConfig, so no proxy.
- ACP-2 — DISABLE — Reason: no AppConfig, so no proxy.
- ACP-3 — DISABLE — Reason: no AppConfig, so no proxy.
- ACP-4 — DISABLE — Reason: no AppConfig, so no proxy.

## $STANDARDS — CFN (CloudFormation stacks)

- CFN-1 — DISABLE — Reason: no CloudFormation or CDK in the repository; ECS infrastructure is managed outside it.
- CFN-2 — DISABLE — Reason: no CloudFormation in the repository.
- CFN-3 — DISABLE — Reason: no CloudFormation in the repository.
- CFN-4 — DISABLE — Reason: no CloudFormation in the repository.
- CFN-5 — DISABLE — Reason: no CloudFormation in the repository.
- CFN-6 — DISABLE — Reason: no CloudFormation in the repository.

## $STANDARDS — DOCKER

- DOCKER-1 (Base images) — REPLACE: Docs/Architecture/rules/04-deployment-aws-ecs.md#Container image — Reason: the same Alpine base images; packages from nuget.org and Alpine repositories; no CodeArtifact.
- DOCKER-2 (Multi-stage builds) — REPLACE: Docs/Architecture/rules/04-deployment-aws-ecs.md#Container image — Reason: the build stage must build the whole NopCommerce.sln before publishing Nop.Web.
- DOCKER-3 (.NET runtime image) — REPLACE: Docs/Architecture/rules/04-deployment-aws-ecs.md#Container image — Reason: needs icu-data-full, libgdiplus, tiff, gcompat; ASPNETCORE_URLS on port 80; ALB health check on `/`, no curl.
- DOCKER-4 (Build context and .dockerignore) — REPLACE: Docs/Architecture/rules/04-deployment-aws-ecs.md#Container image — Reason: the full-solution build needs every project in the context, test projects included.
- DOCKER-6 (Target platform) — DISABLE — Reason: no artifact-deployment context file; the Dockerfile uses FROM --platform=$BUILDPLATFORM.
- DOCKER-7 (CodeArtifact token secret) — DISABLE — Reason: no CodeArtifact.
- DOCKER-8 (Token only within its step) — DISABLE — Reason: no CodeArtifact.
- DOCKER-9 (Every download step mounts the secret) — DISABLE — Reason: no CodeArtifact.

## $STANDARDS — SEC (security)

- SEC-1 (Authorization at the boundary) — REPLACE: .claude/skills/security-permissions-check/SKILL.md#Permissions — Reason: [AuthorizeAdmin], [CheckPermission] and IPermissionConfigManager, not RequireAuthorization.
- SEC-2 (Untrusted input) — REPLACE: .claude/skills/security-permissions-check/SKILL.md#Input and injection — Reason: BaseNopValidator with bounded lengths; failures re-render the form.
- SEC-3 (Data access) — REPLACE: .claude/skills/security-permissions-check/SKILL.md#Input and injection — Reason: Linq2DB parameterises; no raw SQL.
- SEC-4 (Deserialization) — REPLACE: Docs/Architecture/framework/12-coding-standards.md#Conventions the shared engineering standards would get wrong here (JSON) — Reason: the framework is built on Newtonsoft; TypeNameHandling stays None.

## $STANDARDS — AUDIT (audit trail)

- AUDIT-2 (Traceability: correlation and actor) — DISABLE — Reason: no CorrelationId chain or actor-bearing domain events; actor traces are nopCommerce's order notes and activity log.
- AUDIT-1 (What counts as a financial record) — REPLACE: Docs/Architecture/rules/06-technical-considerations.md#Aspects to check here (11. Financial records) — Reason: in a shop every product carries a price; orders, payments, refunds and gift-card balances are financial, catalog prices, discounts and settings are configuration.
- AUDIT-3 (Financial records are not deleted) — REPLACE: Docs/Architecture/rules/06-technical-considerations.md#Aspects to check here (11. Financial records) — Reason: holds for orders and payments, which nopCommerce already keeps (orders copy their prices); catalog prices are edited in place by design.

## $STANDARDS — SDK / DOC (SDK design, documentation compliance)

- SDK-1 — DISABLE — Reason: no SDK or NuGet package is published.
- SDK-2 — DISABLE — Reason: no SDK.
- SDK-3 — DISABLE — Reason: no SDK.
- SDK-4 — DISABLE — Reason: no SDK.
- SDK-5 — DISABLE — Reason: no SDK.
- SDK-6 — DISABLE — Reason: no SDK.
- SDK-7 — DISABLE — Reason: no SDK.
- SDK-8 — DISABLE — Reason: no SDK.
- SDK-9 — DISABLE — Reason: no SDK.
- SDK-10 — DISABLE — Reason: no SDK.
- SDK-11 — DISABLE — Reason: no SDK.
- SDK-12 — DISABLE — Reason: no SDK.
- SDK-13 — DISABLE — Reason: no SDK.
- DOC-1 (Domain Documentation Requirements) — REPLACE: AGENTS.md#Process constraints (item 3) — Reason: behaviour docs go in Docs/BusinessLogic in the same change; no cross-service event or exception contracts.
- DOC-2 (SDK/API Documentation) — DISABLE — Reason: no SDK.
- DOC-3 (Breaking Changes Detection) — REPLACE: .claude/skills/upgrade-safety-detector/SKILL.md — Reason: breaking means an installed store's upgrade (SystemName, settings, locale keys, schema, public service signatures).
- DOC-4 (Automated Compliance Verification) — DISABLE — Reason: SDK and domain-event validators that do not apply.
- DOC-5 (Documentation Review Checklist) — DISABLE — Reason: events, exceptions and CorrelationId checklist.
- DOC-6 (Standards by Audience) — DISABLE — Reason: event and exception docs.
- DOC-7 (Documentation Lifecycle) — DISABLE — Reason: SDK and domain-validator flow.
- DOC-8 (Checklist: Complete Documentation) — DISABLE — Reason: SDK and event flow.
- DOC-9 (References) — DISABLE — Reason: links only.

## $STANDARDS — CONV / CMT (conventions, comments)

- CONV-1 (Tech stack) — REPLACE: AGENTS.md#What this repo is — Reason: nopCommerce 5 hard fork, Linq2DB, NUnit/Moq/AwesomeAssertions, nuget.org; no MediatR or CodeArtifact.
- CONV-2 (C# style) — REPLACE: Docs/Architecture/framework/12-coding-standards.md; .editorconfig — Reason: no mandatory CancellationToken parameter; NopException, not a solution base exception.
- CONV-3 (JSON) — REPLACE: Docs/Architecture/framework/12-coding-standards.md#Conventions the shared engineering standards would get wrong here (JSON) — Reason: Newtonsoft is a framework-wide dependency.
- CONV-4 (Entity Framework Core) — REPLACE: Docs/Architecture/rules/01-architecture-and-standards.md#Data access — Reason: no EF Core, ever.
- CONV-5 (Dependency injection) — REPLACE: Docs/Architecture/rules/01-architecture-and-standards.md#Dependency injection — Reason: INopStartup and ITypeFinder; ISettings, not IOptions validation.
- CONV-6 (AWS & integrations) — DISABLE — Reason: no AWS SDK clients, SQS, EventBridge or AppConfig in code.
- CONV-7 (Infrastructure as code) — DISABLE — Reason: no infrastructure as code in the repository.
- CMT-2 (What to remove / avoid) — REPLACE: Docs/Architecture/framework/12-coding-standards.md#Conventions the shared engineering standards would get wrong here (Comments) — Reason: XML docs on every public member and short why-comments are the established convention in core and the repo's plugins.
- CMT-1 (Scope) — REPLACE: Docs/Architecture/framework/12-coding-standards.md#Conventions the shared engineering standards would get wrong here (Comments) — Reason: production code here is documented, as nopCommerce core is; the rule's scope would strip every file.
- CMT-3 (Exceptions (keep minimal)) — REPLACE: Docs/Architecture/framework/12-coding-standards.md#Conventions the shared engineering standards would get wrong here (Comments) — Reason: its "no XML docs inside a module" contradicts the documented XML-doc and why-comment convention.
- CMT-5 (Preferred alternatives to comments in production code) — REPLACE: Docs/Architecture/framework/12-coding-standards.md#Conventions the shared engineering standards would get wrong here (Comments) — Reason: comments are not a last resort here; naming still comes first, but XML docs stay.
- CMT-4 (Proactive behaviour) — REPLACE: Docs/Architecture/framework/12-coding-standards.md#Conventions the shared engineering standards would get wrong here (Comments) — Reason: a new public type or member gets its XML doc like its siblings, without being asked.

## $STANDARDS — PS / PROJ / PKG / LIB (scripts, projects, packages)

- PS-1 (Running commands) — DISABLE — Reason: no PowerShell automation; verification is the plain dotnet CLI (AGENTS.md#How to verify).
- PS-2 (Adding scripts) — DISABLE — Reason: repository automation is Python (.github/scripts/).
- PS-3 (CustomEnvironment) — DISABLE — Reason: no CustomEnvironment stack.
- PROJ-1 (Solution and project names) — REPLACE: Docs/Architecture/rules/00-system-instructions.md rule 7; AGENTS.md#What this repo is — Reason: NopCommerce.sln, Nop.{Layer}, Nop.Plugin.{Group}.{Name}.
- PROJ-2 (Root namespace and assembly name) — REPLACE: Docs/Architecture/rules/00-system-instructions.md rule 7 — Reason: Nop.* namespaces; no Northmill.* prefix.
- PROJ-3 (Package versions) — DISABLE — Reason: no central package management; versions on each csproj PackageReference, as upstream lays them out.
- PKG-1 (Where the files live) — DISABLE — Reason: no Directory.Packages.props; Directory.Build.props lives in src/.
- PKG-2 (Enabling central package management) — DISABLE — Reason: central package management is off, as upstream nopCommerce has it.
- PKG-3 (Package sources) — REPLACE: nuget.config; .claude/skills/dotnet-build-doctor/SKILL.md — Reason: a single nuget.org source with <clear/>; no CodeArtifact.
- PKG-4 (PackageVersion versus PackageReference) — DISABLE — Reason: PackageReference carries the Version.
- PKG-5 (Detecting a test project) — DISABLE — Reason: no IsTestProject flag or central package items.
- PKG-6 (Pinning an exact version) — REPLACE: Docs/Architecture/framework/12-coding-standards.md#Conventions the shared engineering standards would get wrong here (Package versions) — Reason: no PackageVersion entries.
- PKG-7 (Conditional versions) — DISABLE — Reason: a single TFM and no central package management.
- PKG-8 (Adding or upgrading a package) — REPLACE: steps 1-2 hold; set the Version on the csproj PackageReference, then AGENTS.md#How to verify — Reason: no central package management.
- PKG-9 (Worked example) — DISABLE — Reason: a central-package-management example.
- LIB-1 (How a cap is applied) — REPLACE: Docs/Architecture/framework/12-coding-standards.md#Conventions the shared engineering standards would get wrong here (Package versions) — Reason: no Directory.Packages.props.
- LIB-2 (Moq) — REPLACE: AGENTS.md#What this repo is (test stack) — Reason: Moq 4.20.72 is the declared mock library.
- LIB-3 (FluentAssertions) — REPLACE: Docs/Architecture/framework/13-testing.md#Unit Testing — Reason: AwesomeAssertions 9.4.0 replaces FluentAssertions and framework asserts.
- LIB-11 (Pomelo) — DISABLE — Reason: no EF Core.

## $STANDARDS — GHW / IDE (workflows, formatters)

- GHW-2 (Third-party actions) — DISABLE — Reason: a personal-account repository cannot reach the Northmill-Engineering action wrappers; it uses actions/* directly.
- IDE-1 (JetBrains Rider) — REPLACE: .editorconfig; Docs/Architecture/framework/12-coding-standards.md — Reason: the nopCommerce style is machine-enforced; the Northmill Rider style would conflict with it.
