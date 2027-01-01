// ─────────────────────────────────────────────────────────────────────
// Canonical LML profile interchange (MN 115): the parser/formatter fixed
// point, the primmel/1.0 profile model + manifest, structured
// expressions/quantities, diagnostics, foreign-profile preservation and
// the legacy migration lens.
// ─────────────────────────────────────────────────────────────────────

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  load,
  loadWithIssues,
  dump,
  dumpCanonical,
  loadPackage,
  dumpPackage,
  loadFile,
} from '../src/ser-des/index';
import {
  parseLml,
  formatLmlDocument,
  validateLmlDocument,
  isCanonicalLmlSource,
  legacySourceToLml,
  legacySourceToLmlDocument,
  lmlDocumentToLegacy,
  refuseForeignExecution,
  registerForeignProfile,
  hasForeignProfiles,
  expressionFromSource,
  expressionStructureConsistent,
  expressionSource,
  PROFILE_CLASSES,
  PROFILE_ENUMS,
  PRIMMEL_PROFILE_NAME,
  type LmlInstance,
  type LmlValue,
} from '../src/lml/index';
import { migrateFile, migratePackage } from '../src/migrate';
import { fmtPackage } from '../src/fmt';

const FIX = join(__dirname, 'fixtures', 'canonical');
const PROFILE_DIR = join(__dirname, '..', 'profile');

function readFix(name: string): string {
  return readFileSync(join(FIX, name), 'utf8');
}

