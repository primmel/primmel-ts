// ─────────────────────────────────────────────────────────────────────
// Package loader (Primmel v2, gap G8).
//
// A Recommendation package is ONE directory:
//   <dir>/package.primmel     — manifest (the only required file)
//   <dir>/model/*.prl         — instrument/attributes/capabilities/behaviors/conditions
//   <dir>/entities/*.prl      — storable classes
//   <dir>/specification/**/*.prl — requirements/conformance/tables/symbols/calcs
//   <dir>/execution/**/*.prl  — forms/subforms/test-report
//   <dir>/evaluation/*.prl    — workflow/state-machines/processes/roles/etc.
//   <dir>/framework/**/*.prl  — the certification-framework registers (v3.3:
//                             participant kinds, organs, declarations, schemes,
//                             documents, decision rules)
//   <dir>/*.prl               — terminology/references/notes/etc. (root level)
//
// Merge semantics: files are preprocessed (includes resolved) and parsed
// TOGETHER (single token stream), so cross-file references resolve and
// duplicate IDs across files are detected by the parser's dupChecker.
// Deterministic order: manifest first, then files sorted by path.
//
// Provenance (opt-in): loadPackageWithProvenance() additionally reports,
// for every top-level construct, the source file it was parsed from (and
// the construct's file-local span), so tools can save package-aware
// instead of degenerating to a single-file dump. The merge itself is
// untouched: same joined stream, same parse, same resolution.
// ─────────────────────────────────────────────────────────────────────

import { existsSync, readFileSync, readdirSync, statSync } from 'fs';
import { join, resolve } from 'path';
import Standard from '../types/Standard';
import parse from './parse';
import resolveFromConfig from './resolve';
import { PARSER_CONFIG, RESOLVER_CONFIG } from './config';
import { preprocessIncludes } from './includes';
import {
  canonicalSourceToLegacy,
  formatLmlInstance,
  isCanonicalLmlSource,
  lmlProfileStorage,
  preprocessCanonicalRequires,
  type LmlDocument,
  type LmlInstance,
  type LmlTopLevelGeneric,
} from '../lml/index';
import { canonicalManifestDocs } from '../lml/state';
import {
  findWorkspaceLocators,
  localEndpointDir,
  type ClosureEntry,
  type Workspace,
} from './locators';
import { parsePackage } from './config/packageManifest';
import { formFoldChecks, requirementFoldChecks } from './config/check-fold';
import type { Position } from './tokenize';
import type { LoadOptions, LoadResult } from './index';
import type { PackageManifest } from '../types/Package';
import type { ParsedConstruct, ParseContext } from './types';
import type { ValidationIssue } from '../validate';

const CONVENTION_DIRS = [
  'model',
  'entities',
  'specification',
  'execution',
  'evaluation',
  'framework',
];

function collectPrlFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) {
    return out;
  }
  const entries = readdirSync(dir).sort();
  const lmlStems = new Set(
    entries
      .filter(e => e.endsWith('.lml'))
      .map(e => e.slice(0, -'.lml'.length)),
  );
  for (const entry of entries) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...collectPrlFiles(full));
    } else if (entry.endsWith('.lml')) {
      out.push(full);
    } else if (
      (entry.endsWith('.prl') || entry.endsWith('.mmel')) &&
      !lmlStems.has(entry.replace(/\.(prl|mmel)$/, ''))
    ) {
      out.push(full);
    }
  }
  return out;
}

export interface PackageFile {
  path: string;
  role: 'manifest' | 'content';
}

/** Enumerate the files a package merge will load (manifest first, sorted rest). */
export function packageFiles(dir: string): PackageFile[] {
  const abs = resolve(dir);
  const files: PackageFile[] = [];
  const manifestPath = join(abs, 'package.primmel');
  if (existsSync(manifestPath)) {
    files.push({ path: manifestPath, role: 'manifest' });
  }
  const content: string[] = [];
  for (const sub of CONVENTION_DIRS) {
    content.push(...collectPrlFiles(join(abs, sub)));
  }
  // Root-level .prl files (terminology/references/notes/etc.), excluding the
  // manifest and the linter's allowlist (.primmel-allowlist.prl — package
  // metadata for `primmel check`, not package content; check-allowlist.ts).
  for (const entry of readdirSync(abs).sort()) {
    const full = join(abs, entry);
    if (
      statSync(full).isFile() &&
      (entry.endsWith('.prl') ||
        entry.endsWith('.mmel') ||
        (entry.endsWith('.lml') &&
          entry !== '.primmel-allowlist.lml' &&
          entry !== 'profile.lml')) &&
      entry !== 'package.primmel' &&
      entry !== '.primmel-allowlist.prl'
    ) {
      const lml = full.replace(/\.(prl|mmel)$/, '.lml');
      if (
        (entry.endsWith('.prl') || entry.endsWith('.mmel')) &&
        existsSync(lml)
      ) {
        continue;
      }
      content.push(full);
    }
  }
  content.sort();
  for (const p of content) {
    files.push({ path: p, role: 'content' });
  }
  return files;
}

/**
 * Load a Recommendation package directory into one merged Standard.
 * The manifest is attached as `standard.packageManifest`.
 *
 * When `options.resolvePackage` is given and the manifest declares `uses`
 * (or the deprecated `extends`), the whole dependency closure is composed
 * (see composePackage); otherwise only this directory is loaded.
 */
export function loadPackage(
  dir: string,
  options: LoadPackageOptions = {},
): Standard {
  return loadPackageInternal(dir, options).standard;
}

// ─────────────────────────────────────────────────────────────────────
// Per-file provenance (opt-in): which file each top-level construct was
// parsed from. The merge still parses ONE joined token stream per
// package; the loader records each content file's range in that stream
// and maps the parser's construct spans (ParseOptions.withProvenance)
// back to file-local positions. File attribution is by the construct's
// leading keyword token. `include "..."` directives are inlined before
// tokenization, so a construct pulled in by an include attributes to the
// INCLUDING file (the unit the package merge reads).
// ─────────────────────────────────────────────────────────────────────

/** A source position inside a package content file. */
export interface ProvenancePosition {
  /** 1-based line. */
  line: number;
  /** 1-based column (UTF-16 code units). */
  col: number;
  /** 0-based character offset (UTF-16 code units). */
  offset: number;
}

/** Where one top-level construct came from. */
export interface ConstructSource {
  /** Absolute path of the file the construct was parsed from. */
  file: string;
  /** Id of the package that file belongs to. Absent only when the loaded
      directory carries no manifest. Under `uses` composition this names
      the DECLARING package, never the importer. */
  package?: string;
  /** File-local span of the declaration, keyword through payload. */
  span: { start: ProvenancePosition; end: ProvenancePosition };
}

