// ─────────────────────────────────────────────────────────────────────
// Canonical LML formatter (RS 3001 canonical form / LutaML Profile 1).
//
// Deterministic, idempotent emission matching the shared Selagraph /
// testsuite canonical LML bytes: the `lml "1.0"` prologue, requires in
// authored order, namespace blocks (`uri` then `prefix`, bare scalars
// where bare words), the models wrapper (namespaces, packages, classes,
// enums, mappings), the `instances { Type "name" { … } }` collection,
// one blank line between members at every level, two-space indentation,
// double-quoted strings with only `\"` and `\\` escapes, and no
// comments or legacy keywords.
// ─────────────────────────────────────────────────────────────────────

import type {
  LmlAttribute,
  LmlAttributeDecl,
  LmlCanonicalModel,
  LmlClassDecl,
  LmlDocument,
  LmlEnumDecl,
  LmlEnumValueDecl,
  LmlGenericMember,
  LmlInstance,
  LmlMappingDecl,
  LmlMappingRuleDecl,
  LmlPackageDecl,
  LmlTopLevelGeneric,
  LmlValue,
} from './types';
import { PRIMMEL_PROFILE_ID, PRIMMEL_NAMESPACE_PREFIX } from './profile-model';
import { normalizeLmlLine } from './parser';

const BARE_WORD = /^[A-Za-z0-9_]+$/;
const NUMBER = /^-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;

/** Quote a string value: double quotes, escaping only `\` and `"`. */
export function quoteLmlValue(value: string): string {
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

/** A scalar key/name: bare when a simple word, otherwise quoted. */
export function quoteLmlName(name: string): string {
  return BARE_WORD.test(name) ? name : quoteLmlValue(name);
}

/** Canonical scalar quoting: a bare word (`[A-Za-z0-9_]+`) is unquoted,
 *  every other string is double-quoted. */
function quoteScalar(value: string): string {
  return BARE_WORD.test(value) ? value : quoteLmlValue(value);
}

class Renderer {
  lines: string[] = [];
  level = 0;
  bodies: number[] = [];

  line(text = ''): void {
    this.lines.push(text === '' ? '' : '  '.repeat(this.level) + text);
  }

  blankLine(): void {
    if (this.lines.length > 0 && this.lines[this.lines.length - 1] !== '') {
      this.lines.push('');
    }
  }

  trimTrailingBlanks(): void {
    while (this.lines.length > 0 && this.lines[this.lines.length - 1] === '') {
      this.lines.pop();
    }
  }

  openBlock(header: string): void {
    this.line(`${header} {`);
    this.level += 1;
    this.bodies.push(this.lines.length);
  }

  closeBlock(): void {
    this.bodies.pop();
    this.level -= 1;
    this.trimTrailingBlanks();
    this.line('}');
  }

  block(header: string, body: () => void): void {
    this.openBlock(header);
    body();
    this.closeBlock();
  }

  openSequence(prefix: string): void {
    this.line(`${prefix}[`);
    this.level += 1;
    this.bodies.push(this.lines.length);
  }

  closeSequence(): void {
    this.bodies.pop();
    this.level -= 1;
    this.trimTrailingBlanks();
    this.line(']');
  }

  member(body: () => void): void {
    if (
      this.bodies.length > 0 &&
      this.lines.length > this.bodies[this.bodies.length - 1]!
    ) {
      this.blankLine();
    }
    body();
  }

  top(body: () => void): void {
    if (
      this.bodies.length === 0 ||
      this.lines.length > this.bodies[this.bodies.length - 1]!
    ) {
      this.blankLine();
    }
    body();
  }

  toString(): string {
    this.trimTrailingBlanks();
    if (this.lines.length === 0) {
      return '';
    }
    return this.lines.join('\n') + '\n';
  }
}

function isSimpleValue(v: LmlValue): boolean {
  return (
    v.kind !== 'instance' &&
    v.kind !== 'list' &&
    v.kind !== 'map' &&
    v.kind !== 'block'
  );
}

function simpleValueText(v: LmlValue): string {
  switch (v.kind) {
    case 'string':
      return quoteLmlValue(v.value ?? '');
    case 'number':
      return v.value ?? '0';
    case 'boolean':
      return v.boolean ? 'true' : 'false';
    case 'null':
      return 'null';
    case 'reference':
      return `ref:(${v.value ?? ''})`;
    case 'range':
      return `${v.start ?? ''}..${v.end ?? ''}`;
    case 'raw':
      return v.value ?? '';
    default:
      return quoteLmlValue(v.value ?? '');
  }
}

function isSimpleList(v: LmlValue): boolean {
  return (v.items ?? []).every(isSimpleValue);
}

function inlineValueText(v: LmlValue): string {
  if (v.kind === 'list') {
    if (!isSimpleList(v)) {
      return '';
    }
    return '[' + (v.items ?? []).map(simpleValueText).join(', ') + ']';
  }
  if (v.kind === 'map') {
    const entries = v.entries ?? [];
    if (entries.length === 0) {
      return '{}';
    }
    return (
      '{ ' +
      entries
        .map(e => `${quoteLmlValue(e.key)}: ${inlineValueText(e.value)}`)
        .join(', ') +
      ' }'
    );
  }
  return simpleValueText(v);
}

// ── structured canonical model derivation from legacy generic views ──

function splitHeader(
  header: string,
  keyword: string,
): { name: string; suffix: string } {
  const trimmed = normalizeLmlLine(header);
  const rest = trimmed.startsWith(keyword)
    ? trimmed.slice(keyword.length).trim()
    : trimmed;
  if (rest === '') {
    return { name: '', suffix: '' };
  }
  const parts = rest.split(/\s+/);
  return { name: parts[0] ?? '', suffix: parts.slice(1).join(' ') };
}

function unquoteName(raw: string): string {
  const s = raw.trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      return JSON.parse(s) as string;
    } catch {
      return s.slice(1, -1);
    }
  }
  return s;
}

