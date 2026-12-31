// ─────────────────────────────────────────────────────────────────────
// The primmel/1.0 profile model metadata: every profile class and its
// attribute declaration order, every enum vocabulary, and the reserved
// namespace constants. Generated from MN 115 Annex A (checked against
// the profile model package by test/canonical-lml.test.ts).
// ─────────────────────────────────────────────────────────────────────

export const PRIMMEL_PROFILE_NAME = 'primmel';
export const PRIMMEL_PROFILE_VERSION = '1.0';
export const PRIMMEL_PROFILE_ID = 'primmel/1.0';
export const PRIMMEL_NAMESPACE_URI = 'urn:primmel:vocab:';
export const PRIMMEL_NAMESPACE_PREFIX = 'primmel';
export const PRIMMEL_PROFILE_URI = 'https://primmel.org/profiles/primmel/1.0/profile.lml';

export interface ProfileClassDef {
  attributes: string[];
  types?: Record<string, string>;
}

export const PROFILE_CLASSES: Record<string, ProfileClassDef> = {
  AcceptanceDecision: { attributes: ["rule", "guard_band", "criterion", "uncertainty", "statistics"], types: {"rule": "AcceptanceRule", "guard_band": "GuardBand"} },
  ActivityArchetype: { attributes: ["label", "definition", "parent", "clause"], types: {} },
  Allowlist: { attributes: ["entries", "budgets"], types: {} },
  ApplicationDeclaration: { attributes: ["documents", "refs"], types: {"documents": "Document"} },
  Approval: { attributes: ["label", "actor", "modality", "approve_by", "approval_record", "refs"], types: {} },
  ArgBinding: { attributes: ["name", "source", "kind", "column"], types: {"kind": "ArgSourceKind"} },
  ArtifactDefinition: { attributes: ["label", "definition", "content_contract", "produced_when", "retention", "contract_from", "refs"], types: {"content_contract": "ContentContract"} },
  ArtifactInstance: { attributes: ["of", "produced_at", "by", "content", "provenance"], types: {"content": "Entry"} },
  Aspect: { attributes: ["id", "family", "label", "target", "level", "conditions", "statement", "verified_by", "refs"], types: {"family": "enum AspectFamily", "conditions": "Expression"} },
  Attestation: { attributes: ["subject", "promises", "basis", "authority", "statement", "limits", "claims"], types: {"basis": "Basis", "authority": "Authority", "claims": "Claim"} },
  AttributeDefinition: { attributes: ["attribute", "category", "is_dimension", "enum", "irdi", "derived", "origin", "scope", "unit", "quantity_kind", "type", "render"], types: {"attribute": "LML ref", "derived": "Expression"} },
  Authority: { attributes: ["label", "uri", "role"], types: {} },
  Basis: { attributes: ["basis", "description"], types: {} },
  Behavior: { attributes: ["id", "kind", "stimulus", "response", "realized_by", "verified_by", "refs"], types: {} },
  Characteristic: { attributes: ["id", "type", "label", "attribute", "obligation"], types: {} },
  BudgetComponent: { attributes: ["id", "type", "distribution", "half_width", "unit", "series", "refs", "definition"], types: {"refs": "Ref"} },
  Calculation: { attributes: ["id", "name", "label", "inputs", "output", "form", "math", "expression", "lookup", "profile", "params", "refs"], types: {"inputs": "CalculationInput", "output": "CalculationOutput", "form": "enum CalculationForm", "math": "MathBlock", "expression": "Expression", "params": "Parameter"} },
  CalculationContext: { attributes: ["id", "label", "calculations", "parameters", "refs"], types: {} },
  CalculationInput: { attributes: ["name", "type", "unit", "quantity_kind", "range", "default", "enum_values", "symbol", "description"], types: {"range": "Range"} },
  CalculationOutput: { attributes: ["name", "type", "unit", "quantity_kind", "range", "symbol", "description"], types: {"range": "Range"} },
  Canvas: { attributes: ["id", "label", "refs"], types: {} },
  Capability: { attributes: ["id", "label", "description", "abstract", "extends", "requires", "has_parameters", "satisfies_requirements", "verified_by_tests"], types: {} },
  Carrier: { attributes: ["class", "identifier"], types: {} },
  Cascade: { attributes: ["target", "set", "where", "create", "via", "action"], types: {} },
  CertificateTemplate: { attributes: ["id", "identifier_format", "label_pattern", "sections", "characteristics", "refs"], types: {} },
  Check: { attributes: ["id", "kind", "inputs", "expression", "operator", "threshold", "on_violation", "description", "refs"], types: {"kind": "enum CheckKind", "inputs": "TypedInput", "expression": "Expression", "operator": "enum ComparisonOperator", "threshold": "Threshold"} },
  ChecklistEntry: { attributes: ["id", "label", "required", "description", "element", "obligation"], types: {} },
  Claim: { attributes: ["id", "scope", "statement", "refs"], types: {"refs": "Ref"} },
  Comment: { attributes: ["author", "message", "on", "reply_to", "resolved", "timestamp"], types: {} },
  CommonTestCondition: { attributes: ["title", "description", "refs"], types: {} },
  CompetenceKind: { attributes: ["id", "label", "description", "refs"], types: {} },
  ConformanceClass: { attributes: ["id", "title", "target", "subject", "applicability", "guidance", "refs"], types: {} },
  ConformanceTest: { attributes: ["id", "label", "type", "targets", "test_subject", "variables", "observables", "preconditions", "design", "procedure", "instances", "acceptance", "result_forms", "produces_artifacts", "report_rows", "reference_materials", "required_competence", "run", "checks", "refs"], types: {"variables": "Variable", "preconditions": "Precondition", "procedure": "Step", "acceptance": "AcceptanceDecision", "run": "Run", "checks": "Check"} },
  ConnectorProfile: { attributes: ["id", "protocol", "description", "refs"], types: {} },
  Constraint: { attributes: ["id", "label", "stereotype", "check", "on_violation", "violation_meaning", "refs"], types: {"check": "Check"} },
  ConstructDescriptor: { attributes: ["keyword", "name", "kind", "since", "status", "replaced_by"], types: {"kind": "ConstructKind"} },
  ContentContract: { attributes: ["content_type", "media_type", "definition"], types: {} },
  Correspondence: { attributes: ["scheme", "concept", "projection", "steers"], types: {} },
  CoverageFactor: { attributes: ["k", "description"], types: {} },
  DataClass: { attributes: ["name", "registerable", "extends"], types: {} },
  DataRegistry: { attributes: ["id", "title", "data_class", "refs"], types: {} },
  Dataspace: { attributes: ["id", "label", "description", "participant_classes", "artifact_classes", "policies", "default_policy", "trust_anchors", "compatible_with", "refs"], types: {} },
  Datum: { attributes: ["id", "attribute", "type", "unit", "quantity_kind", "origin", "scope", "render", "refs", "modality"], types: {"attribute": "LML ref"} },
  DecisionRule: { attributes: ["id", "label", "conditions", "outcome", "refs"], types: {} },
  DeclarationGate: { attributes: ["id", "label", "declarations", "statuses", "refs"], types: {} },
  DeclarationKind: { attributes: ["id", "label", "description", "refs"], types: {} },
  Dimension: { attributes: ["id", "label", "scope", "description", "cardinality", "label_separator", "values", "values_of", "refs"], types: {"cardinality": "enum DimensionCardinality", "values": "DimensionValue"} },
  DimensionValue: { attributes: ["id", "label", "description", "payload", "payload_class", "implies", "term_ref", "refs"], types: {} },
  DiscrepancyRecord: { attributes: ["id", "summary", "sources", "resolution", "rationale", "status"], types: {"resolution": "enum DiscrepancyResolution", "status": "enum DiscrepancyStatus"} },
  Document: { attributes: ["document", "clause", "fragment"], types: {} },
  DocumentModule: { attributes: ["id", "label", "namespace", "refs"], types: {} },
  DocumentPrecedence: { attributes: ["id", "governing", "governed", "rule", "refs"], types: {} },
  Dual: { attributes: ["id", "attribute", "designed", "exhibited"], types: {"designed": "Quantity", "exhibited": "Quantity"} },
  Edition: { attributes: ["id", "status", "validity", "supersedes", "replaces", "superseded_by"], types: {"status": "EditionStatus", "validity": "ValidityWindow"} },
  EndEvent: { attributes: ["id", "label", "refs"], types: {} },
  Entry: { attributes: ["name", "value", "unit", "type"], types: {} },
  EvaluationDimensions: { attributes: ["id", "label", "dimensions", "refs"], types: {} },
  EvaluationProfile: { attributes: ["id", "label", "preset", "refs"], types: {} },
  Evaluator: { attributes: ["name", "role", "capabilities", "foreign", "uri"], types: {} },
  ExclusiveGateway: { attributes: ["id", "label"], types: {"label": "a Step with kind = gateway"} },
  ExprNode: { attributes: ["kind", "value", "literal_type", "name", "path", "operator", "left", "right", "condition", "then_branch", "else_branch", "callee", "arguments", "iterator", "parameter", "body", "source", "span"], types: {"kind": "ExprNodeKind"} },
  Expression: { attributes: ["dialect", "source", "body", "span", "bindings", "extensions"], types: {"dialect": "ExpressionDialect", "body": "ExprNode", "bindings": "ArgBinding"} },
  Field: { attributes: ["id", "type", "label", "bind", "unit", "quantity_kind", "symbol", "verdict", "targets", "dimension", "enum", "pattern", "required", "required_when", "default", "values", "evaluation", "measurement_method", "items", "min_items", "max_items", "min", "max", "subform_ref", "binding", "calculation", "description", "refs"], types: {} },
  Figure: { attributes: ["id", "src", "title"], types: {} },
  FlowEdge: { attributes: ["from", "to", "when", "description", "default"], types: {"when": "Expression"} },
  Form: { attributes: ["id", "label", "data_class", "conformance_process", "header", "section", "scope", "dimensions", "requirements", "references", "applicability", "instances", "constraints", "tables", "calculation_context", "report_rows", "run_inputs", "fields", "checks", "refs"], types: {"fields": "Field", "checks": "Check"} },
  FormulaNote: { attributes: ["id", "label", "formula", "refs"], types: {} },
  FrameworkDocument: { attributes: ["id", "title", "clauses", "refs"], types: {} },
  Gate: { attributes: ["entries"], types: {"entries": "GateEntry"} },
  GateEntry: { attributes: ["condition", "target", "label", "description"], types: {"condition": "Expression"} },
  GovernanceOrgan: { attributes: ["id", "label", "role", "refs"], types: {} },
  GuardBand: { attributes: ["kind", "value"], types: {} },
  IdentitySlot: { attributes: ["id", "label", "type", "surfaces", "definition", "optional", "refs"], types: {} },
  InformativeAnnex: { attributes: ["id", "label", "refs"], types: {} },
  Instrument: { attributes: ["id", "extends", "definition", "dimensions", "family_criteria", "family_defaults", "model_group", "refs"], types: {} },
  Invariant: { attributes: ["id", "statement", "severity", "applies_to", "enforcement"], types: {} },
  LabSelectionCriterion: { attributes: ["id", "label", "criterion", "refs"], types: {} },
  Limit: { attributes: ["id", "args", "guard", "assertion", "modality", "relative_to", "notes", "quantity", "accepts", "acceptance", "discrepancy", "refs"], types: {"args": "ArgBinding", "guard": "Expression", "assertion": "Expression", "modality": "Modality", "quantity": "QuantitySpec", "accepts": "VerdictBinding", "acceptance": "AcceptanceDecision"} },
  Link: { attributes: ["id", "kind", "title", "description", "target", "url", "path", "namespace"], types: {"kind": "enum LinkKind"} },
  Locator: { attributes: ["id", "scheme", "path", "registry", "repo", "ref", "auth"], types: {"scheme": "enum LocatorScheme"} },
  MapEntry: { attributes: ["source", "target", "description", "justification", "coverage"], types: {} },
  MapProfile: { attributes: ["id", "description", "mappings", "coverage", "refs"], types: {"mappings": "MapEntry"} },
  MapSet: { attributes: ["id", "mappings", "coverage"], types: {} },
  MathBlock: { attributes: ["notation", "formula", "formula_tree", "span"], types: {"notation": "MathNotation", "formula_tree": "ExprNode"} },
  Measurement: { attributes: ["id", "label", "refs"], types: {} },
  ModelMapping: { attributes: ["context", "target", "map_set"], types: {} },
  Monitor: { attributes: ["id", "over", "triggers", "evaluate", "emit", "escalate", "refs"], types: {} },
  Note: { attributes: ["id", "type", "message", "references", "discrepancy"], types: {"type": "enum NoteType"} },
  Package: { attributes: ["profile", "title", "shortname", "author", "version", "language", "kind", "editions", "baseUrn", "uses", "provides", "requires", "waives", "manufacturer", "product", "maps_to", "scheme_type", "status", "supersedes", "replaces", "superseded_by", "validity", "license_key", "license_holder", "default_spelling", "spellings", "source", "refs", "namespace", "edition", "definition"], types: {"uses": "Use", "editions": "Edition", "validity": "ValidityWindow", "refs": "Ref"} },
  Parameter: { attributes: ["name", "type", "description", "unit", "default", "range", "enum_values", "bind"], types: {"range": "Range"} },
  PartAnnex: { attributes: ["id", "label", "part", "refs"], types: {} },
  ParticipantKind: { attributes: ["id", "label", "description", "refs"], types: {} },
  Passport: { attributes: ["id", "upi", "carrier", "public", "restricted", "authority"], types: {"upi": "Upi", "carrier": "Carrier"} },
  Policy: { attributes: ["id", "label", "description", "governs", "default_posture", "rules", "refs"], types: {"rules": "PolicyRule"} },
  PolicyRule: { attributes: ["id", "kind", "action", "artifact", "constraints"], types: {"kind": "PolicyRuleKind", "constraints": "Expression"} },
  Precondition: { attributes: ["id", "check", "description", "on_violation"], types: {"check": "Expression"} },
  Predicate: { attributes: ["id", "kind", "description", "subject_kinds", "target_kinds", "resolution", "inverse", "transitive", "symmetric"], types: {} },
  Process: { attributes: ["id", "label", "actor", "modality", "signature", "invariants", "gates", "executor", "registers", "state", "instances", "does", "child_composition", "activity_kind", "segregation", "reference_data_registry", "output", "validate_provision", "subprocess", "links", "note", "table", "figure", "refs"], types: {"signature": "Signature", "gates": "Gate", "does": "ProcessBody"} },
  ProcessBody: { attributes: ["steps", "steps_list"], types: {"steps": "Step", "steps_list": "Step"} },
  Profile: { attributes: ["name", "version", "namespace", "prefix", "uri", "lml", "evaluator", "constructs", "requires", "capabilities", "status", "definition"], types: {} },
  ProfileCapability: { attributes: ["id", "description", "required"], types: {} },
  Promise: { attributes: ["id", "target", "level", "conditions", "statement", "verified_by", "source", "definition"], types: {"conditions": "Expression", "source": "Ref"} },
  PromiseSet: { attributes: ["id", "promises", "refs"], types: {"promises": "Promise"} },
  Provision: { attributes: ["id", "condition", "modality", "refs"], types: {"modality": "enum Modality"} },
  Quantity: { attributes: ["value", "unit", "quantity_kind", "uncertainty", "tolerance", "origin", "span"], types: {"origin": "Origin"} },
  QuantityKind: { attributes: ["id", "dimensions", "si_unit", "description"], types: {} },
  QuantityRegister: { attributes: ["id", "kinds", "units"], types: {"kinds": "QuantityKind", "units": "Unit"} },
  QuantitySpec: { attributes: ["quantity_kind", "unit", "range", "default", "enum_values", "symbol"], types: {"range": "Range"} },
  Range: { attributes: ["min", "max"], types: {} },
  Ref: { attributes: ["predicate", "target", "role", "note", "span"], types: {"role": "RefRole"} },
  ReferenceMaterial: { attributes: ["id", "identity_fields", "constraints", "evidence", "override", "kind", "type", "unit", "required", "on_violation", "rule"], types: {} },
  RenderHint: { attributes: ["notation", "glyph"], types: {} },
  ReportSection: { attributes: ["id", "label", "description", "required"], types: {} },
  Requirement: { attributes: ["id", "label", "definition", "binds_to", "subjects", "parameters", "limits", "applicability", "channel", "obligation", "verification", "dependencies", "check", "discrepancy", "refs"], types: {"parameters": "Parameter", "limits": "Limit", "verification": "Verification", "check": "Check"} },
  RequirementClass: { attributes: ["id", "label", "subject", "guidance", "parameters", "limits", "requirements", "applicability", "refs"], types: {"parameters": "Parameter", "limits": "Limit"} },
  Role: { attributes: ["id", "label", "description", "refs"], types: {} },
  Run: { attributes: ["performed_by", "store", "trajectory", "inputs"], types: {} },
  SampleSelectionRule: { attributes: ["id", "label", "rule", "refs"], types: {} },
  SchemeActivityKind: { attributes: ["id", "label", "description", "refs"], types: {} },
  SchemeDefinition: { attributes: ["id", "label", "description", "refs"], types: {} },
  SchemeLifecycle: { attributes: ["id", "label", "stages", "refs"], types: {} },
  SchemeType: { attributes: ["id", "label", "refs"], types: {} },
  Sentence: { attributes: ["id", "text", "normative", "modality"], types: {} },
  SequenceStep: { attributes: ["id", "label", "description", "order"], types: {} },
  SignalCatchEvent: { attributes: ["id", "label", "refs"], types: {} },
  Signature: { attributes: ["inputs", "outputs"], types: {} },
  SourceFragment: { attributes: ["document", "clause", "fragment", "sentences"], types: {} },
  SourceSpan: { attributes: ["file", "line", "column", "length", "offset", "end_offset", "end_line", "end_column"], types: {} },
  SpecimenGovernanceRule: { attributes: ["id", "label", "rule", "refs"], types: {} },
  Spell: { attributes: ["code", "via", "value"], types: {} },
  StartEvent: { attributes: ["id", "label", "refs"], types: {} },
  State: { attributes: ["id", "label"], types: {} },
  StateMachine: { attributes: ["id", "kind", "initial", "states", "transitions", "refs"], types: {"kind": "enum StateMachineKind", "states": "State", "transitions": "Transition"} },
  Step: { attributes: ["id", "kind", "label", "role", "read", "write", "capture", "wait", "fires", "calls", "signature", "binding", "inputs", "outputs", "timer_type", "catch", "condition", "refs"], types: {"kind": "StepKind"} },
  Subform: { attributes: ["id", "parameters", "type", "default", "mapping", "fields", "refs"], types: {"parameters": "Parameter", "fields": "Field"} },
  Subject: { attributes: ["id", "extends", "is", "has", "does", "definition", "refs"], types: {"is": "SubjectIs", "has": "SubjectHas", "does": "SubjectDoes"} },
  SubjectDoes: { attributes: ["behaviors", "process", "steps"], types: {} },
  SubjectHas: { attributes: ["attributes", "characteristics", "state", "promises"], types: {"attributes": "Datum", "promises": "Promise"} },
  SubjectIs: { attributes: ["class", "extends", "aspects"], types: {} },
  Symbol: { attributes: ["id", "type", "label", "definition", "unit", "quantity_kind", "values", "series", "kind", "origin", "renders", "attribute", "calculation", "profile", "refs"], types: {"type": "enum SymbolType", "origin": "enum Origin", "renders": "RenderHint"} },
  Table: { attributes: ["id", "columns", "profiles", "rows", "dimension", "overrides", "binding", "refs"], types: {"columns": "TableColumn", "rows": "TableRow"} },
  TableColumn: { attributes: ["id", "label", "type", "unit", "quantity_kind", "required"], types: {} },
  TableRow: { attributes: ["id", "cells", "values"], types: {} },
  Term: { attributes: ["id", "label", "definition", "symbol", "part_of_speech", "aliases", "form_type", "language", "note", "scope_note", "section", "see_also", "vocab_ref", "vocab_term", "overlay", "refs"], types: {"aliases": "TermAlias"} },
  TermAlias: { attributes: ["family", "spelling", "values"], types: {"family": "AliasFamily"} },
  TestPointSet: { attributes: ["id", "anchor", "points", "min_points", "fraction", "offset", "repetitions_per_point", "rule", "cardinality", "refs"], types: {} },
  TestReportChecklist: { attributes: ["id", "entries", "refs"], types: {"entries": "ChecklistEntry"} },
  TestReportSkeleton: { attributes: ["id", "sections", "refs"], types: {"sections": "ReportSection"} },
  TestSequence: { attributes: ["id", "steps", "sample_applicability", "refs"], types: {"steps": "SequenceStep"} },
  Text: { attributes: ["id", "spells", "refs"], types: {"spells": "Spell"} },
  Threshold: { attributes: ["symbol", "value"], types: {"value": "Quantity"} },
  TimerEvent: { attributes: ["id", "label", "refs"], types: {} },
  Transition: { attributes: ["id", "from", "to", "action", "guard", "cascades"], types: {"guard": "Expression", "cascades": "Cascade"} },
  TrustRef: { attributes: ["organization", "key"], types: {} },
  TypedInput: { attributes: ["name", "type", "unit", "quantity_kind", "range", "default"], types: {"range": "Range"} },
  UncertaintyBudget: { attributes: ["id", "target", "coverage", "components"], types: {"coverage": "CoverageFactor", "components": "BudgetComponent"} },
  Unit: { attributes: ["id", "symbol", "label", "kind", "factor", "offset", "spelling_variants", "unitsdb"], types: {} },
  Upi: { attributes: ["level", "id", "authority"], types: {} },
  Use: { attributes: ["id", "edition"], types: {} },
  ValidityWindow: { attributes: ["from", "to"], types: {} },
  Variable: { attributes: ["id", "type", "unit", "quantity_kind", "source", "derivation", "description"], types: {"derivation": "Expression"} },
  Verdict: { attributes: ["id", "symbol", "behavior", "quantity", "derive", "inputs", "series_reduction", "acceptance", "refs"], types: {"quantity": "QuantitySpec", "derive": "Expression", "series_reduction": "enum SeriesReduction", "acceptance": "AcceptanceDecision"} },
  VerdictBinding: { attributes: ["verdict", "op", "limit", "discrepancy"], types: {} },
  Verification: { attributes: ["method", "description"], types: {} },
  VerificationPathway: { attributes: ["id", "label", "pathway", "refs"], types: {} },
  ViewProfile: { attributes: ["against", "roles", "visible", "description"], types: {} },
  Workspace: { attributes: ["id", "records"], types: {} },
  WorkspaceRecord: { attributes: ["id", "registry", "values", "provenance"], types: {} },
}