/**
 * The per-file provenance of one package load: every top-level construct
 * the merge parsed, keyed by its Standard collection (the ParseContext
 * field names: `requirements`, `terms`, `instruments`, ...) and its id.
 * The id-less singletons key under their keyword with id ''
 * (`constructs.metadata['']`). A duplicate id records the declaration
 * that won the merge (the last one, matching parser overwrite semantics;
 * the duplicate itself is a parse issue, never silent here).
 */
export interface PackageProvenance {
  /** Absolute path of the root package's manifest, when one was loaded. */
  manifest?: string;
  constructs: Record<string, Record<string, ConstructSource>>;
}

export interface PackageLoadResult extends LoadResult {
  provenance: PackageProvenance;
}

/** A construct reference: the Standard collection + the construct id. */
export interface ConstructRef {
  field: string;
  id: string;
}

export interface SourceFileGroups<T extends ConstructRef> {
  /** Absolute file path to the refs parsed from that file, input order. */
  byFile: Map<string, T[]>;
  /** Refs with no provenance entry (constructs authored after the load);
      the caller assigns their file by the package's conventions. */
  unassigned: T[];
}

/**
 * The inverse of the load for a package-aware save: partition construct
 * references by their source file, one group per file to write back.
 * What a group becomes on disk (full-file re-serialization or a span
 * splice at the recorded range) is the caller's choice; the kernel only
 * attests where each construct came from.
 */
export function groupBySourceFile<T extends ConstructRef>(
  provenance: PackageProvenance,
  refs: readonly T[],
): SourceFileGroups<T> {
  const byFile = new Map<string, T[]>();
  const unassigned: T[] = [];
  for (const ref of refs) {
    const source = provenance.constructs[ref.field]?.[ref.id];
    if (!source) {
      unassigned.push(ref);
      continue;
    }
    const group = byFile.get(source.file);
    if (group) {
      group.push(ref);
    } else {
      byFile.set(source.file, [ref]);
    }
  }
  return { byFile, unassigned };
}

/**
 * Like loadPackageWithIssues(), but also reports the per-file provenance
 * of every top-level construct (PackageProvenance). The merged Standard,
 * the issues, and the composition info are byte-identical to a plain
 * loadPackage() of the same directory: provenance is an observation of
 * the merge, never a change to it.
 */
export function loadPackageWithProvenance(
  dir: string,
  options: LoadPackageOptions = {},
): PackageLoadResult {
  const result = loadPackageInternal(dir, options, true);
  if (!result.provenance) {
    // Unreachable: the internal load always builds provenance when asked.
    throw new Error('loadPackageWithProvenance: provenance not collected');
  }
  return { ...result, provenance: result.provenance };
}

/** One content file's preprocessed text plus its range in the joined
 *  stream the parser sees (start offset and 1-based start line). The
 *  join separator is '\n\n', so a chunk always starts at column 1. */
interface FileChunk {
  path: string;
  text: string;
  start: number;
  lineStart: number;
  /** The canonical LML document this chunk was lowered from, when the
   *  source file is canonical LML (its instances are preserved on the
   *  loaded Standard). */
  canonicalDoc?: LmlDocument;
}

function countNewlines(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charAt(i) === '\n') {
      n++;
    }
  }
  return n;
}

/** The content files of a package directory as join-ready chunks. */
function chunkify(files: PackageFile[]): FileChunk[] {
  const chunks: FileChunk[] = [];
  let offset = 0;
  let line = 1;
  for (const f of files) {
    if (f.role !== 'content') {
      continue;
    }
    let text: string;
    let canonicalDoc: LmlDocument | undefined;
    if (f.path.endsWith('.lml')) {
      const raw = preprocessCanonicalRequires(f.path);
      if (isCanonicalLmlSource(raw)) {
        const parsed = canonicalSourceToLegacy(raw, { file: f.path });
        text = parsed.legacy;
        canonicalDoc = parsed.doc;
      } else {
        text = preprocessIncludes(f.path);
      }
    } else {
      text = preprocessIncludes(f.path);
    }
    chunks.push({
      path: f.path,
      text,
      start: offset,
      lineStart: line,
      ...(canonicalDoc ? { canonicalDoc } : {}),
    });
    offset += text.length + 2;
    line += countNewlines(text) + 2;
  }
  return chunks;
}

function joinChunks(chunks: FileChunk[]): string {
  return chunks.map(c => c.text).join('\n\n');
}

/** The span-free canonical identity of a profile-storage instance: the
 *  same canonical formatting the interchange form emits, so two copies
 *  of one declaration (for example a shared file required into two
 *  composed packages) collapse to one entry. */
function profileInstanceKey(inst: LmlInstance): string {
  return formatLmlInstance(inst);
}

/** The span-free identity of a preserved foreign top-level declaration. */
function profileDeclarationKey(decl: LmlTopLevelGeneric): string {
  return (decl.raw ?? decl.line ?? decl.header ?? JSON.stringify(decl)).trim();
}

/** Preserve every canonical LML construct the chunk set carried on the
 *  composed Standard (foreign/profile instances and foreign
 *  declarations), in chunk order, deduplicated deterministically: the
 *  first occurrence in merge order (dependencies first, root last)
 *  wins, and identical entries are stored once. */
function attachProfileStorage(standard: Standard, chunks: FileChunk[]): void {
  const instances: Standard['profileInstances'] = [];
  const declarations: Standard['profileDeclarations'] = [];
  const seenInstances = new Set<string>();
  const seenDeclarations = new Set<string>();
  for (const chunk of chunks) {
    if (!chunk.canonicalDoc) {
      continue;
    }
    const storage = lmlProfileStorage(chunk.canonicalDoc);
    for (const inst of storage.instances) {
      const key = profileInstanceKey(inst);
      if (seenInstances.has(key)) {
        continue;
      }
      seenInstances.add(key);
      instances.push(inst);
    }
    for (const decl of storage.declarations) {
      const key = profileDeclarationKey(decl);
      if (seenDeclarations.has(key)) {
        continue;
      }
      seenDeclarations.add(key);
      declarations.push(decl);
    }
  }
  standard.profileInstances = instances;
  standard.profileDeclarations = declarations;
}

/** Map the parser's joined-stream construct spans to per-file sources.
 *  Constructs arrive in source order and chunks are in join order, so a
 *  two-pointer walk attributes each construct in O(1) amortized. */
