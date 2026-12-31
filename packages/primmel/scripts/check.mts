#!/usr/bin/env node
// primmel — the package toolchain CLI.
//
//   primmel check [--strict] [--audit] [--coverage] [--rules] [--with <pkg-id>=<dir>]… <package-dir>
//   primmel diff  [--json] [--exit-code] [--compare-texts] [--with <pkg-id>=<dir>]… <a> <b>
//   primmel export reqif <package-dir> [--out <file>]
//   primmel export rdf <package-dir> [--out <file>] [--format turtle|jsonld]
//   primmel export retrieval <package-dir> [--out <file>]
//   primmel export impact <package-dir> [--out <file>]
//   primmel export cddal <package-dir> [--out <file>]
//   primmel fmt [--check] <package-dir>
//   primmel migrate [--write] [--json] <package-dir|file>
//   primmel closure <package-dir> [--with <pkg-id>=<dir>]…
//
// (The `check` token is optional for back-compatibility: `primmel
// [--strict]… <package-dir>` runs check as before.)
//
// ── check ──
// The one linter for Recommendation packages (TODO.roadmap/17). Levels:
//   default   — the normal-level rules at their catalog severities
//               (errors fail; warnings print);
//   --strict  — every warning promotes to an error, EXCEPT KNOWN
//               (allowlisted) issues and budget-covered C51/C52/C71
//               coverage warnings (the package's budgets are their
//               allowance);
//   --audit   — additionally runs the audit-level rules (C25
//               mapping-description, C51 coverage-test-evidence,
//               C52 coverage-form-judgment, C71
//               text-coverage-sentence-uncovered) and enforces the
//               per-package coverage budgets (C55, C72).
// --coverage  — prints the normative-text coverage report after the
//               lint (TODO.roadmap/26): per-document covered/uncovered
//               normative sentences with and without allowances, the
//               allowed exclusions, and the duplicate-pair adjudication
//               status. Silent for packages without sources-prd payloads.
// --with (repeatable) maps a package id to a directory, providing the
// resolvePackage locator that makes the composition rules C27–C31
// reachable from the CLI; without it those rules stay silent and a
// manifest-only resolution lint (no content composed) runs instead.
// --rules prints the full rule catalog (check-rules.ts) and exits.
//
// The package allowlist (<package-dir>/.primmel-allowlist.prl) marks
// known debt KNOWN (suppressed, never an error) and STALE (an entry
// that matches nothing — an error; the data was fixed, the entry must
// die). Exit code 1 when any error-severity issue survives.
//
// ── diff (TODO.roadmap/28, doctrine ch. 13) ──
// The structural model diff between two package states — id-keyed,
// tier-annotated, classified (added/removed/changed/moved), with the
// mapping diff (pairs + computed coverage delta) and the clause-drift
// table. One computation, three consumers (§13.3): edition comparison
// (a = old edition dir, b = new edition dir), change audit (working
// tree vs baseline — any two directories), clause-drift detection.
//   --json          — machine-readable report (review-flow wiring);
//   --exit-code     — exit 1 when the diff is non-empty (the CI gate
//                     form of the change audit; default exits 0 — a
//                     diff is a report, not a failure);
//   --compare-texts — additionally read sources-prd sentence payloads
//                     and classify renumbered clauses same-text /
//                     differed (the rewording detector);
//   --with          — as for check: the uses-composition locator.
//
// ── export (TODO.roadmap/27, interop projections) ──
// `primmel export reqif <package-dir> [--out <file>]` projects the
// package's requirements into ReqIF XML (DIN DKE SPEC 99200 profile
// where compatible — src/export/reqif.ts carries the profile mapping,
// the deviations, and the survive/lost doctrine, which is also shipped
// in the document's own header note): document/heading/provision
// spec-objects, modality shall→requirement / should→recommendation /
// may→permission, cross-references from dependencies, conformance-test
// targets, and bindings naming exported ids. ONE-WAY projection — the
// package stays the truth; re-imports are suggestions, never merges.
// Default output is stdout; --out writes the document to a file.
//
// `primmel export rdf <package-dir> [--out <file>] [--format
// turtle|jsonld]` projects the package into an RDF graph in the IEC-ISO
// Core Ontology vocabulary (the smartSDU share's core-ontology.ttl —
// src/export/rdf-vocabulary.ts pins every IRI with citations;
// src/export/rdf.ts carries the mapping, the primmel: extension
// namespace, and the survive/lost doctrine, also shipped as the leading
// Turtle comment): the package as smart:PublicationDocument, classes as
// the smart:Clause tree, requirements as Provision subclasses BY
// MODALITY (shall→smart:Requirement, should→smart:Recommendation,
// may→smart:Permission), conformance tests as primmel:ConformanceTest,
// terms as smart:TermEntry + skosxl labels, guidance as
// ProvisionSupplement notes, provenance as dcterms:source IRIs. Turtle
// is canonical (default); --format jsonld renders the same graph. The
// projection's SHACL shapes (src/export/rdf-shapes.ts) and SPARQL
// competency questions (src/export/rdf-competency-questions.ts) are
// executed in the tests. Same one-way doctrine.
//
// `primmel export retrieval <package-dir> [--out <file>]` projects the
// package into the canonical retrieval document (primmel-ts#65 —
// src/export/retrieval.ts carries the contract): the typed units
// (requirement / conformance_test / term / attribute / behavior /
// calculation / formula / symbol / constraint / characteristic / table /
// sequence / note / state_machine / dimension) with package-authored
// stable ids, document-numbered clause provenance (a producer-internal
// anchor rides as an optional extra, never as the clause), the distinct
// edition / model_version document fields, a per-unit sha256 content
// digest + machine passport, and the package-byte source_hash the
// deployed consumer's pins key on. JSON, byte-deterministic; default
// stdout, --out writes the document to a file.
import {
  readFileSync,
  existsSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { checkPackage } from '../src/check.ts';
import { fmtPackage, type FmtResult } from '../src/fmt.ts';
import {
  migrateFile,
  migratePackage,
  type MigrationResult,
} from '../src/migrate.ts';
import {
  CHECK_RULES,
  FAMILY_INVARIANTS,
  formatRules,
} from '../src/check-rules.ts';
import { MANIFEST_FACETS } from '../src/ser-des/config/manifestSchema.ts';
import { explainRule } from '../src/check-explain.ts';
import { CONSTRUCTS } from '../src/ser-des/config/index.ts';
import { loadPackageWithIssues } from '../src/ser-des/package.ts';
import { censusCli } from './census.mts';
import { exportPackageReqif, type ReqifExport } from '../src/export/reqif.ts';
import { exportPackageRdf, type RdfExport } from '../src/export/rdf.ts';
import {
  exportPackageRetrieval,
  type RetrievalExport,
} from '../src/export/retrieval.ts';
import {
  exportPackageImpact,
  type ImpactExport,
} from '../src/export/impact.ts';
import { exportPackageCddal, type CddalExport } from '../src/export/cddal.ts';
import {
  formatTextCoverageReport,
  packageTextCoverageReport,
} from '../src/text-coverage.ts';
import { diffPackageDirs } from '../src/package-diff.ts';
import { formatDiffReport } from '../src/model-diff.ts';
import { mergeStandards } from '../src/model-merge.ts';
import { dump } from '../src/ser-des/index.ts';
import { closureReport } from '../src/ser-des/package.ts';
import type { ResolvePackage } from '../src/ser-des/package.ts';

const CHECK_USAGE =
  'Usage: primmel check [--strict] [--audit] [--coverage] [--rules] [--manifest-schema] [--explain <rule-id>] [--unitsdb <file>] [--with <pkg-id>=<dir>]… <package-dir>';
const DIFF_USAGE =
  'Usage: primmel diff [--json] [--exit-code] [--compare-texts] [--with <pkg-id>=<dir>]… <a> <b>';
const EXPORT_USAGE =
  'Usage: primmel export reqif|rdf|retrieval|impact|cddal <package-dir> [--out <file>] [--format turtle|jsonld]';

// An unreadable/missing package directory — a positional argument or a
// --with locator target — must not crash with a stack trace: print a
// clean diagnostic and exit 2 (a usage-class failure, not lint findings).
function readablePackageDirProblem(
  target: string,
  needsManifest: boolean,
): string | null {
  try {
    if (!statSync(target).isDirectory()) {
      return 'not a directory';
    }
    readdirSync(target); // readability probe — EACCES surfaces here
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    return err.code === 'ENOENT' ? 'no such directory' : err.message;
  }
  // A locator target is read through readPackageManifest() when the
  // composition runs — a missing manifest would throw deep in the loader.
  if (needsManifest && !existsSync(join(target, 'package.primmel'))) {
    return 'no package.primmel found';
  }
  return null;
}

/** Shared flag/positional/--with parsing for both subcommands. */
function parseArgs(
  args: string[],
  flags: string[],
  usage: string,
  valueFlags: string[] = [],
): {
  flags: Set<string>;
  locator: Map<string, string>;
  values: Map<string, string>;
  positional: string[];
} {
  const seen = new Set<string>();
  const locator = new Map<string, string>();
  const values = new Map<string, string>();
  const positional: string[] = [];
  const addLocator = (spec: string | undefined): void => {
    const eq = spec?.indexOf('=') ?? -1;
    if (!spec || eq <= 0) {
      console.error(usage);
      process.exit(2);
    }
    locator.set(spec!.slice(0, eq), spec!.slice(eq + 1));
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (flags.includes(a)) {
      seen.add(a);
      continue;
    }
    if (a === '--with') {
      addLocator(args[++i]);
      continue;
    }
    if (a.startsWith('--with=')) {
      addLocator(a.slice('--with='.length));
      continue;
    }
    if (valueFlags.includes(a)) {
      const v = args[++i];
      if (v === undefined) {
        console.error(usage);
        process.exit(2);
      }
      values.set(a, v);
      continue;
    }
    const eq = a.indexOf('=');
    if (eq > 2 && valueFlags.includes(a.slice(0, eq))) {
      values.set(a.slice(0, eq), a.slice(eq + 1));
      continue;
    }
    if (a.startsWith('--')) {
      console.error(`unknown flag: ${a}`);
      console.error(usage);
      process.exit(2);
    }
    positional.push(a);
  }
  return { flags: seen, locator, values, positional };
}

function checkCli(args: string[]): void {
  const { flags, locator, values, positional } = parseArgs(
    args,
    ['--strict', '--audit', '--coverage', '--rules', '--manifest-schema'],
    CHECK_USAGE,
    ['--unitsdb', '--explain'],
  );
  const strict = flags.has('--strict');
  const audit = flags.has('--audit');
  const coverage = flags.has('--coverage');

  if (flags.has('--manifest-schema')) {
    // CRITIQUE-2 #10: the manifest's declared facets, published —
    // the second model gets the model's tools.
    console.log('primmel check — the manifest schema (CRITIQUE-2 #10)\n');
    console.log('facet            arity        vocabulary  rules  note');
    for (const f of MANIFEST_FACETS) {
      const kw = f.aliases
        ? `${f.keyword} (${f.aliases.join('/')})`
        : f.keyword;
      console.log(
        `${kw.padEnd(16)} ${f.arity.padEnd(12)} ${(f.vocabulary ? f.vocabulary.join('|') : '').padEnd(10)} ${f.rules.join(',').padEnd(12)} ${f.note}`,
      );
    }
    process.exit(0);
  }

  if (values.has('--explain')) {
    // CLAUDE-2 #7: the adjudication printed, not folklore — why the
    // rule fires, what suppresses it, what each level does.
    for (const line of explainRule(values.get('--explain')!)) {
      console.log(line);
    }
    process.exit(0);
  }
  // The UnitsDB snapshot (kernel#87's plane): a JSON file in the
  // unitsdb release export's shape — the caller supplies the data, the
  // kernel owns no copy. C185 reads it; without it the pins stay
  // inert.
  const unitsdbPath = values.get('--unitsdb');
  let unitsDb: import('./unitsdb').UnitsDbData | undefined;
  if (unitsdbPath !== undefined) {
    try {
      unitsDb = JSON.parse(
        readFileSync(unitsdbPath, 'utf8'),
      ) as import('./unitsdb').UnitsDbData;
    } catch (e) {
      console.error(
        `cannot read the unitsdb snapshot at ${unitsdbPath}: ${(e as Error).message}`,
      );
      process.exit(2);
    }
  }

  if (flags.has('--rules')) {
    const fam = (f: string) => f.padEnd(15);
    console.log('primmel check — rule catalog (TODO.roadmap/17)\n');
    console.log('id   family          level   severity  name (docs)');
    for (const r of CHECK_RULES) {
      console.log(
        `${r.id.padEnd(4)} ${fam(r.family)} ${r.level.padEnd(7)} ${r.severity.padEnd(9)} ${r.name} (${r.docs})`,
      );
    }
    console.log(
      `\n${CHECK_RULES.length} rules. Default level runs the normal rules; ` +
        '--audit adds the audit rules + the coverage budgets (C55/C72); --strict ' +
        'promotes warnings to errors (KNOWN/budgeted issues excepted).',
    );
    console.log('\nfamily invariants (what each family owns — CRITIQUE-2 #9):');
    for (const [family, invariant] of Object.entries(FAMILY_INVARIANTS)) {
      console.log(`  ${family.padEnd(15)} ${invariant}`);
    }
    // The deprecation ladder's standing surface (spec §16, spec#58):
    // C154's arms render their migration paths here, so an adopter reading
    // a C154 warning finds the target WITHOUT hunting the spec.
    const deprecated = CONSTRUCTS.filter(c => c.deprecated);
    if (deprecated.length > 0) {
      console.log(
        '\ndeprecated constructs (C154 construct-deprecated warns on every use):',
      );
      for (const c of deprecated) {
        console.log(`  ${c.keyword} — ${c.deprecated}`);
      }
    } else {
      console.log(
        '\ndeprecated constructs: none — the ladder (warn → error → parse-refuse) is idle.',
      );
    }
    process.exit(0);
  }

  const dir = positional[0];
  if (!dir) {
    console.error(CHECK_USAGE);
    process.exit(2);
  }

  {
    const problem = readablePackageDirProblem(dir, false);
    if (problem !== null) {
      console.error(`cannot read package at ${dir}: ${problem}`);
      process.exit(2);
    }
    for (const target of locator.values()) {
      const targetProblem = readablePackageDirProblem(target, true);
      if (targetProblem !== null) {
        console.error(`cannot read package at ${target}: ${targetProblem}`);
        process.exit(2);
      }
    }
  }

  const issues = checkPackage(dir, {
    strictness: audit ? 'audit' : 'normal',
    strict,
    ...(unitsDb !== undefined ? { unitsDb } : {}),
    ...(locator.size > 0
      ? { resolvePackage: (id: string) => locator.get(id) }
      : {}),
  });
  const counted = issues.filter(i => !i.known);
  const errors = counted.filter(i => i.severity === 'error');
  const warnings = counted.filter(i => i.severity === 'warning');
  const knowns = issues.filter(i => i.known);

  for (const i of issues) {
    const mark = i.known ? 'ℹ' : i.severity === 'error' ? '✗' : '⚠';
    const tag = i.known ? ' KNOWN ' : '';
    console.log(`${mark} [${i.check}]${tag} ${i.message}`);
  }
  console.log(
    `\n${errors.length} errors, ${warnings.length} warnings` +
      (knowns.length > 0 ? `, ${knowns.length} known` : ''),
  );

  if (coverage) {
    // The normative-text coverage report (TODO.roadmap/26) — silent when
    // the package ships no sources-prd payloads.
    const report = packageTextCoverageReport(dir, d =>
      loadPackageWithIssues(d),
    );
    if (report === null) {
      console.log(
        '\n(no sources-prd payloads — the text-coverage metric is silent)',
      );
    } else {
      console.log(`\n${formatTextCoverageReport(report)}`);
    }
  }
  process.exit(errors.length > 0 ? 1 : 0);
}

function diffCli(args: string[]): void {
  const { flags, locator, positional } = parseArgs(
    args,
    ['--json', '--exit-code', '--compare-texts'],
    DIFF_USAGE,
  );
  const [dirA, dirB] = positional;
  if (!dirA || !dirB || positional.length !== 2) {
    console.error(DIFF_USAGE);
    process.exit(2);
  }
  for (const target of [dirA, dirB, ...locator.values()]) {
    const problem = readablePackageDirProblem(
      target,
      target !== dirA && target !== dirB,
    );
    if (problem !== null) {
      console.error(`cannot read package at ${target}: ${problem}`);
      process.exit(2);
    }
  }
  const resolvePackage: ResolvePackage | undefined =
    locator.size > 0 ? (id: string) => locator.get(id) : undefined;
  const { diff } = diffPackageDirs(dirA, dirB, {
    ...(resolvePackage ? { resolvePackage } : {}),
    compareTexts: flags.has('--compare-texts'),
  });
  if (flags.has('--json')) {
    console.log(JSON.stringify(diff, null, 2));
  } else {
    console.log(formatDiffReport(diff));
  }
  // --exit-code: the change-audit gate form — a non-empty diff exits 1.
  process.exit(flags.has('--exit-code') && !diff.empty ? 1 : 0);
}

function exportCli(args: string[]): void {
  const surface = args[0];
  if (
    surface !== 'reqif' &&
    surface !== 'rdf' &&
    surface !== 'retrieval' &&
    surface !== 'impact' &&
    surface !== 'cddal'
  ) {
    console.error(EXPORT_USAGE);
    process.exit(2);
  }
  const { values, positional } = parseArgs(args.slice(1), [], EXPORT_USAGE, [
    '--out',
    '--format',
  ]);
  const dir = positional[0];
  if (!dir || positional.length !== 1) {
    console.error(EXPORT_USAGE);
    process.exit(2);
  }
  // --format is the rdf surface's knob; turtle is canonical (default).
  const rdfFormat = values.get('--format') ?? 'turtle';
  if (surface !== 'rdf' && values.has('--format')) {
    console.error('--format applies to `primmel export rdf` only');
    console.error(EXPORT_USAGE);
    process.exit(2);
  }
  if (surface === 'rdf' && rdfFormat !== 'turtle' && rdfFormat !== 'jsonld') {
    console.error(`unknown format: ${values.get('--format')}`);
    console.error(EXPORT_USAGE);
    process.exit(2);
  }
  const problem = readablePackageDirProblem(dir, true);
  if (problem !== null) {
    console.error(`cannot read package at ${dir}: ${problem}`);
    process.exit(2);
  }
  const n = (count: number, singular: string, plural: string): string =>
    `${count} ${count === 1 ? singular : plural}`;
  let document: string;
  let summary: string;
  try {
    if (surface === 'cddal') {
      const result: CddalExport = exportPackageCddal(dir);
      document = result.cddal;
      summary =
        `${n(result.stats.classes, 'class', 'classes')}, ` +
        `${n(result.stats.instances, 'instance', 'instances')}, ` +
        `${n(result.stats.assignments, 'assignment', 'assignments')}`;
    } else if (surface === 'impact') {
      const result: ImpactExport = exportPackageImpact(dir);
      document = result.json;
      const s = result.stats;
      summary =
        `${n(s.edges, 'edge', 'edges')} ` +
        `(${Object.entries(s.byKind)
          .map(([k, c]) => `${c} ${k}`)
          .join(', ')}), ` +
        `${n(s.elements, 'element', 'elements')} declaring, ` +
        `${n(s.targets, 'target', 'targets')} indexed`;
    } else if (surface === 'retrieval') {
      const result: RetrievalExport = exportPackageRetrieval(dir);
      document = result.json;
      const s = result.stats;
      summary =
        `${n(s.units, 'unit', 'units')} ` +
        `(${Object.entries(s.byKind)
          .map(([k, c]) => `${c} ${k}`)
          .join(', ')}), ` +
        `${n(s.withClause, 'unit', 'units')} clause-cited` +
        (s.anchorOnlyProvenance > 0
          ? `, ${n(s.anchorOnlyProvenance, 'unit', 'units')} with anchor-only provenance (ask-1 debt)`
          : '') +
        (s.nonUrnDocRefs > 0
          ? `, ${n(s.nonUrnDocRefs, 'unit', 'units')} with legacy non-URN doc refs`
          : '') +
        (s.withoutProvenance > 0
          ? `, ${n(s.withoutProvenance, 'unit', 'units')} without provenance`
          : '') +
        (s.withVariants > 0
          ? `, ${n(s.withVariants, 'unit', 'units')} with language variants`
          : '') +
        (s.droppedTextBlocks > 0
          ? `, ${n(s.droppedTextBlocks, 'text block', 'text blocks')} addressed at unprojected elements (dropped)`
          : '');
    } else if (surface === 'reqif') {
      const result: ReqifExport = exportPackageReqif(dir);
      document = result.xml;
      const s = result.stats;
      summary =
        `${n(s.requirements, 'requirement', 'requirements')}, ` +
        `${n(s.requirementClasses, 'requirement class', 'requirement classes')}, ` +
        `${n(s.conformanceTests, 'conformance test', 'conformance tests')}, ` +
        `${n(s.specRelations, 'spec-relation', 'spec-relations')}` +
        (s.droppedReferences.length > 0
          ? `, ${n(s.droppedReferences.length, 'dropped reference', 'dropped references')}`
          : '') +
        (s.unknownObligations > 0
          ? `, ${n(s.unknownObligations, 'unknown obligation (modality undefined)', 'unknown obligations (modality undefined)')}`
          : '');
    } else {
      const result: RdfExport = exportPackageRdf(dir);
      document = rdfFormat === 'jsonld' ? result.jsonld : result.turtle;
      const s = result.stats;
      summary =
        `${n(s.requirements, 'requirement', 'requirements')}, ` +
        `${n(s.requirementClasses, 'requirement class', 'requirement classes')}, ` +
        `${n(s.conformanceTests, 'conformance test', 'conformance tests')}, ` +
        `${n(s.terms, 'term', 'terms')}, ` +
        `${n(s.triples, 'triple', 'triples')}` +
        (s.droppedReferences.length > 0
          ? `, ${n(s.droppedReferences.length, 'dropped reference', 'dropped references')}`
          : '') +
        (s.unknownObligations > 0
          ? `, ${n(s.unknownObligations, 'unknown obligation (typed bare smart:Provision)', 'unknown obligations (typed bare smart:Provision)')}`
          : '');
    }
  } catch (e) {
    // A load/parse failure is a content failure (exit 1), not a usage
    // error — print the loader's message, never a stack trace.
    console.error(`cannot export package at ${dir}: ${(e as Error).message}`);
    process.exit(1);
  }
  const out = values.get('--out');
  if (out !== undefined) {
    try {
      writeFileSync(out, document);
    } catch (e) {
      // An unwritable target is a content failure (exit 1), not a
      // usage error — clean one-line diagnostic, never a stack trace.
      console.error(`cannot write ${out}: ${(e as Error).message}`);
      process.exit(1);
    }
    console.log(`wrote ${out} — ${summary}`);
  } else {
    console.log(document);
  }
  process.exit(0);
}

function migrateCli(argv: string[]): void {
  const write = argv.includes('--write');
  const json = argv.includes('--json');
  const path = argv.filter(a => !a.startsWith('--'))[0];
  if (!path || !existsSync(path)) {
    console.error(
      `cannot read package at ${path || '(none)'}: no such directory or file`,
    );
    process.exit(2);
  }
  let result: MigrationResult;
  try {
    result = statSync(path).isDirectory()
      ? migratePackage(path, { write })
      : (() => {
          const r = migrateFile(path, { write });
          return {
            dir: path,
            files: [r],
            written: r.status === 'migrated' && write ? 1 : 0,
            constructs: r.report?.constructs ?? {},
            carriers: r.report?.carriers ?? {},
            migrated: r.constructs,
            unmapped: r.report?.unmapped ?? [],
          } as MigrationResult;
        })();
  } catch (e) {
    console.error(`cannot migrate ${path}: ${(e as Error).message}`);
    process.exit(2);
  }
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const f of result.files) {
      const out = f.output.startsWith(result.dir + '/')
        ? f.output.slice(result.dir.length + 1)
        : f.output;
      console.log(
        `  ${f.file.startsWith(result.dir + '/') ? f.file.slice(result.dir.length + 1) : f.file}: ${f.status}${f.status === 'migrated' ? (write ? ` -> ${out}` : ` (would write ${out}; pass --write)`) : ''}`,
      );
    }
    console.log(
      `migrate: ${result.files.length} files, ${result.migrated} constructs migrated, ${result.written} written, ${result.unmapped.length} unmapped`,
    );
  }
  process.exit(result.unmapped.length > 0 ? 1 : 0);
}