function valueFromLegacyText(text: string): LmlValue {
  const t = text.trim();
  if (t === '') {
    return { kind: 'string', value: '' };
  }
  if (t === 'true' || t === 'false') {
    return { kind: 'boolean', boolean: t === 'true', value: t };
  }
  if (t === 'null') {
    return { kind: 'null', value: 'null' };
  }
  if (t.startsWith('"') && t.endsWith('"')) {
    try {
      return { kind: 'string', value: JSON.parse(t) as string };
    } catch {
      return { kind: 'string', value: t.slice(1, -1) };
    }
  }
  const ref = /^ref:\((.*)\)$/.exec(t);
  if (ref) {
    return { kind: 'reference', value: ref[1] };
  }
  if (NUMBER.test(t)) {
    return { kind: 'number', value: t };
  }
  if (t.startsWith('[') && t.endsWith(']')) {
    const inner = t.slice(1, -1).trim();
    const items =
      inner === ''
        ? []
        : splitValueList(inner).map(item => valueFromLegacyText(item));
    return { kind: 'list', items };
  }
  return { kind: 'string', value: t };
}

function splitValueList(text: string): string[] {
  const out: string[] = [];
  let current = '';
  let quote: string | null = null;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      current += c;
      if (c === '\\' && i + 1 < text.length) {
        current += text[++i]!;
      } else if (c === quote) {
        quote = null;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      current += c;
      continue;
    }
    if (c === '[' || c === '{') {
      depth += 1;
    } else if (c === ']' || c === '}') {
      depth -= 1;
    }
    if (c === ',' && depth === 0) {
      if (current.trim() !== '') {
        out.push(current.trim());
      }
      current = '';
      continue;
    }
    current += c;
  }
  if (current.trim() !== '') {
    out.push(current.trim());
  }
  return out;
}