function mapConstructs(
  parsed: ParsedConstruct[],
  chunks: FileChunk[],
  packageId: string | undefined,
): Record<string, Record<string, ConstructSource>> {
  const out: Record<string, Record<string, ConstructSource>> = {};
  let ci = 0;
  for (const c of parsed) {
    while (ci + 1 < chunks.length && c.start.offset >= chunks[ci + 1].start) {
      ci++;
    }
    const chunk = chunks[ci];
    const local = (p: Position): ProvenancePosition => ({
      line: p.line - chunk.lineStart + 1,
      col: p.col,
      offset: p.offset - chunk.start,
    });
    const source: ConstructSource = {
      file: chunk.path,
      ...(packageId !== undefined ? { package: packageId } : {}),
      span: { start: local(c.start), end: local(c.end) },
    };
    (out[c.field] ??= {})[c.id] = source;
  }
  return out;
}

/** Read + parse the manifest of the package at `dir`. Throws when absent
 *  or id-less. */
export function readPackageManifest(path: string): PackageManifest {
  const manifestPath = join(resolve(path), 'package.primmel');
  if (!existsSync(manifestPath)) {
    throw new Error(
      `loadPackage: no package.primmel found in ${resolve(path)}`,
    );
  }
  let text = readFileSync(manifestPath, 'utf8');
  const canonicalDoc = isCanonicalLmlSource(text)
    ? canonicalSourceToLegacy(text, { file: manifestPath }).doc
    : undefined;
  if (canonicalDoc) {
    text = canonicalSourceToLegacy(text, { file: manifestPath }).legacy;
  }
  const ctx = { packageManifest: null as PackageManifest | null };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  parsePackage(text)(ctx as any);
  const manifest = ctx.packageManifest;
  if (manifest && canonicalDoc) {
    canonicalManifestDocs.set(manifest, canonicalDoc);
  }
  if (!manifest || !manifest.id) {
    throw new Error(
      `loadPackage: ${manifestPath} is not a valid package manifest`,
    );
  }
  return manifest;
}

type InternalLoadResult = LoadResult & { provenance?: PackageProvenance };

function loadPackageInternal(
  dir: string,
  options: LoadPackageOptions = {},
  withProvenance = false,
): InternalLoadResult {
  const files = packageFiles(dir);
  if (files.length === 0) {
    throw new Error(`loadPackage: no package files found in ${resolve(dir)}`);
  }

  let manifest: PackageManifest | null = null;
  if (files.some(f => f.role === 'manifest')) {
    manifest = readPackageManifest(dir);
  }
  const chunks = chunkify(files);

  // `uses` composition (TODO.roadmap/05): with a package locator and a
  // manifest declaring imports, load the whole dependency closure and
  // merge it in topological order with no-redefine semantics.
  if (
    manifest &&
    options.resolvePackage &&
    effectiveUses(manifest).length > 0
  ) {
    return composePackage(dir, options, manifest, withProvenance);
  }

  // Parse all content files as ONE token stream: cross-file refs resolve,
  // duplicate IDs across files are caught by the dupChecker.
  const parseOptions = withProvenance
    ? { ...options, withProvenance: true }
    : options;
  // The declared language generation makes the parse STRICT: a package
  // that declares what it targets gets unknown keywords as errors, not
  // the lenient skip (the declared-generation contract, the language
  // critique §1).
  if (manifest?.language) {
    parseOptions.strict = true;
  }
  const ctx = parse(joinChunks(chunks), PARSER_CONFIG, parseOptions);
  if (manifest) {
    ctx.packageManifest = manifest;
    const deprecated = extendsDeprecationIssue(manifest);
    if (deprecated) {
      ctx.issues.push(deprecated);
    }
  }
  const standard = resolveFromConfig(ctx, RESOLVER_CONFIG);
  attachProfileStorage(standard, chunks);
  const result: InternalLoadResult = { standard, issues: ctx.issues };
  if (withProvenance) {
    const manifestFile = files.find(f => f.role === 'manifest')?.path;
    result.provenance = {
      ...(manifestFile !== undefined ? { manifest: manifestFile } : {}),
      constructs: mapConstructs(ctx.constructs ?? [], chunks, manifest?.id),
    };
  }
  return result;
}

/** Like loadPackage(), but also returns parse-time issues (e.g. duplicate
 *  IDs ACROSS package files — the merge parses all content as one stream). */
export function loadPackageWithIssues(
  dir: string,
  options: LoadPackageOptions = {},
): LoadResult {
  return loadPackageInternal(dir, options);
}

// ─────────────────────────────────────────────────────────────────────
// `uses` composition (TODO.roadmap/05) — multi-package topological merge.
//
// A rec = core + N modules + its own overlay. The closure of the root
// manifest's `uses` list (with `extends` treated as a single deprecated
// entry) is resolved through the caller's locator, topologically ordered
// (DFS post-order, deterministic — uses are visited in declared order),
// and merged into ONE Standard:
//   - id-space references resolve ACROSS packages (the merged context is
//     resolved as a whole, exactly like a single-package load);
//   - an overlay may REFERENCE upstream ids but never REDEFINE them — a
//     second declaration of the same id in a downstream package is a load
//     error naming both packages (uses-no-redefine);
//   - cycles in the uses graph are load errors naming the cycle;
//   - post-merge, every `requires` entry must name a composed package id
//     or one of its `provides` entries (error), and every `provides`
//     entry must be required or waived by a downstream package (warning).
// ─────────────────────────────────────────────────────────────────────

/** Locates a package directory by package id (the `uses` resolver). */
export type ResolvePackage = (id: string) => string | undefined;

export interface LoadPackageOptions extends LoadOptions {
  /**
   * Package locator for `uses` composition. When provided and the root
   * manifest declares `uses`/`extends`, the dependency closure is
   * composed; without it the single directory loads as before.
   */
  resolvePackage?: ResolvePackage;
}

export interface CompositionInfo {
  /** Root package id (the one loadPackage was called with). */
  root: string;
  /** Package ids in merge order: dependencies first, root last. */
  order: string[];
  /**
   * The composed (non-root) packages, dependencies-first, with their
   * directories — the KNOWN register travels with the package: a
   * consumer's check applies each provider's own allowlist to the
   * diagnostics its elements contribute (checkPackage's provider
   * pass). Absent on a non-composed load.
   */
  providers?: Array<{ id: string; dir: string }>;
  /**
   * The closure classification (TODO.lang-spec/15, §2a): per-dependency
   * resolution state — `closed` (the content is present locally and
   * composed), `interface-closed` (the endpoint is declared — a
   * registry or git locator, or a product_reference cited not merged —
   * and the content sits behind the interface), `unresolved` (known by
   * name, no locator reaches it — a bare import's declared state, or a
   * local endpoint that misses). The report is the license boundary.
   * Absent when composition did not run.
   */
  closure?: ClosureEntry[];
}

