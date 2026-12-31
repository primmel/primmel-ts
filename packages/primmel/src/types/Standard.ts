import type Approval from './Approval';
import type Calculation from './Calculation';
import type Comment from './Comment';
import type CompetenceKind from './CompetenceKind';
import type ConformanceTest from './ConformanceTest';
import type Constraint from './Constraint';
import type DiscrepancyRecord from './DiscrepancyRecord';
import type { DataClass, Enum, Registry, Variable } from './data';
import EventNode from './events';
import type Figure from './Figure';
import type Form from './Form';
import type Gateway from './Gateway';
import type Link from './Link';
import type MapProfile from './MapProfile';
import type Metadata from './Metadata';
import type Note from './Note';
import type Process from './process';
import type { Subprocess } from './flow';
import type Provision from './Provision';
import type Role from './Role';
import type StateMachine from './StateMachine';
import type {
  AttributeDefinition,
  Behavior,
  Capability,
  ClassificationDimension,
  Instrument,
  Subject,
} from './Subject';
import type { ArtifactDefinition, ArtifactInstance } from './Artifact';
import type IdentitySlot from './IdentitySlot';
import type Aspect from './Aspect';
import type PromiseSet from './PromiseSet';
import type ApplicationDeclaration from './ApplicationDeclaration';
import type CalculationContext from './CalculationContext';
import type EvaluationDimensions from './EvaluationDimension';
import type EvaluationProfile from './EvaluationProfile';
import type Attestation from './Attestation';
import type CertificateTemplate from './CertificateTemplate';
import type VerificationPathway from './VerificationPathway';
import type {
  LabSelectionCriterion,
  SampleSelectionRule,
  SpecimenGovernanceRule,
} from './SelectionRules';
import type { TestReportChecklist, TestReportSkeleton } from './TestReport';
import type { ConnectorProfile } from './Twin';
import type { Monitor } from './Monitor';
import type { Passport } from './Passport';
import type { Invariant } from './Invariant';
import type { TestSequence } from './TestSequence';
import type ActivityArchetype from './ActivityArchetype';
import type ParticipantKind from './ParticipantKind';
import type GovernanceOrgan from './GovernanceOrgan';
import type DeclarationKind from './Declaration';
import type { DeclarationGate } from './Declaration';
import type { SchemeDefinition, SchemeLifecycle } from './Scheme';
import SchemeType, { SchemeActivityKind } from './SchemeType';
import type FrameworkDocument from './FrameworkDocument';
import type { DocumentPrecedence } from './FrameworkDocument';
import type DecisionRule from './DecisionRule';
import type DocumentModule from './DocumentModule';
import type InformativeAnnex from './InformativeAnnex';
import type PartAnnex from './PartAnnex';
import type { Instance } from './Instance';
import type { Dual, QuantityRegister } from './Quantity';
import type Dataspace from './Dataspace';
import type Policy from './Policy';
import type ReferenceMaterial from './ReferenceMaterial';
import type { Requirement, RequirementClass } from './Requirement';
import type { ConformanceClass } from './ConformanceClass';
import type { PackageManifest } from './Package';
import type Subform from './Subform';
import type Symbol from './Symbol';
import type { FormulaNote } from './Symbol';
import type Table from './Table';
import type Term from './Term';
import type TestPointSet from './TestPointSet';
import type CommonTestCondition from './CommonTestCondition';
import type TextContent from './Text';
import type Verdict from './Verdict';
import type ViewProfile from './ViewProfile';

export default interface Standard {
  meta: Metadata;
  /** v2 package manifest — present when loaded from a package (loadPackage). */
  packageManifest?: PackageManifest | null;

  roles: Role[];
  provisions: Provision[];
  pages: Subprocess[];
  processes: Process[];
  /** The abstract-process models (smart TODO.roadmap/40 batch 2): the
   *  file-level pipelines (sequence + participant/expert registers) the
   *  processes belong to. */
  dataclasses: DataClass[];
  regs: Registry[];
  events: EventNode[];
  gateways: Gateway[];
  approvals: Approval[];
  enums: Enum[];
  variables: Variable[];

  // MMEL 0.1 constructs missing from earlier parser versions
  notes: Note[];
  tables: Table[];
  figures: Figure[];
  links: Link[];
  mapProfiles: MapProfile[];
  viewProfiles: ViewProfile[];