function fmtCli(argv: string[]): void {
  const check = argv.includes('--check');
  const rest = argv.filter(a => a !== '--check');
  const dir = rest[rest.length - 1];
  if (!dir || !existsSync(dir)) {
    console.error(
      `cannot read package at ${dir || '(none)'}: no such directory`,
    );
    process.exit(2);
  }
  let result: FmtResult;
  try {
    result = fmtPackage(dir, check);
  } catch (e) {
    console.error(`cannot format package at ${dir}: ${(e as Error).message}`);
    process.exit(2);
  }
  for (const f of result.files) {
    const label = f.file.startsWith(dir + '/')
      ? f.file.slice(dir.length + 1)
      : f.file;
    const note =
      f.status === 'formatted'
        ? check
          ? 'would reformat'
          : 'formatted'
        : f.status === 'unchanged'
          ? 'ok'
          : f.status === 'unstable'
            ? 'UNSTABLE — does not round-trip; left as-is'
            : 'skipped (includes)';
    console.log(`  ${label}: ${note}`);
  }
  const unstable = result.files.filter(f => f.status === 'unstable').length;
  console.log(
    `fmt: ${result.files.length} files, ${check ? result.files.filter(f => f.status === 'formatted').length + ' would reformat' : result.written + ' written'}, ${unstable} unstable`,
  );
  process.exit(
    unstable > 0
      ? 2
      : check && result.files.some(f => f.status === 'formatted')
        ? 1
        : 0,
  );
}

