// ─────────────────────────────────────────────────────────────────────
// The migration lens (MN 115 clause 12): deterministic, total mapping
// between the legacy `.prl` surface and canonical LML profile documents.
//
//   legacySourceToLmlDocument(source)  legacy .prl -> canonical LML
//   lmlDocumentToLegacy(doc)           canonical LML -> legacy declarations
//
// Canonical LML is the interchange form. `load()` reads a canonical
// document by mapping it back through `lmlDocumentToLegacy` into the
// existing declaration kernel, so every checker rule, coverage audit and
// exporter keeps working over the canonical representation.
// ─────────────────────────────────────────────────────────────────────

import tokenize, { stripWrapping, unwrapBlock } from '../ser-des/tokenize';
import { forEachAttribute } from '../ser-des/parse-block';
import type {
  LmlAttribute,
  LmlAttributeDecl,
  LmlClassDecl,
  LmlDocument,
  LmlEnumDecl,
  LmlGenericMember,
  LmlInstance,
  LmlMappingDecl,
  LmlModelBlock,
  LmlNamespace,
  LmlPackageDecl,
  LmlTopLevelGeneric,
  LmlValue,
} from './types';
import { formatLmlDocument } from './formatter';
import {
  KEYWORD_TO_CLASS,
  LML_NATIVE_KEYWORDS,
  keywordForProfileClass,
} from './legacy-keywords';
import {
  PRIMMEL_NAMESPACE_PREFIX,
  PRIMMEL_NAMESPACE_URI,
  PRIMMEL_PROFILE_ID,
  PROFILE_CLASSES,
  isForeignProfileType,
} from './profile-model';
import type { ProfileClassDef } from './profile-model';
import {
  expressionFromSource,
  expressionSource,
  stripOclWrapper,
} from './expr';
import { canonicalizeExpression } from '../expressions/index';

const SPAN = { line: 1, column: 1, offset: 0 };

// The legacy declaration arity metadata the migration reader needs,
// kept local so the canonical LML layer does not import the construct
// registry (avoids a circular module initialisation with the manifest
// module).
const LEGACY_NO_ID_KEYWORDS = new Set([
  'package',
  'root',
  'metadata',
  'version',
]);
const LEGACY_TAKES_FORMAT = new Set(['mapping']);
const LEGACY_OPTIONAL_TYPED_ID = new Set(['datum']);

function legacyKeywordKnown(keyword: string): boolean {
  return (
    LEGACY_NO_ID_KEYWORDS.has(keyword) ||
    keyword in KEYWORD_TO_CLASS ||
    LML_NATIVE_KEYWORDS.has(keyword)
  );
}

// ── legacy tree ──────────────────────────────────────────────────────

export interface LegacyNode {
  key: string;
  /** nested construct id (`limit "low-range" { … }`, `subject 1 { … }`) */
  id?: string;
  /** nested construct head type (`param x: integer { … }`) */
  type?: string;
  /** scalar value token (raw: quoted or bare) */
  value?: string;
  /** parsed children of a block value */
  block?: LegacyNode[];
  /** raw inner text when a block could not be parsed structurally */
  rawBlock?: string;
  kind?: 'field' | 'block' | 'args' | 'ref' | 'corresponds' | 'trust_ref';
  /** ref target (for ref nodes) */
  target?: string;
  /** note attached to a ref node */
  note?: string;
  /** args entries (`name <- source`) */
  args?: Array<{ name: string; source: string }>;
  /** corresponds fields */
  scheme?: string;
  concept?: string;
  org?: string;
  keyId?: string;
}

export interface LegacyDecl {
  keyword: string;
  id?: string;
  payload: string;
  format?: string;
}

function isBlockToken(t: string): boolean {
  return t.startsWith('{') && t.endsWith('}');
}

function readBracketTokens(
  tokens: string[],
  i: number,
): { value: string; next: number } {
  let value = tokens[i]!;
  let depth =
    (value.match(/\[/g) ?? []).length - (value.match(/\]/g) ?? []).length;
  let j = i + 1;
  while (depth > 0 && j < tokens.length) {
    value += ' ' + tokens[j]!;
    depth +=
      (tokens[j]!.match(/\[/g) ?? []).length -
      (tokens[j]!.match(/\]/g) ?? []).length;
    j++;
  }
  return { value, next: j };
}

/** Parse the inner text of a legacy block into a node tree. */
export function parseLegacyBlock(inner: string): LegacyNode[] {
  const trimmed = inner.trim();
  if (trimmed === '') {
    return [];
  }
  const tokens = tokenize(trimmed);
  // The args block (`name <- source` per entry) is its own shape.
  if (tokens.includes('<-')) {
    const args: Array<{ name: string; source: string }> = [];
    let i = 0;
    while (i < tokens.length) {
      const name = stripWrapping(tokens[i++]!);
      if (tokens[i] !== '<-') {
        break;
      }
      i++;
      const source = stripWrapping(tokens[i++] ?? '');
      args.push({ name, source });
    }
    return [{ key: '__args', kind: 'args', args }];
  }
  const nodes: LegacyNode[] = [];
  let i = 0;
  while (i < tokens.length) {
    const keyRaw = tokens[i++]!;
    const key = keyRaw;
    if (i >= tokens.length) {
      nodes.push({ key, value: '', kind: 'field' });
      break;
    }
    if (key === 'ref') {
      // `ref <predicate> "<target>" [{ note "…" }]`
      const pred = stripWrapping(tokens[i++] ?? '');
      const target = i < tokens.length ? stripWrapping(tokens[i++]!) : '';
      let note: string | undefined;
      if (i < tokens.length && isBlockToken(tokens[i]!)) {
        const innerTokens = tokenize(unwrapBlock(tokens[i++]!));
        for (let k = 0; k + 1 < innerTokens.length; k += 2) {
          if (innerTokens[k] === 'note') {
            note = stripWrapping(innerTokens[k + 1]!);
          }
        }
      }
      nodes.push({ key: 'ref', kind: 'ref', value: pred, target, note });
      continue;
    }
    if (key === 'corresponds') {
      const scheme = stripWrapping(tokens[i++] ?? '');
      const concept = i < tokens.length ? stripWrapping(tokens[i++]!) : '';
      let block: LegacyNode[] | undefined;
      if (i < tokens.length && isBlockToken(tokens[i]!)) {
        block = parseLegacyBlock(unwrapBlock(tokens[i++]!));
      }
      nodes.push({
        key: 'corresponds',
        kind: 'corresponds',
        scheme,
        concept,
        block,
      });
      continue;
    }
    if (key === 'trust_ref') {
      const org = stripWrapping(tokens[i++] ?? '');
      let keyId: string | undefined;
      if (tokens[i] === 'key' && i + 1 < tokens.length) {
        i++;
        keyId = stripWrapping(tokens[i++]!);
      }
      nodes.push({ key: 'trust_ref', kind: 'trust_ref', org, keyId });
      continue;
    }
    // class attribute declaration: `attribute name, Type { facets }`
    if (
      key === 'attribute' &&
      tokens.slice(i, i + 4).some(t => isBlockToken(t))
    ) {
      const headParts: string[] = [];
      while (i < tokens.length && !isBlockToken(tokens[i]!)) {
        headParts.push(tokens[i++]!);
        if (headParts.length > 3) {
          break;
        }
      }
      const block =
        i < tokens.length
          ? parseLegacyBlock(unwrapBlock(tokens[i++]!))
          : undefined;
      nodes.push({
        key: 'attribute',
        value: headParts.join(' '),
        block,
        kind: 'field',
      });
      continue;
    }
    const next = tokens[i]!;
    if (isBlockToken(next)) {
      i++;
      const innerText = unwrapBlock(next);
      nodes.push({
        key,
        block: parseLegacyBlock(innerText),
        rawBlock: innerText,
        kind: 'block',
      });
      continue;
    }
    // `field name : type { … }` — typed field head
    if (
      key === 'field' &&
      tokens[i + 1] === ':' &&
      i + 3 < tokens.length &&
      isBlockToken(tokens[i + 3]!)
    ) {
      const id = stripWrapping(next);
      const type = stripWrapping(tokens[i + 1 + 1]!);
      const blockInner = unwrapBlock(tokens[i + 3]!);
      i += 4;
      nodes.push({
        key,
        id,
        type,
        block: parseLegacyBlock(blockInner),
        rawBlock: blockInner,
        kind: 'block',
      });
      continue;
    }
    // `level symbolic C6` — a two-token level value
    if (key === 'level' && next === 'symbolic' && i + 1 < tokens.length) {
      const value = `symbolic ${tokens[i + 1]}`;
      i += 2;
      nodes.push({ key, value, kind: 'field' });
      continue;
    }
    // nested construct: `key id { … }` or `key id type { … }`
    if (i + 1 < tokens.length && isBlockToken(tokens[i + 1]!)) {
      const idTok = next;
      const blockInner = unwrapBlock(tokens[i + 1]!);
      i += 2;
      nodes.push({
        key,
        id: stripWrapping(idTok),
        block: parseLegacyBlock(blockInner),
        rawBlock: blockInner,
        kind: 'block',
      });
      continue;
    }
    // `param name: type { … }`
    if (
      i + 2 < tokens.length &&
      isBlockToken(tokens[i + 2]!) &&
      (next.endsWith(':') || key === 'param')
    ) {
      const id = stripWrapping(next.replace(/:$/, ''));
      const type = stripWrapping(tokens[i + 1]!);
      const blockInner = unwrapBlock(tokens[i + 2]!);
      i += 3;
      nodes.push({
        key,
        id,
        type,
        block: parseLegacyBlock(blockInner),
        rawBlock: blockInner,
        kind: 'block',
      });
      continue;
    }
    // scalar value token (with bracket accumulation)
    if (next.startsWith('[')) {
      const r = readBracketTokens(tokens, i);
      i = r.next;
      nodes.push({ key, value: r.value, kind: 'field' });
      continue;
    }
    // an `ocl{…}` value spans whitespace-separated tokens in the legacy
    // tokenizer: accumulate until the braces balance
    if (next.startsWith('ocl{') || next.includes('ocl{')) {
      const delta = (x: string): number =>
        (x.match(/\{/g) ?? []).length - (x.match(/\}/g) ?? []).length;
      let value = next;
      let depth = delta(next);
      i++;
      while (depth > 0 && i < tokens.length) {
        depth += delta(tokens[i]!);
        value += ' ' + tokens[i]!;
        i++;
      }
      nodes.push({ key, value, kind: 'field' });
      continue;
    }
    i++;
    nodes.push({ key, value: next, kind: 'field' });
  }
  return nodes;
}

function readLegacyDeclarations(source: string): LegacyDecl[] {
  const tokens = tokenize(source);
  const decls: LegacyDecl[] = [];
  let i = 0;
  while (i < tokens.length) {
    const keyword = tokens[i++]!;
    if (!legacyKeywordKnown(keyword)) {
      // skip unknown keyword token (lenient)
      continue;
    }
    if (!LEGACY_NO_ID_KEYWORDS.has(keyword)) {
      const idTok = tokens[i++];
      if (idTok === undefined) {
        break;
      }
      let format: string | undefined;
      let id = idTok;
      if (LEGACY_TAKES_FORMAT.has(keyword)) {
        format = id;
        id = tokens[i++] ?? '';
      }
      if (LEGACY_OPTIONAL_TYPED_ID.has(keyword) && tokens[i] === ':') {
        const typeTok = tokens[i + 1];
        const blockTok = tokens[i + 2];
        if (typeTok !== undefined && blockTok !== undefined) {
          i += 3;
          decls.push({
            keyword,
            id,
            payload: `: ${typeTok} ${blockTok}`,
          });
          continue;
        }
      }
      const payload = tokens[i++];
      if (payload === undefined) {
        break;
      }
      decls.push({ keyword, id, payload, format });
    } else {
      const payload = tokens[i++];
      if (payload === undefined) {
        break;
      }
      decls.push({ keyword, payload });
    }
  }
  return decls;
}

// ── shared helpers ───────────────────────────────────────────────────

function classDef(className: string): ProfileClassDef | undefined {
  return PROFILE_CLASSES[className];
}

const BASE_ATTRS = new Set([
  'id',
  'label',
  'definition',
  'refs',
  'span',
  'extensions',
]);

function attrDeclared(className: string, attr: string): boolean {
  if (BASE_ATTRS.has(attr)) {
    return true;
  }
  return classDef(className)?.attributes.includes(attr) ?? false;
}

/** Only the class's own declared attribute list (not the Object base). */
function classDeclares(className: string, attr: string): boolean {
  return classDef(className)?.attributes.includes(attr) ?? false;
}

const EXPRESSION_KEYS = new Set([
  'expression',
  'assertion',
  'derive',
  'derivation',
  'check',
  'condition',
  'conditions',
  'guard',
  'when',
  'criterion',
  'formula',
]);

