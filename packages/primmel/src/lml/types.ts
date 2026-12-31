// ─────────────────────────────────────────────────────────────────────
// Canonical LML (LutaML Model Language 1.0) document model.
//
// The canonical interchange layer for the primmel/1.0 profile (MN 115):
// a Primmel document is a canonical LML document carrying `lml "1.0"`,
// `require "primmel/1.0"`, the reserved `primmel` namespace, LML core
// constructs for Primmel-native data-model constructs, and `primmel::`
// profile instances for Primmel-greater constructs. Foreign-profile
// nodes are preserved losslessly with their spans.
// ─────────────────────────────────────────────────────────────────────

export interface LmlSpan {
  file?: string;
  line: number;
  column: number;
  offset: number;
  length?: number;
  endOffset?: number;
  endLine?: number;
  endColumn?: number;
}

export interface LmlDiagnostic {
  code: string;
  message: string;
  span: LmlSpan;
  severity: 'error' | 'warning';
}

export interface LmlValue {
  kind:
    | 'string'
    | 'number'
    | 'boolean'
    | 'null'
    | 'reference'
    | 'range'
    | 'list'
    | 'map'
    | 'instance'
    | 'block'
    | 'raw';
  /** string value (unescaped) for `string`; literal text for number/raw */
  value?: string;
  boolean?: boolean;
  start?: string;
  end?: string;
  items?: LmlValue[];
  entries?: Array<{ key: string; value: LmlValue }>;
  instance?: LmlInstance;
  /** block prose (definition blocks) */
  text?: string;
  span?: LmlSpan;
}

export interface LmlAttribute {
  key: string;
  value: LmlValue;
  span: LmlSpan;
  /** The value was written in the short LML form (`key value`), not `key = value`. */
  shortForm?: boolean;
}

export interface LmlInstance {
  /** The LML instance name (`instance "name" Type { … }`), absent when anonymous. */
  name?: string;
  /** Qualified class name as authored, e.g. `primmel::Requirement`. */
  type: string;
  attributes: LmlAttribute[];
  /** Nested anonymous instances in source order (rare in profile documents). */
  span: LmlSpan;
  /** Verbatim source of the instance (foreign-profile preservation). */
  raw?: string;
  /** True when the type is neither `primmel` nor a core LML class. */
  foreign?: boolean;
}

export interface LmlNamespace {
  name: string;
  uri?: string;
  prefix?: string;
  span: LmlSpan;
  raw?: string;
}

export interface LmlGenericMember {
  kind: 'line' | 'block' | 'instance' | 'definition' | 'raw';
  /** canonical single-line text, e.g. `attribute serial_number, String` */
  text?: string;
  /** the keyword the member opens with */
  keyword?: string;
  /** header text before a block body, e.g. `class LoadCell < Parent` */
  header?: string;
  /** nested members of a generic block */
  members?: LmlGenericMember[];
  /** nested instance member */
  instance?: LmlInstance;
  /** verbatim definition prose */
  definition?: string;
  span: LmlSpan;
  raw?: string;
}

export interface LmlModelBlock {
  name: string;
  version?: string;
  members: LmlGenericMember[];
  span: LmlSpan;
  raw?: string;
}

/** An LML model attribute declaration (`attribute name, Type { … }`). */
export interface LmlAttributeDecl {
  name: string;
  type?: string;
  cardinality?: string;
  values?: string[];
  default?: LmlValue;
  pattern?: string;
  /** Additional attribute block facets, rendered as `key = value` lines. */
  properties: Array<{ key: string; value: LmlValue }>;
  hasBlock: boolean;
  span: LmlSpan;
}

export interface LmlMappingRuleDecl {
  kind: 'map' | 'raw';
  /** The wire key of a `map "wire" field` rule. */
  wire?: string;
  /** The model field of a `map [wire] field` rule. */
  field?: string;
  /** Verbatim rule text for non-map mapping rules. */
  raw?: string;
  span: LmlSpan;
}

export interface LmlMappingDecl {
  format: string;
  target?: string;
  rules: LmlMappingRuleDecl[];
  span: LmlSpan;
}

export interface LmlClassDecl {
  name: string;
  /** Any header tokens after the class name (e.g. a parent reference). */
  suffix?: string;
  definition?: string;
  attributes: LmlAttributeDecl[];
  mappings: LmlMappingDecl[];
  span: LmlSpan;
}

export interface LmlEnumValueDecl {
  name: string;
  definition?: string;
  hasBlock: boolean;
  span: LmlSpan;
}

export interface LmlEnumDecl {
  name: string;
  suffix?: string;
  definition?: string;
  values: LmlEnumValueDecl[];
  span: LmlSpan;
}

export interface LmlPackageDecl {
  name: string;
  classes: LmlClassDecl[];
  enums: LmlEnumDecl[];
  packages: LmlPackageDecl[];
  span: LmlSpan;
}

/** The structured canonical-LML declaration model the canonical formatter
 *  emits (RS 3001 canonical form: namespaces, packages, classes, enums,
 *  mappings, then instances). */
export interface LmlCanonicalModel {
  model?: { name: string; version?: string; span?: LmlSpan };
  packages: LmlPackageDecl[];
  classes: LmlClassDecl[];
  enums: LmlEnumDecl[];
  mappings: LmlMappingDecl[];
  /** Other LML core declarations (string_format, view, …) preserved in order. */
  others: LmlTopLevelGeneric[];
}

export interface LmlTopLevelGeneric {
  keyword: string;
  header: string;
  members?: LmlGenericMember[];
  /** single-line declarations (e.g. `require`, `mapping`, `string_format`) */
  line?: string;
  span: LmlSpan;
  raw?: string;
}

export interface LmlDocument {
  lmlVersion?: string;
  requires: string[];
  namespaces: LmlNamespace[];
  models: LmlModelBlock[];
  /** Structured canonical declaration model (compatibility view in
   *  `models`/`declarations` is derived from it). */
  canonical?: LmlCanonicalModel;
  /** Top-level LML declarations (mapping, string_format, view, association,
   *  class/enum/data_type/primitive outside models, include) in source order. */
  declarations: LmlTopLevelGeneric[];
  instances: LmlInstance[];
  /** Present when the instances were authored inside an `instances [Name]`
   *  collection; the canonical form keeps the collection form. */
  instanceCollection?: { name?: string };
  /** Foreign-profile top-level nodes preserved raw (in source order). */
  foreign: LmlTopLevelGeneric[];
  diagnostics: LmlDiagnostic[];
  /** The authoritative source form: canonical LML or legacy .prl. */
  sourceForm: 'canonical' | 'legacy';
  /** Span of the document. */
  span: LmlSpan;
  rawSource?: string;
}

export function spanOf(
  line: number,
  column: number,
  offset: number,
  endOffset?: number,
): LmlSpan {
  return {
    line,
    column,
    offset,
    ...(endOffset !== undefined ? { endOffset } : {}),
  };
}
