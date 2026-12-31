// ─────────────────────────────────────────────────────────────────────
// The Primmel construct registry in canonical-LML terms: the legacy
// keyword → profile class table (MN 115 clause 7) and the set of legacy
// top-level keywords (a legacy keyword in a canonical document is the
// diagnostic PRFL-004).
// ─────────────────────────────────────────────────────────────────────

export const KEYWORD_TO_CLASS: Record<string, string> = {
  role: 'Role',
  provision: 'Provision',
  process: 'Process',
  approval: 'Approval',
  data_registry: 'DataRegistry',
  variable: 'Measurement',
  measurement: 'Measurement',
  exclusive_gateway: 'ExclusiveGateway',
  start: 'StartEvent',
  end: 'EndEvent',
  signalcatch: 'SignalCatchEvent',
  timer: 'TimerEvent',
  canvas: 'Canvas',
  note: 'Note',
  table: 'Table',
  figure: 'Figure',
  link: 'Link',
  comment: 'Comment',
  map_profile: 'MapProfile',
  view_profile: 'ViewProfile',
  term: 'Term',
  form: 'Form',
  attestation: 'Attestation',
  certificate_template: 'CertificateTemplate',
  subform: 'Subform',
  test_report_skeleton: 'TestReportSkeleton',
  test_report_checklist: 'TestReportChecklist',
  symbol: 'Symbol',
  formula_note: 'FormulaNote',
  calculation: 'Calculation',
  calculation_context: 'CalculationContext',
  evaluation_dimensions: 'EvaluationDimensions',
  evaluation_profile: 'EvaluationProfile',
  verdict: 'Verdict',
  reference_material: 'ReferenceMaterial',
  test_point_set: 'TestPointSet',
  common_test_condition: 'CommonTestCondition',
  competence_kind: 'CompetenceKind',
  scheme_activity_kind: 'SchemeActivityKind',
  scheme_type: 'SchemeType',
  predicate: 'Predicate',
  constraint: 'Constraint',
  uncertainty_budget: 'UncertaintyBudget',
  discrepancy_record: 'DiscrepancyRecord',
  state_machine: 'StateMachine',
  requirement: 'Requirement',
  requirement_class: 'RequirementClass',
  instrument: 'Instrument',
  attribute_definition: 'AttributeDefinition',
  capability: 'Capability',
  behavior: 'Behavior',
  conformance_class: 'ConformanceClass',
  conformance_test: 'ConformanceTest',
  verification_pathway: 'VerificationPathway',
  lab_selection_criterion: 'LabSelectionCriterion',
  sample_selection_rule: 'SampleSelectionRule',
  specimen_governance_rule: 'SpecimenGovernanceRule',
  subject: 'Subject',
  identity_slot: 'IdentitySlot',
  aspect: 'Aspect',
  promise_set: 'PromiseSet',
  application_declaration: 'ApplicationDeclaration',
  artifact_definition: 'ArtifactDefinition',
  artifact_instance: 'ArtifactInstance',
  quantity_register: 'QuantityRegister',
  dual: 'Dual',
  activity_archetype: 'ActivityArchetype',
  participant_kind: 'ParticipantKind',
  governance_organ: 'GovernanceOrgan',
  declaration_kind: 'DeclarationKind',
  declaration_gate: 'DeclarationGate',
  scheme_definition: 'SchemeDefinition',
  scheme_lifecycle: 'SchemeLifecycle',
  framework_document: 'FrameworkDocument',
  document_precedence: 'DocumentPrecedence',
  decision_rule: 'DecisionRule',
  document_module: 'DocumentModule',
  informative_annex: 'InformativeAnnex',
  part_annex: 'PartAnnex',
  connector_profile: 'ConnectorProfile',
  monitor: 'Monitor',
  passport: 'Passport',
  invariant: 'Invariant',
  test_sequence: 'TestSequence',
  text: 'Text',
  dataspace: 'Dataspace',
  policy: 'Policy',
  dimension: 'Dimension',
  datum: 'Datum',
  check: 'Check',
  package: 'Package',
  // registered aliases
  start_event: 'StartEvent',
  end_event: 'EndEvent',
  timer_event: 'TimerEvent',
  signal_catch_event: 'SignalCatchEvent',
  subprocess: 'Canvas',
  view: 'ViewProfile',
};

/** Legacy constructs that are LML-native (no primmel:: construct class). */
export const LML_NATIVE_KEYWORDS = new Set([
  'class',
  'enum',
  'instance',
  'mapping',
  'string_format',
  'namespace',
]);

/** Every legacy top-level keyword (MN 114 Annex A + the four special
 *  declarations). A keyword in this set at the top level of a canonical
 *  document is PRFL-004. */
export const LEGACY_TOP_LEVEL_KEYWORDS = new Set<string>([
  ...Object.keys(KEYWORD_TO_CLASS),
  'root',
  'version',
  'metadata',
  'include',
  ...LML_NATIVE_KEYWORDS,
]);

export const CLASS_TO_KEYWORD: Record<string, string> = (() => {
  const out: Record<string, string> = {};
  for (const [kw, cls] of Object.entries(KEYWORD_TO_CLASS)) {
    // canonical keyword wins over aliases
    if (!(cls in out) || kw !== 'variable') {
      out[cls] = kw;
    }
  }
  out.Measurement = 'measurement';
  out.StartEvent = 'start';
  out.EndEvent = 'end';
  out.TimerEvent = 'timer';
  out.SignalCatchEvent = 'signalcatch';
  out.Canvas = 'canvas';
  out.ViewProfile = 'view_profile';
  // nested profile classes and their legacy carrier keywords
  Object.assign(out, {
    Limit: 'limit',
    AcceptanceDecision: 'acceptance',
    GuardBand: 'guard_band',
    VerdictBinding: 'accepts',
    Verification: 'verification',
    Run: 'run',
    Discrepancy: 'discrepancy',
    QuantitySpec: 'quantity',
    Quantity: 'quantity',
    Field: 'field',
    Check: 'check',
    Parameter: 'param',
    Variable: 'variable',
    MathBlock: 'math',
    Precondition: 'precondition',
    Promise: 'promise',
    PolicyRule: 'rule',
    BudgetComponent: 'component',
    Gate: 'gate',
    CoverageFactor: 'coverage',
    ChecklistEntry: 'entry',
    ReportSection: 'section',
    SequenceStep: 'step',
    TableColumn: 'column',
    TableRow: 'row',
    Document: 'document',
    Claim: 'claim',
    DimensionValue: 'value',
    Spell: 'spell',
    TermAlias: 'alias',
    Use: 'use',
    Edition: 'edition',
    Characteristic: 'characteristic',
  });
  return out;
})();

/** The profile class name for a legacy keyword: primmel::<Class> or null
 *  for an LML-native construct. */
export function profileClassForKeyword(keyword: string): string | null {
  if (LML_NATIVE_KEYWORDS.has(keyword)) {
    return null;
  }
  const cls = KEYWORD_TO_CLASS[keyword];
  return cls ? `primmel::${cls}` : null;
}

/** The legacy keyword for a qualified profile class, or null. */
export function keywordForProfileClass(qualified: string): string | null {
  const m = /^(?:primmel::)?([A-Za-z0-9_]+)$/.exec(qualified);
  if (!m) {
    return null;
  }
  const cls = m[1]!;
  return CLASS_TO_KEYWORD[cls] ?? null;
}