  // Review comments (TODO.editor/14) — threaded authoring notes on any
  // element; authoring scratch, never certification evidence.
  comments: Comment[];

  // Primmel extensions (MN 113-6 to 113-10)
  terms: Term[];
  forms: Form[];
  subforms: Subform[];
  symbols: Symbol[];
  /** The symbol-annotation register (smart TODO.roadmap/40 batch 4) —
   *  one note text applying to many symbols. */
  formulaNotes: FormulaNote[];
  calculations: Calculation[];
  /** Canonical verdict quantities (derive once, reference everywhere). */
  verdicts: Verdict[];
  /** Certified reference materials with machine-checked constraints. */
  referenceMaterials: ReferenceMaterial[];
  /** Named shared test-point sets referenced by conformance tests. */
  testPointSets: TestPointSet[];
  /** The LML-aligned substrate (TODO.lang-gaps; Annex F): declared wire
   *  mappings, grammar-backed string formats, namespace declarations,
   *  the unified datums, and the consolidated checks. */
  wireMappings: import('./LmlAligned').WireMapping[];
  stringFormats: import('./LmlAligned').StringFormat[];
  namespaces: import('./LmlAligned').NamespaceDecl[];
  datums: import('./LmlAligned').Datum[];
  checks: import('./LmlAligned').Check[];
  /** The model-wide common test-conditions register (smart
   *  TODO.roadmap/40 batch 4) — one entry per condition. */
  commonTestConditions: CommonTestCondition[];
  /** Laboratory testing-competence kind registry (TODO.roadmap/48) — the
   *  vocabulary of conformance-test required_competence and laboratory
   *  accreditation_scope entries. */
  competenceKinds: CompetenceKind[];
  /** The ISO/IEC 17067 scheme-type register (smart TODO.roadmap/40 batch
   *  2): the Table-1 activity menus (scheme_activity_kind) and the seven
   *  scheme types a manifest's `scheme_type` token resolves against
   *  (C122; C98's no-surveillance set defers to the register). */
  schemeActivityKinds: SchemeActivityKind[];
  schemeTypes: SchemeType[];
  /** The relation registry (docs/primmel/18): the declared `ref`
   *  predicates every typed reference resolves against. */
  predicates: import('./RefPredicate').RefPredicate[];
  /** Domain constraints (TODO.roadmap/51 — BUG.R60-SSOT gap 7): the
   *  subject's own intrinsic validity rules (stereotype «inv») — the
   *  Recommendation-level counterpart of the metamodel invariants. */
  constraints: Constraint[];
  /** The uncertainty budgets (register W5): the GUM components of one
   *  measured quantity's standard uncertainty and the coverage factor
   *  of the expansion — declarations, never arithmetic. */
  uncertaintyBudgets: import('./UncertaintyBudget').default[];
  /** Corpus-level source-discrepancy records (TODO.roadmap/54 — gap 13's
   *  corpus-level extension of the source_discrepancy facet): conflicts
   *  between source fragments that no model node owns (document-vs-
   *  document) — the corpus's errata memory. */
  discrepancyRecords: DiscrepancyRecord[];
  stateMachines: StateMachine[];
  conformanceTests: ConformanceTest[];
  conformanceClasses: ConformanceClass[];

  // Primmel v2 requirements (MN v2 §Requirement)
  requirements: Requirement[];
  requirementClasses: RequirementClass[];

  // Primmel v2 subject chain (MN v2 §Subject)
  instruments: Instrument[];
  attributeDefinitions: AttributeDefinition[];
  capabilities: Capability[];
  behaviors: Behavior[];

  // Primmel v3 subject anatomy (is/has/does — TODO.roadmap/01)
  subjects: Subject[];