function attributeDeclFromGeneric(
  header: string,
  members: LmlGenericMember[],
  span: LmlAttributeDecl['span'],
): LmlAttributeDecl {
  const rest = normalizeLmlLine(header).replace(/^attribute\s+/, '');
  let name: string;
  let type: string | undefined;
  if (rest.includes(',')) {
    const idx = rest.indexOf(',');
    name = unquoteName(rest.slice(0, idx));
    const typ = rest.slice(idx + 1).trim();
    type = typ === '' ? undefined : typ;
  } else {
    const parts = rest.split(/\s+/);
    name = unquoteName(parts[0] ?? '');
    const typ = parts.slice(1).join(' ');
    type = typ === '' ? undefined : typ;
  }
  const decl: LmlAttributeDecl = {
    name,
    ...(type !== undefined ? { type } : {}),
    properties: [],
    hasBlock: members.length > 0,
    span,
  };
  for (const m of members) {
    if (m.kind === 'definition') {
      const defText =
        m.text === 'definition' && m.definition !== undefined
          ? m.definition
          : (m.definition ??
            (m.text ?? '').replace(/^definition\s+/, '').replace(/^"|"$/g, ''));
      decl.properties.push({
        key: 'definition',
        value: {
          kind: 'string',
          value: defText.replace(/\s*\n\s*/g, ' '),
        },
      });
      continue;
    }
    if (m.kind === 'block') {
      const h = normalizeLmlLine(m.header ?? m.text ?? '');
      if (h.startsWith('values')) {
        const inner = (m.members ?? [])
          .map(c => normalizeLmlLine(c.text ?? c.header ?? ''))
          .join(' ');
        const brace = /\{(.*)\}/.exec(m.text === h ? '' : '');
        void brace;
        const vals = inner
          .split(/[\s,]+/)
          .map(s => unquoteName(s))
          .filter(s => s !== '');
        if (vals.length > 0) {
          decl.values = vals;
        }
      }
      continue;
    }
    const text = normalizeLmlLine(m.text ?? '');
    if (text === '') {
      continue;
    }
    const m1 =
      /^(type|cardinality|pattern|values|default|definition)\b(.*)$/.exec(text);
    if (m1) {
      const key = m1[1]!;
      let restv = (m1[2] ?? '').trim();
      if (restv.startsWith('=')) {
        restv = restv.slice(1).trim();
      } else if (restv.startsWith(':')) {
        restv = restv.slice(1).trim();
      }
      if (key === 'type') {
        decl.type = unquoteName(restv);
      } else if (key === 'cardinality') {
        decl.cardinality = unquoteName(restv);
      } else if (key === 'pattern') {
        decl.pattern =
          restv.startsWith('/') && restv.endsWith('/')
            ? restv.slice(1, -1)
            : restv;
      } else if (key === 'values') {
        const m = /\{(.*)\}/.exec(restv);
        const body = m ? m[1]! : restv;
        decl.values = splitValueList(body)
          .flatMap(s => s.split(/\s+/))
          .map(unquoteName)
          .filter(s => s !== '');
      } else if (key === 'default') {
        decl.default = valueFromLegacyText(restv);
      } else {
        decl.properties.push({
          key: 'definition',
          value: { kind: 'string', value: restv.replace(/^"|"$/g, '') },
        });
      }
      continue;
    }
    const eq = /^([A-Za-z_][\w-]*)\s*=\s*(.*)$/.exec(text);
    if (eq) {
      decl.properties.push({
        key: eq[1]!,
        value: valueFromLegacyText(eq[2]!),
      });
      continue;
    }
    const kv = /^([A-Za-z_][\w-]*)\s+(.*)$/.exec(text);
    if (kv) {
      decl.properties.push({
        key: kv[1]!,
        value: valueFromLegacyText(kv[2]!),
      });
    }
  }
  return decl;
}

function mappingRuleFromLine(
  text: string,
  span: LmlMappingDecl['span'],
): LmlMappingRuleDecl {
  const norm = normalizeLmlLine(text);
  if (norm === 'map' || norm.startsWith('map ')) {
    const rest = norm.slice(3).trim();
    const tokens: string[] = [];
    let cur = '';
    let quote: string | null = null;
    for (let i = 0; i < rest.length; i++) {
      const c = rest[i]!;
      if (quote) {
        cur += c;
        if (c === '\\' && i + 1 < rest.length) {
          cur += rest[++i]!;
        } else if (c === quote) {
          quote = null;
        }
        continue;
      }
      if (c === '"') {
        quote = c;
        cur += c;
        continue;
      }
      if (/\s/.test(c)) {
        if (cur !== '') {
          tokens.push(cur);
          cur = '';
        }
        continue;
      }
      cur += c;
    }
    if (cur !== '') {
      tokens.push(cur);
    }
    const filtered = tokens.filter(t => t !== 'to:' && t !== 'to');
    if (filtered.length === 1) {
      return { kind: 'map', field: unquoteName(filtered[0]!), span };
    }
    if (filtered.length >= 2) {
      return {
        kind: 'map',
        wire: unquoteName(filtered[0]!),
        field: unquoteName(filtered[1]!),
        span,
      };
    }
  }
  return { kind: 'raw', raw: norm, span };
}

