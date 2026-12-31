// ─────────────────────────────────────────────────────────────────────
// fmt (register W8): the canonical serialization as a command. Each
// .prl content file loads, dumps, and — when the bytes differ — is
// written back in the canon. The fixpoint is the safety: the dumped
// text re-loads to itself, verified before any write; a file that does
// not round-trip byte-stably is reported, never rewritten. The author's
// facet order yields to the canonical order — the canon is the
// save-back contract (the kernel owns the serialized form; the editor's
// save path rides the same dump). Files that `include "…"` are skipped
// in place: the dump inlines the included text, and the include
// structure is the author's.
// ─────────────────────────────────────────────────────────────────────

import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { load, loadFile, dump } from './ser-des/index';
import {
  formatLmlDocument,
  isCanonicalLmlSource,
  parseLml,
  validateLmlDocument,
} from './lml/index';

export interface FmtFileResult {
  file: string;
  status: 'formatted' | 'unchanged' | 'unstable' | 'skipped-includes';
}

export interface FmtResult {
  dir: string;
  files: FmtFileResult[];
  written: number;
}

const ALLOWLIST = '.primmel-allowlist.prl';

function walkPrl(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir).sort()) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) {
      walkPrl(p, out);
    } else if (
      (e.endsWith('.prl') || e.endsWith('.lml')) &&
      e !== ALLOWLIST &&
      e !== '.primmel-allowlist.lml'
    ) {
      out.push(p);
    }
  }
  return out;
}

function formatCanonicalFile(
  file: string,
  src: string,
): {
  status: FmtFileResult['status'];
  text?: string;
} {
  try {
    const doc = parseLml(src, { file });
    const diagnostics = validateLmlDocument(doc);
    if (diagnostics.some(d => d.severity === 'error')) {
      return { status: 'unstable' };
    }
    const canonical = formatLmlDocument(doc);
    // the canonical fixed point: re-parsing and re-formatting is stable
    const again = formatLmlDocument(parseLml(canonical, { file }));
    if (again !== canonical) {
      return { status: 'unstable' };
    }
    return {
      status: canonical === src ? 'unchanged' : 'formatted',
      text: canonical,
    };
  } catch {
    return { status: 'unstable' };
  }
}

export function fmtPackage(dir: string, check = false): FmtResult {
  const result: FmtResult = { dir, files: [], written: 0 };
  // canonical manifest: package.primmel may itself be a canonical LML
  // primmel::Package document
  const manifestPath = join(dir, 'package.primmel');
  if (existsSync(manifestPath)) {
    const mtext = readFileSync(manifestPath, 'utf8');
    if (isCanonicalLmlSource(mtext)) {
      const r = formatCanonicalFile(manifestPath, mtext);
      if (
        r.status !== 'unstable' &&
        r.text !== undefined &&
        r.status !== 'unchanged'
      ) {
        if (!check) {
          writeFileSync(manifestPath, r.text);
          result.written += 1;
        }
      }
      result.files.push({ file: manifestPath, status: r.status });
    }
  }
  for (const file of walkPrl(dir)) {
    const src = readFileSync(file, 'utf8');
    if (file.endsWith('.lml') || isCanonicalLmlSource(src)) {
      const r = formatCanonicalFile(file, src);
      if (r.status === 'formatted' && r.text !== undefined && !check) {
        writeFileSync(file, r.text);
        result.written += 1;
      }
      result.files.push({ file, status: r.status });
      continue;
    }
    if (/^\s*include\s+"/m.test(src)) {
      result.files.push({ file, status: 'skipped-includes' });
      continue;
    }
    let canonical: string;
    try {
      const raw = dump(loadFile(file));
      // the fixpoint gate: the canonical text must re-load to itself
      if (dump(load(raw)) !== raw) {
        result.files.push({ file, status: 'unstable' });
        continue;
      }
      // a source without a metadata header gains an EMPTY one from the
      // Standard-level dump — strip the empty form back off; a metadata
      // block with content stays
      canonical = /^\s*metadata\s*\{/.test(src)
        ? raw
        : raw.replace(/^metadata \{\n(?: {2}\w+ ""\n)*\}\n+/, '');
    } catch {
      result.files.push({ file, status: 'unstable' });
      continue;
    }
    if (canonical === src) {
      result.files.push({ file, status: 'unchanged' });
      continue;
    }
    if (!check) {
      writeFileSync(file, canonical);
      result.written += 1;
    }
    result.files.push({ file, status: 'formatted' });
  }
  return result;
}