const args = process.argv.slice(2);
async function awaitImportPackCli(): Promise<{
  compileAndWritePack: (
    dir: string,
    outDir: string,
    opts: { resolvePackage?: (id: string) => string | undefined },
  ) => unknown;
}> {
  return import('../src/pack-cli') as never;
}

function packCli(args: string[]): void {
  void (async () => {
    // (the body runs async — the import below awaits)
    const dirArg = args.find(a => !a.startsWith('--'));
    const outIx = args.indexOf('--out');
    const outDir = outIx >= 0 ? args[outIx + 1] : undefined;
    if (!dirArg || !outDir) {
      console.error(
        'usage: primmel pack <package-dir> --out <archive-dir> [--with <pkg-id>=<dir>]…',
      );
      process.exit(2);
    }
    // The sibling locator, wired the same way check's --with does: the
    // uses closure composes for the archive (the pack IS the linked
    // whole, the requires pinning its dependencies).
    // The --with locator, parsed inline (the same spec the check arm uses):
    // the uses closure composes for the archive — the pack IS the linked
    // whole, the manifest pinning its dependencies.
    const resolvePackage = (id: string): string | undefined => {
      const eqIx = args.indexOf('--with');
      let found: string | undefined;
      for (let i2 = 0; i2 < args.length - 1; i2++) {
        if (args[i2] === '--with') {
          const spec = args[i2 + 1]!;
          const eq = spec.indexOf('=');
          if (eq > 0 && spec.slice(0, eq) === id) found = spec.slice(eq + 1);
        }
      }
      void eqIx;
      return found;
    };
    const { compileAndWritePack } = await awaitImportPackCli();
    const manifest = compileAndWritePack(resolve(dirArg), resolve(outDir), {
      resolvePackage,
    });
    console.log(
      `pack: ${manifest.id}@${manifest.version} — ${manifest.files.length} files, ${manifest.requires.length} pinned dependencies → ${outDir}`,
    );
  })().catch((e: unknown) => {
    console.error(String((e as Error)?.message ?? e));
    process.exit(1);
  });
}