const PROSE_KEYS = new Set([
  'definition',
  'statement',
  'description',
  'summary',
  'condition',
  'criteria',
  'response',
  'purpose',
  'guidance',
  'rationale',
  'notes',
  'scope_note',
  'message',
]);

/** Keys whose block payload is human-language prose (the prose quarantine)
 *  rather than a key/value structure. */
const PROSE_BLOCK_KEYS = new Set([
  'definition',
  'statement',
  'description',
  'summary',
  'guidance',
  'rationale',
  'criteria',
  'response',
  'purpose',
  'scope_note',
  'message',
  'notes',
]);

const LIST_BLOCK_KEYS = new Set([
  'sequence',
  'binds_to',
  'targets',
  'inputs',
  'outputs',
  'dependencies',
  'requires',
  'provides',
  'waives',
  'maps_to',
  'spellings',
  'supersedes',
  'replaces',
  'superseded_by',
  'uses',
  'enum_values',
  'keywords',
  'tags',
  'references',
  'policies',
  'trust_anchors',
  'participant_classes',
  'artifact_classes',
  'applies_to',
  'form_types',
  'result_forms',
  'observables',
  'produces_artifacts',
  'report_rows',
  'reference_materials',
  'required_competence',
  'run_inputs',
  'requirements',
  'governs',
  'artifact_classes',
  'participant_classes',
  'compatible_with',
  'trust_anchors',
  'breakdown',
  'defaults',
  'accepted',
  'roles',
  'stages',
  'clauses',
]);

const NESTED_CLASS: Record<string, string> = {
  limit: 'Limit',
  acceptance: 'AcceptanceDecision',
  guard_band: 'GuardBand',
  accepts: 'VerdictBinding',
  verification: 'Verification',
  run: 'Run',
  variable: 'Variable',
  field: 'Field',
  check: 'Check',
  param: 'Parameter',
  precondition: 'Precondition',
  math: 'MathBlock',
  promise: 'Promise',
  rule: 'PolicyRule',
  source_discrepancy: 'Discrepancy',
  discrepancy: 'Discrepancy',
  gate: 'Gate',
  scope_guard: 'GuardBand',
};

/** Legacy repeated nested constructs keyed by their element keyword. */
const REPEATED_NESTED: Record<string, { attr: string; cls: string }> = {
  entry: { attr: 'entries', cls: 'ChecklistEntry' },
  section: { attr: 'sections', cls: 'ReportSection' },
  step: { attr: 'steps', cls: 'SequenceStep' },
  promise: { attr: 'promises', cls: 'Promise' },
  component: { attr: 'components', cls: 'BudgetComponent' },
  rule: { attr: 'rules', cls: 'PolicyRule' },
  column: { attr: 'columns', cls: 'TableColumn' },
  row: { attr: 'rows', cls: 'TableRow' },
  document: { attr: 'documents', cls: 'Document' },
  claim: { attr: 'claims', cls: 'Claim' },
  gate: { attr: 'gates', cls: 'Gate' },
  value: { attr: 'values', cls: 'DimensionValue' },
  spell: { attr: 'spells', cls: 'Spell' },
  alias: { attr: 'aliases', cls: 'TermAlias' },
  point: { attr: 'points', cls: 'DimensionValue' },
  characteristic: { attr: 'characteristics', cls: 'Characteristic' },
  trust_anchor: { attr: 'trust_anchors', cls: 'TrustRef' },
};

const CLASS_ATTR_ALIASES: Record<string, Record<string, string>> = {
  Limit: {
    expression: 'assertion',
    when: 'guard',
    source_discrepancy: 'discrepancy',
    quantity: 'quantity',
  },
  Requirement: {
    statement: 'definition',
    source_discrepancy: 'discrepancy',
    limit: 'limits',
  },
  RequirementClass: {
    statement: 'definition',
    source_discrepancy: 'discrepancy',
    limit: 'limits',
  },
  Check: {
    expression: 'expression',
  },
  Form: {
    field: 'fields',
    check: 'checks',
  },
  ConformanceTest: {
    check: 'checks',
    variable: 'variables',
    precondition: 'preconditions',
  },
  Subject: {
    // `is`/`has`/`does` blocks stay as structured map values for now
  },
  Term: {
    alias: 'aliases',
    alt: 'aliases',
  },
  Quantity: {
    kind: 'quantity_kind',
  },
  QuantitySpec: {
    kind: 'quantity_kind',
  },
};

function mapLegacyAttrKey(className: string, key: string): string {
  if (key === 'name') {
    if (className === 'Calculation' && attrDeclared(className, 'name')) {
      return 'name';
    }
    return 'label';
  }
  if (key === 'source_discrepancy') {
    return attrDeclared(className, 'discrepancy') ? 'discrepancy' : key;
  }
  const alias = CLASS_ATTR_ALIASES[className]?.[key];
  if (alias && attrDeclared(className, alias)) {
    return alias;
  }
  if (attrDeclared(className, key)) {
    return key;
  }
  // prose quarantine: statement/condition/summary/response/criteria -> definition
  if (PROSE_KEYS.has(key)) {
    if (classDeclares(className, 'definition')) {
      return 'definition';
    }
    if (classDeclares(className, 'description')) {
      return 'description';
    }
    if (classDeclares(className, 'guidance')) {
      return 'guidance';
    }
  }
  if (key === 'alt' && attrDeclared(className, 'aliases')) {
    return 'aliases';
  }
  return key;
}

function mapAttrToLegacyKey(
  className: string,
  attr: string,
  keyword: string,
): string {
  if (attr === 'label') {
    return 'label';
  }
  if (attr === 'definition') {
    if (attrDeclared(className, 'definition')) {
      return 'definition';
    }
    return 'definition';
  }
  if (keyword === 'limit' && attr === 'assertion') {
    return 'expression';
  }
  if (keyword === 'limit' && attr === 'guard') {
    return 'when';
  }
  if (
    attr === 'discrepancy' &&
    (keyword === 'requirement' ||
      keyword === 'requirement_class' ||
      keyword === 'limit')
  ) {
    return 'source_discrepancy';
  }
  return attr;
}

function unescapeToken(raw: string): string {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    return stripWrapping(raw);
  }
  return raw;
}

function scalarFromToken(raw: string | undefined): LmlValue {
  if (raw === undefined) {
    return { kind: 'null', value: 'null' };
  }
  const s = raw.trim();
  if (s === '') {
    return { kind: 'null', value: 'null' };
  }
  if (s === 'true' || s === 'false') {
    return { kind: 'boolean', boolean: s === 'true', value: s };
  }
  if (s === 'null' || s === 'none') {
    return { kind: 'null', value: s };
  }
  if (s.startsWith('"') && s.endsWith('"')) {
    return { kind: 'string', value: stripWrapping(s) };
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    return { kind: 'block', text: unwrapBlock(s).trim() };
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, s.length - 1).trim();
    if (inner === '') {
      return { kind: 'list', items: [] };
    }
    const items = tokenize(inner)
      .map(t => t.replace(/,$/, ''))
      .filter(t => t.length > 0)
      .map(t => scalarFromToken(t));
    return { kind: 'list', items };
  }
  if (/^-?\d+(?:\.\d+)?$/.test(s)) {
    return { kind: 'number', value: s };
  }
  return { kind: 'string', value: s };
}

interface AttrCollector {
  attrs: LmlAttribute[];
  extensions: Array<{ key: string; value: LmlValue }>;
  refs: LmlInstance[];
}

function addAttr(
  col: AttrCollector,
  className: string,
  key: string,
  value: LmlValue,
): void {
  // merge repeated attrs into a list where the class declares a list-ish
  // attribute (limits, refs, fields, ...)
  const existing = col.attrs.find(a => a.key === key);
  if (existing) {
    if (existing.value.kind === 'list') {
      existing.value.items ??= [];
      if (value.kind === 'list') {
        existing.value.items.push(...(value.items ?? []));
      } else {
        existing.value.items.push(value);
      }
    } else if (value.kind === 'list') {
      existing.value = {
        kind: 'list',
        items: [existing.value, ...(value.items ?? [])],
      };
    } else {
      existing.value = { kind: 'list', items: [existing.value, value] };
    }
    return;
  }
  col.attrs.push({ key, value, span: SPAN });
  void className;
}

function makeExpressionInstance(raw: string | undefined): LmlInstance {
  const token = (raw ?? '').trim();
  // inline block carrier: `expression { e <= mu }`
  if (token.startsWith('{') && token.endsWith('}')) {
    const text = unwrapBlock(token).trim();
    return expressionFromSource(text, 'ocl');
  }
  const unquoted = unescapeToken(token);
  const m = /^ocl\{([\s\S]*)\}$/.exec(unquoted);
  if (m) {
    return expressionFromSource(m[1]!.trim(), 'ocl');
  }
  return expressionFromSource(unquoted, 'ocl');
}

function makeArgBindings(node: LegacyNode): LmlValue {
  const items: LmlValue[] = [];
  const entries = node.args ?? [];
  for (const a of entries) {
    const kind = a.source.includes(':')
      ? a.source.slice(0, a.source.indexOf(':'))
      : '';
    const pairs: Array<[string, LmlValue]> = [
      ['name', { kind: 'string', value: a.name }],
      ['source', { kind: 'string', value: a.source }],
    ];
    if (kind) {
      pairs.push(['kind', { kind: 'string', value: kind }]);
    }
    items.push({
      kind: 'instance',
      instance: {
        type: 'primmel::ArgBinding',
        attributes: pairs.map(([k, v]) => ({ key: k, value: v, span: SPAN })),
        span: SPAN,
      },
    });
  }
  return { kind: 'list', items };
}

function makeRefInstance(node: LegacyNode): LmlInstance {
  const pairs: Array<[string, LmlValue]> = [
    ['predicate', { kind: 'string', value: node.value ?? '' }],
    ['target', { kind: 'string', value: node.target ?? '' }],
  ];
  if (node.note !== undefined) {
    pairs.push(['note', { kind: 'string', value: node.note }]);
  }
  if ((node.value ?? '') === 'derives-from') {
    pairs.push(['role', { kind: 'string', value: 'provenance' }]);
  } else if ((node.value ?? '') === 'cites') {
    pairs.push(['role', { kind: 'string', value: 'citation' }]);
  } else {
    pairs.push(['role', { kind: 'string', value: 'relation' }]);
  }
  return {
    type: 'primmel::Ref',
    attributes: pairs.map(([k, v]) => ({ key: k, value: v, span: SPAN })),
    span: SPAN,
  };
}

function genericNodeValue(node: LegacyNode): LmlValue {
  if (node.kind === 'args') {
    return makeArgBindings(node);
  }
  if (node.block) {
    const entries: Array<{ key: string; value: LmlValue }> = [];
    for (const child of node.block) {
      if (child.kind === 'ref') {
        entries.push({
          key: 'ref',
          value: { kind: 'instance', instance: makeRefInstance(child) },
        });
        continue;
      }
      entries.push({
        key: child.key,
        value: genericNodeValue(child),
      });
    }
    if (node.value !== undefined && node.value !== '') {
      entries.unshift({ key: '#head', value: scalarFromToken(node.value) });
    }
    if (node.id !== undefined) {
      entries.unshift({
        key: '#id',
        value: { kind: 'string', value: node.id },
      });
    }
    if (node.type !== undefined) {
      entries.unshift({
        key: '#type',
        value: { kind: 'string', value: node.type },
      });
    }
    return { kind: 'map', entries };
  }
  return scalarFromToken(node.value);
}

/** Render the body of a legacy block from a canonical map value. */
function renderMapBody(
  entries: Array<{ key: string; value: LmlValue }>,
  indent: string,
): string {
  const parts: string[] = [];
  for (const e of entries) {
    if (e.key.startsWith('#')) {
      continue;
    }
    if (e.value.kind === 'map') {
      const head = mapHead(e.value.entries ?? []);
      const body = renderMapBody(e.value.entries ?? [], indent);
      parts.push(`${e.key}${head ? ' ' + head : ''} { ${body} }`);
    } else if (e.value.kind === 'list') {
      parts.push(
        `${e.key} { ${(e.value.items ?? []).map(i => legacyValue(i, indent)).join(' ')} }`,
      );
    } else if (e.value.kind === 'instance' && e.value.instance) {
      if (e.value.instance.type === 'primmel::Ref' && e.key === 'ref') {
        parts.push(...renderRefs([e.value]));
      } else {
        parts.push(
          `${e.key} ${renderLegacyInstanceBlock(e.value.instance, indent)}`,
        );
      }
    } else if (e.value.kind === 'block') {
      parts.push(`${e.key} { ${e.value.text ?? ''} }`);
    } else {
      parts.push(`${e.key} ${legacyValue(e.value, indent)}`);
    }
  }
  return parts.join(' ');
}