export type CompositionRule =
  | 'uses-resolves'
  | 'uses-no-redefine'
  | 'uses-cycle'
  | 'requires-satisfied'
  | 'namespace-pin-violation'
  | 'locator-undeclared';

/** A composition failure — a hard load error. checkPackage reports these
 *  as linter issues C27–C29, C31 and C119 instead of throwing. */
export class CompositionError extends Error {
  constructor(
    public readonly rule: CompositionRule,
    message: string,
  ) {
    super(message);
    this.name = 'CompositionError';
  }
}

/**
 * The effective import list: `uses` entries plus the deprecated single
 * `extends` (treated as one more uses entry), first occurrence wins.
 */
export function effectiveUses(manifest: PackageManifest): string[] {
  const out: string[] = [];
  for (const u of [
    ...(manifest.uses ?? []),
    ...(manifest.extends ? [manifest.extends] : []),
  ]) {
    if (!out.includes(u)) {
      out.push(u);
    }
  }
  return out;
}

function extendsDeprecationIssue(m: PackageManifest): ValidationIssue | null {
  if (!m.extends) {
    return null;
  }
  return {
    severity: 'warning',
    code: 'extends-deprecated',
    construct: 'package',
    id: m.id,
    message: `package "${m.id}": 'extends ${m.extends}' is deprecated — declare 'uses { ${m.extends} }' instead (extends is treated as a single-entry uses)`,
  };
}

/** The id-keyed ParseContext collections that merge across packages. */
// The composition contract (TODO.roadmap/05): every id-keyed
// ParseContext collection MUST appear here — a missing field is
// silently dropped from `uses` composition. test/merge-fields.test.ts
// guards the equivalence at runtime.
export const MERGE_FIELDS: (keyof ParseContext)[] = [
  'approvals',
  'roles',
  'processes',
  // The abstract-process models (smart TODO.roadmap/40 batch 2) compose
  // like the processes they sequence, with uses-no-redefine semantics.
  'pages',
  'gateways',
  'regs',
  'provisions',
  'dataclasses',
  'events',
  'enums',
  'variables',
  'notes',
  'tables',
  'figures',
  'links',
  'mapProfiles',
  'viewProfiles',
  'terms',
  'forms',
  'subforms',
  'symbols',
  'formulaNotes',
  'calculations',
  'verdicts',
  'referenceMaterials',
  'wireMappings',
  'stringFormats',
  'namespaces',
  'datums',
  'checks',
  'testPointSets',
  'commonTestConditions',
  'competenceKinds',
  // The ISO/IEC 17067 scheme-type register (smart TODO.roadmap/40 batch
  // 2) composes like every register — the scheme-side packages resolve
  // their manifest `scheme_type` against it through `uses` (C122).
  'schemeActivityKinds',
  'schemeTypes',
  'constraints',
  'uncertaintyBudgets',
  'discrepancyRecords',
  'stateMachines',
  'conformanceTests',
  'conformanceClasses',
  'requirements',
  'requirementClasses',
  'instruments',
  'attributeDefinitions',
  'capabilities',
  'behaviors',
  'subjects',
  // The documentary identity slots + the qualitative aspect register
  // (smart TODO.roadmap/40 batch 3) compose like the subject anatomy
  // they enrich, with uses-no-redefine semantics.
  'identitySlots',
  'aspects',
  // The rec promise registers (smart TODO.roadmap/40 batch 3) compose
  // like the subject anatomy they extend, with uses-no-redefine
  // semantics.
  'promiseSets',
  'attestations',
  // The applicant-facing documentation register (smart TODO.roadmap/40
  // batch 3) composes with uses-no-redefine semantics.
  'applicationDeclarations',
  // The evaluation-side wiring + classification cluster (smart
  // TODO.roadmap/40 batch 3) compose with uses-no-redefine semantics.
  'calculationContexts',
  'evaluationDimensions',
  'evaluationProfiles',
  // The certificate rendering contract (smart TODO.roadmap/40 batch 3)
  // composes with uses-no-redefine semantics.
  'certificateTemplates',
  // The certification workflow step register (smart TODO.roadmap/40
  // batch 3) — the rec-overlay deep merge (OVERLAY_DEEP_MERGE_FIELDS).
  // The named pipeline stages (smart TODO.roadmap/40 batch 5) compose
  // with uses-no-redefine semantics.
  // The verification pathways (smart TODO.roadmap/40 batch 3) compose
  // with uses-no-redefine semantics.
  'verificationPathways',
  // The selection rules (smart TODO.roadmap/40 batch 3) compose with
  // uses-no-redefine semantics.
  'labSelectionCriteria',
  'sampleSelectionRules',
  'specimenGovernanceRules',
  // The test-report skeleton composes with uses-no-redefine; the
  // OIML-CS checklist rides the rec-overlay deep merge
  // (OVERLAY_DEEP_MERGE_FIELDS).
  'testReportSkeletons',
  'testReportChecklists',
  'instances',
  'quantityRegisters',
  'duals',
  // The architecture invariants (smart gap-close E9) merge like the
  // note collection they replace — doctrine declared in a foundation
  // package (oiml-smart-core) composes into every rec model.
  'invariants',
  // The required test orderings (smart gap-close E10) merge like the
  // invariants — today the sequences live in a rec package's
  // supplemental YAML; as model content they compose through `uses`
  // like every doctrine collection, with uses-no-redefine protection.
  'testSequences',
  // The per-test evaluation-formula traces (smart gap-close E11) merge
  // like the invariants/test sequences — today the traces live in a rec
  // package's supplemental YAML; as model content they compose through
  // `uses` like every doctrine collection, with uses-no-redefine
  // protection.
  'texts',
  // The certification-framework registers (smart TODO.roadmap/40; the
  // packages-as-SSOT epic) — the framework package's participant kinds
  // and organs compose into every scheme-side model through `uses`.
  'participantKinds',
  'governanceOrgans',
  'declarationKinds',
  'declarationGates',
  'schemeDefinitions',
  'schemeLifecycles',
  'frameworkDocuments',
  'documentPrecedences',
  'decisionRules',
  // The document modules + informative annexes (smart TODO.roadmap/40
  // batch 2) compose like the framework registers they sit beside.
  'documentModules',
  'informativeAnnexes',
  'partAnnexes',
  // The pre-existing drift closed (the packages-as-SSOT epic): these
  // collections existed as constructs but were never merged, so `uses`
  // composition silently dropped them — comments, predicates, the
  // artifact registers, the activity archetypes, connector profiles,
  // monitors, passports, dataspaces, policies, and the top-level
  // dimensions all compose with the same no-redefine semantics now.
  'comments',
  'predicates',
  'artifactDefinitions',
  'artifactInstances',
  'activityArchetypes',
  'connectorProfiles',
  'monitors',
  'passports',
  'dataspaces',
  'policies',
  'dimensions',
];