function closureCli(args: string[]): void {
  const { locator, positional } = parseArgs(
    args,
    [],
    'Usage: primmel closure [--with <pkg-id>=<dir>]… <package-dir>',
  );
  const dir = positional[0];
  if (!dir || positional.length !== 1) {
    console.error(
      'Usage: primmel closure [--with <pkg-id>=<dir>]… <package-dir>',
    );
    process.exit(2);
  }
  const problem = readablePackageDirProblem(dir, true);
  if (problem !== null) {
    console.error(`cannot read package at ${dir}: ${problem}`);
    process.exit(2);
  }
  for (const target of locator.values()) {
    const targetProblem = readablePackageDirProblem(target, true);
    if (targetProblem !== null) {
      console.error(`cannot read package at ${target}: ${targetProblem}`);
      process.exit(2);
    }
  }
  // The closure report (TODO.lang-spec/15, §2a) — machine-readable
  // JSON: the per-dependency state (closed / interface-closed /
  // unresolved), the workspace locator file in scope, and the root.
  // The report is the license boundary: what closed fully, what closed
  // at the interface, what lies outside the licensed scope.
  try {
    const report = closureReport(dir, {
      ...(locator.size > 0
        ? { resolvePackage: (id: string) => locator.get(id) }
        : {}),
    });
    console.log(JSON.stringify(report, null, 2));
    process.exit(0);
  } catch (e) {
    console.error(`closure: ${(e as Error).message}`);
    process.exit(1);
  }
}

