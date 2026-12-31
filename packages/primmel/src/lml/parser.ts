// ─────────────────────────────────────────────────────────────────────
// Canonical LML 1.0 parser (LutaML Model Language, RS 3001/RS 3010).
//
// A recursive-descent parser for the canonical LML surface: the `lml`
// prologue, `require`, `namespace`, `models`/`package` blocks with their
// LML core members, and the `instance` / `instances` declarations of
// profile classes (and preserved foreign-profile nodes). Source spans
// are retained on every node; foreign-profile nodes keep their full
// attribute tree and verbatim source.
// ─────────────────────────────────────────────────────────────────────

import type {
  LmlAttribute,
  LmlAttributeDecl,
  LmlCanonicalModel,
  LmlClassDecl,
  LmlDiagnostic,
  LmlDocument,
  LmlEnumDecl,
  LmlEnumValueDecl,
  LmlGenericMember,
  LmlInstance,
  LmlMappingDecl,
  LmlMappingRuleDecl,
  LmlModelBlock,
  LmlNamespace,
  LmlPackageDecl,
  LmlSpan,
  LmlTopLevelGeneric,
  LmlValue,
} from './types';
import { LEGACY_TOP_LEVEL_KEYWORDS } from './legacy-keywords';

interface Tok {
  type: 'word' | 'string' | 'punct' | 'newline';
  value: string;
  raw: string;
  start: number;
  end: number;
  line: number;
  column: number;
}

const PUNCT = new Set(['{', '}', '[', ']', '(', ')', '=', ',', ';']);

class LineIndex {
  private starts: number[] = [0];
  constructor(private src: string) {
    for (let i = 0; i < src.length; i++) {
      if (src[i] === '\n') {
        this.starts.push(i + 1);
      }
    }
  }
  lineCol(offset: number): { line: number; column: number } {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid]! <= offset) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return { line: lo + 1, column: offset - this.starts[lo]! + 1 };
  }
}

function tokenize(src: string): { tokens: Tok[]; lines: LineIndex } {
  const lines = new LineIndex(src);
  const tokens: Tok[] = [];
  let i = 0;
  const push = (
    type: Tok['type'],
    value: string,
    raw: string,
    start: number,
    end: number,
  ): void => {
    const lc = lines.lineCol(start);
    tokens.push({
      type,
      value,
      raw,
      start,
      end,
      line: lc.line,
      column: lc.column,
    });
  };
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '\n' || ch === '\r') {
      const start = i;
      if (ch === '\r' && src[i + 1] === '\n') {
        i += 2;
      } else {
        i += 1;
      }
      push('newline', '\n', src.slice(start, i), start, i);
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      i += 1;
      continue;
    }
    // comments (// and /* */)
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n' && src[i] !== '\r') {
        i += 1;
      }
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        i += 1;
      }
      i = Math.min(src.length, i + 2);
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i += 1;
      let value = '';
      while (i < src.length) {
        const c = src[i]!;
        if (c === '\\' && i + 1 < src.length) {
          const n = src[i + 1]!;
          if (n === quote || n === '\\') {
            value += n;
            i += 2;
            continue;
          }
          value += c;
          i += 1;
          continue;
        }
        if (c === quote) {
          i += 1;
          break;
        }
        value += c;
        i += 1;
      }
      push('string', value, src.slice(start, i), start, i);
      continue;
    }
    if (PUNCT.has(ch)) {
      push('punct', ch, ch, i, i + 1);
      i += 1;
      continue;
    }
    // a word: until whitespace, delimiter, quote, or comment start
    const start = i;
    while (i < src.length) {
      const c = src[i]!;
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || PUNCT.has(c)) {
        break;
      }
      if (c === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) {
        break;
      }
      i += 1;
    }
    if (i === start) {
      // an unexpected character: consume one
      i += 1;
    }
    const raw = src.slice(start, i);
    push('word', raw, raw, start, i);
  }
  return { tokens, lines };
}

/** Collapse runs of whitespace outside strings to a single space. */
export function normalizeLmlLine(text: string): string {
  let out = '';
  let quote: string | null = null;
  let pendingSpace = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      out += c;
      if (c === '\\' && i + 1 < text.length) {
        out += text[++i]!;
      } else if (c === quote) {
        quote = null;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      if (pendingSpace && out.length > 0) {
        out += ' ';
      }
      pendingSpace = false;
      quote = c;
      out += c;
      continue;
    }
    if (/\s/.test(c)) {
      pendingSpace = true;
      continue;
    }
    if (pendingSpace && out.length > 0) {
      out += ' ';
    }
    pendingSpace = false;
    out += c;
  }
  return out.trim();
}

export interface ParseLmlOptions {
  file?: string;
  /** Strict mode: legacy top-level keywords in a canonical document are errors. */
  strict?: boolean;
}

export class LmlParseError extends Error {
  constructor(
    message: string,
    public span: LmlSpan,
    public code = 'PRFL-PARSE',
  ) {
    super(message);
  }
}

