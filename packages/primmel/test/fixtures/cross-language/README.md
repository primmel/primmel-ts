# Cross-language canonical LML interchange fixtures

These fixtures are copied byte-for-byte from the Selagraph conformance suite
[`selagraph/testsuite`](https://github.com/selagraph/testsuite) at commit
`85b3af1` (the merge of [`selagraph/testsuite#18`](https://github.com/selagraph/testsuite/pull/18),
_feat(interchange): add canonical LML and profile interchange fixtures_).

They are the shared canonical LML (RS 3001 / RS 3010) profile-interchange
contract that every runtime parses and round-trips. Primmel is one of those
runtimes; the tests in `packages/primmel/test/cross-language-lml.test.ts` prove
that Primmel's canonical LML parser and formatter accept them and preserve
every profile's data.

## Layout

| Path in this directory              | Source in `selagraph/testsuite@85b3af1`                  |
| ----------------------------------- | -------------------------------------------------------- |
| `canonical/<name>.input.lml`        | `fixtures/interchange/canonical/<name>.input.lml`        |
| `canonical/<name>.canonical.lml`    | `fixtures/interchange/canonical/<name>.canonical.lml`    |
| `profiles/primmel/1.0/manifest.lml` | `fixtures/interchange/profiles/primmel/1.0/manifest.lml` |
| `profiles/selm/1.0/manifest.lml`    | `fixtures/interchange/profiles/selm/1.0/manifest.lml`    |
| `models/primmel/1.0/model.selm`     | `models/primmel/1.0/model.selm`                          |

The canonical fixtures are the interchange documents:

- `primmel-profile` — a document with `primmel::Subject`, `primmel::Requirement`,
  `primmel::Limit`, `primmel::ConformanceTest`, `primmel::Verdict` and
  `primmel::Evidence` instances in the reserved namespace `urn:primmel:vocab:`.
- `mixed-profile` — `selm` and `primmel` profiles in one document.
- `selm-extensions` — the `selm` extension constructs (`Template`, `View`,
  `Rule`, `Assertion`, `Surface`, `Projection`, `Data`, `Security`,
  `Evaluation`).
- `selm-profile` — a foreign `selm` document with a core class and `selm`
  instances.
- `unknown-profile` — an unknown profile (`acme/1.0`) with its own `models`
  block and instance; it must be preserved, not rejected.
- `canonical-form`, `core-classes`, `core-instances`, `core-references`,
  `core-attributes`, `core-mapping`, `core-requires` — the canonical LML core
  fixtures (packages, classes, enums, attributes, mappings, references,
  requires).

For every `<name>` pair, `selagraph/testsuite` requires
`canonical(input) == canonical.lml` and `canonical(canonical.lml) ==
canonical.lml` (`tools/canonical_lml.py`). The two profile manifests are the
shared canonical LML `Profile` manifests of the `primmel` and `selm` profiles.

`models/primmel/1.0/model.selm` is the shared published `primmel/1.0` profile
model (the Selagraph registry's subset: eleven classes, three enums). The full
kernel profile model is generated at `packages/primmel/profile/primmel-1.0.lml`;
every class and attribute the shared subset declares is a subset of the full
model, and `test/cross-language-lml.test.ts` validates the shared fixtures
against both and records the subset mapping (`Obligation` ⊂ `Modality`,
`VerdictResult`, and the shared `ConstructKind` construct-token vocabulary
versus the kernel `ConstructDescriptor.kind` enum). See
`docs/canonical-lml-profile.md`, "The shared profile model and the full kernel
model".

## Provenance and licensing

- The fixtures are original fixtures of the Selagraph project, MIT License,
  Copyright Ribose Inc.; see `fixtures/interchange/PROVENANCE.md` in
  `selagraph/testsuite`.
- The core LML fixtures are adapted by Selagraph from the RS 3001 / RS 3010
  examples and the LutaML canonical LML corpus (Copyright Ribose Inc., BSD
  2-Clause / MIT).
- Copied unmodified: do not edit these files here. Changes go to
  `selagraph/testsuite` first, then this mirror is refreshed.