  // The documentary identity slots + the qualitative aspect register
  // (smart TODO.roadmap/40 batch 3; smart TODO.roadmap/47) — subject
  // anatomy beside the subjects: requirements and tests bind
  // `model.identity.<slot>` / `model.aspects.<id>` (C130).
  identitySlots: IdentitySlot[];
  aspects: Aspect[];
  /** The rec promise registers (smart TODO.roadmap/40 batch 3) — the
   *  file-grade home of the subject-promise sub-grammar (the set id
   *  binds the owning subject); a subject's is.promises cannot span
   *  files, so the rec registers get their own construct. */
  promiseSets: PromiseSet[];
  /** The applicant-facing documentation register (smart TODO.roadmap/40
   *  batch 3) — singleton per rec; NOT the Batch-1 CS participant-
   *  declaration machinery. */
  applicationDeclarations: ApplicationDeclaration[];
  /** The evaluation-side wiring + classification cluster (smart
   *  TODO.roadmap/40 batch 3): the calculation context (variable →
   *  subject-chain source), the form-facing classification field
   *  schema, and the named dimension-value presets. */
  calculationContexts: CalculationContext[];
  evaluationDimensions: EvaluationDimensions[];
  evaluationProfiles: EvaluationProfile[];
  /** The certificate rendering contract (smart TODO.roadmap/40 batch 3)
   *  — singleton per package; the number format, the dimension-label
   *  pattern, the explicit characteristic rows, the ANR section. */
  attestations: Attestation[];
  certificateTemplates: CertificateTemplate[];
  /** The verification pathways beyond type evaluation (smart
   *  TODO.roadmap/40 batch 3) — VIML 2.09/2.12–2.14. */
  verificationPathways: VerificationPathway[];
  /** The selection rules (smart TODO.roadmap/40 batch 3): the
   *  laboratory-selection criteria, the sample-selection rules, and
   *  the specimen-governance rules. */
  labSelectionCriteria: LabSelectionCriterion[];
  sampleSelectionRules: SampleSelectionRule[];
  specimenGovernanceRules: SpecimenGovernanceRule[];
  /** The test-report skeletons + the OIML-CS checklist (smart
   *  TODO.roadmap/40 batch 3): the rec's evaluation-report structure,
   *  and PD-05 §4.4.3's required-content register with the rec-overlay
   *  composition points. */
  testReportSkeletons: TestReportSkeleton[];
  testReportChecklists: TestReportChecklist[];

  // Primmel v3 instantiation (TODO.roadmap/03): the instance plane —
  // instances of subject definitions, chained family → group → model →
  // sample with INV-10 delegation semantics (src/instance-resolution.ts).
  instances: Instance[];

  // Primmel v3 artifacts (TODO.roadmap/09): required output artifacts of
  // the subject — definitions (IS: content contract + produced-when) and
  // produced instances (HAS/evidence, checked against the contract).
  artifactDefinitions: ArtifactDefinition[];
  artifactInstances: ArtifactInstance[];

  // Primmel v3 quantities/time/duality (TODO.roadmap/06): typed
  // unit/quantity-kind registers and IS↔HAS dual pairs.
  quantityRegisters: QuantityRegister[];
  duals: Dual[];

  // Primmel v3 ISO/IEC 17000 activity taxonomy (TODO.roadmap/39): the
  // classifiable activity-kind register a process's `activity_kind`
  // classification facet resolves against (C58).
  activityArchetypes: ActivityArchetype[];

  // Primmel v3 certification-framework model (smart TODO.roadmap/40; the
  // packages-as-SSOT epic): the participant-kind register (who may act in
  // the scheme, on what delegated competence basis, admitted by whom) and
  // the governance organs the framework's decision facets reference.
  participantKinds: ParticipantKind[];
  governanceOrgans: GovernanceOrgan[];

  // The framework's Declaration machinery (B 18:2025 §5.5–5.6; PD-08):
  // the Declaration kinds with their scope models and content slots, the
  // lifecycle states, and the signing-gate invariants.
  declarationKinds: DeclarationKind[];
  declarationGates: DeclarationGate[];

  // The two-Scheme architecture (B 18:2025 3.37/3.38, §5.4) and the
  // per-category scheme lifecycle machines (clause 15) with their timer
  // triggers and deciding-organ facets.
  schemeDefinitions: SchemeDefinition[];
  schemeLifecycles: SchemeLifecycle[];

  // The governing-document hierarchy (B 18:2025 clause 6) with its
  // precedence rule, and the §4.2 automatic-inclusion blocks the scheme
  // lifecycle's entry references.
  frameworkDocuments: FrameworkDocument[];
  documentPrecedences: DocumentPrecedence[];

  // The organs' decision rules (B 18:2025 clauses 9–16): participation
  // decisions with their voting blocks, advisory tasks, appeal rulings,
  // registration principles, legacy validity, and financing.
  decisionRules: DecisionRule[];

