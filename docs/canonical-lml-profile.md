# Canonical LML profile interchange (`primmel/1.0`)

Primmel is a **canonical LML profile** (MN 115, umbrella `primmel/spec#108`, kernel
issues #324–#327): a Primmel document is a canonical LML 1.0 document carrying the
`primmel/1.0` profile. LML core grammar is unchanged; no Primmel-specific keyword
is added to LML. Primmel-native data-model constructs stay LML core (`models`,
`class`, `enum`, `attribute`, `instance`, `namespace`, `mapping`,
`string_format`, `view`, `require`); Primmel-greater constructs are instances of
classes declared by the `primmel/1.0` profile model in the reserved namespace
`primmel` / URI `urn:primmel:vocab:`.

## Layout

| Path                                             | Content                                                                                                                                                                                                      |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/primmel/src/lml/parser.ts`             | canonical LML 1.0 parser (spans, comments, lists/maps/instances, foreign nodes, PRFL-004 detection)                                                                                                          |
| `packages/primmel/src/lml/formatter.ts`          | canonical LML formatter (two-space indent, prologue/require/namespace ordering, instance attribute order from the profile model, `\"`/`\\` quoting)                                                          |
| `packages/primmel/src/lml/profile.ts`            | profile validation and PRFL diagnostics, foreign-profile execution delegation/refusal (PRFL-009)                                                                                                             |
| `packages/primmel/src/lml/profile-model.ts`      | generated profile class/enum metadata (attribute order, types, closed vocabularies)                                                                                                                          |
| `packages/primmel/src/lml/expr.ts`               | structured `primmel::Expression` / `ExprNode` projection of the kernel expression AST; verbatim `source`                                                                                                     |
| `packages/primmel/src/lml/legacy-bridge.ts`      | the migration lens: legacy `.prl` ↔ canonical LML declarations                                                                                                                                               |
| `packages/primmel/src/lml/index.ts`              | public surface + canonical file `require` preprocessing                                                                                                                                                      |
| `packages/primmel/profile/primmel-1.0.lml`       | the canonical LML profile model (all profile classes and enums)                                                                                                                                              |
| `packages/primmel/profile/primmel-1.0.primmel`   | the Profile 1 `primmel::Profile` manifest instance (`name`, `version`, `namespace`, `uri`, `evaluator`, `constructs`)                                                                                        |
| `packages/primmel/profile/capabilities.json`     | machine-readable capability manifest with file checksums                                                                                                                                                     |
| `packages/primmel/scripts/profile-package.mts`   | generator + `--check` drift gate                                                                                                                                                                             |
| `grammar/lml.parg`, `grammar/artifacts/lml.json` | canonical LML core grammar (copied verbatim from lutaml/lutaml) and its sealed artifact; the grammar leg judges canonical documents with it; `grammar/primmel.parg` remains the legacy compatibility grammar |
| `packages/primmel/src/migrate.ts`                | migration lens command implementation                                                                                                                                                                        |

## How the kernel consumes canonical LML

`load()` / `loadWithIssues()` / `loadFile()` detect a canonical document (the
`lml "1.0"` prologue, `require "primmel/1.0"`, or the `primmel` namespace),
parse it with the canonical LML parser, validate it against the profile model
(`validateLmlDocument`), and lower the profile instances through
`lmlDocumentToLegacy` into the existing declaration stream. Every existing
checker rule, coverage audit, RDF/ReqIF/retrieval/impact/CDDAL exporter and
model diff therefore runs unchanged over canonical documents.

A `Standard` loaded from canonical LML remembers its canonical document:
`dump()` re-emits canonical LML (a textual fixed point); `dump(standard,
{ format: 'legacy' })` emits the legacy surface. A `Standard` loaded from a
legacy `.prl` keeps emitting legacy `.prl` (compatibility path); `dumpCanonical()`
(or `dump(standard, { format: 'lml' })`) migrates it through the lens.

Beside the lowered kernel constructs, a `Standard` loaded from canonical LML
carries its lossless profile storage: `standard.profileInstances` holds every
canonical LML instance as authored (core instances, `primmel::` profile
instances, foreign/unknown profile instances, `primmel::Evidence`, and
`primmel::Profile`/foreign `Profile` manifests) and
`standard.profileDeclarations` holds preserved foreign top-level
declarations. `load()`, `loadWithIssues()`, `loadFile()` and package loading
(`loadPackage()`) attach the storage; it keeps the profile-only and foreign
fields the legacy declaration stream cannot model without dropping them.
Legacy-loaded Standards carry empty profile storage.

`loadPackage()` discovers `.lml` files alongside `.prl`/`.mmel` (preferring
`.lml` when both exist), translates each canonical content file into the merged
declaration stream, and reads a canonical `primmel::Package` manifest. A
canonical manifest's `dumpPackage()` re-emits canonical LML. Profile storage is
deduplicated deterministically as chunks are attached: entries are identified
by their span-free canonical form (a formatted instance, or a foreign
declaration's normalized text), and the first occurrence in merge order wins —
dependencies first, root last, files in package order. A shared canonical file
required into two composed packages therefore appears once in
`profileInstances`/`profileDeclarations`, with a stable order across loads.

## Canonical form

`formatLmlDocument` implements the RS 3001 / LutaML Profile 1 canonical form
(the shared Selagraph/testsuite interchange bytes; see
`packages/primmel/test/cross-language-lml.test.ts`):

- `lml "1.0"` prologue; `require` declarations in authored order, then
  namespace blocks (`uri` then `prefix`, bare scalars where the value is a
  bare `[A-Za-z0-9_]+` word);
- the `models Name [version "X"]` wrapper (with any namespaces inside it)
  holding packages, classes, enums and mappings in the canonical member
  order; core declarations normalize to the LutaML canonical forms (terse
  `attribute name, Type`, block attributes with `type`/`cardinality`/`values`/
  `default`/`pattern`/properties, `map "wire" field`, unquoted enum values);
- instances in the `instances [Name] { Type "name" { … } }` collection
  (a single authored top-level instance stays top-level); instance attributes
  keep their authored order and one blank line separates members at every
  level;
- strings double-quoted with only `\"` and `\\` escapes; two-space indentation;
  one trailing newline; no comments (comments are lexical trivia in LML) and no
  legacy keyword.

The `primmel::Profile` manifest follows the LutaML Profile 1 manifest contract:
an instance of `primmel::Profile` with `name`, `version`, `namespace`
(`primmel`), `uri` (`urn:primmel:vocab:`), optional `evaluator` identifier and
the sorted `constructs` list; `validateProfileManifestInstance` accepts the
shared RS 3010 manifest shape without `PRFL-012`.

`primmel fmt` formats `.lml` files, canonical `package.primmel` manifests and
legacy `.prl` files; for canonical files the fixpoint gate re-parses the
formatted output and refuses to rewrite anything unstable.

## Legacy `.prl` compatibility and migration

The legacy surface remains readable during the migration window through the
compatibility reader (the existing tokenizer/parser and the `legacy-bridge`
lens). `load(source, { legacyRetired: true })` rejects legacy input with
`PRFL-008`. The legacy `.prl` files are never deleted by migration.

### Legacy `.prl` export is guarded, not lossy

The legacy `.prl` surface has no syntax for foreign-profile instances, profile
manifests, profile-only classes (`primmel::Evidence`, a top-level
`primmel::Limit`, …) or preserved foreign top-level declarations. Canonical LML
remains the lossless interchange; the legacy surface is a compatibility export:

- `dump(standard, { format: 'legacy' })` (and the implicit legacy dump of a
  Standard with no single canonical document, such as a package-loaded one)
  throws `LegacyExportError` when the Standard's profile storage contains any
  entry the legacy surface cannot re-emit. The error carries `gaps` — one
  `LegacyExportGap` per unrepresentable instance/declaration — and names the
  canonical alternative.
- Passing `{ format: 'legacy', lossy: true }` explicitly acknowledges the loss
  and emits the legacy declaration stream, dropping those entries.
- `dump(standard)` and `dump(standard, { format: 'lml' })` re-emit the
  canonical document losslessly (for a single-document canonical load). For a
  package-loaded/composed Standard with unrepresentable profile storage,
  `dumpCanonical()` throws the same `LegacyExportError` rather than silently
  dropping it.
- `legacyExportGapsFor(standard)` (and `legacyExportGaps()` / `legacyExportGapForInstance()`)
  reports the gaps without throwing.
- `lmlDocumentToLegacy(doc)` is the lowering lens the kernel consumes, not a
  round-trip serializer: it emits only constructs with legacy carriers;
  `lmlProfileStorage(doc)` keeps the rest on the Standard's profile storage.

Instances with a legacy carrier (for example `primmel::Requirement`,
`primmel::Symbol`, `primmel::ConformanceTest`, `primmel::Subject`) export
through the legacy dump unaffected.

```sh
primmel migrate [--write] [--json] <package-dir|file>
```

`migratePackage(dir, { write })` writes a canonical `.lml` sibling beside every
legacy `.prl`/`.mmel` and rewrites the package manifest `package.primmel` to a
canonical `primmel::Package` instance (the legacy `.prl` stays on disk and the
loader prefers `.lml` when both exist). The migration report records construct
and carrier counts, per-file status, and any unmapped construct (the command
exits 1 if any construct is unmapped).

## Expressions, limits, checks and quantities

Expressions are structured `primmel::Expression` data: closed `dialect`
(`ocl`, `asciimath`, `latex`, `unicodemath`, `mathml`, `omml`, `plurimath`),
verbatim `source`, optional structured `body` (`primmel::ExprNode` —
`literal`, `path`, `call`, `unary`, `binary`, `conditional`, `navigation`,
`lambda`, `opaque`), `span`, `bindings`, `extensions`. Primmel remains the
evaluator; LML treats expressions as data and the kernel expression parser
(`src/expressions`) produces the `ExprNode` tree. Limits (`primmel::Limit` with
`ArgBinding`, `VerdictBinding`, `AcceptanceDecision`), checks (`primmel::Check`),
calculations (`primmel::Calculation`, `MathBlock`), quantities
(`primmel::Quantity`, `QuantitySpec`, `Register`) preserve exact decimal
spellings (for example `2.10`).

## The shared profile model and the full kernel model

Two `primmel/1.0` profile model artifacts exist and are validated together:

- **The full kernel profile model** — `src/lml/profile-model.ts`
  (`PROFILE_CLASSES`/`PROFILE_ENUMS`) and its generated package
  `profile/primmel-1.0.lml`, `profile/primmel-1.0.primmel`,
  `profile/capabilities.json` (172 classes, 29 enums after the series/obligation
  alignment). `yarn profile:check` fails on drift between the kernel metadata
  and the generated package.
- **The shared published subset model** — `models/primmel/1.0/model.selm` in
  `selagraph/testsuite` (mirrored byte-for-byte at
  `packages/primmel/test/fixtures/cross-language/models/primmel/1.0/model.selm`):
  the Selagraph registry's minimal interchange subset (11 classes, 3 enums).

The subset mapping (checked by `cross-language-lml.test.ts`):

| Shared subset model                                                                                                                            | Full kernel model                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Profile`, `Subject`, `Requirement`, `Limit`, `ConformanceTest`, `Verdict`, `Evidence`, `Process`, `StateMachine`, `Form`, `Passport`          | All eleven classes are declared with at least the shared attributes (the kernel classes add their wider fields, e.g. `Requirement` also declares `limits`, `verification`, `refs`, …)                                                                                                                                 |
| `Obligation` (`shall`, `should`, `may`)                                                                                                        | `PROFILE_ENUMS.Obligation`; a three-value subset of the kernel `Modality` vocabulary (`shall`, `should`, `may`, `must`, `must_not`, `shall_not`)                                                                                                                                                                      |
| `VerdictResult` (`pass`, `fail`, `inconclusive`)                                                                                               | `PROFILE_ENUMS.VerdictResult`, aligned verbatim on `Verdict.result`                                                                                                                                                                                                                                                   |
| `ConstructKind` (`subject`, `requirement`, `limit`, `conformance-test`, `verdict`, `evidence`, `process`, `state-machine`, `form`, `passport`) | Not the kernel `ConstructKind` enum (that enum names `ConstructDescriptor.kind`: `native`, `profile`, `special`). Each shared token maps to its kernel class (`subject` → `Subject`, `conformance-test` → `ConformanceTest`, …), and the published `primmel::Profile` manifest lists `primmel::<Class>` for every one |
| `primmel::Profile` manifest: `evaluator = "primmel"`, `constructs` = the shared construct tokens                                               | Kernel manifest: `evaluator = "primmel-ts"`, `constructs` = all 172 `primmel::<Class>` names                                                                                                                                                                                                                          |

The shared fixtures (`primmel-profile`, `mixed-profile`, the shared
`primmel/1.0/manifest.lml`) validate cleanly against both models: the kernel
validator (`validateLmlDocument`) checks the full model, and the
cross-language suite parses the shared subset model and the published
`primmel-1.0.lml` and asserts every instance class, attribute and enum-typed
value conforms to each. The kernel-model alignment also adds the series
classes (`Series`, `SeriesAxis`, `SeriesCell`, and `Variable.series`) used by
the canonical `thermal` fixture and the obligation/verdict-result enums so the
full model is a superset of the shared subset.

## Diagnostics (PRFL)

`validateLmlDocument` and the parser emit structured diagnostics carrying spans:
PRFL-002 reserved-namespace-conflict, PRFL-003 profile-version-unresolved,
PRFL-004 legacy-keyword-in-canonical, PRFL-005 profile-class-undeclared,
PRFL-006 profile-attribute-undeclared, PRFL-007 evaluator-capability-unsupported,
PRFL-008 legacy-surface-retired, PRFL-009 foreign-profile-not-executable,
PRFL-010 expression-structure-mismatch, PRFL-012 profile-manifest-malformed.
PRFL-009 is returned by `refuseForeignExecution`; registering a foreign
evaluator via `registerForeignProfile` delegates instead of refusing.

## Foreign profiles

Foreign profile instances and namespaces (for example `selm` /
`https://www.selagraph.org/ns/selm#`) are preserved through load → dump →
canonical round-trip: the foreign namespace, instance name, qualified type,
attribute tree, nested instances and opaque values survive losslessly. Foreign
execution is refused with PRFL-009 unless a foreign evaluator is registered.

## Verification

- `packages/primmel/test/cross-language-lml.test.ts` + `test/fixtures/cross-language/` —
  exact-byte canonical round-trip of the shared `selagraph/testsuite`
  interchange fixtures (selagraph/testsuite#18); profile-model alignment
  against the shared subset model and the published kernel package; legacy
  export guards (`LegacyExportError`); deterministic profile-storage dedup in
  `uses` composition.
- `packages/primmel/test/canonical-lml.test.ts` — parser/formatter fixed point,
  profile model/manifest validity and completeness, canonical load/dump, PRFL
  diagnostics, foreign preservation, structured expressions/quantities, the
  migration lens, canonical package loading and `fmt`/`migrate`.
- `conformance/corpus/canonical/` + clause `CAN-01` — positive canonical parse,
  canonical round-trip fixed point, foreign-profile round-trip, malformed
  document, reserved namespace and legacy-keyword negatives.
- `yarn profile:check` — drift gate for the profile model/manifest package.
- Grammar leg — canonical documents are judged by the canonical LML grammar
  artifact (`grammar/artifacts/lml.json`); legacy cases still run the existing
  compatibility grammar (`grammar/artifacts/primmel.json`).

## Known gaps / deferred owner decisions

- Release version numbers (package, profile, specification edition) and the
  migration window dates are owner decisions and are not changed here.
- The legacy compatibility grammar still carries the legacy keyword surface for
  the migration window; the canonical grammar is the canonical layer only.
- `primmel::Ref` cross-reference resolution (C200) and profile checker rules
  C195–C204 are implemented as profile validation diagnostics/APIs; they are not
  yet registered as full checker-family rules in the kernel rule catalog.
- Legacy class attribute surface normalization: migrated legacy `name: type
[...]` attributes become canonical LML `attribute name, Type { ... }`
  declarations, so a legacy round-trip may report the attribute as the LUTAML
  surface (semantics preserved).
- The migration lens preserves complex legacy facets it does not model
  structurally under the profile class's open `extensions` map (verbatim
  round-trip) rather than as dedicated profile classes; the main constructs
  (requirements, limits, expressions, checks, quantities, conformance tests,
  forms, verdicts, refs, acceptance decisions) are structured.
