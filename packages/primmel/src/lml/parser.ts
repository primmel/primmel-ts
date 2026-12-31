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
  LmlDiagnostic,
  LmlDocument,
  LmlGenericMember,
  LmlInstance,
  LmlModelBlock,
  LmlNamespace,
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
            doc.models.push(this.parseModels());
            continue;
          case 'package': {
            // canonical LML `package Name { ... }` vs legacy manifest `package { ... }`
            const after = this.tokens[this.pos + 1];
            if (after?.type === 'punct' && after.value === '{') {
              this.parseLegacyTopLevel(doc, true);
            } else {
              doc.declarations.push(this.parseGenericTopLevel());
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
          case 'data_type':
          case 'primitive':
          case 'view':
          case 'mapping':
          case 'string_format':
          case 'association':
          case 'include':
          case 'diagram': {
            const decl = this.parseGenericTopLevel();
            doc.declarations.push(decl);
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
    return doc;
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
    // optional name
    const t = this.peek();
    if (t && (t.type === 'word' || t.type === 'string')) {
      this.next();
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