function mappingDeclFromGeneric(
  header: string,
  members: LmlGenericMember[],
  span: LmlMappingDecl['span'],
): LmlMappingDecl {
  const { name, suffix } = splitHeader(header, 'mapping');
  const targetParts = suffix.split(/\s+/).filter(s => s !== '');
  const decl: LmlMappingDecl = {
    format: unquoteName(name),
    ...(targetParts.length > 0 ? { target: unquoteName(targetParts[0]!) } : {}),
    rules: [],
    span,
  };
  for (const m of members) {
    const text = normalizeLmlLine(m.text ?? m.header ?? '');
    if (text !== '') {
      decl.rules.push(mappingRuleFromLine(text, m.span));
    }
  }
  return decl;
}

function classDeclFromGeneric(
  header: string,
  members: LmlGenericMember[],
  span: LmlClassDecl['span'],
): LmlClassDecl {
  const { name, suffix } = splitHeader(header, 'class');
  const decl: LmlClassDecl = {
    name: unquoteName(name),
    ...(suffix !== '' ? { suffix } : {}),
    attributes: [],
    mappings: [],
    span,
  };
  for (const m of members) {
    if (m.kind === 'definition') {
      decl.definition =
        m.text === 'definition' && m.definition !== undefined
          ? m.definition
          : (m.definition ??
            (m.text ?? '').replace(/^definition\s+/, '').replace(/^"|"$/g, ''));
      continue;
    }
    if (m.kind === 'block') {
      const h = normalizeLmlLine(m.header ?? m.text ?? '');
      if (h.startsWith('attribute ')) {
        decl.attributes.push(
          attributeDeclFromGeneric(h, m.members ?? [], m.span),
        );
      } else if (h.startsWith('mapping ')) {
        decl.mappings.push(mappingDeclFromGeneric(h, m.members ?? [], m.span));
      }
      continue;
    }
    const text = normalizeLmlLine(m.text ?? '');
    if (text.startsWith('attribute ')) {
      decl.attributes.push(attributeDeclFromGeneric(text, [], m.span));
    } else if (text.startsWith('mapping ')) {
      decl.mappings.push(mappingDeclFromGeneric(text, [], m.span));
    }
  }
  return decl;
}

function enumDeclFromGeneric(
  header: string,
  members: LmlGenericMember[],
  span: LmlEnumDecl['span'],
): LmlEnumDecl {
  const { name, suffix } = splitHeader(header, 'enum');
  const decl: LmlEnumDecl = {
    name: unquoteName(name),
    ...(suffix !== '' ? { suffix } : {}),
    values: [],
    span,
  };
  for (const m of members) {
    if (m.kind === 'definition') {
      decl.definition =
        m.text === 'definition' && m.definition !== undefined
          ? m.definition
          : (m.definition ??
            (m.text ?? '').replace(/^definition\s+/, '').replace(/^"|"$/g, ''));
      continue;
    }
    if (m.kind === 'block') {
      const h = normalizeLmlLine(m.header ?? m.text ?? '');
      if (h.startsWith('value ')) {
        const vname = unquoteName(h.slice('value '.length).trim());
        const val: LmlEnumValueDecl = {
          name: vname,
          hasBlock: true,
          span: m.span,
        };
        for (const c of m.members ?? []) {
          const ct = normalizeLmlLine(c.text ?? c.header ?? '');
          if (ct.startsWith('definition')) {
            const body = ct.replace(/^definition\s*/, '').replace(/^"|"$/g, '');
            val.definition = c.definition ?? body;
          }
        }
        decl.values.push(val);
      }
      continue;
    }
    const text = normalizeLmlLine(m.text ?? '');
    if (text.startsWith('value ')) {
      decl.values.push({
        name: unquoteName(text.slice('value '.length).trim()),
        hasBlock: false,
        span: m.span,
      });
    }
  }
  return decl;
}

