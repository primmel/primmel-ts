// ─────────────────────────────────────────────────────────────────────
// Canonical LML formatter (MN 115 clause 11).
//
// Deterministic, idempotent emission: the `lml "1.0"` prologue, profile
// requires first, the reserved `primmel` namespace first, LML core
// declarations, and profile instances in declaration order. Strings are
// double-quoted with only `\"` and `\\` escapes; two-space indentation;
// one trailing newline; no comments and no legacy keywords.
// ─────────────────────────────────────────────────────────────────────

import type {
  LmlAttribute,
  LmlDocument,
  LmlGenericMember,
  LmlInstance,
  LmlModelBlock,
  LmlNamespace,
  LmlTopLevelGeneric,
  LmlValue,
} from './types';
import {
  PRIMMEL_PROFILE_ID,
  PRIMMEL_NAMESPACE_PREFIX,
  profileClassAttributeOrder,
} from './profile-model';
import { normalizeLmlLine } from './parser';

const BARE_WORD = /^[A-Za-z0-9_]+$/;

/** Quote a string value: double quotes, escaping only `\` and `"`. */
export function quoteLmlValue(value: string): string {
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

/** A scalar key/name: bare when a simple word, otherwise quoted. */
export function quoteLmlName(name: string): string {
  return BARE_WORD.test(name) ? name : quoteLmlValue(name);
}

class Writer {
  lines: string[] = [];
  indent = 0;
  constructor(private unit = '  ') {}
  line(text = ''): void {
    this.lines.push(text === '' ? '' : this.unit.repeat(this.indent) + text);
  }
  pushRaw(text: string): void {
    for (const part of text.split('\n')) {
      this.line(part);
    }
  }
  blank(): void {
    if (this.lines.length > 0 && this.lines[this.lines.length - 1] !== '') {
      this.lines.push('');
    }
  }
  trimTrailingBlanks(): void {
    while (this.lines.length > 0 && this.lines[this.lines.length - 1] === '') {
      this.lines.pop();
    }
  }
  toString(): string {
    const out = this.lines.join('\n').replace(/\s+$/, '');
    return out.length === 0 ? '' : out + '\n';
  }
}

/** Render an LML value in canonical form. `level` is the indentation
 *  level of the line the value begins on (after `key = `). */
export function formatLmlValue(
  value: LmlValue,
  level: number,
  unit = '  ',
): string {
  switch (value.kind) {
    case 'string':
      return quoteLmlValue(value.value ?? '');
    case 'number':
      return value.value ?? '0';
    case 'boolean':
      return value.boolean ? 'true' : 'false';
    case 'null':
      return 'null';
    case 'reference':
      return `ref:(${value.value ?? ''})`;
    case 'range':
      return `${value.start ?? ''}..${value.end ?? ''}`;
    case 'raw':
      return value.value ?? '';
    case 'block': {
      const text = value.text ?? '';
      if (text === '') {
        return '{\n' + unit.repeat(level) + '}';
      }
      const inner = text
        .split('\n')
        .map(l => (l === '' ? '' : unit.repeat(level + 1) + l))
        .join('\n');
      return '{\n' + inner + '\n' + unit.repeat(level) + '}';
    }
    case 'map': {
      const entries = value.entries ?? [];
      if (entries.length === 0) {
        return '{}';
      }
      const rendered = entries.map(
        e => `${quoteLmlValue(e.key)}: ${formatLmlValue(e.value, level, unit)}`,
      );
      const inline = `{ ${rendered.join(', ')} }`;
      if (inline.length <= 80 && !inline.includes('\n')) {
        return inline;
      }
      const inner = entries
        .map(
          e =>
            unit.repeat(level + 1) +
            `${quoteLmlValue(e.key)}: ${formatLmlValue(e.value, level + 1, unit)}`,
        )
        .join(',\n');
      return '{\n' + inner + '\n' + unit.repeat(level) + '}';
    }
    case 'list': {
      const items = value.items ?? [];
      if (items.length === 0) {
        return '[ ]';
      }
      const allScalar = items.every(
        i =>
          i.kind !== 'instance' &&
          i.kind !== 'list' &&
          i.kind !== 'map' &&
          i.kind !== 'block',
      );
      if (allScalar) {
        const rendered = items.map(i => formatLmlValue(i, level, unit));
        const inline = `[ ${rendered.join(', ')} ]`;
        if (!inline.includes('\n')) {
          return inline;
        }
      }
      const inner = items
        .map(i => {
          const text = formatLmlValue(i, level + 1, unit);
          return text
            .split('\n')
            .map(l => (l === '' ? '' : unit.repeat(level + 1) + l))
            .join('\n');
        })
        .join('\n');
      return '[\n' + inner + '\n' + unit.repeat(level) + ']';
    }
    case 'instance':
      return formatInstanceInlineOrMulti(value.instance!, level, unit);
    default:
      return quoteLmlValue(String(value.value ?? ''));
  }
}

function attributeOrderFor(inst: LmlInstance): LmlAttribute[] {
  const order = profileClassAttributeOrder(inst.type);
  if (!order || order.length === 0 || inst.foreign) {
    return inst.attributes;
  }
  const byKey = new Map<string, LmlAttribute[]>();
  const extra: LmlAttribute[] = [];
  for (const a of inst.attributes) {
    if (a.key.startsWith('__')) {
      extra.push(a);
      continue;
    }
    const list = byKey.get(a.key) ?? [];
    list.push(a);
    byKey.set(a.key, list);
  }
  const out: LmlAttribute[] = [];
  for (const key of order) {
    const list = byKey.get(key);
    if (list) {
      out.push(...list);
      byKey.delete(key);
    }
  }
  for (const key of [...byKey.keys()].sort()) {
    out.push(...byKey.get(key)!);
  }
  out.push(...extra);
  return out;
}

function isSimpleInstance(inst: LmlInstance): boolean {
  const attrs = attributeOrderFor(inst);
  if (attrs.some(a => a.key.startsWith('__'))) {
    return false;
  }
  for (const a of attrs) {
    if (
      a.value.kind === 'instance' ||
      a.value.kind === 'list' ||
      a.value.kind === 'map' ||
      a.value.kind === 'block'
    ) {
      return false;
    }
  }
  const rendered =
    renderInstanceHeader(inst) + ' { ' + renderAttrsInline(inst, 0) + ' }';
  return rendered.length <= 100;
}

function renderInstanceHeader(inst: LmlInstance): string {
  const type = inst.type ? ` ${inst.type}` : '';
  if (inst.name !== undefined) {
    return `instance ${quoteLmlValue(inst.name)}${type}`;
  }
  return inst.type ? `instance ${inst.type}` : 'instance';
}

function renderAttrsInline(inst: LmlInstance, level: number): string {
  return attributeOrderFor(inst)
    .map(a => `${quoteLmlName(a.key)} = ${formatLmlValue(a.value, level)}`)
    .join(' ');
}

function formatInstanceInlineOrMulti(
  inst: LmlInstance,
  level: number,
  unit: string,
): string {
  if (isSimpleInstance(inst)) {
    const body = renderAttrsInline(inst, level);
    return body.length === 0
      ? `${renderInstanceHeader(inst)} { }`
      : `${renderInstanceHeader(inst)} { ${body} }`;
  }
  const w: Writer = new Writer(unit);
  w.indent = level;
  writeInstance(w, inst, true);
  return w.lines.join('\n');
}

function writeInstance(w: Writer, inst: LmlInstance, asValue: boolean): void {
  void asValue;
  const header = renderInstanceHeader(inst);
  const attrs = attributeOrderFor(inst);
  if (attrs.length === 0) {
    w.line(`${header} { }`);
    return;
  }
  w.line(`${header} {`);
  w.indent += 1;
  for (const a of attrs) {
    if (a.key === '__instance') {
      if (a.value.kind === 'instance' && a.value.instance) {
        writeInstance(w, a.value.instance, false);
      }
      continue;
    }
    if (a.key === '__raw') {
      w.line(a.value.value ?? '');
      continue;
    }
    if (a.value.kind === 'instance' && a.value.instance) {
      const child = a.value.instance;
      if (isSimpleInstance(child)) {
        w.line(
          `${quoteLmlName(a.key)} = ${renderInstanceHeader(child)} { ${renderAttrsInline(child, w.indent + 1)} }`,
        );
      } else {
        w.line(`${quoteLmlName(a.key)} = ${renderInstanceHeader(child)} {`);
        w.indent += 1;
        for (const ca of attributeOrderFor(child)) {
          writeAttribute(w, ca);
        }
        w.indent -= 1;
        w.line('}');
      }
      continue;
    }
    writeAttribute(w, a);
  }
  w.indent -= 1;
  w.line('}');
}

function writeValueStatement(w: Writer, value: LmlValue): void {
  if (value.kind === 'instance' && value.instance) {
    const child = value.instance;
    if (isSimpleInstance(child)) {
      w.line(
        `${renderInstanceHeader(child)} { ${renderAttrsInline(child, w.indent)} }`,
      );
    } else {
      writeInstance(w, child, false);
    }
    return;
  }
  if (value.kind === 'block') {
    const text = value.text ?? '';
    if (text === '') {
      w.line('{ }');
      return;
    }
    w.line('{');
    w.indent += 1;
    for (const l of text.split('\n')) {
      w.line(l);
    }
    w.indent -= 1;
    w.line('}');
    return;
  }
  if (value.kind === 'list') {
    const items = value.items ?? [];
    const hasComplex = items.some(
      i =>
        i.kind === 'instance' ||
        i.kind === 'list' ||
        i.kind === 'map' ||
        i.kind === 'block',
    );
    if (!hasComplex) {
      w.line(formatLmlValue(value, w.indent));
      return;
    }
    w.line('[');
    w.indent += 1;
    for (const item of items) {
      writeValueStatement(w, item);
    }
    w.indent -= 1;
    w.line(']');
    return;
  }
  w.line(formatLmlValue(value, w.indent));
}

function writeAttribute(w: Writer, a: LmlAttribute): void {
  if (a.key === '__instance') {
    if (a.value.kind === 'instance' && a.value.instance) {
      writeInstance(w, a.value.instance, false);
    }
    return;
  }
  if (a.key === '__raw') {
    w.line(a.value.value ?? '');
    return;
  }
  const key = quoteLmlName(a.key);
  if (a.value.kind === 'list') {
    const items = a.value.items ?? [];
    const hasComplex = items.some(
      i =>
        i.kind === 'instance' ||
        i.kind === 'list' ||
        i.kind === 'map' ||
        i.kind === 'block',
    );
    if (!hasComplex) {
      w.line(`${key} = ${formatLmlValue(a.value, w.indent)}`);
      return;
    }
    w.line(`${key} = [`);
    w.indent += 1;
    for (const item of items) {
      writeValueStatement(w, item);
    }
    w.indent -= 1;
    w.line(']');
    return;
  }
  if (a.value.kind === 'block') {
    const text = a.value.text ?? '';
    if (text === '') {
      w.line(`${key} { }`);
      return;
    }
    w.line(`${key} {`);
    w.indent += 1;
    for (const l of text.split('\n')) {
      w.line(l);
    }
    w.indent -= 1;
    w.line('}');
    return;
  }
  if (a.value.kind === 'instance' && a.value.instance) {
    const child = a.value.instance;
    if (isSimpleInstance(child)) {
      w.line(
        `${key} = ${renderInstanceHeader(child)} { ${renderAttrsInline(child, w.indent)} }`,
      );
    } else {
      w.line(`${key} = ${renderInstanceHeader(child)} {`);
      w.indent += 1;
      for (const ca of attributeOrderFor(child)) {
        writeAttribute(w, ca);
      }
      w.indent -= 1;
      w.line('}');
    }
    return;
  }
  w.line(`${key} = ${formatLmlValue(a.value, w.indent)}`);
}

function writeGenericMember(w: Writer, m: LmlGenericMember): void {
  if (m.kind === 'instance' && m.instance) {
    writeInstance(w, m.instance, false);
    return;
  }
  if (m.kind === 'definition') {
    if (
      m.text === 'definition' ||
      m.text === 'template' ||
      m.text === undefined
    ) {
      // block form
      const kw = m.keyword ?? 'definition';
      const text = m.definition ?? '';
      if (text === '') {
        w.line(`${kw} { }`);
        return;
      }
      w.line(`${kw} {`);
      w.indent += 1;
      for (const l of text.split('\n')) {
        w.line(l);
      }
      w.indent -= 1;
      w.line('}');
      return;
    }
    w.line(normalizeLmlLine(m.text));
    return;
  }
  if (m.kind === 'block') {
    const header = normalizeLmlLine(m.header ?? m.text ?? '');
    const inner = m.members ?? [];
    if (inner.length === 0) {
      w.line(`${header} { }`);
      return;
    }
    w.line(`${header} {`);
    w.indent += 1;
    for (let i = 0; i < inner.length; i++) {
      const child = inner[i]!;
      // blank line between block-level members inside models/classes
      // only for nested class/enum blocks; attributes stay adjacent
      writeGenericMember(w, child);
    }
    w.indent -= 1;
    w.line('}');
    return;
  }
  if (m.text) {
    w.line(normalizeLmlLine(m.text));
  }
}

function writeModelBlock(w: Writer, model: LmlModelBlock): void {
  const version = model.version
    ? ` version ${quoteLmlValue(model.version)}`
    : '';
  w.line(`models ${quoteLmlName(model.name)}${version} {`);
  w.indent += 1;
  for (let i = 0; i < model.members.length; i++) {
    if (i > 0) {
      // blank lines between class/enum blocks; attribute lines stay adjacent
      const prev = model.members[i - 1]!;
      const cur = model.members[i]!;
      if (prev.kind === 'block' && cur.kind === 'block') {
        w.blank();
      }
    }
    writeGenericMember(w, model.members[i]!);
  }
  w.indent -= 1;
  w.line('}');
}

function writeNamespace(w: Writer, ns: LmlNamespace): void {
  w.line(`namespace ${quoteLmlName(ns.name)} {`);
  w.indent += 1;
  if (ns.uri !== undefined) {
    w.line(`uri ${quoteLmlValue(ns.uri)}`);
  }
  if (ns.prefix !== undefined) {
    w.line(`prefix ${quoteLmlValue(ns.prefix)}`);
  }
  w.indent -= 1;
  w.line('}');
}

function writeTopLevelGeneric(w: Writer, decl: LmlTopLevelGeneric): void {
  if (decl.members) {
    w.line(`${normalizeLmlLine(decl.header)} {`);
    w.indent += 1;
    for (const m of decl.members) {
      writeGenericMember(w, m);
    }
    w.indent -= 1;
    w.line('}');
    return;
  }
  w.line(normalizeLmlLine(decl.line ?? decl.header));
}

/** Format a parsed or constructed canonical LML document. */
export function formatLmlDocument(doc: LmlDocument): string {
  const w = new Writer();
  const blocks: Array<() => void> = [];

  // Prologue
  const version = doc.lmlVersion ?? '1.0';
  blocks.push(() => {
    w.line(`lml ${quoteLmlValue(version)}`);
  });

  // Requires: profile requires first, then document requires in order
  const requires = [...doc.requires];
  requires.sort((a, b) => {
    const ap = a.startsWith('primmel/') ? 0 : 1;
    const bp = b.startsWith('primmel/') ? 0 : 1;
    return ap - bp;
  });
  if (requires.length > 0) {
    blocks.push(() => {
      for (const r of requires) {
        w.line(`require ${quoteLmlValue(r)}`);
      }
    });
  }

  // Namespaces: primmel first, then declaration order
  if (doc.namespaces.length > 0) {
    const ns = [...doc.namespaces];
    ns.sort((a, b) => {
      const ap =
        a.name === PRIMMEL_NAMESPACE_PREFIX ||
        a.prefix === PRIMMEL_NAMESPACE_PREFIX
          ? 0
          : 1;
      const bp =
        b.name === PRIMMEL_NAMESPACE_PREFIX ||
        b.prefix === PRIMMEL_NAMESPACE_PREFIX
          ? 0
          : 1;
      return ap - bp;
    });
    blocks.push(() => {
      ns.forEach((n, i) => {
        if (i > 0) {
          w.blank();
        }
        writeNamespace(w, n);
      });
    });
  }

  // Models
  for (const model of doc.models) {
    blocks.push(() => writeModelBlock(w, model));
  }

  // Other LML core declarations
  for (const decl of doc.declarations) {
    blocks.push(() => writeTopLevelGeneric(w, decl));
  }

  // Profile instances (and foreign-profile instances)
  for (const inst of doc.instances) {
    blocks.push(() => writeInstance(w, inst, false));
  }

  // Preserved foreign top-level nodes (not profile instances)
  for (const node of doc.foreign) {
    blocks.push(() => {
      const raw = node.raw ?? node.line ?? node.header;
      w.pushRaw(raw.trim());
    });
  }

  for (let i = 0; i < blocks.length; i++) {
    if (i > 0) {
      w.blank();
    }
    blocks[i]!();
  }
  return w.toString();
}

/** Convenience: format a single profile instance (for the migration lens). */
export function formatLmlInstance(inst: LmlInstance): string {
  const w = new Writer();
  writeInstance(w, inst, false);
  return w.lines.join('\n');
}

/** The canonical prologue block a canonical Primmel document carries. */
export const LML_PROLOGUE = `lml "1.0"`;
export const LML_PROFILE_REQUIRE = `require "${PRIMMEL_PROFILE_ID}"`;
export const LML_PROFILE_NAMESPACE = `namespace primmel {
  uri "urn:primmel:vocab:"
  prefix "primmel"
}`;