export const PROFILE_ENUMS: Record<string, string[]> = {
  AcceptanceRule: ["shared_risk", "guarded"],
  AliasFamily: ["aliases", "colloquial", "abbreviations", "deprecated"],
  ArgSourceKind: ["symbol", "table", "datum", "verdict", "attribute", "observable", "self", "process", "member", "calculation", "package"],
  AspectFamily: ["characteristic", "behavior", "promise", "other"],
  CalculationForm: ["math", "expression", "lookup", "profile"],
  CheckKind: ["boolean", "comparison", "acceptance_criteria", "precondition", "invariant", "pass_fail", "run_validity"],
  ComparisonOperator: ["eq", "ne", "lt", "lte", "gt", "gte"],
  ConstructKind: ["native", "profile", "special"],
  DimensionCardinality: ["one", "many", "optional"],
  DiscrepancyResolution: ["follows_clause_x", "follows_clause_y", "unresolved"],
  DiscrepancyStatus: ["open", "resolved", "accepted"],
  EditionStatus: ["current", "preview", "superseded", "withdrawn"],
  ExprNodeKind: ["literal", "path", "call", "unary", "binary", "conditional", "navigation", "list", "map", "lambda", "opaque"],
  ExpressionDialect: ["ocl", "asciimath", "latex", "unicodemath", "mathml", "omml", "plurimath"],
  LinkKind: ["reference", "external", "internal"],
  LocatorScheme: ["local", "registry", "git"],
  MathNotation: ["asciimath", "latex", "unicodemath", "mathml", "omml", "plurimath"],
  Modality: ["shall", "should", "may", "must", "must_not", "shall_not"],
  NoteType: ["note", "warning", "tip", "caution", "important"],
  Origin: ["declared", "design-fixed", "observed", "computed"],
  PackageKind: ["core", "module", "rec", "product_reference", "certification_program"],
  PolicyRuleKind: ["allow", "deny", "oblige"],
  RefRole: ["provenance", "citation", "relation"],
  SeriesReduction: ["none", "max", "mean", "worst_case", "max_abs_over_window"],
  StateMachineKind: ["lifecycle", "operational"],
  StepKind: ["step", "task", "gateway", "start", "end", "timer", "signalcatch"],
  SymbolType: ["number", "string", "boolean", "enum", "quantity", "symbol"],
}

/** The declared attribute order of a profile class (undefined for foreign). */
export function profileClassAttributeOrder(className: string): string[] | undefined {
  const bare = className.startsWith('primmel::') ? className.slice('primmel::'.length) : className;
  return PROFILE_CLASSES[bare]?.attributes;
}

/** The profile class name (without the namespace prefix) or null. */
export function profileClassOf(qualifiedType: string): string | null {
  if (!qualifiedType.startsWith('primmel::')) {
    return null;
  }
  return qualifiedType.slice('primmel::'.length);
}

/** True when the qualified type is a declared primmel profile class. */
export function isProfileClass(qualifiedType: string): boolean {
  const cls = profileClassOf(qualifiedType);
  return cls !== null && cls in PROFILE_CLASSES;
}

/** True when the qualified type belongs to a foreign profile namespace. */
export function isForeignProfileType(qualifiedType: string): boolean {
  const prefix = qualifiedType.split('::')[0];
  return qualifiedType.includes('::') && !['primmel', 'lml'].includes(prefix ?? '');
}