function mapHead(entries: Array<{ key: string; value: LmlValue }>): string {
  const parts: string[] = [];
  const id = entries.find(e => e.key === '#id');
  const type = entries.find(e => e.key === '#type');
  if (id?.value.kind === 'string') {
    parts.push(legacyScalarToken(id.value.value ?? ''));
  }
  if (type?.value.kind === 'string') {
    parts.push(legacyScalarToken(type.value.value ?? ''));
  }
  return parts.join(' ');
}

function nodeToProfileInstance(
  className: string,
  node: LegacyNode,
  keyword: string,
): LmlInstance {
  const col: AttrCollector = { attrs: [], extensions: [], refs: [] };
  const children = node.block ?? [];
  collectLegacyNodes(children, className, keyword, col);
  if (node.id !== undefined) {
    // the id may have been a named limit; keep it as `id`
    if (!col.attrs.some(a => a.key === 'id') && attrDeclared(className, 'id')) {
      col.attrs.unshift({
        key: 'id',
        value: { kind: 'string', value: node.id },
        span: SPAN,
      });
    }
  }
  if (node.type !== undefined && attrDeclared(className, 'type')) {
    col.attrs.push({
      key: 'type',
      value: { kind: 'string', value: node.type },
      span: SPAN,
    });
  }
  if (col.refs.length > 0) {
    col.attrs.push({
      key: 'refs',
      value: {
        kind: 'list',
        items: col.refs.map(i => ({ kind: 'instance', instance: i })),
      },
      span: SPAN,
    });
  }
  if (col.extensions.length > 0) {
    const existing = col.attrs.find(a => a.key === 'extensions');
    if (existing && existing.value.kind === 'map') {
      existing.value.entries!.push(...col.extensions);
    } else {
      col.attrs.push({
        key: 'extensions',
        value: { kind: 'map', entries: col.extensions },
        span: SPAN,
      });
    }
  }
  return { type: `primmel::${className}`, attributes: col.attrs, span: SPAN };
}

/** Convert legacy block nodes of one construct into canonical attributes. */
function collectLegacyNodes(
  nodes: LegacyNode[],
  className: string,
  keyword: string,
  col: AttrCollector,
): void {
  const def = classDef(className);
  for (const node of nodes) {
    if (node.kind === 'args') {
      addAttr(col, className, 'args', makeArgBindings(node));
      continue;
    }
    if (node.kind === 'ref') {
      col.refs.push(makeRefInstance(node));
      continue;
    }
    if (node.kind === 'corresponds') {
      const pairs: Array<[string, LmlValue]> = [
        ['scheme', { kind: 'string', value: node.scheme ?? '' }],
        ['concept', { kind: 'string', value: node.concept ?? '' }],
      ];
      if (node.block && node.block.length > 0) {
        pairs.push([
          'projection',
          genericNodeValue({ key: 'projection', block: node.block }),
        ]);
      }
      const inst: LmlInstance = {
        type: 'primmel::Correspondence',
        attributes: pairs.map(([k, v]) => ({ key: k, value: v, span: SPAN })),
        span: SPAN,
      };
      addAttr(col, className, 'correspondences', {
        kind: 'list',
        items: [{ kind: 'instance', instance: inst }],
      });
      continue;
    }
    if (node.kind === 'trust_ref') {
      const pairs: Array<[string, LmlValue]> = [
        ['organization', { kind: 'string', value: node.org ?? '' }],
      ];
      if (node.keyId !== undefined) {
        pairs.push(['key', { kind: 'string', value: node.keyId }]);
      }
      const inst: LmlInstance = {
        type: 'primmel::TrustRef',
        attributes: pairs.map(([k, v]) => ({ key: k, value: v, span: SPAN })),
        span: SPAN,
      };
      addAttr(col, className, 'trust_anchors', {
        kind: 'list',
        items: [{ kind: 'instance', instance: inst }],
      });
      continue;
    }
    const key = node.key;
    const attr = mapLegacyAttrKey(className, key);

    // Prose blocks (definition/statement/description/...): the block body
    // is human-language text, not a facet tree.
    if (node.block && PROSE_BLOCK_KEYS.has(key)) {
      const text = (node.rawBlock ?? '').trim();
      if (attrDeclared(className, attr)) {
        addAttr(col, className, attr, { kind: 'block', text });
      } else {
        col.extensions.push({ key, value: { kind: 'block', text } });
      }
      continue;
    }

    if (key === 'args' && node.block) {
      const argNode = node.block.find(c => c.kind === 'args');
      if (argNode) {
        addAttr(col, className, 'args', makeArgBindings(argNode));
        continue;
      }
    }
    // scalar-list blocks (`sequence { a b c }`, `targets { … }`, …)
    if (
      node.block &&
      LIST_BLOCK_KEYS.has(key) &&
      node.rawBlock !== undefined &&
      !node.rawBlock.includes('{')
    ) {
      const tokens = tokenize(node.rawBlock);
      const items: LmlValue[] = tokens.map(t => scalarFromToken(t));
      if (attrDeclared(className, attr)) {
        addAttr(col, className, attr, { kind: 'list', items });
      } else {
        col.extensions.push({ key, value: { kind: 'list', items } });
      }
      continue;
    }
    // repeated nested constructs (`entry title { … }`, `promise p { … }`)
    if (node.block && REPEATED_NESTED[key]) {
      const spec = REPEATED_NESTED[key]!;
      if (attrDeclared(className, spec.attr)) {
        const inst = nodeToProfileInstance(spec.cls, node, key);
        if (
          node.id !== undefined &&
          !inst.attributes.some(a => a.key === 'id')
        ) {
          inst.attributes.unshift({
            key: 'id',
            value: { kind: 'string', value: node.id },
            span: SPAN,
          });
        }
        addAttr(col, className, spec.attr, {
          kind: 'list',
          items: [{ kind: 'instance', instance: inst }],
        });
        continue;
      }
    }
    // limits (Requirement/RequirementClass): named or unnamed `limit` blocks
    if (key === 'limit' || key === 'limits') {
      const inst = nodeToProfileInstance('Limit', node, 'limit');
      addAttr(col, className, 'limits', {
        kind: 'list',
        items: [{ kind: 'instance', instance: inst }],
      });
      continue;
    }
    // variables / fields / checks / parameters: nested constructs with their
    // own keyed ids (`variable x { … }`, `field x { … }`, `param x: T { … }`)
    if (key === 'variables' && node.block) {
      const vars = node.block
        .filter(n => n.key === 'variable' || n.key === 'measurement')
        .map(n => nodeToProfileInstance('Variable', n, 'variable'));
      addAttr(col, className, 'variables', {
        kind: 'list',
        items: vars.map(i => ({ kind: 'instance', instance: i })),
      });
      continue;
    }
    if (key === 'field' && node.block) {
      const inst = nodeToProfileInstance('Field', node, 'field');
      if (node.id) {
        inst.attributes.unshift({
          key: 'id',
          value: { kind: 'string', value: node.id },
          span: SPAN,
        });
      }
      addAttr(col, className, 'fields', {
        kind: 'list',
        items: [{ kind: 'instance', instance: inst }],
      });
      continue;
    }
    if (key === 'parameter' && node.block) {
      const inst = nodeToProfileInstance('Parameter', node, 'parameter');
      if (node.id) {
        inst.attributes.unshift({
          key: 'name',
          value: { kind: 'string', value: node.id },
          span: SPAN,
        });
      }
      if (node.type) {
        inst.attributes.push({
          key: 'type',
          value: { kind: 'string', value: node.type },
          span: SPAN,
        });
      }
      addAttr(col, className, 'parameters', {
        kind: 'list',
        items: [{ kind: 'instance', instance: inst }],
      });
      continue;
    }
    if (key === 'parameters' && node.block) {
      const params = node.block
        .filter(n => n.key === 'param' || n.key === 'parameter')
        .map(n => {
          const inst = nodeToProfileInstance('Parameter', n, 'param');
          if (n.id) {
            inst.attributes.unshift({
              key: 'name',
              value: { kind: 'string', value: n.id },
              span: SPAN,
            });
          }
          if (n.type) {
            inst.attributes.push({
              key: 'type',
              value: { kind: 'string', value: n.type },
              span: SPAN,
            });
          }
          return inst;
        });
      addAttr(col, className, 'parameters', {
        kind: 'list',
        items: params.map(i => ({ kind: 'instance', instance: i })),
      });
      continue;
    }
    if (key === 'check' && node.block && attrDeclared(className, 'checks')) {
      const inst = nodeToProfileInstance('Check', node, 'check');
      if (node.id && !inst.attributes.some(a => a.key === 'id')) {
        inst.attributes.unshift({
          key: 'id',
          value: { kind: 'string', value: node.id },
          span: SPAN,
        });
      }
      addAttr(col, className, 'checks', {
        kind: 'list',
        items: [{ kind: 'instance', instance: inst }],
      });
      continue;
    }
    // expression carriers
    if (
      node.block === undefined &&
      EXPRESSION_KEYS.has(key) &&
      (className === 'Limit' ||
        className === 'Verdict' ||
        className === 'Check' ||
        className === 'Measurement' ||
        className === 'Constraint' ||
        className === 'Precondition' ||
        attrDeclared(className, attr))
    ) {
      const src = node.value ?? '';
      const isBlock = src.startsWith('{') && src.endsWith('}');
      const expr = makeExpressionInstance(src);
      // When the legacy facet is a plain quoted non-ocl string (e.g.
      // condition "load > 50"), still record it as an Expression with
      // verbatim source.
      void isBlock;
      addAttr(col, className, attr, { kind: 'instance', instance: expr });
      continue;
    }
    if (
      node.block &&
      EXPRESSION_KEYS.has(key) &&
      (className === 'Limit' ||
        className === 'Verdict' ||
        className === 'Check' ||
        className === 'Measurement' ||
        className === 'Constraint' ||
        className === 'Precondition')
    ) {
      // `expression { … }` inline block parsed as block node
      const inner = node.rawBlock ?? '';
      const expr = expressionFromSource(inner.trim(), 'ocl');
      addAttr(col, className, attr, { kind: 'instance', instance: expr });
      continue;
    }
    // quantity spec blocks: `quantity { kind … unit … }`
    if (
      key === 'quantity' &&
      node.block &&
      (className === 'Limit' || className === 'Verdict')
    ) {
      const inst = nodeToProfileInstance('QuantitySpec', node, 'quantity');
      addAttr(col, className, 'quantity', { kind: 'instance', instance: inst });
      continue;
    }
    // nested known classes
    if (node.block) {
      if (key === 'acceptance') {
        const inst = nodeToProfileInstance(
          'AcceptanceDecision',
          node,
          'acceptance',
        );
        addAttr(col, className, 'acceptance', {
          kind: 'instance',
          instance: inst,
        });
        continue;
      }
      if (key === 'accepts' || key === 'acceptance_accepts') {
        const inst = nodeToProfileInstance('VerdictBinding', node, 'accepts');
        addAttr(col, className, 'accepts', {
          kind: 'instance',
          instance: inst,
        });
        continue;
      }
      if (key === 'verification') {
        const inst = nodeToProfileInstance(
          'Verification',
          node,
          'verification',
        );
        addAttr(col, className, 'verification', {
          kind: 'instance',
          instance: inst,
        });
        continue;
      }
      if (key === 'run') {
        const inst = nodeToProfileInstance('Run', node, 'run');
        addAttr(col, className, 'run', { kind: 'instance', instance: inst });
        continue;
      }
      if (key === 'source_discrepancy' || key === 'discrepancy') {
        const inst = nodeToProfileInstance('Discrepancy', node, 'discrepancy');
        addAttr(col, className, attr, { kind: 'instance', instance: inst });
        continue;
      }
      const nested = NESTED_CLASS[key];
      if (nested) {
        const inst = nodeToProfileInstance(nested, node, key);
        if (node.id) {
          inst.attributes.unshift({
            key: 'id',
            value: { kind: 'string', value: node.id },
            span: SPAN,
          });
        }
        addAttr(col, className, attr, { kind: 'instance', instance: inst });
        continue;
      }
    }
    // generic nested block (structured map), unless the block carries
    // free-form map syntax (`key : value`, `key = value`) we preserve raw
    let value: LmlValue;
    if (node.block) {
      const raw = node.rawBlock ?? '';
      const mapLike = /(^|\s)[:=](\s|$)/.test(raw);
      if (mapLike && node.id === undefined) {
        col.extensions.push({
          key,
          value: { kind: 'block', text: raw.trim() },
        });
        continue;
      }
      value = genericNodeValue(node);
    } else {
      value = scalarFromToken(node.value);
    }
    // prose facets become block text (definition) rather than quoted text
    if (
      node.block === undefined &&
      PROSE_KEYS.has(key) &&
      attr === 'definition'
    ) {
      const v = value.kind === 'string' ? (value.value ?? '') : '';
      value = v.length > 0 ? { kind: 'block', text: v } : value;
    }
    if (attrDeclared(className, attr)) {
      addAttr(col, className, attr, value);
    } else if (def) {
      col.extensions.push({ key, value });
    } else {
      col.extensions.push({ key, value });
    }
  }
}

