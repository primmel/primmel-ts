// ─────────────────────────────────────────────────────────────────────
// The canonical LML profile layer — public surface.
// ─────────────────────────────────────────────────────────────────────

import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import type {
  LmlDiagnostic,
  LmlDocument,
  LmlInstance,
  LmlTopLevelGeneric,
} from './types';
import { parseLml, isCanonicalLmlSource } from './parser';
import { formatLmlDocument } from './formatter';
import { validateLmlDocument } from './profile';
import { lmlDocumentToLegacy } from './legacy-bridge';

export * from './types';
export {
  parseLml,
  isCanonicalLmlSource,
  normalizeLmlLine,
  LmlParseError,
  type ParseLmlOptions,
} from './parser';
export {
  formatLmlDocument,
  formatLmlInstance,
  formatLmlValue,
  quoteLmlValue,
  quoteLmlName,
  LML_PROLOGUE,
  LML_PROFILE_REQUIRE,
  LML_PROFILE_NAMESPACE,
} from './formatter';
export * from './profile';
export * from './profile-model';
export * from './legacy-keywords';
export * from './expr';
export {
  legacySourceToLml,
  legacySourceToLmlDocument,
  lmlDocumentToLegacy,
  legacyExportGaps,
  legacyExportGapForInstance,
  parseLegacyBlock,
  parseLegacyBlock as parseLegacyTree,
  type LegacyExportGap,
  type LegacyNode,
  type LegacyDecl,
  type MigrationReport,
} from './legacy-bridge';

/** Inline a canonical document's file `require "path.lml"` directives.
 *  Profile requires (`primmel/1.0`, `selm/1.0`, …) are left in place:
 *  they resolve through the profile registry, not the filesystem. */
export function preprocessCanonicalRequires(
  filePath: string,
  seen: string[] = [],
): string {
  const abs = resolve(filePath);
  if (seen.includes(abs)) {
    throw new Error(`canonical require cycle: ${[...seen, abs].join(' -> ')}`);
  }
  const text = readFileSync(abs, 'utf8');
  if (!isCanonicalLmlSource(text)) {
    return text;
  }
  const dir = dirname(abs);
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*require\s+["']([^"']+)["']\s*$/.exec(line);
    if (!m) {
      out.push(line);
      continue;
    }
    const path = m[1]!;
    // profile identifier `<name>/<version>` (e.g. primmel/1.0) — registry
    if (/^[a-z0-9-]+\/[0-9][^/]*$/.test(path)) {
      out.push(line);
      continue;
    }
    let candidate = isAbsolute(path) ? path : resolve(dir, path);
    if (!existsSync(candidate) && !candidate.endsWith('.lml')) {
      candidate += '.lml';
    }
    if (!existsSync(candidate)) {
      // leave as-is; the loader's profile resolver may know it
      out.push(line);
      continue;
    }
    out.push(preprocessCanonicalRequires(candidate, [...seen, abs]));
  }
  return out.join('\n');
}

/** Canonical LML instances and foreign declarations the legacy
 *  declaration stream cannot carry faithfully. */
export interface LmlProfileStorage {
  instances: LmlInstance[];
  declarations: LmlTopLevelGeneric[];
}

/** Capture every canonical LML instance (core, primmel:: profile,
 *  foreign/unknown profile, `primmel::Evidence`, `Profile` manifests)
 *  and every preserved foreign top-level declaration as an isolated,
 *  lossless snapshot for the Standard's profile/extension storage. */
export function lmlProfileStorage(doc: LmlDocument): LmlProfileStorage {
  return {
    instances: doc.instances.map(inst => structuredClone(inst)),
    declarations: doc.foreign.map(decl => structuredClone(decl)),
  };
}

export interface CanonicalParseResult {
  doc: LmlDocument;
  legacy: string;
  diagnostics: LmlDiagnostic[];
}

/** Parse canonical LML source, validate it against the profile contract,
 *  and lower it to the legacy declaration stream the kernel consumes. */
export function canonicalSourceToLegacy(
  source: string,
  options: { file?: string; strict?: boolean } = {},
): CanonicalParseResult {
  const doc = parseLml(source, options);
  const diagnostics = validateLmlDocument(doc);
  if (options.strict) {
    const err = diagnostics.find(d => d.severity === 'error');
    if (err) {
      throw new Error(
        `${err.code}: ${err.message} (line ${err.span.line} col ${err.span.column})`,
      );
    }
  }
  const legacy = lmlDocumentToLegacy(doc);
  return { doc, legacy, diagnostics };
}

export { formatLmlDocument as formatCanonicalLml };