function packageDeclFromGeneric(
  header: string,
  members: LmlGenericMember[],
  span: LmlPackageDecl['span'],
): LmlPackageDecl {
  const { name } = splitHeader(header, 'package');
  const decl: LmlPackageDecl = {
    name: unquoteName(name),
    classes: [],
    enums: [],
    packages: [],
    span,
  };
  for (const m of members) {
    if (m.kind !== 'block') {
      continue;
    }
    const h = normalizeLmlLine(m.header ?? m.text ?? '');
    if (h.startsWith('class ')) {
      decl.classes.push(classDeclFromGeneric(h, m.members ?? [], m.span));
    } else if (h.startsWith('enum ')) {
      decl.enums.push(enumDeclFromGeneric(h, m.members ?? [], m.span));
    } else if (h.startsWith('package ')) {
      decl.packages.push(packageDeclFromGeneric(h, m.members ?? [], m.span));
    }
  }
  return decl;
}

function deriveMembersInto(
  members: LmlGenericMember[],
  cm: LmlCanonicalModel,
): void {
  for (const m of members) {
    if (m.kind === 'block') {
      const h = normalizeLmlLine(m.header ?? m.text ?? '');
      if (h.startsWith('class ')) {
        cm.classes.push(classDeclFromGeneric(h, m.members ?? [], m.span));
      } else if (h.startsWith('enum ')) {
        cm.enums.push(enumDeclFromGeneric(h, m.members ?? [], m.span));
      } else if (h.startsWith('package ')) {
        cm.packages.push(packageDeclFromGeneric(h, m.members ?? [], m.span));
      } else if (h.startsWith('mapping ')) {
        cm.mappings.push(mappingDeclFromGeneric(h, m.members ?? [], m.span));
      } else if (h === 'definition' || h.startsWith('definition ')) {
        // class-level definition on a legacy model member
        cm.others.push({
          keyword: 'definition',
          header: h,
          span: m.span,
        });
      } else {
        cm.others.push({
          keyword: m.keyword ?? '',
          header: h,
          members: m.members,
          span: m.span,
        });
      }
      continue;
    }
    if (m.kind === 'line') {
      const text = normalizeLmlLine(m.text ?? '');
      if (text !== '') {
        cm.others.push({
          keyword: m.keyword ?? '',
          header: text,
          line: text,
          span: m.span,
        });
      }
    }
  }
}

/** The structured canonical declaration model for a document: parsed
 *  documents carry it directly; documents constructed by the migration
 *  lens or the profile package generator derive it from their generic
 *  `models`/`declarations` views. */
export function canonicalModelFor(doc: LmlDocument): LmlCanonicalModel {
  if (doc.canonical) {
    return doc.canonical;
  }
  const cm: LmlCanonicalModel = {
    packages: [],
    classes: [],
    enums: [],
    mappings: [],
    others: [],
  };
  if (doc.models.length > 0) {
    const first = doc.models[0]!;
    cm.model = {
      name: first.name,
      ...(first.version !== undefined ? { version: first.version } : {}),
      span: first.span,
    };
    for (const model of doc.models) {
      deriveMembersInto(model.members, cm);
    }
  }
  for (const decl of doc.declarations) {
    const h = normalizeLmlLine(decl.header ?? decl.line ?? '');
    if (decl.keyword === 'package' || h.startsWith('package ')) {
      cm.packages.push(
        packageDeclFromGeneric(h, decl.members ?? [], decl.span),
      );
    } else if (decl.keyword === 'class' || h.startsWith('class ')) {
      cm.classes.push(classDeclFromGeneric(h, decl.members ?? [], decl.span));
    } else if (decl.keyword === 'enum' || h.startsWith('enum ')) {
      cm.enums.push(enumDeclFromGeneric(h, decl.members ?? [], decl.span));
    } else if (decl.keyword === 'mapping' || h.startsWith('mapping ')) {
      cm.mappings.push(
        mappingDeclFromGeneric(h, decl.members ?? [], decl.span),
      );
    } else if (decl.keyword !== 'definition') {
      cm.others.push(decl);
    }
  }
  return cm;
}