// ── legacy → canonical document ──────────────────────────────────────

export interface MigrationReport {
  constructs: Record<string, number>;
  carriers: Record<string, number>;
  migrated: number;
  unmapped: Array<{ keyword: string; reason: string }>;
}

interface BuildState {
  root?: string;
  version?: string;
  metadata: LmlAttribute[];
  packageAttrs: LmlAttribute[];
  packageId?: string;
  namespaces: LmlNamespace[];
  models: LmlModelBlock[];
  declarations: LmlTopLevelGeneric[];
  instances: LmlInstance[];
  report: MigrationReport;
}

function parseLegacyClassBody(body: string): LmlGenericMember[] {
  const members: LmlGenericMember[] = [];
  const wrapped = `{ ${body} }`;
  forEachAttribute(
    wrapped,
    (basicRaw, detailsRaw) => {
      const basic = basicRaw.trim();
      const details = detailsRaw.trim();
      if (basic.startsWith('attribute ')) {
        // LML attribute form: `attribute name, Type { facets }`
        const m = /^attribute\s+(.+?)\s*,\s*(.+)$/.exec(basic);
        const name = m ? m[1]!.trim() : basic.slice('attribute '.length).trim();
        const type = m ? m[2]!.trim() : '';
        const header = type
          ? `attribute ${name}, ${type}`
          : `attribute ${name}`;
        const inner: LmlGenericMember[] = [];
        if (details) {
          for (const f of parseLegacyBlock(details)) {
            if (f.key === 'definition') {
              inner.push({
                kind: 'definition',
                text: 'definition',
                keyword: 'definition',
                definition: f.rawBlock ?? unescapeToken(f.value ?? ''),
                span: SPAN,
              });
            } else if (f.block) {
              inner.push({
                kind: 'block',
                header: f.key,
                text: f.key,
                keyword: f.key,
                members: parseLegacyBlock(f.rawBlock ?? '').map(n => ({
                  kind: 'line' as const,
                  text: n.value !== undefined ? `${n.key} ${n.value}` : n.key,
                  keyword: n.key,
                  span: SPAN,
                })),
                span: SPAN,
              });
            } else if (f.value !== undefined) {
              inner.push({
                kind: 'line',
                text: `${f.key} ${f.value}`,
                keyword: f.key,
                span: SPAN,
              });
            }
          }
        }
        members.push(
          inner.length > 0
            ? {
                kind: 'block',
                header,
                text: header,
                keyword: 'attribute',
                members: inner,
                span: SPAN,
              }
            : { kind: 'line', text: header, keyword: 'attribute', span: SPAN },
        );
        return;
      }
      // legacy `name: type [cardinality] { facets }` attribute form
      const legacyAttr =
        /^([A-Za-z_][\w.-]*)\s*:\s*(.+?)\s*(\[[^\]]+\])?\s*$/.exec(basic);
      if (
        legacyAttr &&
        ![
          'ref',
          'store',
          'indexes',
          'helper',
          'overlay',
          'extends',
          'description',
        ].includes(legacyAttr[1]!)
      ) {
        const name = legacyAttr[1]!;
        const type = legacyAttr[2]!.trim();
        const card = legacyAttr[3]?.slice(1, -1);
        const inner: LmlGenericMember[] = [];
        if (card) {
          inner.push({
            kind: 'line',
            text: `cardinality ${card}`,
            keyword: 'cardinality',
            span: SPAN,
          });
        }
        if (details) {
          for (const f of parseLegacyBlock(details)) {
            if (f.key === 'definition') {
              inner.push({
                kind: 'definition',
                text: 'definition',
                keyword: 'definition',
                definition: f.rawBlock ?? unescapeToken(f.value ?? ''),
                span: SPAN,
              });
            } else if (f.block) {
              inner.push({
                kind: 'block',
                header: f.key,
                text: f.key,
                keyword: f.key,
                members: parseLegacyBlock(f.rawBlock ?? '').map(n => ({
                  kind: 'line' as const,
                  text: n.value !== undefined ? `${n.key} ${n.value}` : n.key,
                  keyword: n.key,
                  span: SPAN,
                })),
                span: SPAN,
              });
            } else if (f.value !== undefined) {
              inner.push({
                kind: 'line',
                text: `${f.key} ${f.value}`,
                keyword: f.key,
                span: SPAN,
              });
            }
          }
        }
        const header = `attribute ${name}, ${type}`;
        members.push(
          inner.length > 0
            ? {
                kind: 'block',
                header,
                text: header,
                keyword: 'attribute',
                members: inner,
                span: SPAN,
              }
            : { kind: 'line', text: header, keyword: 'attribute', span: SPAN },
        );
        return;
      }
      if (basic === 'description') {
        members.push({
          kind: 'definition',
          text: 'definition',
          keyword: 'definition',
          definition: details,
          span: SPAN,
        });
        return;
      }
      if (basic.startsWith('ref ')) {
        members.push({
          kind: 'line',
          text: details ? `ref ${basic.slice(4)} { ${details} }` : basic,
          keyword: 'ref',
          span: SPAN,
        });
        return;
      }
      if (details) {
        const inner = parseLegacyBlock(details);
        members.push({
          kind: 'block',
          header: basic,
          text: basic,
          keyword: basic.split(/\s+/)[0] ?? basic,
          members: inner.map(n => ({
            kind: 'line' as const,
            text: n.block
              ? `${n.key} { ${n.rawBlock ?? ''} }`
              : n.value !== undefined
                ? `${n.key} ${n.value}`
                : n.key,
            keyword: n.key,
            span: SPAN,
          })),
          span: SPAN,
        });
      } else {
        members.push({
          kind: 'line',
          text: basic,
          keyword: basic.split(/\s+/)[0] ?? basic,
          span: SPAN,
        });
      }
    },
    { construct: 'class', id: '' },
  );
  return members;
}

function parseLegacyEnumBody(body: string): LmlGenericMember[] {
  const nodes = parseLegacyBlock(body);
  const members: LmlGenericMember[] = [];
  for (const node of nodes) {
    // legacy enum value: `<Value> { definition { text } }`
    if (node.block) {
      const inner: LmlGenericMember[] = [];
      for (const f of node.block) {
        if (f.key === 'definition') {
          const text = f.value
            ? unescapeToken(f.value)
            : (f.rawBlock ?? '').trim();
          inner.push({
            kind: 'line',
            text: `definition ${JSON.stringify(text)}`,
            keyword: 'definition',
            span: SPAN,
          });
        } else if (f.key === 'description' && f.block) {
          const text = (f.rawBlock ?? '').trim();
          inner.push({
            kind: 'line',
            text: `definition ${JSON.stringify(text)}`,
            keyword: 'definition',
            span: SPAN,
          });
        }
      }
      const valueName = /^[A-Za-z0-9_]+$/.test(node.key)
        ? node.key
        : JSON.stringify(node.key);
      members.push({
        kind: 'block',
        header: `value ${valueName}`,
        text: `value ${valueName}`,
        keyword: 'value',
        members: inner,
        span: SPAN,
      });
      continue;
    }
    const valueName = /^[A-Za-z0-9_]+$/.test(node.key)
      ? node.key
      : JSON.stringify(node.key);
    members.push({
      kind: 'line',
      text: `value ${valueName}`,
      keyword: 'value',
      span: SPAN,
    });
  }
  return members;
}

function metadataNodesToAttrs(nodes: LegacyNode[]): LmlAttribute[] {
  const out: LmlAttribute[] = [];
  for (const node of nodes) {
    let key = node.key;
    if (node.key === 'schema') {
      key = 'profile';
    }
    const value = scalarFromToken(node.value);
    let lit = value;
    if (key === 'profile' && value.kind === 'string') {
      // `schema "primmel:1.0"` -> `profile = "primmel/1.0"`
      const m = /^primmel:([0-9][^:]*)$/.exec(value.value ?? '');
      if (m) {
        lit = { kind: 'string', value: `primmel/${m[1]}` };
      } else {
        const m2 = /^(primmel)\/(.+)$/.exec(value.value ?? '');
        lit = m2
          ? value
          : { kind: 'string', value: value.value ?? 'primmel/1.0' };
      }
    }
    out.push({ key, value: lit, span: SPAN });
  }
  return out;
}

function packageNodesToAttrs(nodes: LegacyNode[]): LmlAttribute[] {
  const out: LmlAttribute[] = [];
  const LIST_FACETS = new Set([
    'provides',
    'requires',
    'waives',
    'maps_to',
    'spellings',
    'supersedes',
    'replaces',
    'superseded_by',
    'editions',
  ]);
  for (const node of nodes) {
    const key = node.key === 'description' ? 'definition' : node.key;
    if (node.key === 'uses' && node.block) {
      const uses: LmlValue[] = [];
      const rawTokens = tokenize(node.rawBlock ?? '');
      for (const tok of rawTokens) {
        const raw = stripWrapping(tok);
        if (raw === '') {
          continue;
        }
        const parts = raw.split('@');
        const pairs: Array<[string, LmlValue]> = [
          ['id', { kind: 'string', value: parts[0] ?? '' }],
        ];
        if (parts[1]) {
          pairs.push(['edition', { kind: 'string', value: parts[1] }]);
        }
        uses.push({
          kind: 'instance',
          instance: {
            type: 'primmel::Use',
            attributes: pairs.map(([k, v]) => ({
              key: k,
              value: v,
              span: SPAN,
            })),
            span: SPAN,
          },
        });
      }
      out.push({
        key: 'uses',
        value: { kind: 'list', items: uses },
        span: SPAN,
      });
      continue;
    }
    if (node.key === 'editions' && node.block) {
      const tokens = tokenize(node.rawBlock ?? '');
      const items: LmlValue[] = tokens.map(t => ({
        kind: 'string',
        value: stripWrapping(t),
      }));
      out.push({ key: 'editions', value: { kind: 'list', items }, span: SPAN });
      continue;
    }
    if (LIST_FACETS.has(node.key) && node.block) {
      const tokens = tokenize(node.rawBlock ?? '');
      const items: LmlValue[] = tokens.map(t => {
        const s = stripWrapping(t);
        if (/^-?\d+(?:\.\d+)?$/.test(s)) {
          return { kind: 'number', value: s };
        }
        return { kind: 'string', value: s };
      });
      out.push({ key, value: { kind: 'list', items }, span: SPAN });
      continue;
    }
    if (node.block) {
      out.push({ key, value: genericNodeValue(node), span: SPAN });
    } else {
      out.push({ key, value: scalarFromToken(node.value), span: SPAN });
    }
  }
  return out;
}

function buildPackageInstance(state: BuildState): LmlInstance | null {
  if (
    !state.packageId &&
    !state.root &&
    state.packageAttrs.length === 0 &&
    state.metadata.length === 0
  ) {
    return null;
  }
  const attrs: LmlAttribute[] = [];
  const seen = new Set<string>();
  for (const a of [...state.packageAttrs, ...state.metadata]) {
    if (seen.has(a.key) && (a.key === 'title' || a.key === 'profile')) {
      continue;
    }
    seen.add(a.key);
    attrs.push(a);
  }
  if (!attrs.some(a => a.key === 'profile')) {
    attrs.push({
      key: 'profile',
      value: { kind: 'string', value: PRIMMEL_PROFILE_ID },
      span: SPAN,
    });
  }
  if (!attrs.some(a => a.key === 'language')) {
    attrs.push({
      key: 'language',
      value: { kind: 'string', value: '1.0' },
      span: SPAN,
    });
  }
  if (state.version && !attrs.some(a => a.key === 'version')) {
    attrs.push({
      key: 'version',
      value: { kind: 'string', value: state.version },
      span: SPAN,
    });
  }
  if (attrs.length === 0 && !state.root && !state.packageId) {
    return null;
  }
  return {
    name: state.packageId ?? state.root ?? 'document',
    type: 'primmel::Package',
    attributes: attrs,
    span: SPAN,
  };
}