// ─────────────────────────────────────────────────────────────────────
// The overlay deep-merge opt-in (smart TODO.roadmap/40 batch 3).
//
// The term-only `overlay true` escape (whole-value last-write-wins)
// generalizes to a per-collection opt-in: a collection listed here
// merges an overlay-marked entry FIELD-WISE instead of replacing it —
// entry arrays union by identity key preserving FIRST-SEEN ORDER (the
// smart layer-composer's contract: an overlay's scalars land in place,
// never reorder the base entries to the tail), scalar arrays append
// (union — first occurrence keeps its position), scalars override.
// The marker stays opt-in per collection: everything else keeps
// uses-no-redefine, and terms keep their whole-value replace.
//
// The set grows per collection as its construct lands:
// testReportChecklists (B3.10) — a field name listed before its
// collection exists would be dead config.
// ─────────────────────────────────────────────────────────────────────
export const OVERLAY_DEEP_MERGE_FIELDS: ReadonlySet<string> = new Set([
  // The OIML-CS test-report checklist (B3.10): a rec package's
  // overlay-marked test_report_checklist merges field-wise into the
  // oiml-cs base — entry scalars land IN PLACE (the base order
  // survives; append-at-end would reorder the composition-point
  // entries to the tail).
  'testReportChecklists',
  // The entity classes (the smart core's #data plane): a rec
  // package's overlay-marked class merges field-wise into the core's
  // — attributes union by id in first-seen order (the rec's added
  // fields land beside the core's), scalars override.
  'dataclasses',
  // The quantity registers: an IDENTICAL unit/kind redeclaration is
  // idempotent under composition (the IEC family declares kV/degC per
  // package for standalone self-containment; the merged register
  // unions them away by id — first-seen wins). A DIFFERING entry with
  // the same id overrides field-wise, the extension semantics.
  'quantityRegisters',
]);

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The field-wise overlay merge: entry arrays union by `id` preserving
 *  first-seen order (an entry present in both sides recurses), scalar
 *  arrays append as a union, plain objects merge key-wise, and scalars
 *  override (last write wins). The `overlay` marker itself is consumed
 *  by composition and never survives into the merged value. A NULL
 *  incoming facet is the codec's unstated marker (the YAML overlay
 *  simply does not name the key) — the base value survives: overlay
 *  codecs MUST default unstated optional scalars to null, never ''. */
export function deepMergeOverlay(base: unknown, incoming: unknown): unknown {
  if (Array.isArray(base) && Array.isArray(incoming)) {
    const keyed = (e: unknown): e is { id: string } =>
      isPlainRecord(e) && typeof e.id === 'string';
    const all = [...base, ...incoming];
    if (all.length > 0 && all.every(keyed)) {
      const order: string[] = [];
      const merged = new Map<string, unknown>();
      for (const e of all) {
        if (!merged.has(e.id)) {
          order.push(e.id);
          merged.set(e.id, e);
        } else {
          merged.set(e.id, deepMergeOverlay(merged.get(e.id), e));
        }
      }
      return order.map(id => merged.get(id));
    }
    const out = [...base];
    for (const e of incoming) {
      if (!out.includes(e)) {
        out.push(e);
      }
    }
    return out;
  }
  if (isPlainRecord(base) && isPlainRecord(incoming)) {
    const out: Record<string, unknown> = { ...base };
    for (const [k, v] of Object.entries(incoming)) {
      if (k === 'overlay') {
        continue;
      }
      // A null incoming facet is the codec's unstated marker (the YAML
      // overlay simply does not name the key) — the base value survives.
      if (v === null || v === undefined) {
        continue;
      }
      out[k] = k in out ? deepMergeOverlay(out[k], v) : v;
    }
    return out;
  }
  return incoming;
}

/** Parse one package's content files (manifest excluded) as a single
 *  stream, keeping each file's joined-stream range for provenance. */
function parsePackageContent(
  dir: string,
  options: LoadOptions,
): { ctx: ParseContext; chunks: FileChunk[] } {
  const chunks = chunkify(packageFiles(dir));
  const ctx = parse(joinChunks(chunks), PARSER_CONFIG, options);
  return { ctx, chunks };
}

