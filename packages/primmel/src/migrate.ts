// ─────────────────────────────────────────────────────────────────────
// The migration command (MN 115 clause 12): migrate legacy .prl package
// surfaces to canonical LML profile documents. The legacy files are
// never deleted — the canonical `.lml` / canonical `package.primmel`
// sits beside them, and the package loader prefers `.lml` when both
// exist. A canonical file is already canonical LML and is left alone.
// ─────────────────────────────────────────────────────────────────────

import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
  formatLmlDocument,
  isCanonicalLmlSource,
  legacySourceToLml,
  legacySourceToLmlDocument,
  parseLml,
  type MigrationReport,
} from './lml/index';

export interface MigrationFileResult {
  file: string;
  output: string;
  status: 'migrated' | 'already-canonical' | 'skipped';
  constructs: number;
  report?: MigrationReport;
}

export interface MigrationResult {
  dir: string;
  files: MigrationFileResult[];
  written: number;
  constructs: Record<string, number>;
  carriers: Record<string, number>;
  migrated: number;
  unmapped: Array<{ keyword: string; reason: string }>;
}

function walkLegacy(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) {
    return out;
  }
  for (const e of readdirSync(dir).sort()) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) {
      if (e === '.git' || e === 'node_modules') {
        continue;
      }
      walkLegacy(p, out);
    } else if (
      (e.endsWith('.prl') || e.endsWith('.mmel') || e.endsWith('.lml')) &&
      !e.startsWith('.primmel-allowlist')
    ) {
      out.push(p);
    }
  }
  return out;
}

/** Output path of a migrated file: `.lml` beside `.prl`/`.mmel`. */
export function canonicalPathFor(file: string): string {
  if (file.endsWith('.prl')) {
    return file.replace(/\.prl$/, '.lml');
  }
  if (file.endsWith('.mmel')) {
    return file.replace(/\.mmel$/, '.lml');
  }
  return file;
}

/** Migrate a single legacy source text to canonical LML text. */
export function migrateSource(source: string): {
  lml: string;
  report: MigrationReport;
} {
  const { doc, report } = legacySourceToLmlDocument(source);
  return { lml: formatLmlDocument(doc), report };
}

/** Migrate one file (or dry-run report). A canonical file is left
 *  untouched; a legacy .prl/.mmel is written as a sibling .lml. */
export function migrateFile(
  file: string,
  options: { write?: boolean } = {},
): MigrationFileResult {
  const abs = resolve(file);
  const source = readFileSync(abs, 'utf8');
  if (isCanonicalLmlSource(source) || abs.endsWith('.lml')) {
    // validate/format a canonical document
    try {
      const doc = parseLml(source, { file: abs });
      formatLmlDocument(doc);
      return {
        file: abs,
        output: abs,
        status: 'already-canonical',
        constructs: 0,
      };
    } catch {
      return { file: abs, output: abs, status: 'skipped', constructs: 0 };
    }
  }
  const { lml, report } = migrateSource(source);
  const output = canonicalPathFor(abs);
  let status: MigrationFileResult['status'] = 'migrated';
  if (existsSync(output) && readFileSync(output, 'utf8') === lml) {
    status = 'already-canonical';
  } else if (options.write) {
    writeFileSync(output, lml);
  }
  return {
    file: abs,
    output,
    status,
    constructs: report.migrated,
    report,
  };
}

/** Migrate every legacy content file in a package directory to canonical
 *  LML (and the manifest `package.primmel` to a canonical `primmel::Package`
 *  document). The file extension companions are written beside the legacy
 *  inputs; nothing is deleted. */
export function migratePackage(
  dir: string,
  options: { write?: boolean } = {},
): MigrationResult {
  const abs = resolve(dir);
  const result: MigrationResult = {
    dir: abs,
    files: [],
    written: 0,
    constructs: {},
    carriers: {},
    migrated: 0,
    unmapped: [],
  };
  const files = walkLegacy(abs);
  const manifest = join(abs, 'package.primmel');
  const all = existsSync(manifest) ? [manifest, ...files] : files;
  for (const file of all) {
    const res = migrateFile(file, options);
    result.files.push(res);
    if (res.report) {
      for (const [k, v] of Object.entries(res.report.constructs)) {
        result.constructs[k] = (result.constructs[k] ?? 0) + v;
      }
      for (const [k, v] of Object.entries(res.report.carriers)) {
        result.carriers[k] = (result.carriers[k] ?? 0) + v;
      }
      result.migrated += res.report.migrated;
      result.unmapped.push(...res.report.unmapped);
    }
    if (res.status === 'migrated' && options.write) {
      result.written += 1;
    }
  }
  return result;
}

/** Convenience: the canonical LML text of a legacy source string. */
export function canonicalLmlFromLegacy(source: string): string {
  return legacySourceToLml(source);
}