/** Convert a legacy `.prl` document to a canonical LML document. */
export function legacySourceToLmlDocument(source: string): {
  doc: LmlDocument;
  report: MigrationReport;
} {
  const decls = readLegacyDeclarations(source);
  const state: BuildState = {
    metadata: [],
    packageAttrs: [],
    namespaces: [],
    models: [],
    declarations: [],
    instances: [],
    report: { constructs: {}, carriers: {}, migrated: 0, unmapped: [] },
  };
  const modelMembers: LmlGenericMember[] = [];
  const dataClassNames = new Set<string>();
  for (const decl of decls) {
    const kw = decl.keyword;
    state.report.constructs[kw] = (state.report.constructs[kw] ?? 0) + 1;
    if (kw === 'root') {
      state.root = decl.payload.trim();
      continue;
    }
    if (kw === 'version') {
      state.version = stripWrapping(decl.payload);
      continue;
    }
    if (kw === 'metadata') {
      const nodes = parseLegacyBlock(unwrapBlock(decl.payload));
      state.metadata = metadataNodesToAttrs(nodes);
      continue;
    }
    if (kw === 'package') {
      const nodes = parseLegacyBlock(unwrapBlock(decl.payload));
      const attrs = packageNodesToAttrs(nodes);
      const idAttr = attrs.find(a => a.key === 'id');
      if (idAttr?.value.kind === 'string') {
        state.packageId = idAttr.value.value;
      }
      state.packageAttrs = attrs.filter(a => a.key !== 'id');
      continue;
    }
    if (kw === 'class') {
      const rawId = decl.id ?? '';
      const isData = rawId.endsWith('#data');
      const name = isData ? rawId.slice(0, -'#data'.length) : rawId;
      const members = parseLegacyClassBody(unwrapBlock(decl.payload));
      modelMembers.push({
        kind: 'block',
        header: `class ${name}`,
        text: `class ${name}`,
        keyword: 'class',
        members,
        span: SPAN,
      });
      if (isData) {
        dataClassNames.add(name);
      }
      continue;
    }
    if (kw === 'enum') {
      const members = parseLegacyEnumBody(unwrapBlock(decl.payload));
      modelMembers.push({
        kind: 'block',
        header: `enum ${decl.id ?? ''}`,
        text: `enum ${decl.id ?? ''}`,
        keyword: 'enum',
        members,
        span: SPAN,
      });
      continue;
    }
    if (kw === 'namespace') {
      const nodes = parseLegacyBlock(unwrapBlock(decl.payload));
      const ns: LmlNamespace = { name: decl.id ?? '', span: SPAN };
      for (const n of nodes) {
        if (n.key === 'uri') {
          ns.uri = n.value !== undefined ? unescapeToken(n.value) : '';
        } else if (n.key === 'prefix') {
          ns.prefix = n.value !== undefined ? unescapeToken(n.value) : '';
        } else if (n.key === 'default') {
          ns.prefix = ns.prefix ?? '';
        }
      }
      state.namespaces.push(ns);
      continue;
    }
    if (kw === 'mapping' || kw === 'string_format') {
      const fmt = decl.format;
      const header = fmt
        ? `${kw} ${fmt} ${decl.id ?? ''}`.trim()
        : `${kw} ${decl.id ?? ''}`.trim();
      state.declarations.push({
        keyword: kw,
        header,
        members: parseLegacyGenericMembers(unwrapBlock(decl.payload)),
        span: SPAN,
      });
      continue;
    }
    if (kw === 'namespace') {
      continue;
    }
    if (kw === 'instance') {
      const nodes = parseLegacyBlock(unwrapBlock(decl.payload));
      const inst = legacyInstanceToLml(decl.id ?? '', nodes);
      state.instances.push(inst);
      state.report.carriers['instance'] =
        (state.report.carriers['instance'] ?? 0) + 1;
      continue;
    }
    if (LML_NATIVE_KEYWORDS.has(kw)) {
      // unknown LML-native legacy construct: preserve as a profile instance
    }
    const cls = KEYWORD_TO_CLASS[kw];
    if (!cls) {
      state.report.unmapped.push({
        keyword: kw,
        reason: 'no profile class mapping',
      });
      continue;
    }
    const nodes = parseLegacyBlock(unwrapBlock(decl.payload));
    const inst = nodeToProfileInstance(cls, { key: kw, block: nodes }, kw);
    if (decl.id !== undefined) {
      inst.name = decl.id;
    }
    state.instances.push(inst);
    state.report.migrated += 1;
    state.report.carriers[`primmel::${cls}`] =
      (state.report.carriers[`primmel::${cls}`] ?? 0) + 1;
  }
  // DataClass companion instances (the legacy `#data` marker)
  for (const name of dataClassNames) {
    state.instances.unshift({
      name,
      type: 'primmel::DataClass',
      attributes: [
        {
          key: 'registerable',
          value: { kind: 'boolean', boolean: true },
          span: SPAN,
        },
      ],
      span: SPAN,
    });
  }
  // Model block: a content document wraps its LML-native declarations in
  // `models <root>`; the root name falls back to the package id.
  const modelName = state.root ?? 'Primmel';
  if (modelMembers.length > 0) {
    state.models.push({
      name: modelName,
      members: modelMembers,
      span: SPAN,
    });
  }
  const pkg = buildPackageInstance(state);
  if (pkg) {
    // The package instance heads the document (the manifest is the
    // `primmel::Package` instance; content metadata rides it as attributes).
    state.instances.unshift(pkg);
  }
  const hasPrologue =
    state.instances.length > 0 ||
    state.models.length > 0 ||
    state.declarations.length > 0 ||
    state.namespaces.length > 0;
  const requires = hasPrologue ? [PRIMMEL_PROFILE_ID] : [];
  const namespaces: LmlNamespace[] = hasPrologue
    ? [
        {
          name: PRIMMEL_NAMESPACE_PREFIX,
          uri: PRIMMEL_NAMESPACE_URI,
          prefix: PRIMMEL_NAMESPACE_PREFIX,
          span: SPAN,
        },
        ...state.namespaces.filter(
          n =>
            n.name !== PRIMMEL_NAMESPACE_PREFIX &&
            n.prefix !== PRIMMEL_NAMESPACE_PREFIX,
        ),
      ]
    : [];
  const doc: LmlDocument = {
    lmlVersion: '1.0',
    requires,
    namespaces,
    models: state.models,
    declarations: state.declarations,
    instances: state.instances,
    foreign: [],
    diagnostics: [],
    sourceForm: 'canonical',
    span: SPAN,
    rawSource: source,
  };
  return { doc, report: state.report };
}

function parseLegacyGenericMembers(body: string): LmlGenericMember[] {
  const nodes = parseLegacyBlock(body);
  const out: LmlGenericMember[] = [];
  for (const node of nodes) {
    if (node.block) {
      out.push({
        kind: 'block',
        header: node.key,
        text: node.key,
        keyword: node.key,
        members: parseLegacyGenericMembers(node.rawBlock ?? ''),
        span: SPAN,
      });
    } else {
      out.push({
        kind: 'line',
        text: node.value !== undefined ? `${node.key} ${node.value}` : node.key,
        keyword: node.key,
        span: SPAN,
      });
    }
  }
  return out;
}

function legacyInstanceToLml(id: string, nodes: LegacyNode[]): LmlInstance {
  let type = '';
  const attrs: LmlAttribute[] = [];
  for (const node of nodes) {
    if (node.key === 'of') {
      type = node.value?.startsWith('"')
        ? stripWrapping(node.value)
        : (node.value ?? '');
      continue;
    }
    if (node.block) {
      attrs.push({ key: node.key, value: genericNodeValue(node), span: SPAN });
    } else {
      attrs.push({
        key: node.key,
        value: scalarFromToken(node.value),
        span: SPAN,
      });
    }
  }
  return { name: id, type: type || 'Object', attributes: attrs, span: SPAN };
}

/** Migrate a legacy `.prl` source string to canonical LML text. */
export function legacySourceToLml(source: string): string {
  return formatLmlDocument(legacySourceToLmlDocument(source).doc);
}

// ── canonical → legacy declarations ──────────────────────────────────