// ── canonical rendering ──────────────────────────────────────────────

function renderNamespace(
  r: Renderer,
  ns: { name: string; uri?: string; prefix?: string },
): void {
  r.block(`namespace ${quoteScalar(ns.name)}`, () => {
    if (ns.uri !== undefined) {
      r.line(`uri ${quoteScalar(ns.uri)}`);
    }
    if (ns.prefix !== undefined) {
      r.line(`prefix ${quoteScalar(ns.prefix)}`);
    }
  });
}

function renderDefinition(r: Renderer, text: string): void {
  if (text.includes('\n')) {
    r.block('definition', () => {
      for (const part of text.split('\n')) {
        if (part !== '') {
          r.line(part);
        } else {
          r.lines.push('');
        }
      }
    });
  } else {
    r.line(`definition ${quoteLmlValue(text)}`);
  }
}

function renderAttributeDecl(r: Renderer, a: LmlAttributeDecl): void {
  const cardinality = a.cardinality === '0..1' ? undefined : a.cardinality;
  const values = a.values ?? [];
  const terse =
    a.type !== undefined &&
    cardinality === undefined &&
    values.length === 0 &&
    a.default === undefined &&
    a.pattern === undefined &&
    a.properties.length === 0;
  if (terse) {
    r.line(`attribute ${quoteScalar(a.name)}, ${a.type}`);
    return;
  }
  r.block(`attribute ${quoteScalar(a.name)}`, () => {
    if (a.type !== undefined) {
      r.line(`type ${a.type}`);
    }
    if (cardinality !== undefined) {
      r.line(`cardinality ${cardinality}`);
    }
    if (values.length > 0) {
      r.line(`values { ${values.map(quoteScalar).join(', ')} }`);
    }
    if (a.default !== undefined) {
      r.line(`default = ${inlineValueText(a.default)}`);
    }
    if (a.pattern !== undefined) {
      r.line(`pattern /${a.pattern}/`);
    }
    const props = [...a.properties].sort((x, y) => x.key.localeCompare(y.key));
    for (const p of props) {
      r.line(`${quoteScalar(p.key)} = ${inlineValueText(p.value)}`);
    }
  });
}

function renderMapping(r: Renderer, m: LmlMappingDecl): void {
  const header = `mapping ${m.format}${m.target ? ' ' + m.target : ''}`;
  r.block(header, () => {
    for (const rule of m.rules) {
      if (rule.kind === 'map') {
        if (rule.wire !== undefined) {
          r.line(`map ${quoteLmlValue(rule.wire)} ${rule.field ?? ''}`.trim());
        } else {
          r.line(`map ${rule.field ?? ''}`.trim());
        }
      } else {
        r.line(rule.raw ?? '');
      }
    }
  });
}

function renderClass(r: Renderer, c: LmlClassDecl): void {
  const header = `class ${quoteScalar(c.name)}${c.suffix ? ' ' + c.suffix : ''}`;
  r.block(header, () => {
    if (c.definition !== undefined) {
      r.member(() => renderDefinition(r, c.definition!));
    }
    for (const a of c.attributes) {
      r.member(() => renderAttributeDecl(r, a));
    }
    for (const m of c.mappings) {
      r.member(() => renderMapping(r, m));
    }
  });
}

function renderEnum(r: Renderer, e: LmlEnumDecl): void {
  const header = `enum ${quoteScalar(e.name)}${e.suffix ? ' ' + e.suffix : ''}`;
  r.block(header, () => {
    if (e.definition !== undefined) {
      r.member(() => renderDefinition(r, e.definition!));
    }
    for (const v of e.values) {
      r.member(() => {
        if (!v.hasBlock && v.definition === undefined) {
          r.line(`value ${quoteScalar(v.name)}`);
        } else {
          r.block(`value ${quoteScalar(v.name)}`, () => {
            if (v.definition !== undefined) {
              r.member(() => renderDefinition(r, v.definition!));
            }
          });
        }
      });
    }
  });
}