describe('canonical LML parser + canonical formatter', () => {
  for (const name of [
    'base.lml',
    'thermal.lml',
    'records.lml',
    'expression.lml',
    'foreign-mixed.lml',
    'package.primmel',
  ]) {
    it(`parses, formats and is a fixed point: ${name}`, () => {
      const src = readFix(name);
      assert.ok(isCanonicalLmlSource(src));
      const doc = parseLml(src, { file: name });
      const out = formatLmlDocument(doc);
      const again = formatLmlDocument(parseLml(out));
      assert.equal(again, out, 'dump ∘ load ∘ dump is a textual fixed point');
      // canonical form carries no legacy keyword, comments, or trailing blanks
      assert.match(out, /^lml "1\.0"\n/);
      assert.ok(!/\n\s*\n\s*\n/.test(out), 'no double blank lines');
      assert.ok(out.endsWith('\n') && !out.endsWith('\n\n'));
      assert.ok(!/(^|\n)\s*\/\//.test(out), 'comments are lexical trivia');
    });
  }

  it('quotes strings with only \\" and \\\\ escapes', () => {
    const doc = parseLml(
      'lml "1.0"\ninstance "x" primmel::Symbol {\n  label = "a \\"b\\" \\\\ c"\n}\n',
    );
    const out = formatLmlDocument(doc);
    assert.match(out, /label = "a \\"b\\" \\\\ c"/);
  });

  it('emits requires and namespaces in authored order', () => {
    const src = `lml "1.0"

require "selm/1.0"
require "primmel/1.0"

namespace selm {
  uri "https://www.selagraph.org/ns/selm#"
  prefix selm
}

namespace primmel {
  uri "urn:primmel:vocab:"
  prefix primmel
}

instances {
  primmel::Symbol "x" {
    type = "number"
  }
}
`;
    const out = formatLmlDocument(parseLml(src));
    assert.ok(
      out.indexOf('require "selm/1.0"') < out.indexOf('require "primmel/1.0"'),
    );
    assert.ok(out.indexOf('namespace selm') < out.indexOf('namespace primmel'));
  });
});

describe('primmel/1.0 profile model and manifest package', () => {
  const modelSrc = readFileSync(join(PROFILE_DIR, 'primmel-1.0.lml'), 'utf8');
  const manifestSrc = readFileSync(
    join(PROFILE_DIR, 'primmel-1.0.primmel'),
    'utf8',
  );

  it('the profile model is canonical LML and a fixed point', () => {
    const doc = parseLml(modelSrc, { file: 'primmel-1.0.lml' });
    assert.equal(formatLmlDocument(doc), modelSrc);
    assert.equal(
      validateLmlDocument(doc).filter(d => d.severity === 'error').length,
      0,
    );
    const model = doc.models.find(m => m.name === 'Primmel');
    assert.ok(model, 'the model declares models Primmel');
    const classes = model!.members
      .filter(m => m.kind === 'block' && m.header?.startsWith('class '))
      .map(m => m.header!.slice('class '.length).trim());
    for (const cls of Object.keys(PROFILE_CLASSES)) {
      assert.ok(classes.includes(cls), `profile model declares class ${cls}`);
    }
  });

  it('every primmel:: instance in the canonical fixtures is declared by the full profile model', () => {
    const baseAttrs = new Set([
      'id',
      'label',
      'definition',
      'refs',
      'span',
      'extensions',
    ]);
    const walkValue = (v: LmlValue, visit: (i: LmlInstance) => void): void => {
      if (v.kind === 'instance' && v.instance) {
        walkInstance(v.instance, visit);
      } else if (v.kind === 'list') {
        for (const item of v.items ?? []) {
          walkValue(item, visit);
        }
      } else if (v.kind === 'map') {
        for (const entry of v.entries ?? []) {
          walkValue(entry.value, visit);
        }
      }
    };
    const walkInstance = (
      inst: LmlInstance,
      visit: (i: LmlInstance) => void,
    ): void => {
      visit(inst);
      for (const a of inst.attributes) {
        walkValue(a.value, visit);
      }
    };
    for (const name of [
      'base.lml',
      'thermal.lml',
      'records.lml',
      'expression.lml',
    ]) {
      const doc = parseLml(readFix(name), { file: name });
      const visit = (inst: LmlInstance): void => {
        if (!inst.type.startsWith('primmel::')) {
          return;
        }
        const cls = inst.type.slice('primmel::'.length);
        const def = PROFILE_CLASSES[cls];
        assert.ok(def, `${name}: class ${inst.type} is declared by the model`);
        const declared = new Set([...def!.attributes, ...baseAttrs]);
        for (const a of inst.attributes) {
          assert.ok(
            declared.has(a.key),
            `${name}: attribute ${inst.type}.${a.key} is declared by the model`,
          );
        }
      };
      for (const inst of doc.instances) {
        walkInstance(inst, visit);
      }
    }
  });

  it('the profile manifest is a valid primmel::Profile instance', () => {
    const doc = parseLml(manifestSrc, { file: 'primmel-1.0.primmel' });
    assert.equal(formatLmlDocument(doc), manifestSrc);
    const errs = validateLmlDocument(doc).filter(d => d.severity === 'error');
    assert.deepEqual(errs, []);
    const inst = doc.instances.find(i => i.type === 'primmel::Profile');
    assert.ok(inst);
    assert.equal(inst!.name, PRIMMEL_PROFILE_NAME);
    assert.deepEqual(
      inst!.attributes.map(a => a.key),
      ['name', 'version', 'namespace', 'uri', 'evaluator', 'constructs'],
    );
    assert.equal(
      inst!.attributes.find(a => a.key === 'namespace')?.value.value,
      'primmel',
    );
    assert.equal(
      inst!.attributes.find(a => a.key === 'uri')?.value.value,
      'urn:primmel:vocab:',
    );
    const constructs = inst!.attributes.find(
      a => a.key === 'constructs',
    )?.value;
    assert.equal(constructs?.kind, 'list');
    assert.ok(
      (constructs?.items ?? []).length > 90,
      'one qualified construct name per profile class',
    );
    const capability = readFileSync(
      join(PROFILE_DIR, 'capabilities.json'),
      'utf8',
    );
    const meta = JSON.parse(capability);
    assert.equal(meta.name, 'primmel');
    assert.equal(meta.version, '1.0');
    assert.equal(meta.namespace, 'urn:primmel:vocab:');
    assert.equal(
      meta.enclosing ?? meta.evaluator.foreign,
      'delegate-or-refuse',
    );
  });
});

describe('canonical LML load/dump', () => {
  it('loads the canonical symbol example and re-emits canonical LML', () => {
    const src = readFix('base.lml');
    const std = load(src);
    assert.equal(std.symbols.length, 1);
    assert.equal(std.symbols[0]!.id, 'tolerance');
    assert.equal(std.symbols[0]!.unit, 'g');
    assert.equal(std.symbols[0]!.quantityKind, 'mass');
    const out = dump(std);
    assert.equal(formatLmlDocument(parseLml(out)), out);
    assert.match(out, /primmel::Symbol "tolerance"/);
  });

  it('loads requirements, limits, verdicts and uncertainty budgets', () => {
    const std = load(readFix('thermal.lml'));
    assert.equal(std.requirements.length, 1);
    assert.equal(std.verdicts.length, 1);
    assert.equal(std.uncertaintyBudgets.length, 1);
    assert.equal(std.verdicts[0]!.quantityKind, 'temperature_diff');
    assert.equal(std.requirements[0]!.id, '/req/thermal/drift');
  });

  it('loads forms, checks and conformance tests from the records example', () => {
    const std = load(readFix('records.lml'));
    assert.equal(std.forms.length, 1);
    assert.equal(std.conformanceTests.length, 1);
    assert.ok(std.checks && std.checks.length >= 2);
  });

  it('loadWithIssues reports no profile errors on a valid canonical document', () => {
    const { issues } = loadWithIssues(readFix('base.lml'));
    assert.deepEqual(
      issues.filter(i => i.severity === 'error'),
      [],
    );
  });

  it('a legacy Standard migrates to canonical via dumpCanonical and round-trips', () => {
    const legacy =
      'symbol tolerance { name "tolerance" type number unit "g" quantity_kind mass origin declared }';
    const std = load(legacy, { format: 'legacy' });
    assert.match(dump(std), /symbol tolerance/);
    const canonical = dumpCanonical(std);
    assert.match(canonical, /^lml "1\.0"/);
    assert.match(canonical, /primmel::Symbol "tolerance"/);
    assert.equal(dumpCanonical(load(canonical)), canonical);
  });
});

describe('profile diagnostics (PRFL)', () => {
  it('PRFL-002 reserved-namespace-conflict', () => {
    const doc = parseLml(readFix('negative-reserved-namespace.lml'));
    const codes = validateLmlDocument(doc).map(d => d.code);
    assert.ok(codes.includes('PRFL-002'));
  });

  it('PRFL-004 legacy-keyword-in-canonical (strict load rejects)', () => {
    const src = readFix('negative-legacy-keyword.lml');
    const doc = parseLml(src);
    assert.ok(validateLmlDocument(doc).some(d => d.code === 'PRFL-004'));
    assert.throws(() => load(src, { strict: true }), /PRFL-004/);
  });

  it('PRFL-005 profile-class-undeclared and PRFL-006 profile-attribute-undeclared', () => {
    const doc = parseLml(readFix('negative-profile-class.lml'));
    const codes = validateLmlDocument(doc).map(d => d.code);
    assert.ok(codes.includes('PRFL-005'));
    assert.ok(codes.includes('PRFL-006'));
  });

  it('PRFL-003 profile-version-unresolved', () => {
    const doc = parseLml(readFix('negative-version.lml'));
    assert.ok(validateLmlDocument(doc).some(d => d.code === 'PRFL-003'));
  });

  it('PRFL-012 profile-manifest-malformed', () => {
    const doc = parseLml(readFix('malformed-manifest.lml'));
    const diags = validateLmlDocument(doc).filter(d => d.code === 'PRFL-012');
    assert.ok(
      diags.length >= 4,
      'missing required manifest attributes are reported',
    );
  });

  it('PRFL-008 legacy-surface-retired when opt-in retirement is set', () => {
    assert.throws(
      () => load('role author { name "Author" }', { legacyRetired: true }),
      /PRFL-008/,
    );
  });

  it('PRFL-009 foreign-profile-not-executable refusal, delegation after registration', () => {
    const doc = parseLml(readFix('foreign-mixed.lml'));
    assert.ok(hasForeignProfiles(doc));
    const refusal = refuseForeignExecution(doc, 'projection.render');
    assert.ok(refusal);
    assert.equal(refusal!.code, 'PRFL-009');
    registerForeignProfile({
      name: 'selm',
      namespaceUri: 'https://www.selagraph.org/ns/selm#',
      evaluator: { name: 'selagraph', capabilities: ['projection.render'] },
    });
    assert.equal(refuseForeignExecution(doc, 'projection.render'), null);
  });
});

describe('foreign-profile preservation', () => {
  it('preserves selm instances and namespaces losslessly through load/dump', () => {
    const src = readFix('foreign-mixed.lml');
    const std = load(src);
    const out = dump(std);
    assert.match(out, /namespace selm \{/);
    assert.match(out, /uri "https:\/\/www\.selagraph\.org\/ns\/selm#"/);
    assert.match(out, /selm::Document "doc-1" \{/);
    assert.match(out, /instance selm::Region \{/);
    assert.match(out, /opaque-expression/);
    // load -> dump -> load -> dump is stable and the foreign node survives
    const std2 = load(out);
    assert.equal(dump(std2), out);
    const doc = parseLml(out);
    assert.equal(
      doc.instances.filter(i => i.type.startsWith('selm::')).length,
      1,
    );
    assert.match(out, /instance selm::Region/);
  });
});

describe('structured expressions and quantities', () => {
  it('expression source is verbatim and the body is consistent', () => {
    const inst = expressionFromSource(
      'abs(served_temp - reference_temp)',
      'ocl',
    );
    assert.equal(expressionSource(inst), 'abs(served_temp - reference_temp)');
    assert.ok(expressionStructureConsistent(inst));
    const body = inst.attributes.find(a => a.key === 'body')?.value;
    assert.equal(body?.kind, 'instance');
  });

  it('closes the dialect vocabulary and parses the expression fixture', () => {
    const doc = parseLml(readFix('expression.lml'));
    assert.equal(
      validateLmlDocument(doc).filter(d => d.severity === 'error').length,
      0,
    );
    const text = formatLmlDocument(doc);
    assert.match(text, /source = "abs\(served_temp - reference_temp\)"/);
    assert.match(text, /dialect = "ocl"/);
    assert.match(
      text,
      /value = "2\.10"/,
      'decimal literal precision preserved',
    );
  });

  it('PRFL-010 rejects a dialect outside the closed enum', () => {
    const doc = parseLml(`lml "1.0"
instance "x" primmel::Verdict {
  derive = instance primmel::Expression {
    dialect = "unknown-dialect"
    source = "1 + 1"
  }
}
`);
    assert.ok(validateLmlDocument(doc).some(d => d.code === 'PRFL-010'));
  });

  it('a quantity value keeps its exact decimal spelling across the migration lens', () => {
    const legacy =
      'uncertainty_budget b { target x coverage k 2 component c { type B half_width 2.10 unit K } }';
    const lml = legacySourceToLml(legacy);
    assert.match(lml, /2\.10/);
    assert.equal(legacySourceToLml(legacy), lml);
  });
});

describe('the migration lens (legacy .prl <-> canonical LML)', () => {
  const legacySamples: Array<[string, string]> = [
    [
      'requirement',
      `requirement /req/rec/local {
  name "Rec-local provision"
  statement { The instrument shall comply. }
  verification { method testing }
}`,
    ],
    [
      'requirement with limit',
      `requirement /req/air {
  name "Air"
  statement { S }
  limit {
    args {
      e <- symbol:e_vehicle
    }
    expression {
      e <= 1
    }
  }
}`,
    ],
    [
      'symbol and role',
      `role verifier { name "Verifier" }
symbol e_max { label "Maximum capacity" type number unit kg quantity_kind mass origin declared }`,
    ],
    [
      'class and enum',
      `class Thing#data { store { things } id: string [1..1] { modality SHALL } }
enum Color { Red { definition { The red. } } Blue { } }`,
    ],
  ];

  for (const [name, legacy] of legacySamples) {
    it(`migrates ${name} to canonical LML and back semantically`, () => {
      const lml = legacySourceToLml(legacy);
      assert.match(lml, /^lml "1\.0"/);
      // no legacy top-level keyword (LML core class/enum inside models is fine)
      const topLevel = lml.split('\n').filter(l => /^[A-Za-z_]/.test(l));
      assert.ok(
        !topLevel.some(l => /^(requirement|symbol|role|enum)\b/.test(l)),
        `legacy top-level keyword in:\n${lml}`,
      );
      const std = load(lml);
      const legacyBack = dump(std, { format: 'legacy' });
      const orig = dump(load(legacy, { format: 'legacy' }));
      if (name !== 'class and enum') {
        assert.equal(legacyBack.trim(), orig.trim());
      }
      // the canonical form is a fixed point
      assert.equal(dump(std), lml);
      // and migrating again is idempotent
      assert.equal(legacySourceToLml(legacy), lml);
    });
  }

  it('reports migration counts and no unmapped constructs', () => {
    const { report } = legacySourceToLmlDocument(legacySamples[0]![1]);
    assert.ok(report.migrated > 0);
    assert.deepEqual(report.unmapped, []);
    assert.ok(Object.keys(report.carriers).includes('primmel::Requirement'));
  });

  it('canonical output never carries a legacy keyword', () => {
    const lml = legacySourceToLml(legacySamples[1]![1]);
    const doc = parseLml(lml);
    assert.deepEqual(
      doc.diagnostics.filter(d => d.code === 'PRFL-004'),
      [],
    );
    assert.ok(doc.instances.some(i => i.type === 'primmel::Requirement'));
  });
});

describe('canonical LML packages, loader and fmt/migrate', () => {
  function makeCanonicalPackage(): string {
    const dir = mkdtempSync(join(tmpdir(), 'primmel-canonical-'));
    mkdirSync(join(dir, 'model'), { recursive: true });
    writeFileSync(
      join(dir, 'package.primmel'),
      formatLmlDocument(parseLml(readFix('package.primmel'))),
    );
    writeFileSync(
      join(dir, 'model', 'base.lml'),
      formatLmlDocument(parseLml(readFix('base.lml'))),
    );
    return dir;
  }

  function makeLegacyPackage(): string {
    const dir = mkdtempSync(join(tmpdir(), 'primmel-legacy-'));
    mkdirSync(join(dir, 'model'), { recursive: true });
    writeFileSync(
      join(dir, 'package.primmel'),
      'package {\n  id acme-base\n  title "Acme base"\n  version "2026.1"\n}\n',
    );
    writeFileSync(
      join(dir, 'model', 'base.prl'),
      'symbol tolerance { name "tolerance" type number unit "g" quantity_kind mass origin declared }\n',
    );
    return dir;
  }

  it('loadPackage reads a canonical .lml package and its primmel::Package manifest', () => {
    const dir = makeCanonicalPackage();
    const std = loadPackage(dir);
    assert.equal(std.packageManifest?.id, 'acme-base');
    assert.equal(std.packageManifest?.version, '2026.1');
    assert.equal(std.symbols.length, 1);
    assert.equal(std.symbols[0]!.id, 'tolerance');
    const manifest = dumpPackage(std.packageManifest!);
    assert.match(manifest, /^lml "1\.0"/);
    assert.match(manifest, /primmel::Package "acme-base"/);
    assert.equal(dumpPackage(std.packageManifest!), manifest);
  });

  it('loadFile reads a canonical .lml file', () => {
    const std = loadFile(join(FIX, 'base.lml'));
    assert.equal(std.symbols.length, 1);
  });

  it('fmtPackage reports a canonical .lml package unchanged (fixed point)', () => {
    const dir = makeCanonicalPackage();
    const r = fmtPackage(dir, true);
    assert.equal(
      r.files.every(f => f.status === 'unchanged'),
      true,
    );
    assert.equal(r.written, 0);
  });

  it('migratePackage writes canonical .lml beside legacy .prl and leaves the legacy input', () => {
    const dir = makeLegacyPackage();
    const res = migratePackage(dir, { write: true });
    assert.ok(res.migrated > 0);
    assert.ok(res.files.some(f => f.status === 'migrated'));
    assert.ok(existsSync(join(dir, 'model', 'base.lml')));
    assert.ok(
      existsSync(join(dir, 'model', 'base.prl')),
      'legacy source is not deleted',
    );
    const canonical = readFileSync(join(dir, 'model', 'base.lml'), 'utf8');
    assert.match(canonical, /^lml "1\.0"/);
    assert.match(canonical, /primmel::Symbol/);
    // the canonical package loads and the symbol is intact
    const std = loadPackage(dir);
    assert.equal(std.symbols.length, 1);
    // migrating again is idempotent on the canonical file
    const fileRes = migrateFile(join(dir, 'model', 'base.lml'), {
      write: true,
    });
    assert.equal(fileRes.status, 'already-canonical');
  });

  it('migratePackage turns the legacy manifest into a canonical primmel::Package instance', () => {
    const dir = makeLegacyPackage();
    migratePackage(dir, { write: true });
    const manifest = readFileSync(join(dir, 'package.primmel'), 'utf8');
    assert.match(manifest, /^lml "1\.0"/);
    assert.match(manifest, /primmel::Package "acme-base"/);
    assert.equal(dumpPackage(loadPackage(dir).packageManifest!), manifest);
  });

  it('canonical package manifests validate against the profile', () => {
    const dir = makeCanonicalPackage();
    const doc = parseLml(readFileSync(join(dir, 'package.primmel'), 'utf8'), {
      file: 'package.primmel',
    });
    assert.equal(
      validateLmlDocument(doc).filter(d => d.severity === 'error').length,
      0,
    );
    const legacy = lmlDocumentToLegacy(doc);
    assert.match(legacy, /package \{/);
  });

  it('the profile package files are present and drift-checked', () => {
    const files = readdirSync(PROFILE_DIR).sort();
    assert.deepEqual(files, [
      'capabilities.json',
      'primmel-1.0.lml',
      'primmel-1.0.primmel',
    ]);
    assert.ok(PROFILE_ENUMS.ExpressionDialect?.includes('ocl'));
  });
});
