import Standard from '../types/Standard';
import parse from './parse';
import { parseDeclarations } from './parse';
import type { ParseOptions, SourceDeclaration } from './parse';
import resolve from './resolve';
import _dump from './dump';
import { PARSER_CONFIG, RESOLVER_CONFIG, DUMPER_CONFIG } from './config';
import { preprocessIncludes } from './includes';
import {
  canonicalSourceToLegacy,
  formatLmlDocument,
  isCanonicalLmlSource,
  lmlProfileStorage,
  preprocessCanonicalRequires,
  legacyExportGaps,
  legacySourceToLml,
  type LegacyExportGap,
  type LmlDocument,
} from '../lml/index';
import { canonicalDocuments } from '../lml/state';
import {
  validate as _validate,
  type ValidationIssue,
  type ValidationSeverity,
  type Position,
} from '../validate';

export interface LoadOptions extends ParseOptions {
  /** Opt-in retirement of the legacy .prl surface (PRFL-008). */
  legacyRetired?: boolean;
  /** Force canonical LML reading (`lml`) or legacy reading (`legacy`). */
  format?: 'lml' | 'legacy';
}

export interface DumpOptions {
  /** Emit canonical LML (`lml`) or the legacy .prl surface (`legacy`). */
  format?: 'lml' | 'legacy';
  /**
   * Allow a legacy `.prl` export to drop profile-storage entries that
   * have no legacy syntax (foreign-profile instances, profile manifests,
   * profile-only classes, foreign top-level declarations). When false
   * (the default) `dump()` throws `LegacyExportError` instead of
   * silently losing them; canonical LML export (`format: 'lml'` or the
   * default for a canonical-loaded Standard) is always lossless.
   */
  lossy?: boolean;
}

/** Thrown when a legacy `.prl` export would silently lose profile
 *  storage — foreign-profile instances, profile manifests, profile-only
 *  classes, or preserved foreign top-level declarations — that the
 *  legacy surface has no syntax for. Pass `{ format: 'legacy', lossy:
 *  true }` to emit the legacy surface anyway, or keep the canonical LML
 *  document (`dump(standard)` / `canonicalDocumentFor(standard)`). */
export class LegacyExportError extends Error {
  constructor(
    public readonly gaps: LegacyExportGap[],
    message?: string,
  ) {
    super(
      message ??
        `legacy .prl export would drop ${gaps.length} profile-storage entr${
          gaps.length === 1 ? 'y' : 'ies'
        } with no legacy syntax: ${gaps
          .map(g => g.reason)
          .join(
            '; ',
          )}. Use canonical LML (dump(standard) or dump(standard, { format: 'lml' })) for a lossless export, or pass { format: 'legacy', lossy: true } to drop them explicitly.`,
    );
    this.name = 'LegacyExportError';
  }
}

/** The profile-storage entries of a Standard that a legacy `.prl` dump
 *  cannot re-emit losslessly. */
export function legacyExportGapsFor(standard: Standard): LegacyExportGap[] {
  return legacyExportGaps({
    instances: standard.profileInstances,
    declarations: standard.profileDeclarations,
  });
}

function canonicalIssues(
  diagnostics: Array<{
    code: string;
    message: string;
    severity: 'error' | 'warning';
    span: { line: number; column: number; offset: number };
  }>,
) {
  return diagnostics.map(d => ({
    severity: d.severity,
    code: d.code,
    construct: 'canonical-lml',
    message: d.message,
    position: { line: d.span.line, col: d.span.column, offset: d.span.offset },
  }));
}

export interface LoadResult {
  standard: Standard;
  /** Issues collected during parse (e.g. duplicate IDs). */
  issues: ValidationIssue[];
  /**
   * Present when the load composed multiple packages (`uses` with a
   * package locator — TODO.roadmap/05): the merge order, root last.
   */
  composition?: import('./package').CompositionInfo;
}

/**
 * Parse a .mmel string into a typed Standard.
 * Does NOT resolve include directives — use loadFile() for that.
 *
 * Default mode is lenient (unknown keywords skipped). Pass `{ strict: true }`
 * to throw on unknown top-level keywords.
 */