function renderPackage(r: Renderer, p: LmlPackageDecl): void {
  r.block(`package ${quoteScalar(p.name)}`, () => {
    for (const c of p.classes) {
      r.member(() => renderClass(r, c));
    }
    for (const e of p.enums) {
      r.member(() => renderEnum(r, e));
    }
    for (const sp of p.packages) {
      r.member(() => renderPackage(r, sp));
    }
  });
}

function renderOther(r: Renderer, decl: LmlTopLevelGeneric): void {
  if (decl.members) {
    r.block(normalizeLmlLine(decl.header), () => {
      for (const m of decl.members ?? []) {
        r.member(() => renderOtherMember(r, m));
      }
    });
    return;
  }
  r.line(normalizeLmlLine(decl.line ?? decl.header));
}

function renderOtherMember(r: Renderer, m: LmlGenericMember): void {
  if (m.kind === 'instance' && m.instance) {
    writeInstanceBlock(r, m.instance);
    return;
  }
  if (m.kind === 'definition') {
    const text = m.definition ?? m.text ?? '';
    if (m.definition !== undefined && m.text === 'definition') {
      r.block('definition', () => {
        for (const line of m.definition!.split('\n')) {
          if (line !== '') {
            r.line(line);
          } else {
            r.lines.push('');
          }
        }
      });
    } else {
      r.line(normalizeLmlLine(text));
    }
    void text;
    return;
  }
  if (m.kind === 'block') {
    const header = normalizeLmlLine(m.header ?? m.text ?? '');
    r.block(header, () => {
      for (const c of m.members ?? []) {
        r.member(() => renderOtherMember(r, c));
      }
    });
    return;
  }
  r.line(normalizeLmlLine(m.text ?? ''));
}

function renderGroups(
  r: Renderer,
  doc: LmlDocument,
  cm: LmlCanonicalModel,
): void {
  for (const ns of doc.namespaces) {
    r.top(() => renderNamespace(r, ns));
  }
  for (const p of cm.packages) {
    r.top(() => renderPackage(r, p));
  }
  for (const c of cm.classes) {
    r.top(() => renderClass(r, c));
  }
  for (const e of cm.enums) {
    r.top(() => renderEnum(r, e));
  }
  for (const m of cm.mappings) {
    r.top(() => renderMapping(r, m));
  }
  for (const o of cm.others) {
    r.top(() => renderOther(r, o));
  }
}

function instanceHeader(inst: LmlInstance): string {
  if (!inst.name && !inst.type) {
    return 'instance';
  }
  if (!inst.name) {
    return `instance ${inst.type}`;
  }
  if (!inst.type) {
    return `instance ${quoteLmlValue(inst.name)}`;
  }
  return `${inst.type} ${quoteLmlValue(inst.name)}`;
}

/** The header of a nested instance value (`instance Type { … }`). */
function instanceValueHeader(inst: LmlInstance): string {
  if (inst.name && inst.type) {
    return `instance ${quoteLmlValue(inst.name)} ${inst.type}`;
  }
  if (inst.name) {
    return `instance ${quoteLmlValue(inst.name)}`;
  }
  if (inst.type) {
    return `instance ${inst.type}`;
  }
  return 'instance';
}

function writeValueStatement(r: Renderer, v: LmlValue): void {
  if (v.kind === 'instance' && v.instance) {
    writeInstanceBlock(r, v.instance);
    return;
  }
  if (v.kind === 'list') {
    if (isSimpleList(v)) {
      r.line(inlineValueText(v));
      return;
    }
    r.openSequence('');
    for (const item of v.items ?? []) {
      r.member(() => writeValueStatement(r, item));
    }
    r.closeSequence();
    return;
  }
  if (v.kind === 'block') {
    const text = v.text ?? '';
    r.line('{');
    r.level += 1;
    for (const line of text.split('\n')) {
      if (line === '') {
        r.lines.push('');
      } else {
        r.line(line);
      }
    }
    r.level -= 1;
    r.line('}');
    return;
  }
  if (v.kind === 'map') {
    r.line(inlineValueText(v));
    return;
  }
  r.line(simpleValueText(v));
}