export function isCanonicalLmlSource(source: string): boolean {
  // strip leading comments/whitespace and look for the lml prologue
  let i = 0;
  for (;;) {
    while (i < source.length && /\s/.test(source[i]!)) {
      i++;
    }
    if (source.startsWith('//', i)) {
      while (i < source.length && source[i] !== '\n') {
        i++;
      }
      continue;
    }
    if (source.startsWith('/*', i)) {
      const end = source.indexOf('*/', i + 2);
      i = end < 0 ? source.length : end + 2;
      continue;
    }
    break;
  }
  if (/^lml\s+["']/.test(source.slice(i))) {
    return true;
  }
  if (/^require\s+["']primmel\//.test(source.slice(i))) {
    return true;
  }
  if (/^namespace\s+primmel\b/.test(source.slice(i))) {
    return true;
  }
  return false;
}

class LmlParser {
  private tokens: Tok[];
  private pos = 0;
  private lines: LineIndex;
  private diagnostics: LmlDiagnostic[] = [];
  private src: string;
  private file?: string;
  private canonical: LmlCanonicalModel = {
    packages: [],
    classes: [],
    enums: [],
    mappings: [],
    others: [],
  };

  constructor(src: string, options: ParseLmlOptions) {
    this.src = src;
    this.file = options.file;
    const { tokens, lines } = tokenize(src);
    this.tokens = tokens;
    this.lines = lines;
  }

  span(startTok: Tok, endOffset?: number): LmlSpan {
    const end = endOffset ?? startTok.end;
    const endLc = this.lines.lineCol(Math.max(0, end - 1));
    return {
      ...(this.file !== undefined ? { file: this.file } : {}),
      line: startTok.line,
      column: startTok.column,
      offset: startTok.start,
      length: end - startTok.start,
      endOffset: end,
      endLine: endLc.line,
      endColumn: endLc.column,
    };
  }

  private peek(skipNewlines = false): Tok | undefined {
    let i = this.pos;
    if (skipNewlines) {
      while (this.tokens[i]?.type === 'newline') {
        i++;
      }
    }
    return this.tokens[i];
  }

  private next(): Tok | undefined {
    return this.tokens[this.pos++];
  }

  private skipNewlines(): void {
    while (this.tokens[this.pos]?.type === 'newline') {
      this.pos++;
    }
  }

  private atPunct(p: string): boolean {
    const t = this.tokens[this.pos];
    return t?.type === 'punct' && t.value === p;
  }

  private atWord(w: string): boolean {
    const t = this.tokens[this.pos];
    return t?.type === 'word' && t.value === w;
  }

  private expectPunct(p: string): Tok {
    const t = this.next();
    if (!t || t.type !== 'punct' || t.value !== p) {
      throw new LmlParseError(
        `expected "${p}", got ${t ? JSON.stringify(t.value) : 'end of input'}`,
        this.span(t ?? this.tokens[this.pos - 1] ?? this.lastTok()),
      );
    }
    return t;
  }

  private lastTok(): Tok {
    return (
      this.tokens[Math.max(0, this.pos - 1)] ?? {
        type: 'word',
        value: '',
        raw: '',
        start: 0,
        end: 0,
        line: 1,
        column: 1,
      }
    );
  }

  /** Raw source from start offset to the current token's start. */
  private rawBetween(start: number, end: number): string {
    return this.src.slice(start, end);
  }

  parseDocument(): LmlDocument {
    const doc: LmlDocument = {
      requires: [],
      namespaces: [],
      models: [],
      declarations: [],
      instances: [],
      foreign: [],
      diagnostics: this.diagnostics,
      sourceForm: 'canonical',
      span: { line: 1, column: 1, offset: 0 },
      rawSource: this.src,
    };
    this.skipNewlines();
    // optional prologue
    if (this.atWord('lml')) {
      const kw = this.next()!;
      const ver = this.peek(true);
      if (ver?.type === 'string') {
        this.next();
        // skip any newlines skipped by peek(true)
        while (this.tokens[this.pos]?.type === 'newline') {
          this.pos++;
        }
        doc.lmlVersion = ver.value;
      } else {
        throw new LmlParseError(
          'lml prologue expects a quoted version string',
          this.span(kw),
        );
      }
    }
    for (;;) {
      this.skipNewlines();
      const t = this.peek();
      if (!t) {
        break;
      }
      if (t.type === 'word') {
        switch (t.value) {
          case 'require':
            this.parseRequire(doc);
            continue;
          case 'namespace':
            doc.namespaces.push(this.parseNamespace());
            continue;
          case 'models':
            this.parseModelsCanonical(doc);
            continue;
          case 'package': {
            // canonical LML `package Name { ... }` vs legacy manifest `package { ... }`
            const after = this.tokens[this.pos + 1];
            if (after?.type === 'punct' && after.value === '{') {
              this.parseLegacyTopLevel(doc, true);
            } else {
              this.canonical.packages.push(this.parsePackageDecl());
            }
            continue;
          }
          case 'instance':
            doc.instances.push(this.parseInstance());
            continue;
          case 'instances':
            this.parseInstancesBlock(doc);
            continue;
          case 'class':
          case 'enum':
          case 'mapping': {
            if (t.value === 'class') {
              this.canonical.classes.push(this.parseClassDecl());
            } else if (t.value === 'enum') {
              this.canonical.enums.push(this.parseEnumDecl());
            } else {
              this.canonical.mappings.push(this.parseMappingDecl());
            }
            continue;
          }
          case 'data_type':
          case 'primitive':
          case 'view':
          case 'string_format':
          case 'association':
          case 'include':
          case 'diagram': {
            const decl = this.parseGenericTopLevel();
            this.canonical.others.push(decl);
            continue;
          }
          default:
            break;
        }
        // `Type "name" { ... }` LML class-instance shorthand (a qualified type)
        if (
          this.tokens[this.pos + 1]?.type === 'string' &&
          this.tokens[this.pos + 2]?.type === 'punct' &&
          this.tokens[this.pos + 2]!.value === '{' &&
          (t.value.includes('::') || /^[A-Z]/.test(t.value))
        ) {
          doc.instances.push(this.parseInstance());
          continue;
        }
        if (LEGACY_TOP_LEVEL_KEYWORDS.has(t.value)) {
          this.parseLegacyTopLevel(doc, true);
          continue;
        }
      }
      // unknown top-level construct: preserve raw (foreign-profile node)
      doc.foreign.push(this.parseUnknownTopLevel());
    }
    doc.span = {
      ...(this.file !== undefined ? { file: this.file } : {}),
      line: 1,
      column: 1,
      offset: 0,
      endOffset: this.src.length,
      endLine: this.lines.lineCol(this.src.length).line,
      endColumn: this.lines.lineCol(this.src.length).column,
    };
    doc.canonical = this.canonical;
    doc.models = this.legacyModelViews(doc.canonical, doc.span);
    doc.declarations = [
      ...this.legacyDeclarationViews(doc.canonical, doc.span),
      ...doc.declarations,
    ];
    return doc;
  }

  // ── structured canonical model parsing (RS 3001 canonical form) ────

  /** Scan declaration header tokens until `{` (consumed), newline, or `}`. */
  private scanHeader(): { tokens: Tok[]; hasBlock: boolean } {
    const out: Tok[] = [];
    while (this.pos < this.tokens.length) {
      const t = this.tokens[this.pos]!;
      if (t.type === 'newline') {
        return { tokens: out, hasBlock: false };
      }
      if (t.type === 'punct' && t.value === '{') {
        this.pos++;
        return { tokens: out, hasBlock: true };
      }
      if (t.type === 'punct' && t.value === '}') {
        return { tokens: out, hasBlock: false };
      }
      out.push(t);
      this.pos++;
    }
    return { tokens: out, hasBlock: false };
  }

  /** Read the remaining tokens on the current line (not the newline). */
  private readLineTokens(): Tok[] {
    const out: Tok[] = [];
    while (this.pos < this.tokens.length) {
      const t = this.tokens[this.pos]!;
      if (t.type === 'newline') {
        break;
      }
      if (t.type === 'punct' && t.value === '}') {
        break;
      }
      out.push(t);
      this.pos++;
    }
    return out;
  }

  /** Read tokens (including newlines) until the matching `}`; consumes it. */
  private readBracedTokens(open: Tok): Tok[] {
    const out: Tok[] = [];
    let depth = 1;
    while (this.pos < this.tokens.length) {
      const t = this.next()!;
      if (t.type === 'punct' && t.value === '{') {
        depth++;
      } else if (t.type === 'punct' && t.value === '}') {
        depth--;
        if (depth === 0) {
          return out;
        }
      }
      out.push(t);
    }
    throw new LmlParseError('unterminated block', this.span(open));
  }

  private parseModelsCanonical(doc: LmlDocument): void {
    const kw = this.next()!; // models
    const { tokens, hasBlock } = this.scanHeader();
    if (!hasBlock || tokens.length === 0) {
      throw new LmlParseError('models needs a name and a block', this.span(kw));
    }
    const name = tokens[0]!.value;
    let version: string | undefined;
    if (tokens.length > 1) {
      if (
        tokens.length >= 3 &&
        tokens[1]!.raw === 'version' &&
        tokens[2]!.type === 'string'
      ) {
        version = tokens[2]!.value;
      }
    }
    this.canonical.model = {
      name,
      ...(version !== undefined ? { version } : {}),
      span: this.span(kw),
    };
    this.parseModelMembersInto(doc, this.canonical);
  }

  private parseModelMembersInto(
    doc: LmlDocument,
    target: LmlCanonicalModel,
  ): void {
    for (;;) {
      this.skipNewlines();
      const t = this.peek();
      if (!t) {
        throw new LmlParseError(
          'unterminated models block',
          this.span(this.lastTok()),
        );
      }
      if (t.type === 'punct' && t.value === '}') {
        this.next();
        return;
      }
      if (t.type !== 'word') {
        // preserve an unknown member as a foreign-line declaration
        this.skipUnknownMember();
        continue;
      }
      switch (t.value) {
        case 'namespace':
          doc.namespaces.push(this.parseNamespace());
          continue;
        case 'class':
          target.classes.push(this.parseClassDecl());
          continue;
        case 'enum':
          target.enums.push(this.parseEnumDecl());
          continue;
        case 'mapping':
          target.mappings.push(this.parseMappingDecl());
          continue;
        case 'package':
          target.packages.push(this.parsePackageDecl());
          continue;
        default: {
          if (LEGACY_TOP_LEVEL_KEYWORDS.has(t.value)) {
            this.parseLegacyTopLevel(doc, true);
            continue;
          }
          target.others.push(this.parseGenericTopLevel());
          continue;
        }
      }
    }
  }

  private skipUnknownMember(): void {
    const t = this.peek();
    if (!t) {
      return;
    }
    if (t.type === 'word') {
      const { hasBlock } = this.scanHeader();
      if (hasBlock) {
        const open = this.tokens[this.pos - 1]!;
        this.readBracedTokens(open);
      }
      return;
    }
    this.next();
  }

  private parsePackageDecl(): LmlPackageDecl {
    const kw = this.next()!; // package
    const { tokens, hasBlock } = this.scanHeader();
    if (!hasBlock || tokens.length === 0) {
      throw new LmlParseError(
        'package needs a name and a block',
        this.span(kw),
      );
    }
    const name = tokens[0]!.value;
    const decl: LmlPackageDecl = {
      name,
      classes: [],
      enums: [],
      packages: [],
      span: this.span(kw),
    };
    for (;;) {
      this.skipNewlines();
      const t = this.peek();
      if (!t) {
        throw new LmlParseError('unterminated package block', this.span(kw));
      }
      if (t.type === 'punct' && t.value === '}') {
        this.next();
        break;
      }
      if (t.type === 'word') {
        if (t.value === 'class') {
          decl.classes.push(this.parseClassDecl());
          continue;
        }
        if (t.value === 'enum') {
          decl.enums.push(this.parseEnumDecl());
          continue;
        }
        if (t.value === 'package') {
          decl.packages.push(this.parsePackageDecl());
          continue;
        }
      }
      this.skipUnknownMember();
    }
    decl.span = this.span(kw, this.lastTok().end);
    return decl;
  }

  private parseClassDecl(): LmlClassDecl {
    const kw = this.next()!; // class
    const { tokens, hasBlock } = this.scanHeader();
    if (!hasBlock || tokens.length === 0) {
      throw new LmlParseError('class needs a name and a block', this.span(kw));
    }
    const first = tokens[0]!;
    const name = first.type === 'string' ? first.value : first.raw;
    const suffix = tokens
      .slice(1)
      .map(t => (t.type === 'string' ? t.value : t.raw))
      .join(' ');
    const decl: LmlClassDecl = {
      name,
      ...(suffix !== '' ? { suffix } : {}),
      attributes: [],
      mappings: [],
      span: this.span(kw),
    };
    for (;;) {
      this.skipNewlines();
      const t = this.peek();
      if (!t) {
        throw new LmlParseError('unterminated class block', this.span(kw));
      }
      if (t.type === 'punct' && t.value === '}') {
        this.next();
        break;
      }
      if (t.type === 'word' && t.value === 'definition') {
        this.next();
        decl.definition = this.parseDefinitionText();
        continue;
      }
      if (t.type === 'word' && t.value === 'attribute') {
        decl.attributes.push(this.parseAttributeDecl());
        continue;
      }
      if (t.type === 'word' && t.value === 'mapping') {
        decl.mappings.push(this.parseMappingDecl());
        continue;
      }
      this.skipUnknownMember();
    }
    decl.span = this.span(kw, this.lastTok().end);
    return decl;
  }

  private parseDefinitionText(): string {
    if (this.atPunct('{')) {
      const open = this.next()!;
      return this.readBlockText(open);
    }
    let parts = this.readLineTokens();
    if (
      parts[0] &&
      ((parts[0].type === 'punct' &&
        (parts[0].value === '=' || parts[0].value === ':')) ||
        (parts[0].type === 'word' &&
          (parts[0].raw === ':' || parts[0].raw === '=')))
    ) {
      parts = parts.slice(1);
    }
    if (parts.length === 0) {
      return '';
    }
    if (parts.length === 1 && parts[0]!.type === 'string') {
      return parts[0]!.value;
    }
    return parts.map(p => (p.type === 'string' ? p.value : p.raw)).join(' ');
  }

  private parseAttributeDecl(): LmlAttributeDecl {
    const kw = this.next()!; // attribute
    const { tokens, hasBlock } = this.scanHeader();
    const meaningful = tokens.filter(
      t => !(t.type === 'punct' && t.value === ','),
    );
    if (meaningful.length === 0) {
      throw new LmlParseError('attribute needs a name', this.span(kw));
    }
    const nameTok = meaningful[0]!;
    const name = nameTok.type === 'string' ? nameTok.value : nameTok.raw;
    let type: string | undefined;
    if (meaningful[1]) {
      type =
        meaningful[1]!.type === 'string'
          ? meaningful[1]!.value
          : meaningful[1]!.raw;
    }
    const attr: LmlAttributeDecl = {
      name,
      ...(type !== undefined ? { type } : {}),
      properties: [],
      hasBlock,
      span: this.span(kw),
    };
    if (hasBlock) {
      this.parseAttributeBlockMembers(attr, kw);
    }
    attr.span = this.span(kw, this.lastTok().end);
    return attr;
  }

  private parseAttributeBlockMembers(attr: LmlAttributeDecl, kw: Tok): void {
    for (;;) {
      this.skipNewlines();
      const t = this.peek();
      if (!t) {
        throw new LmlParseError('unterminated attribute block', this.span(kw));
      }
      if (t.type === 'punct' && t.value === '}') {
        this.next();
        return;
      }
      if (t.type !== 'word' && t.type !== 'string') {
        this.skipUnknownMember();
        continue;
      }
      const keyTok = this.next()!;
      let key = keyTok.type === 'string' ? keyTok.value : keyTok.raw;
      let keyColonAttached = false;
      if (keyTok.type === 'word' && key.endsWith(':') && key.length > 1) {
        key = key.slice(0, -1);
        keyColonAttached = true;
      }
      if (key === 'values') {
        const save = this.pos;
        let sawSep = keyColonAttached;
        if (this.atPunct('=')) {
          this.next();
          sawSep = true;
        } else if (
          this.peek()?.type === 'word' &&
          (this.peek()!.raw === ':' || this.peek()!.raw === '=')
        ) {
          this.next();
          sawSep = true;
        }
        if (this.atPunct('{')) {
          const open = this.next()!;
          const inner = this.readBracedTokens(open);
          attr.values = this.parseValueSetTokens(inner);
          continue;
        }
        this.pos = save;
        if (!sawSep) {
          // fall through to property/value handling
        }
      }
      let line = this.readLineTokens();
      if (
        line[0] &&
        ((line[0]!.type === 'punct' &&
          (line[0]!.value === '=' || line[0]!.value === ':')) ||
          (line[0]!.type === 'word' &&
            (line[0]!.raw === ':' || line[0]!.raw === '=')))
      ) {
        line = line.slice(1);
      }
      if (key === 'type') {
        const v = line[0];
        if (v) {
          attr.type = v.type === 'string' ? v.value : v.raw;
        }
        continue;
      }
      if (key === 'cardinality') {
        const v = line[0];
        if (v) {
          attr.cardinality = v.type === 'string' ? v.value : v.raw;
        }
        continue;
      }
      if (key === 'pattern') {
        let raw = line.map(t => t.raw).join('');
        if (raw.startsWith('/') && raw.endsWith('/') && raw.length >= 2) {
          raw = raw.slice(1, -1);
        }
        attr.pattern = raw;
        continue;
      }
      if (key === 'default') {
        attr.default = this.parseDataValueTokens(line);
        continue;
      }
      attr.properties.push({
        key,
        value: this.parseDataValueTokens(line),
      });
    }
  }

  private parseValueSetTokens(tokens: Tok[]): string[] {
    const values: string[] = [];
    for (const t of tokens) {
      if (t.type === 'newline') {
        continue;
      }
      if (t.type === 'punct' && t.value === ',') {
        continue;
      }
      values.push(t.type === 'string' ? t.value : t.raw);
    }
    return values;
  }

  private parseEnumDecl(): LmlEnumDecl {
    const kw = this.next()!; // enum
    const { tokens, hasBlock } = this.scanHeader();
    if (!hasBlock || tokens.length === 0) {
      throw new LmlParseError('enum needs a name and a block', this.span(kw));
    }
    const first = tokens[0]!;
    const name = first.type === 'string' ? first.value : first.raw;
    const suffix = tokens
      .slice(1)
      .map(t => (t.type === 'string' ? t.value : t.raw))
      .join(' ');
    const decl: LmlEnumDecl = {
      name,
      ...(suffix !== '' ? { suffix } : {}),
      values: [],
      span: this.span(kw),
    };
    for (;;) {
      this.skipNewlines();
      const t = this.peek();
      if (!t) {
        throw new LmlParseError('unterminated enum block', this.span(kw));
      }
      if (t.type === 'punct' && t.value === '}') {
        this.next();
        break;
      }
      if (t.type === 'word' && t.value === 'definition') {
        this.next();
        decl.definition = this.parseDefinitionText();
        continue;
      }
      if (t.type === 'word' && t.value === 'value') {
        const vkw = this.next()!;
        const vh = this.scanHeader();
        if (vh.tokens.length === 0) {
          this.skipUnknownMember();
          continue;
        }
        const nameTok = vh.tokens[0]!;
        const vname = nameTok.type === 'string' ? nameTok.value : nameTok.raw;
        const val: LmlEnumValueDecl = {
          name: vname,
          hasBlock: vh.hasBlock,
          span: this.span(vkw),
        };
        if (vh.hasBlock) {
          for (;;) {
            this.skipNewlines();
            const vt = this.peek();
            if (!vt) {
              throw new LmlParseError(
                'unterminated value block',
                this.span(vkw),
              );
            }
            if (vt.type === 'punct' && vt.value === '}') {
              this.next();
              break;
            }
            if (vt.type === 'word' && vt.value === 'definition') {
              this.next();
              val.definition = this.parseDefinitionText();
              continue;
            }
            this.skipUnknownMember();
          }
        }
        val.span = this.span(vkw, this.lastTok().end);
        decl.values.push(val);
        continue;
      }
      this.skipUnknownMember();
    }
    decl.span = this.span(kw, this.lastTok().end);
    return decl;
  }

  private parseMappingDecl(): LmlMappingDecl {
    const kw = this.next()!; // mapping
    const { tokens, hasBlock } = this.scanHeader();
    if (!hasBlock || tokens.length === 0) {
      throw new LmlParseError(
        'mapping needs a format and a block',
        this.span(kw),
      );
    }
    const format = tokens[0]!.value;
    const target =
      tokens.length > 1
        ? tokens[1]!.type === 'string'
          ? tokens[1]!.value
          : tokens[1]!.raw
        : undefined;
    const decl: LmlMappingDecl = {
      format,
      ...(target !== undefined ? { target } : {}),
      rules: [],
      span: this.span(kw),
    };
    for (;;) {
      this.skipNewlines();
      const t = this.peek();
      if (!t) {
        throw new LmlParseError('unterminated mapping block', this.span(kw));
      }
      if (t.type === 'punct' && t.value === '}') {
        this.next();
        break;
      }
      const line = this.readLineTokens();
      if (line.length === 0) {
        continue;
      }
      const rule = this.parseMappingRule(line, kw);
      decl.rules.push(rule);
    }
    decl.span = this.span(kw, this.lastTok().end);
    return decl;
  }

  private parseMappingRule(line: Tok[], kw: Tok): LmlMappingRuleDecl {
    const first = line[0]!;
    const span = this.span(first, line[line.length - 1]!.end);
    if (first.raw === 'map') {
      const rest = line.slice(1).filter(t => {
        if (t.type === 'punct' && t.value === ',') {
          return false;
        }
        return t.raw !== 'to:' && t.raw !== 'to';
      });
      if (rest.length === 1) {
        return {
          kind: 'map',
          field: rest[0]!.type === 'string' ? rest[0]!.value : rest[0]!.raw,
          span,
        };
      }
      if (rest.length >= 2) {
        return {
          kind: 'map',
          wire: rest[0]!.type === 'string' ? rest[0]!.value : rest[0]!.raw,
          field: rest[1]!.type === 'string' ? rest[1]!.value : rest[1]!.raw,
          span,
        };
      }
    }
    void kw;
    return {
      kind: 'raw',
      raw: line.map(t => t.raw).join(' '),
      span,
    };
  }

  private parseDataValueTokens(tokens: Tok[]): LmlValue {
    const clean = tokens.filter(t => t.type !== 'newline');
    if (clean.length === 0) {
      return { kind: 'null' };
    }
    const { value } = this.readDataValueTokens(clean, 0);
    return value;
  }

  private readDataValueTokens(
    tokens: Tok[],
    pos: number,
  ): { value: LmlValue; next: number } {
    const token = tokens[pos];
    if (!token) {
      return { value: { kind: 'null' }, next: pos };
    }
    if (token.type === 'string') {
      return {
        value: { kind: 'string', value: token.value, span: this.span(token) },
        next: pos + 1,
      };
    }
    if (token.type === 'punct' && token.value === '[') {
      pos += 1;
      const items: LmlValue[] = [];
      while (pos < tokens.length && tokens[pos]!.raw !== ']') {
        if (tokens[pos]!.raw === ',') {
          pos += 1;
          continue;
        }
        const r = this.readDataValueTokens(tokens, pos);
        items.push(r.value);
        pos = r.next;
      }
      if (pos < tokens.length && tokens[pos]!.raw === ']') {
        pos += 1;
      }
      return {
        value: { kind: 'list', items, span: this.span(token) },
        next: pos,
      };
    }
    if (token.type === 'word') {
      if (token.raw === 'ref:' || token.raw === 'reference:') {
        let p = pos + 1;
        if (
          tokens[p] &&
          tokens[p]!.type === 'punct' &&
          tokens[p]!.value === '('
        ) {
          p += 1;
          const parts: string[] = [];
          while (p < tokens.length && tokens[p]!.raw !== ')') {
            parts.push(tokens[p]!.raw);
            p += 1;
          }
          if (p < tokens.length) {
            p += 1;
          }
          return {
            value: {
              kind: 'reference',
              value: parts.join(''),
              span: this.span(token),
            },
            next: p,
          };
        }
      }
      if (token.raw === 'null') {
        return {
          value: { kind: 'null', value: 'null', span: this.span(token) },
          next: pos + 1,
        };
      }
      if (token.raw === 'true' || token.raw === 'false') {
        return {
          value: {
            kind: 'boolean',
            boolean: token.raw === 'true',
            value: token.raw,
            span: this.span(token),
          },
          next: pos + 1,
        };
      }
      const m = /^-?(?:[0-9]+(?:\.[0-9]+)?)(?:[eE][+-]?[0-9]+)?$/.exec(
        token.raw,
      );
      if (m) {
        return {
          value: { kind: 'number', value: token.raw, span: this.span(token) },
          next: pos + 1,
        };
      }
      return {
        value: { kind: 'string', value: token.raw, span: this.span(token) },
        next: pos + 1,
      };
    }
    return {
      value: { kind: 'raw', value: token.raw, span: this.span(token) },
      next: pos + 1,
    };
  }

  // ── legacy generic views derived from the structured model ──────────

  private legacyModelViews(
    canon: LmlCanonicalModel,
    span: LmlSpan,
  ): LmlModelBlock[] {
    if (!canon.model) {
      return [];
    }
    const members: LmlGenericMember[] = [
      ...canon.classes.map(c => this.classToGeneric(c)),
      ...canon.enums.map(e => this.enumToGeneric(e)),
      ...canon.packages.map(p => this.packageToGeneric(p)),
      ...canon.mappings.map(m => this.mappingToGeneric(m)),
    ];
    return [
      {
        name: canon.model.name,
        ...(canon.model.version !== undefined
          ? { version: canon.model.version }
          : {}),
        members,
        span: canon.model.span ?? span,
      },
    ];
  }

  private legacyDeclarationViews(
    canon: LmlCanonicalModel,
    span: LmlSpan,
  ): LmlTopLevelGeneric[] {
    if (canon.model) {
      return [...canon.others];
    }
    const out: LmlTopLevelGeneric[] = [];
    for (const p of canon.packages) {
      out.push({
        keyword: 'package',
        header: `package ${p.name}`,
        members: this.packageMembersToGeneric(p),
        span: p.span,
      });
    }
    for (const c of canon.classes) {
      out.push({
        keyword: 'class',
        header: `class ${c.name}${c.suffix ? ' ' + c.suffix : ''}`,
        members: this.classMembersToGeneric(c),
        span: c.span,
      });
    }
    for (const e of canon.enums) {
      out.push({
        keyword: 'enum',
        header: `enum ${e.name}${e.suffix ? ' ' + e.suffix : ''}`,
        members: this.enumMembersToGeneric(e),
        span: e.span,
      });
    }
    for (const m of canon.mappings) {
      const g = this.mappingToGeneric(m);
      out.push({
        keyword: 'mapping',
        header: g.header ?? `mapping ${m.format}`,
        ...(g.members ? { members: g.members } : {}),
        span: m.span,
      });
    }
    out.push(...canon.others);
    void span;
    return out;
  }

  private classToGeneric(c: LmlClassDecl): LmlGenericMember {
    return {
      kind: 'block',
      header: `class ${c.name}${c.suffix ? ' ' + c.suffix : ''}`,
      text: `class ${c.name}${c.suffix ? ' ' + c.suffix : ''}`,
      keyword: 'class',
      members: this.classMembersToGeneric(c),
      span: c.span,
    };
  }

  private classMembersToGeneric(c: LmlClassDecl): LmlGenericMember[] {
    const members: LmlGenericMember[] = [];
    if (c.definition !== undefined) {
      members.push({
        kind: 'definition',
        text: `definition ${JSON.stringify(c.definition)}`,
        keyword: 'definition',
        definition: c.definition,
        span: c.span,
      });
    }
    for (const a of c.attributes) {
      members.push(this.attributeToGeneric(a));
    }
    for (const m of c.mappings) {
      members.push(this.mappingToGeneric(m));
    }
    return members;
  }

  private attributeToGeneric(a: LmlAttributeDecl): LmlGenericMember {
    const header = `attribute ${a.name}${a.type !== undefined ? ', ' + a.type : ''}`;
    const members: LmlGenericMember[] = [];
    if (a.cardinality !== undefined) {
      members.push({
        kind: 'line',
        text: `cardinality ${a.cardinality}`,
        keyword: 'cardinality',
        span: a.span,
      });
    }
    if (a.pattern !== undefined) {
      members.push({
        kind: 'line',
        text: `pattern /${a.pattern}/`,
        keyword: 'pattern',
        span: a.span,
      });
    }
    for (const p of a.properties) {
      if (p.key === 'definition' && p.value.kind === 'string') {
        const text = p.value.value ?? '';
        members.push({
          kind: 'definition',
          text: `definition ${JSON.stringify(text)}`,
          keyword: 'definition',
          definition: text,
          span: a.span,
        });
      } else if (p.value.kind === 'string') {
        members.push({
          kind: 'line',
          text: `${p.key} ${p.value.value ?? ''}`,
          keyword: p.key,
          span: a.span,
        });
      } else {
        members.push({
          kind: 'line',
          text: `${p.key} = ${this.legacyValueText(p.value)}`,
          keyword: p.key,
          span: a.span,
        });
      }
    }
    if (members.length === 0) {
      return {
        kind: 'line',
        text: header,
        keyword: 'attribute',
        span: a.span,
      };
    }
    return {
      kind: 'block',
      header,
      text: header,
      keyword: 'attribute',
      members,
      span: a.span,
    };
  }

  private legacyValueText(v: LmlValue): string {
    switch (v.kind) {
      case 'string':
        return JSON.stringify(v.value ?? '');
      case 'number':
      case 'raw':
        return v.value ?? '';
      case 'boolean':
        return v.boolean ? 'true' : 'false';
      case 'null':
        return 'null';
      case 'reference':
        return `ref:(${v.value ?? ''})`;
      case 'list':
        return `[ ${(v.items ?? []).map(i => this.legacyValueText(i)).join(', ')} ]`;
      case 'map':
        return `{ ${(v.entries ?? [])
          .map(
            e => `${JSON.stringify(e.key)}: ${this.legacyValueText(e.value)}`,
          )
          .join(', ')} }`;
      case 'block':
        return `{\n${v.text ?? ''}\n}`;
      default:
        return v.value ?? '';
    }
  }

  private enumToGeneric(e: LmlEnumDecl): LmlGenericMember {
    const header = `enum ${e.name}${e.suffix ? ' ' + e.suffix : ''}`;
    return {
      kind: 'block',
      header,
      text: header,
      keyword: 'enum',
      members: this.enumMembersToGeneric(e),
      span: e.span,
    };
  }

  private enumMembersToGeneric(e: LmlEnumDecl): LmlGenericMember[] {
    const out: LmlGenericMember[] = [];
    if (e.definition !== undefined) {
      out.push({
        kind: 'definition',
        text: `definition ${JSON.stringify(e.definition)}`,
        keyword: 'definition',
        definition: e.definition,
        span: e.span,
      });
    }
    for (const v of e.values) {
      if (v.hasBlock || v.definition !== undefined) {
        out.push({
          kind: 'block',
          header: `value ${v.name}`,
          text: `value ${v.name}`,
          keyword: 'value',
          members:
            v.definition !== undefined
              ? [
                  {
                    kind: 'definition',
                    text: `definition ${JSON.stringify(v.definition)}`,
                    keyword: 'definition',
                    definition: v.definition,
                    span: v.span,
                  },
                ]
              : [],
          span: v.span,
        });
      } else {
        out.push({
          kind: 'line',
          text: `value ${v.name}`,
          keyword: 'value',
          span: v.span,
        });
      }
    }
    return out;
  }

  private mappingToGeneric(m: LmlMappingDecl): LmlGenericMember {
    const header = `mapping ${m.format}${m.target ? ' ' + m.target : ''}`;
    const members: LmlGenericMember[] = m.rules.map(r => ({
      kind: 'line' as const,
      text:
        r.kind === 'map'
          ? r.wire !== undefined
            ? `map ${JSON.stringify(r.wire)} ${r.field ?? ''}`.trim()
            : `map ${r.field ?? ''}`.trim()
          : (r.raw ?? ''),
      keyword: 'map',
      span: r.span,
    }));
    return {
      kind: 'block',
      header,
      text: header,
      keyword: 'mapping',
      members,
      span: m.span,
    };
  }

  private packageToGeneric(p: LmlPackageDecl): LmlGenericMember {
    const header = `package ${p.name}`;
    return {
      kind: 'block',
      header,
      text: header,
      keyword: 'package',
      members: this.packageMembersToGeneric(p),
      span: p.span,
    };
  }

  private packageMembersToGeneric(p: LmlPackageDecl): LmlGenericMember[] {
    return [
      ...p.classes.map(c => this.classToGeneric(c)),
      ...p.enums.map(e => this.enumToGeneric(e)),
      ...p.packages.map(sp => this.packageToGeneric(sp)),
    ];
  }

  private parseRequire(doc: LmlDocument): void {
    this.next(); // require
    for (;;) {
      const t = this.peek(true);
      if (t?.type === 'string') {
        while (this.tokens[this.pos]?.type === 'newline') {
          this.pos++;
        }
        this.next();
        if (!doc.requires.includes(t.value)) {
          doc.requires.push(t.value);
        }
        // another require on the same line?
        const nx = this.peek();
        if (nx?.type === 'string') {
          continue;
        }
        return;
      }
      throw new LmlParseError(
        'require expects a quoted path',
        this.span(t ?? this.lastTok()),
      );
    }
  }

  private parseNamespace(): LmlNamespace {
    const kw = this.next()!;
    // `namespace Name { uri ... prefix ... }` or `namespace "uri" prefix "x"`
    const t = this.peek();
    if (t?.type === 'string') {
      // inline form: namespace "uri" [prefix "p"]
      this.next();
      const ns: LmlNamespace = { name: '', uri: t.value, span: this.span(kw) };
      if (this.atWord('prefix')) {
        this.next();
        const p = this.peek(true);
        if (p?.type === 'string' || p?.type === 'word') {
          while (this.tokens[this.pos]?.type === 'newline') {
            this.pos++;
          }
          this.next();
          ns.prefix = p.value;
        }
      }
      return ns;
    }
    const nameTok = this.peek();
    if (!nameTok) {
      throw new LmlParseError('namespace expects a name', this.span(kw));
    }
    let name: string;
    if (nameTok.type === 'string') {
      this.next();
      name = nameTok.value;
    } else {
      this.next();
      name = nameTok.value;
    }
    const ns: LmlNamespace = { name, span: this.span(kw) };
    if (this.atPunct('{')) {
      const open = this.next()!;
      for (;;) {
        this.skipNewlines();
        const t2 = this.peek();
        if (!t2) {
          throw new LmlParseError(
            'unterminated namespace block',
            this.span(open),
          );
        }
        if (t2.type === 'punct' && t2.value === '}') {
          this.next();
          ns.span = this.span(kw, this.lastTok().end);
          break;
        }
        const key = this.next()!;
        if (key.value === 'uri' || key.value === 'prefix') {
          const val = this.peek(true);
          if (val && (val.type === 'string' || val.type === 'word')) {
            while (this.tokens[this.pos]?.type === 'newline') {
              this.pos++;
            }
            this.next();
            if (key.value === 'uri') {
              ns.uri = val.value;
            } else {
              ns.prefix = val.value;
            }
          }
        } else {
          // skip unknown member value
          this.skipLineValue();
        }
      }
    }
    return ns;
  }

  private parseModels(): LmlModelBlock {
    const kw = this.next()!;
    const nameTok = this.peek(true);
    while (this.tokens[this.pos]?.type === 'newline') {
      this.pos++;
    }
    let name = '';
    if (nameTok && (nameTok.type === 'word' || nameTok.type === 'string')) {
      this.next();
      name = nameTok.value;
    }
    let version: string | undefined;
    if (this.atWord('version')) {
      this.next();
      const v = this.peek(true);
      if (v?.type === 'string' || v?.type === 'word') {
        while (this.tokens[this.pos]?.type === 'newline') {
          this.pos++;
        }
        this.next();
        version = v.value;
      }
    }
    let members: LmlGenericMember[] = [];
    let endOffset = this.lastTok().end;
    if (this.atPunct('{')) {
      this.next();
      members = this.parseGenericMembers();
      endOffset = this.lastTok().end;
    }
    return {
      name,
      ...(version !== undefined ? { version } : {}),
      members,
      span: this.span(kw, endOffset),
      raw: this.rawBetween(kw.start, endOffset),
    };
  }

  private parseGenericTopLevel(): LmlTopLevelGeneric {
    const kw = this.next()!;
    // collect header tokens until `{` or newline or end
    let openTok: Tok | undefined;
    let lastTok = kw;
    let lineEnd = kw.end;
    while (this.pos < this.tokens.length) {
      const t = this.tokens[this.pos]!;
      if (t.type === 'newline') {
        if (openTok) {
          // newline inside header before block: keep scanning
          this.pos++;
          continue;
        }
        lineEnd = lastTok.end;
        break;
      }
      if (t.type === 'punct' && t.value === '{') {
        openTok = t;
        break;
      }
      if (t.type === 'punct' && t.value === '}') {
        lineEnd = lastTok.end;
        break;
      }
      lastTok = t;
      lineEnd = t.end;
      this.pos++;
    }
    if (!openTok) {
      // single-line declaration
      const lineText = normalizeLmlLine(
        this.rawBetween(kw.start, lineEnd || kw.end),
      );
      // consume to newline
      while (
        this.tokens[this.pos] &&
        this.tokens[this.pos]!.type !== 'newline'
      ) {
        this.pos++;
      }
      return {
        keyword: kw.value,
        header: lineText,
        line: lineText,
        span: this.span(kw, lineEnd),
        raw: this.rawBetween(kw.start, lineEnd),
      };
    }
    // consume `{`
    this.pos++;
    const headerText = normalizeLmlLine(
      this.rawBetween(kw.start, openTok.start),
    );
    const members = this.parseGenericMembers();
    const endOffset = this.lastTok().end;
    return {
      keyword: kw.value,
      header: headerText,
      members,
      span: this.span(kw, endOffset),
      raw: this.rawBetween(kw.start, endOffset),
    };
  }

  private parseUnknownTopLevel(): LmlTopLevelGeneric {
    const t = this.peek()!;
    // consume tokens until newline (or balanced block)
    const start = t.start;
    let last = t;
    let depth = 0;
    while (this.pos < this.tokens.length) {
      const cur = this.tokens[this.pos]!;
      if (cur.type === 'punct' && cur.value === '{') {
        depth++;
      } else if (cur.type === 'punct' && cur.value === '}') {
        depth = Math.max(0, depth - 1);
      }
      last = cur;
      this.pos++;
      if (depth === 0) {
        // consume the remainder of this line
        while (
          this.pos < this.tokens.length &&
          this.tokens[this.pos]!.type !== 'newline'
        ) {
          last = this.tokens[this.pos]!;
          this.pos++;
        }
        break;
      }
    }
    const raw = this.rawBetween(start, last.end);
    return {
      keyword: t.type === 'word' ? t.value : '',
      header: normalizeLmlLine(raw),
      line: normalizeLmlLine(raw),
      span: this.span(t, last.end),
      raw,
    };
  }

  /** The legacy compatibility path: a legacy top-level keyword appears
   *  in a canonical document (PRFL-004) or in a legacy document read
   *  through the canonical parser. Rendered back to legacy text. */
  private parseLegacyTopLevel(doc: LmlDocument, canonical: boolean): void {
    const t = this.peek()!;
    if (canonical) {
      this.diagnostics.push({
        code: 'PRFL-004',
        message: `legacy top-level keyword "${t.value}" in a canonical LML document`,
        span: this.span(t),
        severity: 'error',
      });
    }
    // Capture the whole legacy declaration as raw: keyword, optional id,
    // optional typed id, and balanced block or line payload.
    const start = t.start;
    this.next(); // keyword
    // id token(s) until block or newline
    let last = t;
    let depth = 0;
    let blockStart = -1;
    while (this.pos < this.tokens.length) {
      const cur = this.tokens[this.pos]!;
      if (cur.type === 'punct' && cur.value === '{') {
        if (depth === 0) {
          blockStart = cur.start;
        }
        depth++;
      } else if (cur.type === 'punct' && cur.value === '}') {
        depth--;
        last = cur;
        this.pos++;
        if (depth <= 0) {
          break;
        }
        continue;
      } else if (cur.type === 'newline' && depth === 0) {
        break;
      }
      last = cur;
      this.pos++;
    }
    void blockStart;
    const raw = this.rawBetween(start, last.end);
    doc.foreign.push({
      keyword: t.value,
      header: normalizeLmlLine(raw.split('\n')[0] ?? ''),
      line: normalizeLmlLine(raw),
      span: this.span(t, last.end),
      raw,
    });
    // store as a declaration too? Legacy nodes are kept in foreign for
    // the compatibility lens; canonical emission never emits them.
  }

  private parseInstancesBlock(doc: LmlDocument): void {
    this.next(); // instances
    // optional collection name
    const t = this.peek();
    if (t && (t.type === 'word' || t.type === 'string')) {
      this.next();
      doc.instanceCollection = { name: t.value };
    } else {
      doc.instanceCollection = doc.instanceCollection ?? {};
    }
    this.skipNewlines();
    if (!this.atPunct('{')) {
      return;
    }
    const open = this.next()!;
    for (;;) {
      this.skipNewlines();
      const cur = this.peek();
      if (!cur) {
        throw new LmlParseError(
          'unterminated instances block',
          this.span(open),
        );
      }
      if (cur.type === 'punct' && cur.value === '}') {
        this.next();
        return;
      }
      if (cur.type === 'word' && cur.value === 'instance') {
        doc.instances.push(this.parseInstance());
        continue;
      }
      if (
        cur.type === 'word' &&
        this.tokens[this.pos + 1]?.type === 'string' &&
        this.tokens[this.pos + 2]?.type === 'punct' &&
        this.tokens[this.pos + 2]!.value === '{'
      ) {
        doc.instances.push(this.parseInstance());
        continue;
      }
      throw new LmlParseError(
        `unexpected token "${cur.value}" in instances block`,
        this.span(cur),
      );
    }
  }

  private parseInstance(): LmlInstance {
    const first = this.peek()!;
    let name: string | undefined;
    let type = '';
    if (first.type === 'word' && first.value === 'instance') {
      this.next();
      const next = this.peek(true);
      if (next?.type === 'string') {
        while (this.tokens[this.pos]?.type === 'newline') {
          this.pos++;
        }
        this.next();
        name = next.value;
        const typeTok = this.peek(true);
        while (this.tokens[this.pos]?.type === 'newline') {
          this.pos++;
        }
        if (typeTok && typeTok.type === 'word' && typeTok.value !== 'extends') {
          if (this.tokens[this.pos]?.type === 'word') {
            this.next();
            type = typeTok.value;
          }
        }
      } else if (next?.type === 'word') {
        this.next();
        type = next.value;
        // optional name after type: `instance Type "name"`
        const maybeName = this.peek(true);
        if (maybeName?.type === 'string') {
          while (this.tokens[this.pos]?.type === 'newline') {
            this.pos++;
          }
          if (this.tokens[this.pos]?.type === 'string') {
            this.next();
            name = maybeName.value;
          }
        }
      }
    } else {
      // `Type "name" { ... }` class-instance form
      this.next();
      type = first.value;
      const p = this.peek(true);
      if (p?.type === 'string') {
        while (this.tokens[this.pos]?.type === 'newline') {
          this.pos++;
        }
        if (this.tokens[this.pos]?.type === 'string') {
          this.next();
          name = p.value;
        }
      }
    }
    this.skipNewlines();
    // optional `extends "parent"`
    let extendsParent: string | undefined;
    if (this.atWord('extends')) {
      this.next();
      const p = this.peek(true);
      if (p?.type === 'string' || p?.type === 'word') {
        while (this.tokens[this.pos]?.type === 'newline') {
          this.pos++;
        }
        this.next();
        extendsParent = p.value;
      }
    }
    this.skipNewlines();
    const attrs: LmlAttribute[] = [];
    let endOffset = this.lastTok().end;
    if (this.atPunct('{')) {
      const open = this.next()!;
      const parsed = this.parseInstanceBody(open);
      attrs.push(...parsed);
      endOffset = this.lastTok().end;
    } else {
      endOffset = this.lastTok().end;
    }
    const inst: LmlInstance = {
      ...(name !== undefined ? { name } : {}),
      type,
      attributes: attrs,
      span: this.span(first, endOffset),
      raw: this.rawBetween(first.start, endOffset),
    };
    if (extendsParent !== undefined) {
      inst.attributes.unshift({
        key: 'extends',
        value: { kind: 'string', value: extendsParent },
        span: this.span(first),
      });
    }
    return inst;
  }

  private parseInstanceBody(open: Tok): LmlAttribute[] {
    const attrs: LmlAttribute[] = [];
    for (;;) {
      this.skipNewlines();
      const cur = this.peek();
      if (!cur) {
        throw new LmlParseError('unterminated instance body', this.span(open));
      }
      if (cur.type === 'punct' && cur.value === '}') {
        this.next();
        return attrs;
      }
      // nested anonymous instance statement
      if (cur.type === 'word' && cur.value === 'instance') {
        const inst = this.parseInstance();
        attrs.push({
          key: '__instance',
          value: { kind: 'instance', instance: inst, span: inst.span },
          span: inst.span,
        });
        continue;
      }
      // nested `Type "name" { ... }`
      if (
        cur.type === 'word' &&
        this.tokens[this.pos + 1]?.type === 'string' &&
        this.tokens[this.pos + 2]?.type === 'punct' &&
        this.tokens[this.pos + 2]!.value === '{'
      ) {
        const inst = this.parseInstance();
        attrs.push({
          key: '__instance',
          value: { kind: 'instance', instance: inst, span: inst.span },
          span: inst.span,
        });
        continue;
      }
      if (cur.type !== 'word' && cur.type !== 'string') {
        // unexpected token in an instance body: preserve raw
        const rawStart = cur.start;
        let last = cur;
        this.pos++;
        while (
          this.pos < this.tokens.length &&
          this.tokens[this.pos]!.type !== 'newline'
        ) {
          last = this.tokens[this.pos]!;
          this.pos++;
        }
        attrs.push({
          key: '__raw',
          value: {
            kind: 'raw',
            value: this.rawBetween(rawStart, last.end),
            span: this.span(cur, last.end),
          },
          span: this.span(cur, last.end),
        });
        continue;
      }
      const keyTok = this.next()!;
      const key = keyTok.value;
      // consume optional `=`
      let hasEquals = false;
      {
        // skip spaces already gone; peek next token (no newline skip first)
        const p = this.peek();
        if (p?.type === 'punct' && p.value === '=') {
          this.next();
          hasEquals = true;
        }
      }
      const attrSpan = this.span(keyTok);
      // definition block: `definition { ... }`
      if (!hasEquals) {
        this.skipNewlinesIfBlockValue();
      }
      if ((key === 'definition' || key === 'template') && this.atPunct('{')) {
        const blockOpen = this.next()!;
        const text = this.readBlockText(blockOpen);
        attrs.push({
          key,
          value: {
            kind: 'block',
            text,
            span: this.span(blockOpen, this.lastTok().end),
          },
          span: attrSpan,
        });
        continue;
      }
      if (this.atPunct('{') && !hasEquals) {
        // generic block attribute: `key { ... }`
        const blockOpen = this.next()!;
        const text = this.readBlockText(blockOpen);
        attrs.push({
          key,
          value: {
            kind: 'block',
            text,
            span: this.span(blockOpen, this.lastTok().end),
          },
          span: attrSpan,
        });
        continue;
      }
      const value = this.parseValue(hasEquals);
      attrs.push({
        key,
        value,
        span: attrSpan,
        ...(hasEquals ? {} : { shortForm: true }),
      });
    }
  }

  private skipNewlinesIfBlockValue(): void {
    // LML allows the brace to follow on the same line; keep newlines out
    // only if the next non-newline token is `{`
    let i = this.pos;
    while (this.tokens[i]?.type === 'newline') {
      i++;
    }
    if (this.tokens[i]?.type === 'punct' && this.tokens[i]!.value === '{') {
      this.pos = i;
    }
  }

  private consumeLineRemainder(): void {
    while (
      this.pos < this.tokens.length &&
      this.tokens[this.pos]!.type !== 'newline'
    ) {
      const t = this.tokens[this.pos]!;
      if (t.type === 'punct' && (t.value === '}' || t.value === ']')) {
        // stop before the enclosing closer
        if (t.value === '}') {
          return;
        }
      }
      this.pos++;
    }
  }

  /** Read the raw text between an already-consumed `{` and its matching `}`. */
  private readBlockText(open: Tok): string {
    const start = open.end;
    let depth = 1;
    let end = start;
    while (this.pos < this.tokens.length) {
      const t = this.tokens[this.pos]!;
      if (t.type === 'punct' && t.value === '{') {
        depth++;
      } else if (t.type === 'punct' && t.value === '}') {
        depth--;
        if (depth === 0) {
          end = t.start;
          this.pos++;
          const raw = this.src.slice(start, end);
          return this.cleanBlockText(raw);
        }
      }
      this.pos++;
    }
    throw new LmlParseError('unterminated block', this.span(open));
  }

  private cleanBlockText(raw: string): string {
    const lines = raw.split(/\r?\n/);
    while (lines.length > 0 && lines[0]!.trim() === '') {
      lines.shift();
    }
    while (lines.length > 0 && lines[lines.length - 1]!.trim() === '') {
      lines.pop();
    }
    if (lines.length === 0) {
      return '';
    }
    // dedent by the common leading whitespace of non-empty lines
    let indent = Infinity;
    for (const l of lines) {
      if (l.trim() === '') {
        continue;
      }
      const m = /^[ \t]*/.exec(l)![0].length;
      indent = Math.min(indent, m);
    }
    if (!Number.isFinite(indent)) {
      indent = 0;
    }
    return lines
      .map(l => (l.length >= indent ? l.slice(indent) : l).replace(/\s+$/, ''))
      .join('\n');
  }

  private parseValue(hasEquals: boolean): LmlValue {
    const t = this.peek();
    if (!t) {
      return { kind: 'null' };
    }
    if (t.type === 'string') {
      this.next();
      return { kind: 'string', value: t.value, span: this.span(t) };
    }
    if (t.type === 'punct' && t.value === '[') {
      return this.parseList();
    }
    if (t.type === 'punct' && t.value === '{') {
      return this.parseMapOrBlock();
    }
    if (t.type === 'word') {
      if (t.value === 'instance') {
        const inst = this.parseInstance();
        return { kind: 'instance', instance: inst, span: inst.span };
      }
      // nested instance typed value `Type "name" {` / `Type {`
      if (
        t.value.includes('::') &&
        ((this.tokens[this.pos + 1]?.type === 'string' &&
          this.tokens[this.pos + 3]?.type === 'punct' &&
          this.tokens[this.pos + 3]!.value === '{') ||
          (this.tokens[this.pos + 1]?.type === 'punct' &&
            this.tokens[this.pos + 1]!.value === '{'))
      ) {
        const inst = this.parseInstance();
        return { kind: 'instance', instance: inst, span: inst.span };
      }
      if (
        this.tokens[this.pos + 1]?.type === 'string' &&
        this.tokens[this.pos + 3]?.type === 'punct' &&
        this.tokens[this.pos + 3]!.value === '{' &&
        /^[A-Z]/.test(t.value)
      ) {
        const inst = this.parseInstance();
        return { kind: 'instance', instance: inst, span: inst.span };
      }
      if (t.value.startsWith('ref:') || t.value.startsWith('reference:')) {
        this.next();
        if (this.atPunct('(')) {
          const open = this.next()!;
          let depth = 1;
          let raw = '';
          while (this.pos < this.tokens.length) {
            const cur = this.next()!;
            if (cur.type === 'punct' && cur.value === '(') {
              depth++;
            } else if (cur.type === 'punct' && cur.value === ')') {
              depth--;
              if (depth === 0) {
                break;
              }
            }
            raw += cur.raw;
          }
          void open;
          return {
            kind: 'reference',
            value: raw,
            span: this.span(t, this.lastTok().end),
          };
        }
        return {
          kind: 'reference',
          value: t.value.replace(/^ref(erence)?:/, ''),
        };
      }
      if (t.value === 'true' || t.value === 'false') {
        this.next();
        return { kind: 'boolean', boolean: t.value === 'true', value: t.value };
      }
      if (t.value === 'null') {
        this.next();
        return { kind: 'null', value: 'null' };
      }
      if (/^-?\d+(?:\.\d+)?$/.test(t.value)) {
        this.next();
        return { kind: 'number', value: t.value, span: this.span(t) };
      }
      if (/^[A-Za-z_][\w.-]*\.\.[A-Za-z_0-9][\w.-]*$/.test(t.value)) {
        const [start, end] = t.value.split('..');
        this.next();
        return { kind: 'range', start, end, value: t.value };
      }
      if (t.value.includes('..')) {
        const [start, end] = t.value.split('..');
        this.next();
        return { kind: 'range', start, end, value: t.value };
      }
    }
    // bare scalar token: a single bare value (canonical documents quote
    // strings, but the LML grammar also admits bare identifiers here)
    this.next();
    void hasEquals;
    return {
      kind: 'string',
      value: t.value,
      span: this.span(t),
    };
  }

  private parseList(): LmlValue {
    const open = this.expectPunct('[');
    const items: LmlValue[] = [];
    for (;;) {
      this.skipNewlines();
      const t = this.peek();
      if (!t) {
        throw new LmlParseError('unterminated list', this.span(open));
      }
      if (t.type === 'punct' && t.value === ']') {
        this.next();
        return {
          kind: 'list',
          items,
          span: this.span(open, this.lastTok().end),
        };
      }
      if (t.type === 'punct' && t.value === ',') {
        this.next();
        continue;
      }
      items.push(this.parseValue(false));
      // optional comma
      this.skipNewlines();
      if (this.atPunct(',')) {
        this.next();
        this.skipNewlines();
      }
    }
  }

  private parseMapOrBlock(): LmlValue {
    const open = this.expectPunct('{');
    // map vs block: a map starts with `"key":` or `key:`/`key =` pairs;
    // a definition block starts with prose. A block value is rare in
    // profile instances outside `definition` (handled earlier).
    this.skipNewlines();
    const first = this.peek();
    const isMap =
      first !== undefined &&
      ((first.type === 'string' &&
        (this.tokens[this.pos + 1]?.raw.startsWith(':') ||
          (this.tokens[this.pos + 1]?.type === 'punct' &&
            this.tokens[this.pos + 1]!.value === '='))) ||
        (first.type === 'word' &&
          this.tokens[this.pos + 1]?.type === 'punct' &&
          this.tokens[this.pos + 1]!.value === '='));
    if (isMap) {
      const entries: Array<{ key: string; value: LmlValue }> = [];
      for (;;) {
        this.skipNewlines();
        const t = this.peek();
        if (!t) {
          throw new LmlParseError('unterminated map', this.span(open));
        }
        if (t.type === 'punct' && t.value === '}') {
          this.next();
          return {
            kind: 'map',
            entries,
            span: this.span(open, this.lastTok().end),
          };
        }
        if (t.type === 'punct' && t.value === ',') {
          this.next();
          continue;
        }
        const keyTok = this.next()!;
        const key = keyTok.value;
        // colon may be glued before/after separator
        const sep = this.peek();
        if (sep?.type === 'punct' && sep.value === '=') {
          this.next();
        } else if (sep && sep.type === 'word' && sep.value.startsWith(':')) {
          this.next();
        } else if (sep?.type === 'word' && sep.value === ':') {
          this.next();
        }
        const val = this.parseValue(true);
        entries.push({ key, value: val });
        this.skipNewlines();
        if (this.atPunct(',')) {
          this.next();
        }
      }
    }
    // block value: read raw until matching brace
    const text = this.readBlockText(open);
    return {
      kind: 'block',
      text,
      span: this.span(open, this.lastTok().end),
    };
  }

  // ── generic (LML core) member parsing ─────────────────────────────

  private parseGenericMembers(): LmlGenericMember[] {
    const members: LmlGenericMember[] = [];
    for (;;) {
      this.skipNewlines();
      const cur = this.peek();
      if (!cur) {
        break;
      }
      if (cur.type === 'punct' && cur.value === '}') {
        this.next();
        break;
      }
      if (cur.type === 'word' && cur.value === 'instance') {
        const inst = this.parseInstance();
        members.push({
          kind: 'instance',
          instance: inst,
          span: inst.span,
          raw: inst.raw,
        });
        continue;
      }
      if (
        cur.type === 'word' &&
        this.tokens[this.pos + 1]?.type === 'string' &&
        this.tokens[this.pos + 2]?.type === 'punct' &&
        this.tokens[this.pos + 2]!.value === '{'
      ) {
        const inst = this.parseInstance();
        members.push({
          kind: 'instance',
          instance: inst,
          span: inst.span,
          raw: inst.raw,
        });
        continue;
      }
      // scan a member: header tokens until `{`, newline, or `}`
      const first = cur;
      const startOffset = cur.start;
      let last = cur;
      let openTok: Tok | undefined;
      let posScan = this.pos;
      while (posScan < this.tokens.length) {
        const t = this.tokens[posScan]!;
        if (t.type === 'newline') {
          break;
        }
        if (t.type === 'punct' && t.value === '{') {
          openTok = t;
          break;
        }
        if (t.type === 'punct' && t.value === '}') {
          break;
        }
        last = t;
        posScan++;
      }
      if (openTok) {
        const header = normalizeLmlLine(
          this.rawBetween(startOffset, openTok.start),
        );
        const keyword = first.type === 'word' ? first.value : '';
        this.pos = posScan + 1; // consume through `{`
        if (
          keyword === 'definition' ||
          keyword === 'template' ||
          header === 'definition' ||
          header.startsWith('definition ')
        ) {
          const text = this.readBlockText(openTok);
          members.push({
            kind: 'definition',
            text: normalizeLmlLine(header),
            keyword,
            definition: text,
            span: this.span(first, this.lastTok().end),
            raw: this.rawBetween(startOffset, this.lastTok().end),
          });
          continue;
        }
        const inner = this.parseGenericMembers();
        members.push({
          kind: 'block',
          header,
          keyword,
          text: header,
          members: inner,
          span: this.span(first, this.lastTok().end),
          raw: this.rawBetween(startOffset, this.lastTok().end),
        });
        continue;
      }
      // line member: consume to newline (respecting nothing)
      let endOffset = last.end;
      while (
        this.pos < this.tokens.length &&
        this.tokens[this.pos]!.type !== 'newline' &&
        !(
          this.tokens[this.pos]!.type === 'punct' &&
          this.tokens[this.pos]!.value === '}'
        )
      ) {
        this.pos++;
        last = this.tokens[this.pos - 1]!;
        endOffset = last.end;
      }
      const text = normalizeLmlLine(this.rawBetween(startOffset, endOffset));
      const keyword = first.type === 'word' ? first.value : '';
      if (keyword === 'definition' || keyword === 'template') {
        members.push({
          kind: 'definition',
          text,
          keyword,
          definition: text.replace(/^definition\s+/, '').replace(/^"|"$/g, ''),
          span: this.span(first, endOffset),
          raw: this.rawBetween(startOffset, endOffset),
        });
      } else {
        members.push({
          kind: 'line',
          text,
          keyword,
          span: this.span(first, endOffset),
          raw: this.rawBetween(startOffset, endOffset),
        });
      }
    }
    return members;
  }

  private skipLineValue(): void {
    while (
      this.pos < this.tokens.length &&
      this.tokens[this.pos]!.type !== 'newline' &&
      !(
        this.tokens[this.pos]!.type === 'punct' &&
        this.tokens[this.pos]!.value === '}'
      )
    ) {
      this.pos++;
    }
  }
}

export function parseLml(
  source: string,
  options: ParseLmlOptions = {},
): LmlDocument {
  const parser = new LmlParser(source, options);
  return parser.parseDocument();
}