export function load(mmelString: string, options: LoadOptions = {}): Standard {
  const canonical =
    options.format === 'lml' ||
    (options.format !== 'legacy' && isCanonicalLmlSource(mmelString));
  if (canonical) {
    const { doc, legacy } = canonicalSourceToLegacy(mmelString, {
      strict: options.strict,
    });
    const context = parse(legacy, PARSER_CONFIG, {
      ...options,
      // canonical documents never go through legacy keyword tolerance
      strict: false,
    });
    const standard = resolve(context, RESOLVER_CONFIG);
    const storage = lmlProfileStorage(doc);
    standard.profileInstances = storage.instances;
    standard.profileDeclarations = storage.declarations;
    canonicalDocuments.set(standard, doc);
    return standard;
  }
  if (options.legacyRetired) {
    throw new Error(
      'PRFL-008: legacy-surface-retired — the legacy .prl surface is retired; migrate to canonical LML (primmel migrate)',
    );
  }
  const context = parse(mmelString, PARSER_CONFIG, options);
  return resolve(context, RESOLVER_CONFIG);
}

/**
 * Like load(), but also returns parse-time issues (duplicate IDs, etc.).
 *
 * Post-resolution validation (dangling refs, missing required fields)
 * is NOT included here — call validate(standard) for that.
 */
export function loadWithIssues(
  mmelString: string,
  options: LoadOptions = {},
): LoadResult {
  const canonical =
    options.format === 'lml' ||
    (options.format !== 'legacy' && isCanonicalLmlSource(mmelString));
  if (canonical) {
    const { doc, legacy, diagnostics } = canonicalSourceToLegacy(mmelString, {
      strict: options.strict,
    });
    const context = parse(legacy, PARSER_CONFIG, {
      ...options,
      strict: false,
    });
    const standard = resolve(context, RESOLVER_CONFIG);
    const storage = lmlProfileStorage(doc);
    standard.profileInstances = storage.instances;
    standard.profileDeclarations = storage.declarations;
    canonicalDocuments.set(standard, doc);
    return {
      standard,
      issues: [...canonicalIssues(diagnostics), ...context.issues],
    };
  }
  if (options.legacyRetired) {
    throw new Error(
      'PRFL-008: legacy-surface-retired — the legacy .prl surface is retired; migrate to canonical LML (primmel migrate)',
    );
  }
  const context = parse(mmelString, PARSER_CONFIG, options);
  const standard = resolve(context, RESOLVER_CONFIG);
  return { standard, issues: context.issues };
}

/**
 * Load a .mmel FILE, resolving include directives first.
 * Use this when the model uses `include "..."` to split across files.
 */
export function loadFile(
  filePath: string,
  options: LoadOptions = {},
): Standard {
  const raw = preprocessIncludes(filePath);
  if (options.format !== 'legacy' && isCanonicalLmlSource(raw)) {
    const content = preprocessCanonicalRequires(filePath);
    return load(content, options);
  }
  return load(raw, options);
}

/**
 * Like loadFile(), but also returns parse-time issues.
 */
export function loadFileWithIssues(
  filePath: string,
  options: LoadOptions = {},
): LoadResult {
  const raw = preprocessIncludes(filePath);
  if (options.format !== 'legacy' && isCanonicalLmlSource(raw)) {
    const content = preprocessCanonicalRequires(filePath);
    return loadWithIssues(content, options);
  }
  return loadWithIssues(raw, options);
}

export function dump(standard: Standard, options: DumpOptions = {}): string {
  if (options.format === 'lml') {
    return dumpCanonical(standard);
  }
  if (options.format !== 'legacy') {
    const doc = canonicalDocuments.get(standard);
    if (doc) {
      return formatLmlDocument(doc);
    }
  }
  if (!options.lossy) {
    const gaps = legacyExportGapsFor(standard);
    if (gaps.length > 0) {
      throw new LegacyExportError(gaps);
    }
  }
  return _dump(standard, DUMPER_CONFIG);
}

/** Serialize a Standard as a canonical LML profile document. A Standard
 *  loaded from canonical LML re-emits its canonical document; a Standard
 *  loaded from legacy .prl is migrated through the migration lens. */
export function dumpCanonical(standard: Standard): string {
  const doc = canonicalDocuments.get(standard);
  if (doc) {
    return formatLmlDocument(doc);
  }
  const gaps = legacyExportGapsFor(standard);
  if (gaps.length > 0) {
    throw new LegacyExportError(
      gaps,
      `canonical LML export cannot rebuild one document from a package/origin Standard carrying ${gaps.length} profile-storage entr${gaps.length === 1 ? 'y' : 'ies'} the legacy lens cannot carry: ${gaps.map(g => g.reason).join('; ')}. Keep the source canonical LML documents (canonicalDocumentFor is set for single-document loads) or load without composing.`,
    );
  }
  return legacySourceToLml(_dump(standard, DUMPER_CONFIG));
}

/** The canonical LML document a Standard was loaded from, when it came
 *  from canonical LML (undefined for legacy-loaded Standards). */