function writeInstanceAttribute(r: Renderer, a: LmlAttribute): void {
  if (a.key === '__instance') {
    if (a.value.kind === 'instance' && a.value.instance) {
      writeInstanceBlock(r, a.value.instance);
    }
    return;
  }
  if (a.key === '__raw') {
    r.line(a.value.value ?? '');
    return;
  }
  const key = quoteScalar(a.key);
  if (a.value.kind === 'instance' && a.value.instance) {
    writeInstanceBlock(
      r,
      a.value.instance,
      instanceValueHeader(a.value.instance),
      `${key} = `,
    );
    return;
  }
  if (a.value.kind === 'list' && !isSimpleList(a.value)) {
    r.openSequence(`${key} = `);
    for (const item of a.value.items ?? []) {
      r.member(() => writeValueStatement(r, item));
    }
    r.closeSequence();
    return;
  }
  if (a.value.kind === 'block') {
    const text = a.value.text ?? '';
    r.block(key, () => {
      for (const line of text.split('\n')) {
        if (line === '') {
          r.lines.push('');
        } else {
          r.line(line);
        }
      }
    });
    return;
  }
  r.line(`${key} = ${inlineValueText(a.value)}`);
}

function writeInstanceBlock(
  r: Renderer,
  inst: LmlInstance,
  header?: string,
  prefix?: string,
): void {
  const h = header ?? instanceHeader(inst);
  r.block(prefix !== undefined ? prefix + h : h, () => {
    for (const a of inst.attributes) {
      r.member(() => writeInstanceAttribute(r, a));
    }
  });
}

/** Format a parsed or constructed canonical LML document. */
export function formatLmlDocument(doc: LmlDocument): string {
  const r = new Renderer();
  const version = doc.lmlVersion ?? '1.0';
  r.line(`lml ${quoteLmlValue(version)}`);
  r.blankLine();

  for (const req of doc.requires) {
    r.line(`require ${quoteLmlValue(req)}`);
  }
  if (doc.requires.length > 0) {
    r.blankLine();
  }

  const cm = canonicalModelFor(doc);
  if (cm.model) {
    const suffix = cm.model.version
      ? ` version ${quoteLmlValue(cm.model.version)}`
      : '';
    r.top(() => {
      r.block(`models ${quoteScalar(cm.model!.name)}${suffix}`, () => {
        renderGroups(r, doc, cm);
      });
    });
  } else {
    renderGroups(r, doc, cm);
  }

  if (doc.instances.length > 0) {
    if (doc.instanceCollection !== undefined) {
      const namePart = doc.instanceCollection.name
        ? ' ' + quoteScalar(doc.instanceCollection.name)
        : '';
      r.top(() => {
        r.block(`instances${namePart}`, () => {
          for (const inst of doc.instances) {
            r.member(() => writeInstanceBlock(r, inst));
          }
        });
      });
    } else if (doc.instances.length === 1) {
      r.top(() => writeInstanceBlock(r, doc.instances[0]!));
    } else {
      r.top(() => {
        r.block('instances', () => {
          for (const inst of doc.instances) {
            r.member(() => writeInstanceBlock(r, inst));
          }
        });
      });
    }
  }

  for (const node of doc.foreign) {
    r.top(() => {
      const raw = (node.raw ?? node.line ?? node.header ?? '').trim();
      for (const part of raw.split('\n')) {
        r.line(part);
      }
    });
  }

  return r.toString();
}

/** Format a single instance value in canonical form. */
export function formatLmlValue(
  value: LmlValue,
  level = 0,
  unit = '  ',
): string {
  void unit;
  const r = new Renderer();
  r.level = level;
  writeValueStatement(r, value);
  return r.lines.join('\n');
}

/** Convenience: format a single profile instance (for the migration lens). */
export function formatLmlInstance(inst: LmlInstance): string {
  const r = new Renderer();
  writeInstanceBlock(r, inst);
  return r.lines.join('\n');
}

/** The canonical prologue block a canonical Primmel document carries. */
export const LML_PROLOGUE = `lml "1.0"`;
export const LML_PROFILE_REQUIRE = `require "${PRIMMEL_PROFILE_ID}"`;
export const LML_PROFILE_NAMESPACE = `namespace primmel {
  uri "urn:primmel:vocab:"
  prefix primmel
}`;
void PRIMMEL_NAMESPACE_PREFIX;
