# Coding Standards (condensed)

**Type:** Rulebook · **Status:** Living

## At a glance

- Governs: C# naming and style, and the conventions this repo follows where the shared engineering standards differ: comments, errors, logging, JSON, object mapping and package versions.
- Deviates from: PROV-5, ERR-1, ERR-2, ERR-4, ERR-6, ERR-7, LOG-4, SEC-4, CONV-2, CONV-3, CMT-1, CMT-2, CMT-4, PKG-6, LIB-1, IDE-1.
- The one thing to remember: the root `.editorconfig` is the machine-checked source of truth; defer to it over this summary.

Source: adapted from `developer/tutorials/coding-standards.html`. Enforced in this repo by
`.editorconfig` at the root — when in doubt, defer to what `.editorconfig` says over this summary,
since it's the machine-checked source of truth and may have drifted from the docs page.

## Naming

| Element | Convention | Example |
|---|---|---|
| Interface | `I` + PascalCase | `IBatchTrackingService` |
| Class / struct / enum / method / property / namespace | PascalCase | `BatchTrackingService` |
| Public field | PascalCase | rare — prefer properties |
| Private/protected field | `_camelCase` | `private readonly IRepository<T> _repository;` |
| Local variable / parameter | camelCase | `productId` |
| Constant | `SCREAMING_SNAKE_CASE` | `const int MAX_BATCH_LENGTH = 40;` |
| Generic type parameter | `T` + descriptive PascalCase (or bare `T`/`TInput`/`TOutput` when unambiguous) | `TEntity`, `TSession` |

## Style highlights an AI assistant should default to

- **Allman brace style** — opening brace on its own line, always (`if`, `else`, `try`/`catch`/`finally`,
  method bodies).
- `var` **preferred everywhere**, including built-in types (`var x = 5;`, not `int x = 5;`).
- No `this.` qualifier on fields/properties/methods/events.
- Use the C# keyword alias, not the BCL type name (`int`, not `Int32`; `string`, not `String`).
- Block bodies for methods/constructors/operators (`{ return x; }`), but **expression bodies for
  simple properties/indexers/lambdas** (`public int Age => _age;`).
- Pattern matching over cast-then-check (`if (o is int i)`, not `if (o is int) { var i = (int)o; }`).
- `?.` and `??` over explicit null checks; throw-expressions (`x ?? throw new ArgumentNullException(...)`)
  over throw-statements.
- Object/collection initializers over post-construction property assignment.
- `using` directives: `System.*` first, alphabetical, no blank line separating groups.

## What NOT to do (common AI-generated anti-patterns for this codebase specifically)

- Don't add `[Required]`/`[StringLength]` DataAnnotations to view models — FluentValidation only
  (see [08-settings-permissions-validation.md](08-settings-permissions-validation.md)).
- Don't add navigation properties to a domain entity.
- Don't wrap a synchronous method with `.Result`/`.Wait()` to avoid making a call chain `async` —
  the entire service stack is `async`/`await` end-to-end; propagate it.

## Conventions the shared engineering standards would get wrong here

Established in nopCommerce core and followed by this repo's own plugins
(`Nop.Plugin.Misc.Ingredients`, `ServingSuggestions`, `ProductionLabels`). Verified against `src/`;
`.harness/overrides.md` points the shared rules they replace here.

- **Comments.** Every public type and member carries a `/// <summary>` XML doc, as the sibling files do.
  Inside method bodies, a short `//lowercase` comment (no space after `//`) states *why* — a
  constraint, a concurrency case, a framework quirk — never what the next line does. No commented-out
  code, no banner comments. Tests may use `// Arrange` / `// Act` / `// Assert`.
- **Errors.** A service signals a business-rule failure with `throw new NopException(message)`, the
  message a locale resource (`await _localizationService.GetResourceAsync("Plugins.<Group>.<Name>.Errors.<Case>")`).
  The admin controller catches `NopException` and shows it as a notification or a `ModelState` error;
  anything else is left to the framework's global error handling. No custom exception hierarchy.
- **Logging.** Inject `Nop.Services.Logging.ILogger` and call `InformationAsync` / `WarningAsync` /
  `ErrorAsync(message, exception)`. Messages are plain strings written as rows to the `Log` table — no
  message templates or structured properties. Log identifiers, never customer data or request
  payloads. Do not resolve the logger through `EngineContext.Current.Resolve<ILogger>()` in new code;
  that pattern survives only in upstream plugins (e.g. `Shipping.UPS`).
- **JSON.** Newtonsoft.Json (`JsonConvert`), as the framework is wired through
  `Microsoft.AspNetCore.Mvc.NewtonsoftJson`. Never set `TypeNameHandling` to anything but `None`, and
  never let a payload choose the concrete type to deserialize.
- **Object mapping.** Mapster (`Nop.Core` references it; profiles implement `IOrderedMapperProfile`
  via `BaseMapperProfile`), behind `.ToModel()` / `.ToEntity()`. Not AutoMapper.
- **Package versions.** No central package management: the `Version` sits on each csproj
  `PackageReference`, as upstream lays it out. Pin an exact version with the bracket form
  (`Version="[1.2.3]"`) on that reference, with a one-line comment saying why.