  // The per-document content modules (smart TODO.roadmap/40 batch 2) —
  // first-class what today is a directory convention: the document's
  // identity, its OWNED requirement namespace (the declared pin C119
  // prefers over the requirement_class-id derivation), the module
  // pipeline's sequence, and the participant/expert registers. The
  // informative annexes bind the cited guidance documents.
  documentModules: DocumentModule[];
  informativeAnnexes: InformativeAnnex[];
  /** The rec's own annex-volume index (smart TODO.roadmap/40 batch 4) —
   *  a verdict-neutral documentary register (the normative/informative
   *  mark is the point); NOT the external-guidance informative_annex. */
  partAnnexes: PartAnnex[];

  // Primmel v3 twin interface (TODO.roadmap/32 — doctrine ch. 14 §14.4):
  // the OCP-extensible connector-profile registry. Endpoints and serve
  // bindings themselves live on the subject anatomy (is.endpoints /
  // has.serves, types/Subject.ts).
  connectorProfiles: ConnectorProfile[];

  // Primmel v3 continuous compliance (TODO.roadmap/34 — doctrine ch. 14
  // §14.5): the monitor constructs — triggers, evaluation refs, evidence
  // sinks, escalation — running the standard next to the live twins.
  monitors: Monitor[];

  // Primmel v3 model-native DPP (TODO.roadmap/35 — doctrine ch. 14 §14.6,
  // ch. 15 §15.6): the passport constructs — named, access-classed
  // projections of the product model + live instance state, declared on
  // product reference packages.
  passports: Passport[];

  // The architecture invariants (smart gap-close E9,
  // analysis/architecture-gaps-2026-07.md): named platform invariants
  // with severity + enforcement claims — the first-class replacement
  // for the note-family encoding, a sibling collection of `notes`.
  invariants: Invariant[];

  // The required test orderings (smart gap-close E10,
  // analysis/architecture-gaps-2026-07.md; smart contract
  // data/schemas/test-sequences.yaml): ordered steps of conformance
  // tests and environment-program phases, with depends_on chaining —
  // the first-class replacement for the hand-authored supplemental
  // test-sequences.yaml, a sibling collection of `invariants`.
  testSequences: TestSequence[];

  // The per-test evaluation-formula traces (smart gap-close E11,
  // analysis/architecture-gaps-2026-07.md; smart contract
  // data/schemas/formulas-used.yaml): which registry formulas each
  // conformance test's evaluation invokes — the first-class replacement
  // for the hand-authored supplemental formulas-used.yaml, a sibling
  // collection of `testSequences`.

  // Primmel v3 ISO 24229 multilinguality (TODO.roadmap/25 — doctrine
  // ch. 10): per-spelling alternate values of prose fields, addressed
  // `<element-id>.<field>`; the default spelling's value stays inline on
  // the element (the package manifest's `default_spelling`).
  texts: TextContent[];

  // Primmel v3.1 dataspace + trust (TODO.primmel/10; MN 114 clause 19):
  // the dataspace definitions (participant classes, artifact classes,
  // policy register, trust anchors, governance citations) and the
  // usage-policy sets in Primmel's own policy grammar.
  dataspaces: Dataspace[];
  policies: Policy[];

  // Primmel v3.2 consumption constructs (TODO.primmel/11; MN 114 clause
  // 10.6): the top-level `dimension` declarations — free-standing
  // applicability axes populating the same applicability dimension
  // namespace as the instruments' inline dimensions and the
  // `is_dimension true` attribute definitions (clause 11.1.1).
  dimensions: ClassificationDimension[];

  root: Subprocess | null;

  /** Canonical LML instances preserved losslessly from a canonical LML
   *  document: every instance as authored (core, `primmel::` profile,
   *  foreign-profile and unknown-profile instances, `primmel::Evidence`,
   *  `primmel::Profile` / foreign `Profile` manifests). They sit beside
   *  the lowered kernel constructs so fields the legacy declaration
   *  surface cannot carry (foreign profile data, profile-only attributes)
   *  are never dropped. Empty for a legacy `.prl` load. */
  profileInstances: import('../lml/types').LmlInstance[];
  /** Foreign/unknown top-level canonical LML declarations preserved
   *  verbatim (the document's `foreign` nodes). Empty for a legacy load. */
  profileDeclarations: import('../lml/types').LmlTopLevelGeneric[];
}