function composePackage(
  rootDir: string,
  options: LoadPackageOptions,
  rootManifest: PackageManifest,
  withProvenance = false,
): InternalLoadResult {
  const locate = options.resolvePackage!;
  const rootId = rootManifest.id;
  const dirs = new Map<string, string>([[rootId, resolve(rootDir)]]);
  const manifests = new Map<string, PackageManifest>([[rootId, rootManifest]]);

  // The workspace (TODO.lang-spec/15): discovered once, when the first
  // locator-qualified import needs it. Its named endpoints are the ONLY
  // resolution plane a qualified import has — never the ambient
  // locator, never a sibling scan.
  let workspace: Workspace | null | undefined;
  const workspaceOf = (): Workspace | null => {
    if (workspace === undefined) {
      workspace = findWorkspaceLocators(rootDir);
    }
    return workspace;
  };

  // The closure classification (TODO.lang-spec/15, §2a): every edge
  // lands here exactly once — closed (content composed),
  // interface-closed (the endpoint is declared, the content sits behind
  // the interface: a registry/git locator, or a product_reference cited
  // not merged), unresolved (known by name, no locator reaches it).
  const closure: ClosureEntry[] = [];

  // Resolve the uses graph and order it topologically (dependencies
  // first, root last). DFS post-order over the declared uses order —
  // deterministic for a given manifest set.
  const order: string[] = [];
  const color = new Map<string, number>(); // 1 = in stack, 2 = done
  const stack: string[] = [];
  const visit = (id: string): void => {
    color.set(id, 1);
    stack.push(id);
    for (const dep of effectiveUses(manifests.get(id)!)) {
      const c = color.get(dep) ?? 0;
      if (c === 1) {
        throw new CompositionError(
          'uses-cycle',
          `uses cycle: ${[...stack.slice(stack.indexOf(dep)), dep].join(' → ')} — package composition must be acyclic (uses-cycle)`,
        );
      }
      if (c === 2) {
        continue;
      }
      if (!dirs.has(dep)) {
        // The qualifier plane (TODO.lang-spec/15): a
        // `<locator>::<id>` import resolves through the workspace's
        // named endpoint — the qualifier is judged by C187
        // (workspace-locator-declared), never by C27.
        const qualifier = manifests.get(id)!.useLocators?.[dep];
        let dir: string | undefined;
        if (qualifier !== undefined) {
          const ws = workspaceOf();
          const ep = ws?.locators.find(l => l.name === qualifier);
          if (!ep) {
            throw new CompositionError(
              'locator-undeclared',
              `package "${id}" uses "${qualifier}::${dep}", but the workspace declares no locator endpoint "${qualifier}" (workspace-locator-declared)`,
            );
          }
          if (ep.scheme === 'local') {
            dir = localEndpointDir(ws!, ep, dep);
            if (!dir) {
              // Declared, not reached: the declared unresolved state —
              // data in the closure report, never a crash, never
              // silently dropped (§2a: the report is the license
              // boundary).
              closure.push({
                id: dep,
                locator: qualifier,
                scheme: 'local',
                state: 'unresolved',
              });
              color.set(dep, 2);
              continue;
            }
          } else {
            // A registry or git endpoint: declared, the content sits
            // behind the credential — interface-closed. The kernel
            // fetches nothing; the platform layer's resolvers compile
            // behind the same interface.
            closure.push({
              id: dep,
              locator: qualifier,
              scheme: ep.scheme,
              state: 'interface-closed',
            });
            color.set(dep, 2);
            continue;
          }
        } else {
          dir = locate(dep);
          if (!dir) {
            throw new CompositionError(
              'uses-resolves',
              `package "${id}" uses "${dep}", which the package locator cannot resolve (uses-resolves)`,
            );
          }
        }
        const m = readPackageManifest(dir);
        if (m.id !== dep) {
          throw new CompositionError(
            'uses-resolves',
            `package "${id}" uses "${dep}", but the located package (${resolve(dir)}) declares id "${m.id}" (uses-resolves)`,
          );
        }
        dirs.set(dep, dir);
        manifests.set(dep, m);
        if (m.kind === 'product_reference') {
          // Abstract import (TODO.roadmap/36, doctrine ch. 15 §15.3
          // mode 1): a product reference package is CITED at a pinned
          // edition, never content-merged — the import is reference
          // content, not structural inclusion (the consumer maps to it:
          // C24 exempts the edge). The edge is located, id-checked and
          // pin-checked (C83), but contributes nothing to the merge
          // order and its own uses closure is not traversed — a
          // point-in-time import composes nothing downstream.
          closure.push({
            id: dep,
            ...(qualifier !== undefined
              ? { locator: qualifier, scheme: 'local' as const }
              : {}),
            state: 'interface-closed',
          });
          color.set(dep, 2);
          continue;
        }
        closure.push({
          id: dep,
          ...(qualifier !== undefined
            ? { locator: qualifier, scheme: 'local' as const }
            : {}),
          state: 'closed',
          dir: resolve(dir),
        });
      }
      visit(dep);
    }
    stack.pop();
    color.set(id, 2);
    order.push(id);
  };
  visit(rootId);

  // Parse each package's content as one stream (intra-package duplicates
  // are caught by the dupChecker), then merge in topological order with
  // provenance-tracked no-redefine semantics.
  const parseOptions = withProvenance
    ? { ...options, withProvenance: true }
    : options;
  const ctxs = new Map<string, ParseContext>();
  const pkgChunks = new Map<string, FileChunk[]>();
  for (const id of order) {
    // The declared language generation makes THAT package's parse strict
    // (per-package contracts: the root's declaration does not bind the
    // dependencies, and vice versa).
    const pkgOptions = { ...parseOptions };
    const pkgManifest = manifests.get(id);
    if (pkgManifest?.language) {
      pkgOptions.strict = true;
    }
    const parsed = parsePackageContent(dirs.get(id)!, pkgOptions);
    ctxs.set(id, parsed.ctx);
    pkgChunks.set(id, parsed.chunks);
  }
  const provenance = new Map<string, Map<string, string>>();
  for (const field of MERGE_FIELDS) {
    provenance.set(field, new Map());
  }
  const acc = ctxs.get(order[0]!)!;
  for (const field of MERGE_FIELDS) {
    for (const key of Object.keys(acc[field] as Record<string, unknown>)) {
      provenance.get(field)!.set(key, order[0]!);
    }
  }
  // Requirement-namespace pins (the smart AGENTS.d/07 pin doctrine,
  // TODO.editor/05 Q3 — linter rule C119): a requirement scope declared
  // by an upstream package is OWNED by that package — a downstream
  // package may reference its provisions but MUST NOT declare a
  // requirement class or a requirement whose id sits at or under an
  // owned namespace (the REC-WINS merge would otherwise silently
  // redefine scheme provisions). The exact-id case is uses-no-redefine
  // above; this guard is the strict-descendant leg.
  //
  // The owned scope is PREFERABLY the document_module's declared
  // `namespace` (smart TODO.roadmap/40 batch 2 — the explicit pin); the
  // requirement_class id paths remain the derivation fallback for
  // packages declaring no module. The declared pin is harvested FIRST,
  // so a package whose module namespace differs from its requirement-
  // class id path pins the DECLARED scope, not the derived one.
  const ownedScopes = new Map<string, string>(); // scope id → owning package
  const harvestScopes = (id: string, ctx: ParseContext) => {
    for (const m of Object.values(ctx.documentModules)) {
      if (m.namespace !== '' && !ownedScopes.has(m.namespace)) {
        ownedScopes.set(m.namespace, id);
      }
    }
    for (const key of Object.keys(ctx.requirementClasses)) {
      if (!ownedScopes.has(key)) {
        ownedScopes.set(key, id);
      }
    }
  };
  const pinGuard = (id: string, next: ParseContext) => {
    if (ownedScopes.size === 0) {
      return;
    }
    for (const field of ['requirementClasses', 'requirements'] as const) {
      const label =
        field === 'requirementClasses' ? 'requirement class' : 'requirement';
      for (const key of Object.keys(next[field])) {
        for (const [scope, owner] of ownedScopes) {
          if (key.startsWith(scope + '/')) {
            throw new CompositionError(
              'namespace-pin-violation',
              `package "${id}" declares ${label} "${key}" under the requirement namespace "${scope}" owned by package "${owner}" — a layer-owned namespace is single-sourced: a downstream package may reference its provisions, never declare scopes or requirements at or under it (namespace-pin-violation)`,
            );
          }
        }
      }
    }
  };
  harvestScopes(order[0]!, acc);
  for (const id of order.slice(1)) {
    const next = ctxs.get(id)!;
    pinGuard(id, next);
    for (const field of MERGE_FIELDS) {
      const target = acc[field] as Record<string, unknown>;
      const pm = provenance.get(field)!;
      for (const [key, value] of Object.entries(
        next[field] as Record<string, unknown>,
      )) {
        // A folded check is the parse-side view of its owner spelling
        // (C161, TODO.lang-gaps/03) — derived data, never authored: it
        // never merges as a declaration of its own. The re-derivation
        // below the loop recomputes the composed closure's folds from
        // the MERGED owners, so an overlay-redeclared owner replaces
        // the view under the owner's own merge semantics and two
        // packages declaring the same-named owner never collide on the
        // derived id.
        if (
          field === 'checks' &&
          (value as { folds?: unknown }).folds !== undefined
        ) {
          continue;
        }
        const prior = pm.get(key);
        if (prior !== undefined) {
          // The overlay marker (Extension: explicit redefine). Authors
          // set `overlay true` inside a construct body when their
          // entry intentionally supersedes an upstream package's.
          // Terms keep the historical whole-value last-write-wins
          // (e.g. ISO/IEC 17065:2012 `impartiality` overriding ISO/IEC
          // 17000:2020's); the OVERLAY_DEEP_MERGE_FIELDS opt-ins merge
          // field-wise (smart TODO.roadmap/40 batch 3).
          const isOverlay =
            typeof value === 'object' &&
            value !== null &&
            (value as { overlay?: boolean }).overlay === true &&
            (field === 'terms' ||
              field === 'processes' ||
              field === 'attributeDefinitions' ||
              field === 'certificateTemplates' ||
              OVERLAY_DEEP_MERGE_FIELDS.has(field));
          if (!isOverlay) {
            throw new CompositionError(
              'uses-no-redefine',
              `package "${id}" redefines ${String(field)} id "${key}" already declared by package "${prior}" — an overlay may reference upstream ids, never redefine them (uses-no-redefine)`,
            );
          }
          if (OVERLAY_DEEP_MERGE_FIELDS.has(field)) {
            // The checklist's orphan-overlay guard (C141's composition
            // leg, smart TODO.roadmap/40 batch 3): an overlay entry
            // must name an UPSTREAM entry id — a fresh id is the
            // census's R2 residue failure mode (a rec-bound string
            // landing on an entry the base never declared).
            if (field === 'testReportChecklists') {
              const baseIds = new Set(
                (
                  (target[key] as { entries?: { id: string }[] }).entries ?? []
                ).map(e => e.id),
              );
              for (const e of (value as { entries?: { id: string }[] })
                .entries ?? []) {
                if (!baseIds.has(e.id)) {
                  acc.issues.push({
                    severity: 'error',
                    code: 'orphan-overlay-entry',
                    construct: 'test_report_checklist',
                    id: key,
                    message: `package "${id}" overlay test_report_checklist "${key}" declares entry "${e.id}", which no upstream package's checklist carries — an overlay adds rec-bound strings to an upstream entry, never a fresh entry (orphan-overlay-entry)`,
                  });
                }
              }
            }
            // Fall through with the field-wise merge; the marker is
            // consumed (never survives into the merged entry).
            target[key] = deepMergeOverlay(target[key], value);
            pm.set(key, id);
            continue;
          }
          // Fall through: overlay term replaces the prior entry.
        }
        target[key] = value;
        pm.set(key, id);
      }
    }
    acc.issues.push(...next.issues);
    if (!acc.metadata && next.metadata) {
      acc.metadata = next.metadata;
    }
    harvestScopes(id, next);
  }

  // The fold plane re-derives from the MERGED owners (C161,
  // TODO.lang-gaps/03): folded checks are the parse-side view of the
  // retired boolean spellings, so the composed closure's views are
  // recomputed from the merged forms / requirements — the one
  // derivation (ser-des/config/check-fold.ts) replayed over the merge's
  // outcome, never merged as data of their own. (The validate_measurement
  // leg retired with its spelling's parse refusal — wave 03 PR 3; the
  // two acceptance_criteria legs retired with theirs — wave 03 PR 4.)
  {
    const checks = acc.checks;
    for (const key of Object.keys(checks)) {
      if (checks[key].folds !== undefined) {
        delete checks[key];
      }
    }
    for (const form of Object.values(acc.forms)) {
      for (const fold of formFoldChecks(form)) {
        checks[fold.id] = fold;
      }
    }
    for (const requirement of Object.values(acc.requirements)) {
      for (const fold of requirementFoldChecks(requirement)) {
        checks[fold.id] = fold;
      }
    }
  }

  // Post-merge: every requires entry names a composed package id or one
  // of its provides entries (satisfied by the composed set, not by the
  // requiring package itself).
  for (const id of order) {
    const m = manifests.get(id)!;
    for (const req of m.requires ?? []) {
      // The SCOPED form (`<packageId>:<token>`) names THAT package's
      // provides token — the same convention the waives entries use.
      // The bare form matches any composed package's id or provides.
      // A scoped require's package may sit OUTSIDE the uses closure
      // (requires never content-merges — the capability-closure
      // doctrine): resolve its MANIFEST through the locator for this
      // check, without merging content.
      const at = req.indexOf(':');
      const scoped =
        at > 0 ? { pkg: req.slice(0, at), token: req.slice(at + 1) } : null;
      let scopedProvides: string[] | null = null;
      if (scoped && !order.includes(scoped.pkg)) {
        try {
          // Locate + read the manifest ONLY (requires never
          // content-merges — the capability-closure doctrine).
          const dir = locate(scoped.pkg);
          if (dir) {
            const rm = readPackageManifest(dir);
            scopedProvides = rm.provides ?? [];
            manifests.set(scoped.pkg, rm);
          }
        } catch {
          // unresolvable → the check below fails it as unsatisfied
        }
      }
      const satisfied = scoped
        ? order.includes(scoped.pkg)
          ? (manifests.get(scoped.pkg)!.provides ?? []).includes(scoped.token)
          : (scopedProvides ?? []).includes(scoped.token)
        : order.some(
            other =>
              other !== id &&
              (other === req ||
                (manifests.get(other)!.provides ?? []).includes(req)),
          );
      if (!satisfied) {
        throw new CompositionError(
          'requires-satisfied',
          `package "${id}" requires "${req}", which no package in the composition provides (requires-satisfied)`,
        );
      }
    }
  }

  // Every provides entry must be consumed by a downstream package (its
  // requires) or explicitly waived — a warning, not an error. The root
  // package has no downstream, so its provides are exempt.
  const compositionIssues: ValidationIssue[] = [];
  order.forEach((id, i) => {
    // The ROOT package has no downstream — its provides are exempt
    // (the doctrine the comment below states; the exemption itself
    // was missing — a root's own tokens are its public surface, not
    // an unconsumed dependency).
    if (i === order.length - 1) {
      return;
    }
    const m = manifests.get(id)!;
    const downstream = order.slice(i + 1);
    for (const p of m.provides ?? []) {
      const consumed = downstream.some(o => {
        const reqs = manifests.get(o)!.requires ?? [];
        // the scoped capability form (`pkg:token`, the shape C31's
        // requires-satisfied resolves) consumes the token too — the
        // composition doctrine's two legs agree on the scoped shape
        return reqs.includes(p) || reqs.includes(`${id}:${p}`);
      });
      const waived = downstream.some(o =>
        (manifests.get(o)!.waives ?? []).some(
          w => w === p || w === `${id}:${p}`,
        ),
      );
      if (!consumed && !waived) {
        compositionIssues.push({
          severity: 'warning',
          code: 'provides-unconsumed',
          construct: 'package',
          id: `${id}:${p}`,
          message: `package "${id}" provides "${p}", which no downstream package requires or waives (provides-consumed-or-waived)`,
        });
      }
    }
  });
  for (const m of manifests.values()) {
    const deprecated = extendsDeprecationIssue(m);
    if (deprecated) {
      compositionIssues.push(deprecated);
    }
  }

  acc.packageManifest = rootManifest;
  const standard = resolveFromConfig(acc, RESOLVER_CONFIG);
  attachProfileStorage(
    standard,
    order.flatMap(id => pkgChunks.get(id) ?? []),
  );
  const result: InternalLoadResult = {
    standard,
    issues: [...acc.issues, ...compositionIssues],
    composition: {
      root: rootId,
      order,
      providers: order
        .slice(0, -1)
        .filter(id => dirs.has(id))
        .map(id => ({ id, dir: resolve(dirs.get(id)!) })),
      closure,
    },
  };
  if (withProvenance) {
    // Fold in merge order with last-write-wins, mirroring the merge
    // exactly: illegal redefines threw above (uses-no-redefine), so the
    // only overwrites possible here are the legal overlay=true entries
    // (terms and the OVERLAY_DEEP_MERGE_FIELDS opt-ins), whose
    // provenance must name the OVERLAYING package's file.
    const constructs: Record<string, Record<string, ConstructSource>> = {};
    for (const id of order) {
      const perPackage = mapConstructs(
        ctxs.get(id)!.constructs ?? [],
        pkgChunks.get(id)!,
        id,
      );
      for (const [field, byId] of Object.entries(perPackage)) {
        const target = (constructs[field] ??= {});
        for (const [constructId, source] of Object.entries(byId)) {
          target[constructId] = source;
        }
      }
    }
    result.provenance = {
      manifest: join(resolve(rootDir), 'package.primmel'),
      constructs,
    };
  }
  return result;
}