export function canonicalDocumentFor(
  standard: Standard,
): LmlDocument | undefined {
  return canonicalDocuments.get(standard);
}

export {
  loadPackage,
  loadPackageWithIssues,
  loadPackageWithProvenance,
  groupBySourceFile,
  packageFiles,
  effectiveUses,
  readPackageManifest,
  CompositionError,
  type CompositionInfo,
  type CompositionRule,
  type ConstructRef,
  type ConstructSource,
  type LoadPackageOptions,
  type PackageLoadResult,
  type PackageProvenance,
  type ProvenancePosition,
  type ResolvePackage,
  type SourceFileGroups,
  closureReport,
  type ClosureReport,
} from './package';
export { dumpPackage } from './config/packageManifest';
export {
  parseLocators,
  findWorkspaceLocators,
  locatorByName,
  substituteId,
  localEndpointDir,
  isCredentialReference,
  LOCATOR_FILE,
  type LocatorEndpoint,
  type LocatorScheme,
  type LocatorIssue,
  type ParsedLocators,
  type Workspace,
  type ClosureState,
  type ClosureEntry,
} from './locators';
export {
  loadPrm,
  dumpPrm,
  prmToMapProfiles,
  mapProfilesToPrm,
  type PrmFile,
  type PrmMapSetEntry,
  type PrmPairMeta,
} from './prm';

export function validate(standard: Standard): ValidationIssue[] {
  return _validate(standard);
}

export type { ParseOptions };
// The dispatch core: the seam every front end feeds. The token front
// end (parse, above) and the shape front end (ser-des/shape, Node-only
// — it loads the parsanol runtime from disk) both reduce to a
// SourceDeclaration[] and share this kernel entry.
export { parseDeclarations };
export type { SourceDeclaration };
export type { ValidationIssue, ValidationSeverity, Position };
export type { Subprocess, SubprocessComponent, Edge } from '../types/flow';

// The browser bundle's entry is THIS file (vite.browser.config.ts) —
// every runtime API the root index exposes must be re-exported here
// too, or the browser build silently drops it (the editor's datatype
// selector and the coverage overlay both hit this).
export {
  PRIMITIVE_TYPES,
  parseTypeExpression,
  isWellFormedMapType,
  type TypeExpr,
} from '../type-expr';
export {
  parseTargetRef,
  mappingsFromProfile,
  collectMappings,
  buildProcessTree,
  computeCoverage,
  discoverTransitive,
  repoMap,
  applyView,
  componentIds,
  type MappingRecord,
  type TargetRef,
  type ProcessTreeNode,
  type ComponentCoverage,
  type DiscoveryProposal,
  type CoverageSummary,
  type CoverageReport,
  type UnresolvedMapping,
  type ModelMappings,
  type RepoMapEdge,
  type ViewProjection,
} from '../mapping-coverage';
export {
  canonical,
  clauseTextKey,
  diffStandards,
  elementIndex,
  formatDiffReport,
  normalizeSourceRef,
  TIER_BY_FIELD,
  TIER_ORDER,
  type ChangeEntry,
  type ClauseDriftKind,
  type ClauseDriftRow,
  type ClauseTextIndex,
  type CoverageDeltaEntry,
  type DiffElement,
  type DiffEntry,
  type MappingDiff,
  type MappingPairChange,
  type ModelDiff,
  type ModelDiffOptions,
  type MoveEntry,
  type NormalizedSourceRef,
  type TierName,
  type TierTally,
} from '../model-diff';
// The enumerated vocabularies are data, and browser consumers read them
// from the toolchain — never re-declare them (the editor's passport and
// endpoint surfaces, the window-2 pin). Same bug class as the coverage
// overlay above: an export the root index carries but this entry drops
// never reaches the browser bundle.
export {
  PASSPORT_ACCESS_CLASSES,
  PASSPORT_CONTENT_CLASSES,
  PASSPORT_UPI_LEVELS,
} from '../types/Passport';
export {
  ENDPOINT_ACCESS_SCOPES,
  ENDPOINT_OPERATION_KINDS,
} from '../types/Twin';
// The runtime (the execution plane) rides the browser bundle too — the
// editor's simulator derives and the tick pipeline consume it in the
// browser. Same rule as above: an export the root index carries but
// this entry drops never reaches dist-browser.
export {
  executeRun,
  evaluateExpression,
  evaluateTableVariable,
  isTableVariable,
  lookupTable,
  type LookupTable,
  type Run,
  type RunInput,
  type RunProgramStep,
  type RunVerdict,
  type RunEvidenceRecord,
} from '../runtime';