function mergeCli(args: string[]): void {
  const usage =
    'Usage: primmel merge --base <dir> --ours <dir> --theirs <dir> [--out <file>] [--with <pkg-id>=<dir>]…';
  const parsed = parseArgs(args, [], usage, [
    '--base',
    '--ours',
    '--theirs',
    '--out',
  ]);
  for (const required of ['--base', '--ours', '--theirs']) {
    if (!parsed.values.get(required)) {
      console.error(usage);
      process.exit(2);
    }
  }
  const locator = parsed.locator;
  const resolve = locator.size ? (id: string) => locator.get(id) : undefined;
  const load = (flag: string) => {
    const dir = parsed.values.get(flag)!;
    const { standard } = loadPackageWithIssues(dir, {
      resolvePackage: resolve,
    });
    if (!standard) {
      console.error(`merge: ${dir} did not load`);
      process.exit(2);
    }
    return standard;
  };
  const base = load('--base');
  const ours = load('--ours');
  const theirs = load('--theirs');
  const r = mergeStandards(base, ours, theirs);

  console.log(
    `merge: ${r.dispositions.length} disposition(s), ${r.conflicts.length} conflict(s)`,
  );
  const byOutcome = new Map<string, number>();
  for (const d of r.dispositions) {
    byOutcome.set(d.outcome, (byOutcome.get(d.outcome) ?? 0) + 1);
  }
  for (const [outcome, n] of [...byOutcome.entries()].sort()) {
    console.log(`  ${n} ${outcome}`);
  }
  for (const c of r.conflicts) {
    if (c.element) {
      console.log(
        `  CONFLICT ${c.key}: modify/delete — ours changed, theirs removed`,
      );
    } else {
      for (const f of c.fields) {
        console.log(
          `  CONFLICT ${c.key} field ${f.name}:\n    ours:   ${f.ours}\n    theirs: ${f.theirs}`,
        );
      }
    }
  }
  const wire = dump(r.standard);
  const out = parsed.values.get('--out');
  if (out) {
    writeFileSync(out, wire);
    console.log(`\nmerged document: ${out}`);
  } else {
    console.log('');
    console.log(wire);
  }
  process.exit(r.conflicts.length > 0 ? 1 : 0);
}

if (args[0] === 'diff') {
  diffCli(args.slice(1));
} else if (args[0] === 'merge') {
  mergeCli(args.slice(1));
} else if (args[0] === 'closure') {
  closureCli(args.slice(1));
} else if (args[0] === 'check') {
  checkCli(args.slice(1));
} else if (args[0] === 'census') {
  censusCli(args.slice(1));
} else if (args[0] === 'export') {
  exportCli(args.slice(1));
} else if (args[0] === 'pack') {
  void packCli(args.slice(1));
} else if (args[0] === 'fmt') {
  fmtCli(args.slice(1));
} else if (args[0] === 'migrate') {
  migrateCli(args.slice(1));
} else {
  checkCli(args); // back-compat: `primmel [flags] <dir>`
}