// ─────────────────────────────────────────────────────────────────────
// The closure report (TODO.lang-spec/15, PROPOSAL-model-separation §2a).
//
// Model closure is a first-class, declared state of a workspace. The
// report classifies every dependency of the package at `dir` —
//   closed            every dependency's content is present locally;
//   interface-closed  the endpoint is declared (a registry or git
//                     locator, or a product_reference cited not merged)
//                     and the content sits behind the interface;
//   unresolved        known by name, no locator reaches it — a bare
//                     import's declared state, or a local endpoint that
//                     misses.
// The report is DATA — never a crash, never silently dropped: it is the
// license boundary, per-package evidence of what closed fully, what
// closed at the interface, and what lies outside the licensed scope.
// Unlike composePackage (whose composition failures are hard errors the
// linter reports under C27–C29/C187), the report never throws: an
// unparseable or missing manifest classifies the dependency unresolved.
// ─────────────────────────────────────────────────────────────────────

export interface ClosureReport {
  /** The root package id. */
  root: string;
  /** The workspace locator file, when an ancestor declares one. */
  workspace: string | null;
  /** Per-dependency state, in declared DFS order (each id once). */
  dependencies: ClosureEntry[];
}

/**
 * The per-dependency closure state of the package at `dir`. Bare
 * imports resolve through the caller's `resolvePackage` locator (the
 * CLI's `--with` map); locator-qualified imports resolve through the
 * workspace's named endpoints. The kernel's local-endpoint resolution
 * is the same one composePackage uses, so a report and a composition
 * agree on every state.
 */