function legacyQuote(s: string): string {
  return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

/** Prose facets the kernel parser's prose quarantine accepts only in
 *  block form (`proseBlock`); the lowering must emit them as blocks. */
const PROSE_BLOCK_FACETS = new Set([
  'statement',
  'summary',
  'response',
  'criteria',
]);

function proseFacetBlockRequired(className: string, key: string): boolean {
  if (PROSE_BLOCK_FACETS.has(key)) {
    return true;
  }
  return key === 'description' && className === 'Check';
}

function legacyScalarToken(s: string): string {
  if (/^[A-Za-z0-9_./:#@+-]+$/.test(s) && !s.startsWith('#')) {
    return s;
  }
  return legacyQuote(s);
}

function legacyValue(value: LmlValue, indent: string): string {
  switch (value.kind) {
    case 'string':
      return value.value === undefined ? '""' : legacyScalarToken(value.value);
    case 'number':
      return value.value ?? '0';
    case 'boolean':
      return value.boolean ? 'true' : 'false';
    case 'null':
      return '';
    case 'reference':
      return legacyScalarToken(`ref:(${value.value ?? ''})`);
    case 'range':
      return `${value.start ?? ''}..${value.end ?? ''}`;
    case 'raw':
      return value.value ?? '';
    case 'block': {
      const text = value.text ?? '';
      return '{\n' + text + '\n' + indent + '}';
    }
    case 'map': {
      return '{ ' + renderMapBody(value.entries ?? [], indent) + ' }';
    }
    case 'list': {
      const items = (value.items ?? []).map(i => legacyValue(i, indent));
      return '{ ' + items.join(' ') + ' }';
    }
    case 'instance':
      return value.instance
        ? renderLegacyInstanceBlock(value.instance, indent)
        : '';
  }
}

function renderLegacyInstanceBlock(inst: LmlInstance, indent: string): string {
  const cls = inst.type.startsWith('primmel::')
    ? inst.type.slice('primmel::'.length)
    : inst.type;
  const lines = renderLegacyAttrs(cls, inst.attributes, indent);
  return (
    '{\n' + lines.map(l => indent + '  ' + l).join('\n') + '\n' + indent + '}'
  );
}

/** Render one canonical attribute as legacy facet line(s). */
function renderLegacyAttr(
  className: string,
  keyword: string,
  attr: LmlAttribute,
  indent: string,
): string[] {
  const key = attr.key;
  const val = attr.value;
  if (key.startsWith('__')) {
    return [];
  }
  if (key === 'extensions' && val.kind === 'map') {
    const out: string[] = [];
    for (const e of val.entries ?? []) {
      out.push(...renderExtensionEntry(e.key, e.value, indent));
    }
    return out;
  }
  if (key === 'refs' && val.kind === 'list') {
    return renderRefs(val.items ?? []);
  }
  if (key === 'fields' && val.kind === 'list') {
    return renderListOfInstances(val.items ?? [], 'field', 'Field', indent);
  }
  if (
    val.kind === 'list' &&
    val.items &&
    val.items.length > 0 &&
    val.items.every(i => i.kind === 'instance')
  ) {
    const rep = Object.entries(REPEATED_NESTED).find(
      ([, spec]) => spec.attr === key && true,
    );
    if (rep) {
      const [facet, spec] = rep[1]
        ? [rep[0], rep[1]]
        : ['', { cls: key, attr: key }];
      return renderListOfInstances(val.items, facet, spec.cls, indent);
    }
  }
  if (key === 'limits' && val.kind === 'list') {
    return renderLimits(val.items ?? [], indent);
  }
  if (key === 'checks' && val.kind === 'list') {
    return renderListOfInstances(val.items ?? [], 'check', 'Check', indent);
  }
  if (key === 'variables' && val.kind === 'list') {
    return renderVariables(val.items ?? [], indent);
  }
  if (key === 'parameters' && val.kind === 'list') {
    return renderParameters(val.items ?? [], indent);
  }
  if (key === 'acceptance' && val.kind === 'instance' && val.instance) {
    return [renderAcceptance(val.instance, indent)];
  }
  if (key === 'accepts' && val.kind === 'instance' && val.instance) {
    return [renderAccepts(val.instance, indent)];
  }
  if (key === 'args' && val.kind === 'list') {
    return [renderArgs(val.items ?? [])];
  }
  if (key === 'verification' && val.kind === 'instance' && val.instance) {
    return [
      `verification { ${renderInlineAttrs('Verification', val.instance.attributes)} }`,
    ];
  }
  if (key === 'run' && val.kind === 'instance' && val.instance) {
    return renderRun(val.instance, indent);
  }
  if (key === 'discrepancy' && val.kind === 'instance' && val.instance) {
    const facet =
      keyword === 'requirement' ||
      keyword === 'requirement_class' ||
      keyword === 'limit'
        ? 'source_discrepancy'
        : 'discrepancy';
    return [
      `${facet} { ${renderInlineAttrs('Discrepancy', val.instance.attributes)} }`,
    ];
  }
  if (key === 'type' && val.kind === 'string') {
    const t = val.value ?? '';
    return [`type ${/\s/.test(t) ? legacyQuote(t) : t}`];
  }
  if (key === 'level' && className === 'Promise' && val.kind === 'string') {
    return [`level ${val.value ?? ''}`];
  }
  if (key === 'correspondences' && val.kind === 'list') {
    return renderCorrespondences(val.items ?? []);
  }
  if (
    key === 'coverage' &&
    val.kind === 'instance' &&
    val.instance?.type === 'primmel::CoverageFactor'
  ) {
    const k = val.instance.attributes.find(a => a.key === 'k')?.value;
    return [
      `coverage k ${legacyValue(k ?? { kind: 'string', value: '' }, indent)}`,
    ];
  }
  if (key === 'components' && val.kind === 'list') {
    return renderListOfInstances(
      val.items ?? [],
      'component',
      'BudgetComponent',
      indent,
    );
  }
  if (key === 'label') {
    const facet = className === 'Role' ? 'name' : 'label';
    if (val.kind === 'string') {
      return [`${facet} ${legacyQuote(val.value ?? '')}`];
    }
    return [`${facet} ${legacyValue(val, indent)}`];
  }
  if (key === 'definition') {
    if (val.kind === 'block' || val.kind === 'string') {
      const text = val.kind === 'block' ? (val.text ?? '') : (val.value ?? '');
      const lines = [`definition {\n${indent}  ${text}\n${indent}}`];
      if (keyword === 'requirement') {
        lines.push(`statement {\n${indent}  ${text}\n${indent}}`);
      }
      if (keyword === 'requirement_class') {
        lines.push(`guidance ${legacyQuote(text)}`);
      }
      return lines;
    }
    return [`definition ${legacyValue(val, indent)}`];
  }
  if (
    (val.kind === 'block' || val.kind === 'string') &&
    proseFacetBlockRequired(className, key)
  ) {
    const facet = mapAttrToLegacyKey(className, key, keyword);
    const text = val.kind === 'block' ? (val.text ?? '') : (val.value ?? '');
    return [`${facet} {\n${indent}  ${text}\n${indent}}`];
  }
  if (val.kind === 'instance' && val.instance) {
    const child = val.instance;
    if (child.type === 'primmel::Expression') {
      const source = expressionSource(child);
      const facet =
        keyword === 'limit' && key === 'assertion'
          ? 'expression'
          : keyword === 'limit' && key === 'guard'
            ? 'when'
            : key;
      const dialect = child.attributes.find(a => a.key === 'dialect')?.value;
      const isOcl = dialect?.kind !== 'string' || dialect.value === 'ocl';
      if (facet === 'when') {
        return [`${facet} {\n${indent}  ${source}\n${indent}}`];
      }
      if (className === 'Promise' && facet === 'conditions') {
        return [`conditions ${isOcl ? `ocl{${source}}` : legacyQuote(source)}`];
      }
      if (isOcl) {
        try {
          const rendered = canonicalizeExpression(stripOclWrapper(source));
          return [`${facet} {\n${indent}  ${rendered}\n${indent}}`];
        } catch {
          // an opaque/foreign-dialect expression keeps the quoted carrier
        }
      }
      return [`${facet} ${legacyQuote(isOcl ? `ocl{${source}}` : source)}`];
    }
    if (child.type === 'primmel::QuantitySpec') {
      return [`quantity { ${renderQuantitySpec(child)} }`];
    }
    if (child.type === 'primmel::Quantity') {
      return [`quantity { ${renderQuantityValue(child)} }`];
    }
    if (child.type === 'primmel::Verification') {
      return [
        `verification { ${renderInlineAttrs('Verification', child.attributes)} }`,
      ];
    }
    const childCls = child.type.startsWith('primmel::')
      ? child.type.slice('primmel::'.length)
      : child.type;
    if (childCls === 'Limit') {
      return renderLimits([{ kind: 'instance', instance: child }], indent);
    }
    const facet =
      keyword === 'limit' && key === 'assertion'
        ? 'expression'
        : keyword === 'limit' && key === 'guard'
          ? 'when'
          : mapAttrToLegacyKey(className, key, keyword);
    return [
      `${facet} {\n${renderLegacyAttrs(
        childCls,
        child.attributes,
        indent + '  ',
      )
        .map(l => indent + '  ' + l)
        .join('\n')}\n${indent}}`,
    ];
  }
  if (val.kind === 'list') {
    const items = val.items ?? [];
    // lists of instances in non-special attrs: render repeated blocks
    if (items.length > 0 && items.every(i => i.kind === 'instance')) {
      const facet = mapAttrToLegacyKey(className, key, keyword);
      const out: string[] = [];
      for (const i of items) {
        if (i.kind === 'instance' && i.instance) {
          const child = i.instance;
          const childCls = child.type.startsWith('primmel::')
            ? child.type.slice('primmel::'.length)
            : child.type;
          out.push(
            ...renderLegacyAttr(
              className,
              keyword,
              { key: facet, value: i, span: SPAN },
              indent,
            ),
          );
          void childCls;
        }
      }
      return out;
    }
    return [
      `${mapAttrToLegacyKey(className, key, keyword)} ${legacyValue(val, indent)}`,
    ];
  }
  if (val.kind === 'block') {
    const facet = mapAttrToLegacyKey(className, key, keyword);
    const text = val.text ?? '';
    return [`${facet} {\n${indent}  ${text}\n${indent}}`];
  }
  if (val.kind === 'map') {
    const facet = mapAttrToLegacyKey(className, key, keyword);
    return [`${facet} ${legacyValue(val, indent)}`];
  }
  const facet = mapAttrToLegacyKey(className, key, keyword);
  return [`${facet} ${legacyValue(val, indent)}`];
}

function renderExtensionEntry(
  key: string,
  value: LmlValue,
  indent: string,
): string[] {
  if (value.kind === 'map') {
    const entries = value.entries ?? [];
    const head = mapHead(entries);
    const body = renderMapBody(entries, indent);
    const headText = head ? ` ${head}` : '';
    if (body === '') {
      return [`${key}${headText} { }`];
    }
    return [`${key}${headText} { ${body} }`];
  }
  if (value.kind === 'list') {
    return [`${key} ${legacyValue(value, indent)}`];
  }
  if (value.kind === 'instance' && value.instance) {
    return [
      `${key} {\n${renderLegacyAttrs(
        value.instance.type.replace(/^primmel::/, ''),
        value.instance.attributes,
        indent + '  ',
      )
        .map(l => indent + '  ' + l)
        .join('\n')}\n${indent}}`,
    ];
  }
  if (value.kind === 'block') {
    return [`${key} {\n${indent}  ${value.text ?? ''}\n${indent}}`];
  }
  return [`${key} ${legacyValue(value, indent)}`];
}

function renderCorrespondences(items: LmlValue[]): string[] {
  const out: string[] = [];
  for (const i of items) {
    if (i.kind !== 'instance' || !i.instance) {
      continue;
    }
    const inst = i.instance;
    const get = (k: string): string => {
      const v = inst.attributes.find(a => a.key === k)?.value;
      return v?.kind === 'string' ? (v.value ?? '') : '';
    };
    let line = `corresponds ${legacyScalarToken(get('scheme'))} ${legacyQuote(get('concept'))}`;
    const proj = inst.attributes.find(a => a.key === 'projection')?.value;
    if (proj && proj.kind !== 'null') {
      line += ` { projection ${legacyValue(proj, '')} }`;
    }
    out.push(line);
  }
  return out;
}

function renderRefs(items: LmlValue[]): string[] {
  const out: string[] = [];
  for (const i of items) {
    if (i.kind !== 'instance' || !i.instance) {
      continue;
    }
    const inst = i.instance;
    const get = (k: string): string => {
      const v = inst.attributes.find(a => a.key === k)?.value;
      return v?.kind === 'string' ? (v.value ?? '') : '';
    };
    const pred = get('predicate') || 'cites';
    const target = get('target');
    const note = inst.attributes.find(a => a.key === 'note')?.value;
    let line = `ref ${pred} ${legacyQuote(target)}`;
    if (note?.kind === 'string') {
      line += ` { note ${legacyQuote(note.value ?? '')} }`;
    }
    out.push(line);
  }
  return out;
}

function renderArgs(items: LmlValue[]): string {
  const parts: string[] = [];
  for (const i of items) {
    if (i.kind !== 'instance' || !i.instance) {
      continue;
    }
    const get = (k: string): string => {
      const v = i.instance!.attributes.find(a => a.key === k)?.value;
      return v?.kind === 'string' ? (v.value ?? '') : '';
    };
    parts.push(
      `${legacyScalarToken(get('name'))} <- ${legacyScalarToken(get('source'))}`,
    );
  }
  return `args { ${parts.join(' ')} }`;
}

function renderInlineAttrs(className: string, attrs: LmlAttribute[]): string {
  const parts: string[] = [];
  for (const a of attrs) {
    if (a.key === 'id' || a.key.startsWith('__')) {
      continue;
    }
    if (a.value.kind === 'instance' && a.value.instance) {
      const childCls = a.value.instance.type.replace(/^primmel::/, '');
      parts.push(
        `${a.key} { ${renderInlineAttrs(childCls, a.value.instance.attributes)} }`,
      );
    } else if (a.value.kind === 'list') {
      parts.push(`${a.key} ${legacyValue(a.value, '')}`);
    } else {
      parts.push(`${a.key} ${legacyValue(a.value, '')}`);
    }
  }
  void className;
  return parts.join(' ');
}

function renderQuantitySpec(inst: LmlInstance): string {
  const parts: string[] = [];
  for (const a of inst.attributes) {
    if (a.key === 'quantity_kind') {
      parts.push(`kind ${legacyValue(a.value, '')}`);
    } else if (a.key === 'unit' || a.key === 'default' || a.key === 'symbol') {
      parts.push(`${a.key} ${legacyValue(a.value, '')}`);
    } else if (a.key === 'enum_values' || a.key === 'range') {
      parts.push(`${a.key} ${legacyValue(a.value, '')}`);
    }
  }
  return parts.join(' ');
}

function renderQuantityValue(inst: LmlInstance): string {
  const parts: string[] = [];
  for (const a of inst.attributes) {
    if (a.key === 'quantity_kind') {
      parts.push(`kind ${legacyValue(a.value, '')}`);
    } else if (
      a.key === 'value' ||
      a.key === 'unit' ||
      a.key === 'uncertainty' ||
      a.key === 'tolerance' ||
      a.key === 'origin'
    ) {
      parts.push(`${a.key} ${legacyValue(a.value, '')}`);
    }
  }
  return parts.join(' ');
}

function renderAcceptance(inst: LmlInstance, indent: string): string {
  const parts: string[] = [];
  for (const a of inst.attributes) {
    if (
      a.key === 'guard_band' &&
      a.value.kind === 'instance' &&
      a.value.instance
    ) {
      parts.push(
        `guard_band { ${renderInlineAttrs('GuardBand', a.value.instance.attributes)} }`,
      );
    } else if (a.key === 'uncertainty') {
      parts.push(`uncertainty ${legacyValue(a.value, indent)}`);
    } else if (a.key === 'statistics') {
      parts.push(`statistics ${legacyValue(a.value, indent)}`);
    } else if (
      a.value.kind === 'instance' ||
      a.value.kind === 'list' ||
      a.value.kind === 'map' ||
      a.value.kind === 'block'
    ) {
      parts.push(`${a.key} ${legacyValue(a.value, indent)}`);
    } else {
      parts.push(`${a.key} ${legacyValue(a.value, indent)}`);
    }
  }
  return `acceptance { ${parts.join(' ')} }`;
}

function renderAccepts(inst: LmlInstance, indent: string): string {
  const parts: string[] = [];
  for (const a of inst.attributes) {
    if (a.key === 'discrepancy') {
      parts.push(
        `source_discrepancy { ${renderInlineAttrs('Discrepancy', a.value.kind === 'instance' && a.value.instance ? a.value.instance.attributes : [])} }`,
      );
    } else if (
      a.value.kind === 'instance' &&
      a.value.instance?.type === 'primmel::Expression'
    ) {
      parts.push(`limit ${legacyQuote(expressionSource(a.value.instance))}`);
    } else {
      parts.push(`${a.key} ${legacyValue(a.value, indent)}`);
    }
  }
  return `accepts { ${parts.join(' ')} }`;
}

function renderLimits(items: LmlValue[], indent: string): string[] {
  const out: string[] = [];
  for (const i of items) {
    if (i.kind !== 'instance' || !i.instance) {
      continue;
    }
    const inst = i.instance;
    const idVal = inst.attributes.find(a => a.key === 'id')?.value;
    const name = idVal?.kind === 'string' ? (idVal.value ?? '') : '';
    const body = renderLegacyAttrs('Limit', inst.attributes, indent + '  ');
    const head = name ? `limit ${legacyQuote(name)} {` : 'limit {';
    out.push(
      `${head}\n${body.map(l => indent + '  ' + l).join('\n')}\n${indent}}`,
    );
  }
  return out;
}

function renderVariables(items: LmlValue[], indent: string): string[] {
  const lines: string[] = [];
  for (const i of items) {
    if (i.kind !== 'instance' || !i.instance) {
      continue;
    }
    const inst = i.instance;
    const idVal = inst.attributes.find(a => a.key === 'id')?.value;
    const name = idVal?.kind === 'string' ? (idVal.value ?? '') : '';
    const body = renderLegacyAttrs('Variable', inst.attributes, indent + '  ');
    lines.push(`variable ${legacyScalarToken(name)} { ${body.join(' ')} }`);
  }
  return [
    `variables {\n${lines.map(l => indent + '  ' + l).join('\n')}\n${indent}}`,
  ];
}

function renderParameters(items: LmlValue[], indent: string): string[] {
  const lines: string[] = [];
  for (const i of items) {
    if (i.kind !== 'instance' || !i.instance) {
      continue;
    }
    const inst = i.instance;
    const get = (k: string): LmlValue | undefined =>
      inst.attributes.find(a => a.key === k)?.value;
    const nameVal = get('name');
    const typeVal = get('type');
    const name = nameVal?.kind === 'string' ? (nameVal.value ?? '') : '';
    const type = typeVal?.kind === 'string' ? (typeVal.value ?? '') : '';
    const body: string[] = [];
    for (const a of inst.attributes) {
      if (a.key === 'name' || a.key === 'type') {
        continue;
      }
      if (
        a.key === 'range' &&
        a.value.kind === 'instance' &&
        a.value.instance
      ) {
        body.push(
          `range { ${renderInlineAttrs('Range', a.value.instance.attributes)} }`,
        );
      } else if (a.key === 'enum_values' && a.value.kind === 'list') {
        body.push(
          `enum_values { ${(a.value.items ?? []).map(x => legacyValue(x, '')).join(' ')} }`,
        );
      } else {
        body.push(
          ...renderLegacyAttr('Parameter', 'parameter', a, indent + '  '),
        );
      }
    }
    lines.push(
      `param ${legacyScalarToken(name)}${type ? ': ' + legacyScalarToken(type) : ''} { ${body.join(' ')} }`,
    );
  }
  return [
    `parameters {\n${lines.map(l => indent + '  ' + l).join('\n')}\n${indent}}`,
  ];
}

function renderRun(inst: LmlInstance, indent: string): string[] {
  const body = renderLegacyAttrs('Run', inst.attributes, indent + '  ');
  return [`run {\n${body.map(l => indent + '  ' + l).join('\n')}\n${indent}}`];
}

function renderListOfInstances(
  items: LmlValue[],
  facet: string,
  childClass: string,
  indent: string,
): string[] {
  const out: string[] = [];
  for (const i of items) {
    if (i.kind !== 'instance' || !i.instance) {
      continue;
    }
    const inst = i.instance;
    const idVal = inst.attributes.find(a => a.key === 'id')?.value;
    const id = idVal?.kind === 'string' ? (idVal.value ?? '') : '';
    let attrs = inst.attributes;
    let headType = '';
    if (childClass === 'Field') {
      const typeVal = attrs.find(a => a.key === 'type')?.value;
      if (typeVal?.kind === 'string') {
        headType = ` : ${typeVal.value ?? ''}`;
        attrs = attrs.filter(a => a.key !== 'type');
      }
    }
    const body = renderLegacyAttrs(childClass, attrs, indent + '  ');
    out.push(
      `${facet}${id ? ' ' + legacyScalarToken(id) : ''}${headType} {\n${body
        .map(l => indent + '  ' + l)
        .join('\n')}\n${indent}}`,
    );
  }
  return out;
}

function renderLegacyAttrs(
  className: string,
  attrs: LmlAttribute[],
  indent: string,
): string[] {
  const keyword = keywordForProfileClass(`primmel::${className}`) ?? className;
  const out: string[] = [];
  for (const a of attrs) {
    out.push(...renderLegacyAttr(className, keyword, a, indent));
  }
  return out;
}

/** A canonical LML profile-storage entry the legacy `.prl` surface has
 *  no syntax to re-emit losslessly. */
export interface LegacyExportGap {
  kind: 'instance' | 'declaration';
  /** Qualified profile/core instance type (instances). */
  type?: string;
  /** Instance name or foreign declaration header. */
  name?: string;
  /** Foreign declaration keyword (declarations). */
  keyword?: string;
  reason: string;
}

/** Why one canonical LML instance has no lossless legacy `.prl` carrier,
 *  or null when the legacy declaration stream represents it. Mirrors the
 *  lowering decision in `lmlDocumentToLegacy`: core LML instances,
 *  `primmel::Package`, `primmel::DataClass`, `primmel::Datum`,
 *  `primmel::AttributeDefinition` and profile classes with a legacy
 *  top-level keyword lower; foreign-profile instances, profile manifests
 *  and profile-only classes (for example `primmel::Evidence` or a
 *  top-level `primmel::Limit`) have no legacy `.prl` syntax. */
export function legacyExportGapForInstance(
  inst: LmlInstance,
): LegacyExportGap | null {
  if (
    inst.type === 'primmel::Package' ||
    inst.type === 'primmel::DataClass' ||
    inst.type === 'primmel::Datum' ||
    inst.type === 'primmel::AttributeDefinition'
  ) {
    return null;
  }
  if (!inst.type.includes('::')) {
    return null;
  }
  const namePart = inst.name ? ` "${inst.name}"` : '';
  if (isForeignProfileType(inst.type) || inst.foreign) {
    return {
      kind: 'instance',
      type: inst.type,
      ...(inst.name !== undefined ? { name: inst.name } : {}),
      reason: `foreign-profile instance ${inst.type}${namePart} has no legacy .prl syntax`,
    };
  }
  const keyword = keywordForProfileClass(inst.type);
  if (!keyword || !legacyKeywordKnown(keyword)) {
    return {
      kind: 'instance',
      type: inst.type,
      ...(inst.name !== undefined ? { name: inst.name } : {}),
      reason: `profile instance ${inst.type}${namePart} has no legacy .prl carrier`,
    };
  }
  return null;
}

/** The profile-storage entries the legacy `.prl` surface cannot
 *  re-emit losslessly: preserved foreign top-level declarations and
 *  instances without a legacy carrier (foreign-profile instances,
 *  profile manifests, profile-only classes). `dump(standard, { format:
 *  'legacy' })` refuses to drop them unless the caller passes
 *  `lossy: true`; canonical LML (`dump(standard)`) stays lossless. */
export function legacyExportGaps(storage: {
  instances: LmlInstance[];
  declarations: LmlTopLevelGeneric[];
}): LegacyExportGap[] {
  const gaps: LegacyExportGap[] = [];
  for (const decl of storage.declarations) {
    gaps.push({
      kind: 'declaration',
      keyword: decl.keyword,
      ...(decl.header ? { name: decl.header } : {}),
      reason: `foreign top-level declaration "${decl.keyword}" has no legacy .prl syntax`,
    });
  }
  for (const inst of storage.instances) {
    const gap = legacyExportGapForInstance(inst);
    if (gap) {
      gaps.push(gap);
    }
  }
  return gaps;
}

/** Render a canonical LML document's instances into legacy declaration
 *  text that the existing kernel parser consumes. Declarations without
 *  a legacy carrier (foreign-profile and profile-only instances, foreign
 *  top-level declarations) are omitted from the lowered stream — `load`
 *  keeps them in the Standard's lossless profile storage, and
 *  `legacyExportGaps` reports them at the export boundary. */
export function lmlDocumentToLegacy(doc: LmlDocument): string {
  const out: string[] = [];
  // Manifest / metadata: primmel::Package instance -> legacy package block
  for (const inst of doc.instances) {
    if (inst.type === 'primmel::Package') {
      out.push(renderPackageLegacy(inst));
    }
  }
  // root / metadata / namespaces / declarations
  if (doc.models.length > 0) {
    const model = doc.models[0]!;
    out.push(`root ${model.name}`);
    if (model.version) {
      out.push(`version "${model.version}"`);
    }
  }
  for (const ns of doc.namespaces) {
    if (
      ns.name === PRIMMEL_NAMESPACE_PREFIX &&
      ns.prefix === PRIMMEL_NAMESPACE_PREFIX
    ) {
      // the reserved profile namespace is not a legacy namespace decl
      continue;
    }
    out.push(
      `namespace ${ns.name} {\n  uri ${legacyQuote(ns.uri ?? '')}\n  prefix ${legacyQuote(ns.prefix ?? '')}\n}`,
    );
  }
  const dataClassNames = new Set(
    doc.instances
      .filter(i => i.type === 'primmel::DataClass')
      .map(i => i.name ?? '')
      .filter(n => n !== ''),
  );
  if (doc.canonical) {
    out.push(...renderCanonicalModelDeclarations(doc, dataClassNames));
  } else {
    for (const decl of doc.declarations) {
      out.push(renderTopLevelGeneric(decl));
    }
    for (const model of doc.models) {
      for (const m of model.members) {
        let rendered = renderGenericMemberLegacy(m);
        if (m.kind === 'block' && m.header?.startsWith('class ')) {
          const name = m.header.slice('class '.length).trim();
          if (dataClassNames.has(name)) {
            rendered = rendered.replace(
              /^class\s+[^\s]+/,
              `class ${name}#data`,
            );
          }
        }
        out.push(rendered);
      }
    }
  }
  for (const inst of doc.instances) {
    if (inst.type === 'primmel::Package') {
      continue;
    }
    if (inst.type === 'primmel::DataClass') {
      // the LML class carries the data marker; nothing extra for the
      // legacy declaration stream (the class exists in models)
      continue;
    }
    if (inst.type === 'primmel::Datum') {
      out.push(renderDatumLegacy(inst));
      continue;
    }
    if (inst.type === 'primmel::AttributeDefinition') {
      out.push(renderAttributeDefinitionLegacy(inst));
      continue;
    }
    if (!inst.type.includes('::')) {
      out.push(renderLmlCoreInstanceLegacy(inst));
      continue;
    }
    const keyword = keywordForProfileClass(inst.type);
    if (!keyword || !legacyKeywordKnown(keyword)) {
      // foreign/unknown profile instance, profile manifest, Evidence, or
      // a profile class with no top-level legacy carrier: the instance
      // is preserved losslessly in the Standard's profile storage
      continue;
    }
    out.push(renderProfileInstanceLegacy(inst, keyword));
  }
  return (
    out.filter(s => s.trim().length > 0).join('\n\n') +
    (out.length > 0 ? '\n' : '')
  );
}

function renderPackageLegacy(inst: LmlInstance): string {
  const lines: string[] = [];
  if (inst.name) {
    lines.push(`  id ${legacyScalarToken(inst.name)}`);
  }
  const metaLines: string[] = [];
  let hasMetadata = false;
  const titleAttr = inst.attributes.find(a => a.key === 'title');
  for (const a of inst.attributes) {
    const key = a.key;
    if (key === 'profile' || key === 'language') {
      continue;
    }
    if (key === 'title') {
      const v = a.value.kind === 'string' ? (a.value.value ?? '') : '';
      lines.push(`  title ${legacyQuote(v)}`);
      continue;
    }
    if (key === 'definition') {
      const v =
        a.value.kind === 'block' || a.value.kind === 'string'
          ? (a.value.text ?? a.value.value ?? '')
          : '';
      lines.push(`  description ${legacyQuote(v)}`);
      continue;
    }
    if (
      key === 'shortname' ||
      key === 'author' ||
      key === 'namespace' ||
      key === 'edition'
    ) {
      const v = a.value.kind === 'string' ? (a.value.value ?? '') : '';
      metaLines.push(`  ${key} ${legacyQuote(v)}`);
      hasMetadata = true;
      continue;
    }
    if (key === 'uses' && a.value.kind === 'list') {
      const entries: string[] = [];
      for (const i of a.value.items ?? []) {
        if (i.kind !== 'instance' || !i.instance) {
          continue;
        }
        const id = i.instance.attributes.find(x => x.key === 'id')?.value;
        const ed = i.instance.attributes.find(x => x.key === 'edition')?.value;
        const idStr = id?.kind === 'string' ? (id.value ?? '') : '';
        const edStr = ed?.kind === 'string' ? `@${ed.value ?? ''}` : '';
        if (idStr) {
          entries.push(legacyScalarToken(`${idStr}${edStr}`));
        }
      }
      lines.push(`  uses { ${entries.join(' ')} }`);
      continue;
    }
    if (key === 'editions' && a.value.kind === 'list') {
      const entries = (a.value.items ?? []).map(i => {
        if (i.kind === 'instance' && i.instance) {
          const id = i.instance.attributes.find(x => x.key === 'id')?.value;
          return legacyScalarToken(
            id?.kind === 'string' ? (id.value ?? '') : '',
          );
        }
        return legacyValue(i, '');
      });
      lines.push(`  editions { ${entries.join(' ')} }`);
      continue;
    }
    if (key === 'editions' && a.value.kind === 'string') {
      lines.push(`  editions { ${legacyScalarToken(a.value.value ?? '')} }`);
      continue;
    }
    if (
      key === 'provides' ||
      key === 'requires' ||
      key === 'waives' ||
      key === 'maps_to' ||
      key === 'spellings' ||
      key === 'supersedes' ||
      key === 'replaces' ||
      key === 'superseded_by'
    ) {
      if (a.value.kind === 'list') {
        lines.push(
          `  ${key} { ${(a.value.items ?? []).map(i => legacyValue(i, '')).join(' ')} }`,
        );
      } else {
        lines.push(`  ${key} ${legacyValue(a.value, '')}`);
      }
      continue;
    }
    if (key === 'refs' && a.value.kind === 'list') {
      for (const r of renderRefs(a.value.items ?? [])) {
        lines.push(`  ${r}`);
      }
      continue;
    }
    if (a.value.kind === 'instance') {
      lines.push(`  ${key} ${legacyValue(a.value, '  ')}`);
      continue;
    }
    if (a.value.kind === 'block') {
      lines.push(`  ${key} {\n  ${a.value.text ?? ''}\n  }`);
      continue;
    }
    lines.push(`  ${key} ${legacyValue(a.value, '  ')}`);
  }
  const out: string[] = [];
  if (hasMetadata) {
    const meta: string[] = [];
    if (titleAttr) {
      const tv =
        titleAttr.value.kind === 'string' ? (titleAttr.value.value ?? '') : '';
      meta.push(`  title ${legacyQuote(tv)}`);
    }
    const profile = inst.attributes.find(a => a.key === 'profile')?.value;
    if (profile?.kind === 'string') {
      meta.push(
        `  schema ${legacyQuote((profile.value ?? '').replace('/', ':'))}`,
      );
    }
    meta.push(...metaLines);
    out.push(`metadata {\n${meta.join('\n')}\n}`);
  }
  out.push(`package {\n${lines.join('\n')}\n}`);
  return out.join('\n\n');
}

function renderTopLevelGeneric(decl: LmlTopLevelGeneric): string {
  if (decl.members) {
    const body = decl.members.map(m => indentGenericMember(m, '  ')).join('\n');
    return `${decl.header} {\n${body}\n}`;
  }
  return decl.line ?? decl.header;
}

function indentGenericMember(m: LmlGenericMember, indent: string): string {
  const text = renderGenericMemberLegacy(m);
  return text
    .split('\n')
    .map(l => (l === '' ? '' : indent + l))
    .join('\n');
}

function renderGenericMemberLegacy(m: LmlGenericMember): string {
  if (m.kind === 'instance' && m.instance) {
    return renderLmlCoreInstanceLegacy(m.instance);
  }
  if (m.kind === 'definition') {
    if (m.text === 'definition' || m.keyword === 'definition') {
      if (m.definition !== undefined && m.text === 'definition') {
        return `definition {\n  ${m.definition}\n}`;
      }
    }
    return m.text ?? '';
  }
  if (m.kind === 'block') {
    const header = m.header ?? m.text ?? '';
    if (header.startsWith('enum ')) {
      // LML `value X { … }` enum members lower to the legacy
      // `X { definition { … } }` shape
      const inner = (m.members ?? [])
        .map(c => {
          if (c.kind === 'block' && c.header?.startsWith('value ')) {
            const name = c.header.slice('value '.length).trim();
            const body = (c.members ?? [])
              .map(v => indentGenericMember(v, '  '))
              .join('\n');
            return `${name} {\n${body}\n}`;
          }
          return indentGenericMember(c, '  ');
        })
        .join('\n');
      return `${header} {\n${inner}\n}`;
    }
    const inner = (m.members ?? [])
      .map(c => indentGenericMember(c, '  '))
      .join('\n');
    return `${header} {\n${inner}\n}`;
  }
  return m.text ?? '';
}

function renderDatumLegacy(inst: LmlInstance): string {
  const attrs = inst.attributes;
  const typeVal = attrs.find(a => a.key === 'type')?.value;
  const type = typeVal?.kind === 'string' ? (typeVal.value ?? '') : '';
  const body = renderLegacyAttrs(
    'Datum',
    attrs.filter(a => a.key !== 'type' && a.key !== 'id'),
    '  ',
  );
  const id = inst.name ?? '';
  const head = type
    ? `datum ${legacyScalarToken(id)} : ${legacyScalarToken(type)}`
    : `datum ${legacyScalarToken(id)}`;
  return `${head} {\n${body.map(l => '  ' + l).join('\n')}\n}`;
}

function renderAttributeDefinitionLegacy(inst: LmlInstance): string {
  const id = inst.name ?? '';
  const body = renderLegacyAttrs(
    'AttributeDefinition',
    inst.attributes.filter(a => a.key !== 'id'),
    '  ',
  );
  return `attribute_definition ${legacyScalarToken(id)} {\n${body.map(l => '  ' + l).join('\n')}\n}`;
}

// ── canonical structured model → legacy declarations ────────────────

function renderLegacyFacetValue(value: LmlValue, indent: string): string {
  if (value.kind === 'block') {
    return `{ ${value.text ?? ''} }`;
  }
  return legacyValue(value, indent);
}

function renderCanonicalAttribute(a: LmlAttributeDecl): string {
  const head = a.type !== undefined ? `attribute ${a.name}, ${a.type}` : a.name;
  const facets: string[] = [];
  const property = (key: string): LmlValue | undefined =>
    a.properties.find(p => p.key === key)?.value;
  const definition = property('definition');
  if (definition) {
    const text =
      definition.kind === 'block'
        ? (definition.text ?? '')
        : definition.kind === 'string'
          ? (definition.value ?? '')
          : legacyValue(definition, '');
    facets.push(`definition { ${text} }`);
  }
  if (a.cardinality !== undefined) {
    facets.push(`cardinality ${a.cardinality}`);
  }
  const modality = property('modality');
  if (modality) {
    facets.push(
      `modality ${
        modality.kind === 'string' || modality.kind === 'raw'
          ? (modality.value ?? '')
          : legacyValue(modality, '')
      }`,
    );
  }
  if (a.default) {
    facets.push(`default ${renderLegacyFacetValue(a.default, '')}`);
  }
  if (a.pattern !== undefined) {
    facets.push(`pattern ${legacyQuote(a.pattern)}`);
  }
  const reference = property('reference');
  if (reference) {
    if (reference.kind === 'list') {
      facets.push(
        `reference { ${(reference.items ?? []).map(i => legacyValue(i, '')).join(' ')} }`,
      );
    } else {
      facets.push(`reference { ${legacyValue(reference, '')} }`);
    }
  }
  if (a.values && a.values.length > 0) {
    facets.push(`values ${a.values.map(v => legacyScalarToken(v)).join(' ')}`);
  }
  for (const p of a.properties) {
    if (
      p.key === 'definition' ||
      p.key === 'modality' ||
      p.key === 'reference'
    ) {
      continue;
    }
    if (p.value.kind === 'block') {
      facets.push(`${p.key} { ${p.value.text ?? ''} }`);
    } else {
      facets.push(`${p.key} ${renderLegacyFacetValue(p.value, '')}`);
    }
  }
  return facets.length > 0 ? `${head} { ${facets.join(' ')} }` : `${head} { }`;
}

function indentLegacyBlock(text: string, indent: string): string {
  return text
    .split('\n')
    .map(l => (l === '' ? '' : indent + l))
    .join('\n');
}

function renderCanonicalClass(
  c: LmlClassDecl,
  dataClassNames: Set<string>,
): string[] {
  const out: string[] = [];
  const header = `class ${c.name}${dataClassNames.has(c.name) ? '#data' : ''}`;
  const body: string[] = [];
  if (c.definition !== undefined) {
    body.push(
      indentLegacyBlock(`description { ${legacyQuote(c.definition)} }`, '  '),
    );
  }
  for (const a of c.attributes) {
    body.push(indentLegacyBlock(renderCanonicalAttribute(a), '  '));
  }
  out.push([`${header} {`, ...body, '}'].join('\n'));
  for (const m of c.mappings) {
    out.push(renderCanonicalMapping(m, c.name));
  }
  return out;
}

function renderCanonicalEnum(e: LmlEnumDecl): string {
  const lines = [`enum ${e.name} {`];
  for (const v of e.values) {
    const definition =
      v.definition !== undefined ? ` definition { ${v.definition} }` : '';
    lines.push(`  ${legacyScalarToken(v.name)} {${definition} }`);
  }
  lines.push('}');
  return lines.join('\n');
}

function renderCanonicalMapping(
  m: LmlMappingDecl,
  targetFallback?: string,
): string {
  const target = m.target ?? targetFallback ?? 'Object';
  const lines = [`mapping ${m.format} ${legacyScalarToken(target)} {`];
  for (const r of m.rules) {
    if (r.kind === 'map') {
      const field = r.field ?? '';
      if (r.wire !== undefined) {
        lines.push(`  map ${legacyQuote(r.wire)} ${legacyScalarToken(field)}`);
      } else {
        lines.push(`  map "" ${legacyScalarToken(field)}`);
      }
    } else if (r.raw !== undefined) {
      lines.push(`  ${r.raw}`);
    }
  }
  lines.push('}');
  return lines.join('\n');
}

function renderCanonicalPackage(
  pkg: LmlPackageDecl,
  dataClassNames: Set<string>,
): string[] {
  const out: string[] = [];
  for (const c of pkg.classes) {
    out.push(...renderCanonicalClass(c, dataClassNames));
  }
  for (const e of pkg.enums) {
    out.push(renderCanonicalEnum(e));
  }
  for (const inner of pkg.packages) {
    out.push(...renderCanonicalPackage(inner, dataClassNames));
  }
  return out;
}

/** Render the structured canonical model as flat legacy declarations
 *  (the legacy parser has no class/enum nesting inside packages or
 *  models). */
function renderCanonicalModelDeclarations(
  doc: LmlDocument,
  dataClassNames: Set<string>,
): string[] {
  const canon = doc.canonical;
  if (!canon) {
    return [];
  }
  const out: string[] = [];
  for (const pkg of canon.packages) {
    out.push(...renderCanonicalPackage(pkg, dataClassNames));
  }
  for (const c of canon.classes) {
    out.push(...renderCanonicalClass(c, dataClassNames));
  }
  for (const e of canon.enums) {
    out.push(renderCanonicalEnum(e));
  }
  for (const m of canon.mappings) {
    out.push(renderCanonicalMapping(m));
  }
  for (const other of canon.others) {
    out.push(renderTopLevelGeneric(other));
  }
  return out;
}

function lmlValueAsJson(v: LmlValue): unknown {
  switch (v.kind) {
    case 'string':
    case 'number':
    case 'raw':
      return v.value ?? '';
    case 'boolean':
      return v.boolean ?? false;
    case 'null':
      return null;
    case 'reference':
      return `ref:(${v.value ?? ''})`;
    case 'range':
      return [v.start ?? '', v.end ?? ''];
    case 'list':
      return (v.items ?? []).map(lmlValueAsJson);
    case 'map':
      return Object.fromEntries(
        (v.entries ?? []).map(e => [e.key, lmlValueAsJson(e.value)]),
      );
    case 'instance':
      return v.instance
        ? {
            type: v.instance.type,
            name: v.instance.name ?? null,
            attributes: Object.fromEntries(
              v.instance.attributes.map(a => [a.key, lmlValueAsJson(a.value)]),
            ),
          }
        : null;
    case 'block':
      return v.text ?? '';
  }
}

/** The scalar text of one core LML instance attribute in the legacy
 *  `has { attributes { key : value } }` map form. */
function coreInstanceValue(v: LmlValue): string {
  switch (v.kind) {
    case 'string':
      return legacyQuote(v.value ?? '');
    case 'number':
      return v.value ?? '0';
    case 'boolean':
      return v.boolean ? 'true' : 'false';
    case 'null':
      return 'null';
    case 'reference':
      return legacyQuote(`ref:(${v.value ?? ''})`);
    case 'range':
      return legacyQuote(`${v.start ?? ''}..${v.end ?? ''}`);
    default:
      // Structured values (lists, maps, nested instances) are preserved
      // losslessly on the Standard's profile storage; the kernel
      // InstanceValue carrier is scalar, so carry the JSON spelling here.
      return legacyQuote(JSON.stringify(lmlValueAsJson(v)));
  }
}

function renderLmlCoreInstanceLegacy(inst: LmlInstance): string {
  const lines: string[] = [];
  lines.push(`instance ${legacyScalarToken(inst.name ?? '')} {`);
  if (inst.type && inst.type !== 'Object') {
    lines.push(`  of ${legacyScalarToken(inst.type)}`);
  }
  if (inst.attributes.length > 0) {
    lines.push('  has {');
    const attrs = inst.attributes
      .map(a => `${a.key} : ${coreInstanceValue(a.value)}`)
      .join(' ');
    lines.push(`    attributes { ${attrs} }`);
    lines.push('  }');
  }
  lines.push('}');
  return lines.join('\n');
}

function renderProfileInstanceLegacy(
  inst: LmlInstance,
  keyword: string,
): string {
  const cls = inst.type.replace(/^primmel::/, '');
  const body = renderLegacyAttrs(cls, inst.attributes, '  ');
  const id = inst.name ?? '';
  return `${keyword}${id ? ' ' + legacyScalarToken(id) : ''} {\n${body
    .map(l => '  ' + l)
    .join('\n')}\n}`;
}