export function closureReport(
  dir: string,
  options: { resolvePackage?: ResolvePackage } = {},
): ClosureReport {
  const locate = options.resolvePackage;
  const rootDir = resolve(dir);
  const workspace = findWorkspaceLocators(rootDir);
  const rootManifest = readPackageManifest(rootDir);
  const rep: ClosureReport = {
    root: rootManifest.id,
    workspace: workspace?.file ?? null,
    dependencies: [],
  };
  const seen = new Set<string>();

  // A located directory: the manifest decides closed vs
  // interface-closed (a product_reference is cited, never merged) and
  // carries the traversal; an unreadable one is unresolved.
  const visitLocal = (id: string, depDir: string, qualifier?: string): void => {
    let m: PackageManifest | null = null;
    try {
      m = readPackageManifest(depDir);
    } catch {
      m = null;
    }
    if (!m || m.id !== id) {
      rep.dependencies.push({
        id,
        ...(qualifier !== undefined
          ? { locator: qualifier, scheme: 'local' as const }
          : {}),
        state: 'unresolved',
      });
      return;
    }
    if (m.kind === 'product_reference') {
      rep.dependencies.push({
        id,
        ...(qualifier !== undefined
          ? { locator: qualifier, scheme: 'local' as const }
          : {}),
        state: 'interface-closed',
      });
      return;
    }
    rep.dependencies.push({
      id,
      ...(qualifier !== undefined
        ? { locator: qualifier, scheme: 'local' as const }
        : {}),
      state: 'closed',
      dir: resolve(depDir),
    });
    visit(m);
  };

  const visit = (m: PackageManifest): void => {
    for (const dep of effectiveUses(m)) {
      if (seen.has(dep)) {
        continue;
      }
      seen.add(dep);
      const qualifier = m.useLocators?.[dep];
      if (qualifier !== undefined) {
        const ep = workspace?.locators.find(l => l.name === qualifier);
        if (!ep) {
          rep.dependencies.push({
            id: dep,
            locator: qualifier,
            state: 'unresolved',
          });
          continue;
        }
        if (ep.scheme === 'local') {
          const depDir = localEndpointDir(workspace!, ep, dep);
          if (!depDir) {
            rep.dependencies.push({
              id: dep,
              locator: qualifier,
              scheme: 'local',
              state: 'unresolved',
            });
            continue;
          }
          visitLocal(dep, depDir, qualifier);
        } else {
          rep.dependencies.push({
            id: dep,
            locator: qualifier,
            scheme: ep.scheme,
            state: 'interface-closed',
          });
        }
        continue;
      }
      const depDir = locate?.(dep);
      if (!depDir) {
        rep.dependencies.push({ id: dep, state: 'unresolved' });
        continue;
      }
      visitLocal(dep, depDir);
    }
  };

  visit(rootManifest);
  return rep;
}
