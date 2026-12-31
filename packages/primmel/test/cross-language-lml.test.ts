// ─────────────────────────────────────────────────────────────────────
// Cross-language canonical LML interchange (selagraph/testsuite#18).
//
// The fixtures under fixtures/cross-language/ are copied byte-for-byte
// from selagraph/testsuite@85b3af1 (fixtures/interchange/). This suite
// proves that Primmel's canonical LML parser and formatter accept the
// shared interchange documents, round-trip every primmel and foreign
// profile losslessly, and preserve the shared canonical-profile data.
//
// Primmel's own canonical form (MN 115 clause 11) differs textually
// from the testsuite's RS 3001 canonical bytes; the tests assert
// semantic equivalence and record the known formatting/profile gaps.
// ─────────────────────────────────────────────────────────────────────

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseLml,
  formatLmlDocument,
  validateLmlDocument,
  isCanonicalLmlSource,
  hasForeignProfiles,
  refuseForeignExecution,
  registerForeignProfile,
} from '../src/lml/index';
import type {
  LmlDocument,
  LmlGenericMember,
  LmlInstance,
  LmlValue,
} from '../src/lml/index';
import { load, loadWithIssues, loadPackage } from '../src/ser-des/index';

const ROOT = join(__dirname, 'fixtures', 'cross-language');
const CANON = join(ROOT, 'canonical');
const PROFILES = join(ROOT, 'profiles');

function readFixture(name: string, kind: 'input' | 'canonical'): string {
  return readFileSync(join(CANON, `${name}.${kind}.lml`), 'utf8');
}

const CANONICAL_FIXTURES = [
  'canonical-form',
  'core-classes',
  'core-instances',
  'core-references',
  'core-attributes',
  'core-mapping',
  'core-requires',
  'primmel-profile',
  'mixed-profile',
  'selm-extensions',
  'selm-profile',
  'unknown-profile',
] as const;

// ── semantic normalization (span-free, order-insensitive where LML is) ──

function normValue(v: LmlValue): unknown {
  switch (v.kind) {
    case 'string':
      return { string: v.value ?? '' };
    case 'number':
      return { number: v.value ?? '' };
    case 'boolean':
      return { boolean: v.boolean ?? false };
    case 'null':
      return null;
    case 'reference':
      return { reference: v.value ?? '' };
    case 'range':
      return { range: [v.start ?? '', v.end ?? ''] };
    case 'list':
      return (v.items ?? []).map(normValue);
    case 'map':
      return Object.fromEntries(
        (v.entries ?? []).map(e => [e.key, normValue(e.value)]),
      );
    case 'instance':
      return v.instance ? normInstance(v.instance) : null;
    case 'block':
      return { block: v.text ?? '' };
    default:
      return { [v.kind]: v.value ?? '' };
  }
}

/** An instance as its semantic content: type, name and attribute map.
 *  Attribute order is not significant on an LML instance. */
function normInstance(inst: LmlInstance): unknown {
  return {
    type: inst.type,
    name: inst.name ?? null,
    attributes: inst.attributes
      .map(a => [a.key, normValue(a.value)] as const)
      .sort((a, b) => a[0].localeCompare(b[0])),
  };
}

function normMember(m: LmlGenericMember): unknown {
  return {
    kind: m.kind,
    text: m.text ?? null,
    keyword: m.keyword ?? null,
    header: m.header ?? null,
    definition: m.definition ?? null,
    instance: m.instance ? normInstance(m.instance) : null,
    members: m.members ? m.members.map(normMember) : null,
  };
}

function normDocument(doc: LmlDocument): unknown {
  return {
    lmlVersion: doc.lmlVersion ?? null,
    requires: [...doc.requires].sort(),
    namespaces: doc.namespaces
      .map(n => ({
        name: n.name,
        uri: n.uri ?? null,
        prefix: n.prefix ?? null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    models: doc.models.map(m => ({
      name: m.name,
      version: m.version ?? null,
      members: m.members.map(normMember),
    })),
    declarations: doc.declarations.map(d => ({
      keyword: d.keyword,
      header: d.header,
      line: d.line ?? null,
      members: d.members ? d.members.map(normMember) : null,
    })),
    instances: doc.instances.map(normInstance),
    foreign: doc.foreign.length,
  };
}

/** Parse a fixture source and format it in Primmel canonical form. */
function roundTrip(src: string): { out: string; reparsed: LmlDocument } {
  const doc = parseLml(src);
  const out = formatLmlDocument(doc);
  return { out, reparsed: parseLml(out) };
}

describe('cross-language canonical LML fixtures: parse and fixed point', () => {
  for (const name of CANONICAL_FIXTURES) {
    it(`${name}: input and expected canonical parse, and Primmel's form is a fixed point`, () => {
      const input = readFixture(name, 'input');
      const expected = readFixture(name, 'canonical');
      assert.ok(
        isCanonicalLmlSource(input),
        'input recognised as canonical LML',
      );
      assert.ok(
        isCanonicalLmlSource(expected),
        'expected canonical recognised as canonical LML',
      );

      const parsedInput = parseLml(input, { file: `${name}.input.lml` });
      const parsedExpected = parseLml(expected, {
        file: `${name}.canonical.lml`,
      });
      assert.equal(parsedInput.sourceForm, 'canonical');
      assert.equal(parsedExpected.sourceForm, 'canonical');

      // Primmel's canonical formatter emits exactly the shared testsuite
      // canonical LML bytes from both the input and the expected form, and
      // is a textual fixed point on them.
      const fromInput = formatLmlDocument(parsedInput);
      assert.equal(fromInput, expected);
      const fromExpected = formatLmlDocument(parsedExpected);
      assert.equal(fromExpected, expected);
      assert.equal(formatLmlDocument(parseLml(fromInput)), fromInput);
    });
  }

  for (const name of [
    'primmel-profile',
    'mixed-profile',
    'selm-extensions',
    'selm-profile',
  ] as const) {
    it(`${name}: Primmel parses input and expected canonical to the same semantic model`, () => {
      const input = parseLml(readFixture(name, 'input'));
      const expected = parseLml(readFixture(name, 'canonical'));
      assert.deepEqual(normDocument(input), normDocument(expected));
    });
  }

  it('unknown-profile: the shared canonical file preserves the model, class and instance', () => {
    const input = parseLml(readFixture('unknown-profile', 'input'));
    const expected = parseLml(readFixture('unknown-profile', 'canonical'));

    // The testsuite canonicalizer moves the top-level namespace into the
    // models block; the semantic data is identical.
    assert.deepEqual(
      expected.instances.map(normInstance),
      input.instances.map(normInstance),
    );
    assert.deepEqual(expected.requires, input.requires);
    assert.deepEqual(
      expected.models.map(m => m.name),
      ['AcmeRegistry'],
    );
    assert.deepEqual(
      input.models.map(m => m.name),
      ['AcmeRegistry'],
    );

    const expectedText = readFixture('unknown-profile', 'canonical');
    assert.match(expectedText, /class Widget \{/);
    assert.match(expectedText, /attribute code, String/);
    assert.match(expectedText, /attribute grade, String/);
    assert.match(expectedText, /AcmeRegistry::Widget "widget-1"/);
  });
});

describe('cross-language: primmel profile instances round-trip', () => {
  it('preserves every primmel:: instance and attribute of primmel-profile', () => {
    const src = readFixture('primmel-profile', 'canonical');
    const doc = parseLml(src);
    assert.equal(doc.requires.includes('primmel/1.0'), true);
    assert.deepEqual(
      doc.instances.map(i => [i.type, i.name]),
      [
        ['primmel::Subject', 'rice'],
        ['primmel::Requirement', 'REQ-001'],
        ['primmel::Limit', 'LIM-001'],
        ['primmel::ConformanceTest', 'TEST-001'],
        ['primmel::Verdict', 'VERDICT-001'],
        ['primmel::Evidence', 'EVIDENCE-001'],
      ],
    );

    // Every attribute keeps its value through Primmel's format → parse.
    const { reparsed } = roundTrip(src);
    assert.deepEqual(
      reparsed.instances.map(normInstance),
      doc.instances.map(normInstance),
    );

    const req = reparsed.instances.find(
      i => i.type === 'primmel::Requirement',
    )!;
    assert.deepEqual(
      Object.fromEntries(
        req.attributes.map(a => [a.key, (a.value as { value?: string }).value]),
      ),
      {
        id: 'REQ-001',
        statement: 'The mass fraction of moisture shall not exceed 15 %.',
        obligation: 'shall',
      },
    );
    const evidence = reparsed.instances.find(
      i => i.type === 'primmel::Evidence',
    )!;
    assert.equal(
      evidence.attributes.find(a => a.key === 'artifact')!.value.value,
      'report.xml',
    );
  });

  it('primmel::Profile manifest of the shared interchange round-trips', () => {
    const src = readFileSync(
      join(PROFILES, 'primmel', '1.0', 'manifest.lml'),
      'utf8',
    );
    const doc = parseLml(src, { file: 'primmel/1.0/manifest.lml' });
    assert.equal(doc.instances.length, 1);
    const inst = doc.instances[0]!;
    assert.equal(inst.type, 'primmel::Profile');
    assert.equal(inst.name, 'primmel');
    const attrs = Object.fromEntries(
      inst.attributes.map(a => [a.key, normValue(a.value)]),
    );
    assert.deepEqual(attrs, {
      name: { string: 'primmel' },
      version: { string: '1.0' },
      namespace: { string: 'primmel' },
      uri: { string: 'urn:primmel:vocab:' },
      evaluator: { string: 'primmel' },
      constructs: [
        { string: 'subject' },
        { string: 'requirement' },
        { string: 'limit' },
        { string: 'conformance-test' },
        { string: 'verdict' },
        { string: 'evidence' },
        { string: 'process' },
        { string: 'state-machine' },
        { string: 'form' },
        { string: 'passport' },
      ],
    });

    const out = formatLmlDocument(doc);
    assert.equal(out, src);
    assert.equal(formatLmlDocument(parseLml(out)), out);
    assert.deepEqual(
      parseLml(out).instances.map(normInstance),
      doc.instances.map(normInstance),
    );
  });

  it('the shared selm profile manifest round-trips as a foreign-profile instance', () => {
    const src = readFileSync(
      join(PROFILES, 'selm', '1.0', 'manifest.lml'),
      'utf8',
    );
    const doc = parseLml(src);
    assert.equal(doc.instances.length, 1);
    assert.equal(doc.instances[0]!.type, 'selm::Profile');
    assert.equal(doc.instances[0]!.name, 'selm');
    const out = formatLmlDocument(doc);
    assert.equal(out, src);
    assert.equal(formatLmlDocument(parseLml(out)), out);
    assert.deepEqual(
      parseLml(out).instances.map(normInstance),
      doc.instances.map(normInstance),
    );
  });

  it('validates the shared primmel profile fixture cleanly (no PRFL-005/006 errors)', () => {
    const doc = parseLml(readFixture('primmel-profile', 'canonical'));
    const errors = validateLmlDocument(doc).filter(d => d.severity === 'error');
    assert.deepEqual(errors, []);
  });

  it('validates the shared primmel profile manifest cleanly (no PRFL-012 errors)', () => {
    const src = readFileSync(
      join(PROFILES, 'primmel', '1.0', 'manifest.lml'),
      'utf8',
    );
    const errors = validateLmlDocument(parseLml(src)).filter(
      d => d.severity === 'error',
    );
    assert.deepEqual(errors, []);
  });
});

describe('cross-language: foreign and unknown profiles are preserved, not rejected', () => {
  it('selm-extensions: all nine selm:: extension instances survive round-trip', () => {
    const src = readFixture('selm-extensions', 'canonical');
    const doc = parseLml(src);
    assert.equal(hasForeignProfiles(doc), true);
    assert.deepEqual(
      doc.instances.map(i => i.type),
      [
        'selm::Template',
        'selm::View',
        'selm::Rule',
        'selm::Assertion',
        'selm::Surface',
        'selm::Projection',
        'selm::Data',
        'selm::Security',
        'selm::Evaluation',
      ],
    );
    const ns = doc.namespaces.find(n => n.name === 'selm')!;
    assert.equal(ns.uri, 'https://www.selagraph.org/ns/selm#');
    assert.equal(ns.prefix, 'selm');

    const { out, reparsed } = roundTrip(src);
    assert.deepEqual(
      reparsed.instances.map(normInstance),
      doc.instances.map(normInstance),
    );
    assert.match(out, /selm::Surface "asciimath"/);
    assert.match(out, /selm::Assertion "has-samples"/);
  });

  it('mixed-profile: selm::Node is preserved alongside primmel::Requirement', () => {
    const src = readFixture('mixed-profile', 'canonical');
    const doc = parseLml(src);
    assert.equal(hasForeignProfiles(doc), true);
    assert.deepEqual(doc.requires.slice().sort(), ['primmel/1.0', 'selm/1.0']);
    assert.deepEqual(
      doc.instances.map(i => [i.type, i.name]),
      [
        ['selm::Node', 'req-node'],
        ['primmel::Requirement', 'REQ-001'],
      ],
    );
    const node = doc.instances.find(i => i.type === 'selm::Node')!;
    assert.deepEqual(
      Object.fromEntries(
        node.attributes.map(a => [
          a.key,
          (a.value as { value?: string }).value,
        ]),
      ),
      {
        type: 'primmel.requirement',
        id: 'REQ-001',
        title: 'Moisture limit',
      },
    );
    const { reparsed } = roundTrip(src);
    assert.deepEqual(
      reparsed.instances.map(normInstance),
      doc.instances.map(normInstance),
    );
  });

  it('unknown-profile: unknown profile classes, instances and models are preserved generically', () => {
    const src = readFixture('unknown-profile', 'canonical');
    const doc = parseLml(src);
    assert.equal(hasForeignProfiles(doc), true);
    assert.deepEqual(doc.requires, ['acme/1.0']);
    assert.deepEqual(
      doc.models.map(m => m.name),
      ['AcmeRegistry'],
    );
    assert.deepEqual(
      doc.instances.map(i => [i.type, i.name]),
      [['AcmeRegistry::Widget', 'widget-1']],
    );
    const widget = doc.instances[0]!;
    assert.deepEqual(
      Object.fromEntries(
        widget.attributes.map(a => [
          a.key,
          (a.value as { value?: string }).value,
        ]),
      ),
      { code: 'W-1', grade: 'A' },
    );

    // Round-trip keeps the model class and its attributes, plus the instance.
    const { out, reparsed } = roundTrip(src);
    assert.deepEqual(
      reparsed.instances.map(normInstance),
      doc.instances.map(normInstance),
    );
    assert.match(out, /models AcmeRegistry \{/);
    assert.match(out, /class Widget \{/);
    assert.match(out, /attribute code, String/);
    assert.match(out, /attribute grade, String/);
    assert.match(out, /AcmeRegistry::Widget "widget-1"/);
  });

  it('foreign execution is refused with PRFL-009 until an evaluator is registered', () => {
    const doc = parseLml(readFixture('selm-extensions', 'canonical'));
    const refusal = refuseForeignExecution(doc, 'interchange.check');
    assert.ok(refusal);
    assert.equal(refusal!.code, 'PRFL-009');
    registerForeignProfile({
      name: 'selm',
      namespaceUri: 'https://www.selagraph.org/ns/selm#',
      evaluator: { name: 'selagraph', capabilities: ['interchange.check'] },
    });
    assert.equal(refuseForeignExecution(doc, 'interchange.check'), null);
  });
});

describe('cross-language: kernel load consumes every shared fixture', () => {
  for (const name of CANONICAL_FIXTURES) {
    it(`${name}: load/loadWithIssues succeed for input and canonical forms`, () => {
      for (const kind of ['input', 'canonical'] as const) {
        const src = readFixture(name, kind);
        const doc = parseLml(src, { file: `${name}.${kind}.lml` });
        const std = load(src);
        const { standard, issues } = loadWithIssues(src);
        assert.deepEqual(
          issues.filter(i => i.severity === 'error'),
          [],
          'no load-time error issue',
        );
        // Every canonical instance (core, primmel:: and foreign) is
        // preserved losslessly in the Standard's profile storage.
        assert.deepEqual(
          std.profileInstances.map(normInstance),
          doc.instances.map(normInstance),
        );
        assert.deepEqual(
          standard.profileInstances.map(normInstance),
          doc.instances.map(normInstance),
        );
        assert.ok(Array.isArray(std.profileDeclarations));
        // A Standard loaded from canonical LML still re-emits its exact
        // canonical bytes.
        assert.equal(formatLmlDocument(doc), readFixture(name, 'canonical'));
      }
    });
  }

  it('canonical classes, enums and attributes lower into the kernel dataclasses', () => {
    const canonical = load(readFixture('canonical-form', 'canonical'));
    assert.equal(canonical.dataclasses.length, 1);
    assert.equal(canonical.dataclasses[0]!.id, 'CeramicTile');
    assert.deepEqual(
      canonical.dataclasses[0]!.attributes.map(a => [
        a.id,
        a.type,
        a.cardinality,
      ]),
      [
        ['dimensions', 'float', '2'],
        ['firing_profile', 'FiringProfile', ''],
      ],
    );
    assert.deepEqual(
      canonical.enums[0]!.values.map(v => v.id),
      ['low', 'medium', 'high'],
    );

    const classes = load(readFixture('core-classes', 'canonical'));
    assert.equal(classes.dataclasses[0]!.id, 'CeramicTile');
    assert.equal(classes.dataclasses[0]!.attributes[0]!.cardinality, '2');
    assert.deepEqual(
      classes.enums[0]!.values.map(v => v.id),
      ['low', 'medium', 'high'],
    );
  });

  it('core-attributes: default, enumerated values and pattern survive lowering', () => {
    const std = load(readFixture('core-attributes', 'canonical'));
    const attrs = std.dataclasses[0]!.attributes;
    assert.deepEqual(
      attrs.map(a => [a.id, a.type, a.defaultValue, a.enumValues, a.pattern]),
      [
        ['color', 'String', 'Clear', undefined, undefined],
        ['level', 'String', undefined, ['low', 'medium', 'high'], undefined],
        ['code', 'String', undefined, undefined, '[A-Z]+'],
      ],
    );
  });

  it('core-mapping: the class mapping lowers to the wire-mapping register', () => {
    const std = load(readFixture('core-mapping', 'canonical'));
    assert.equal(std.dataclasses[0]!.id, 'Sample');
    assert.equal(std.dataclasses[0]!.attributes[0]!.id, 'mass');
    const mapping = std.wireMappings.find(m => m.id === 'json:Sample')!;
    assert.ok(mapping);
    assert.equal(mapping.format, 'json');
    assert.equal(mapping.target, 'Sample');
    assert.deepEqual(
      mapping.entries.map(e => [e.kind, e.wire, e.name]),
      [['map', 'weight', 'mass']],
    );
  });

  it('core-requires: the model class declares its attribute', () => {
    const std = load(readFixture('core-requires', 'canonical'));
    assert.equal(std.dataclasses[0]!.id, 'Kiln');
    assert.deepEqual(
      std.dataclasses[0]!.attributes.map(a => [a.id, a.type]),
      [['program', 'String']],
    );
  });

  it('core-instances: model class and scalar instance attributes land in the kernel', () => {
    const std = load(readFixture('core-instances', 'canonical'));
    assert.equal(std.dataclasses[0]!.id, 'Tracked');
    assert.deepEqual(
      std.dataclasses[0]!.attributes.map(a => a.id),
      ['note', 'absent', 'count'],
    );
    assert.deepEqual(
      std.instances.map(i => [i.id, i.of]),
      [
        ['first', 'Tracked'],
        ['second', 'Tracked'],
      ],
    );
    const first = std.instances.find(i => i.id === 'first')!;
    assert.equal(first.has.attributes['note']!.value, '');
    assert.equal(first.has.attributes['count']!.value, 7);
    const second = std.instances.find(i => i.id === 'second')!;
    assert.equal(second.has.attributes['note']!.value, 'say "hi" and \'bye\'');
    assert.equal(second.has.attributes['absent']!.value, 'present');
    assert.equal(second.has.attributes['count']!.value, 2);
  });

  it('core-references: instance attributes survive lowering and stay lossless in profile storage', () => {
    const src = readFixture('core-references', 'canonical');
    const std = load(src);
    const byId = new Map(std.instances.map(i => [i.id, i]));
    assert.equal(byId.get('blue_matte')!.of, 'GlazeFormula');
    assert.equal(byId.get('tile_002')!.of, 'CeramicTile');
    assert.equal(
      byId.get('tile_002')!.has.attributes['glaze']!.value,
      'ref:(Glazes.blue_matte)',
    );
    assert.equal(
      byId.get('blue_matte')!.has.attributes['components']!.value,
      '["silica","cobalt"]',
    );
    // The structured list/reference spellings are preserved exactly in
    // the profile storage snapshot.
    const doc = parseLml(src);
    assert.deepEqual(
      std.profileInstances.map(normInstance),
      doc.instances.map(normInstance),
    );
  });
});

describe('cross-language: kernel load preserves foreign profiles and Evidence losslessly', () => {
  it('primmel-profile: requirement statement lowers and primmel::Evidence keeps every field', () => {
    const std = load(readFixture('primmel-profile', 'canonical'));
    assert.equal(std.subjects.length, 1);
    assert.equal(std.subjects[0]!.id, 'rice');
    assert.equal(std.conformanceTests.length, 1);
    assert.equal(std.conformanceTests[0]!.id, 'TEST-001');
    assert.equal(std.conformanceTests[0]!.method, 'test');
    assert.equal(std.verdicts.length, 1);
    assert.equal(std.verdicts[0]!.id, 'VERDICT-001');

    assert.equal(std.requirements.length, 1);
    assert.equal(std.requirements[0]!.id, 'REQ-001');
    assert.equal(
      std.requirements[0]!.statement,
      'The mass fraction of moisture shall not exceed 15 %.',
    );
    assert.equal(std.requirements[0]!.obligation, 'shall');

    // primmel::Evidence has no legacy carrier: it is preserved whole in
    // the Standard's profile storage.
    const evidence = std.profileInstances.find(
      i => i.type === 'primmel::Evidence',
    )!;
    assert.ok(evidence, 'primmel::Evidence preserved on the Standard');
    assert.equal(evidence.name, 'EVIDENCE-001');
    assert.deepEqual(
      Object.fromEntries(
        evidence.attributes.map(a => [
          a.key,
          (a.value as { value?: string }).value,
        ]),
      ),
      {
        id: 'EVIDENCE-001',
        verdict: 'VERDICT-001',
        artifact: 'report.xml',
      },
    );

    // Every primmel:: instance and its attributes is also retained
    // losslessly (including the top-level primmel::Limit, which has no
    // top-level legacy carrier).
    assert.deepEqual(
      std.profileInstances.map(i => [i.type, i.name]),
      [
        ['primmel::Subject', 'rice'],
        ['primmel::Requirement', 'REQ-001'],
        ['primmel::Limit', 'LIM-001'],
        ['primmel::ConformanceTest', 'TEST-001'],
        ['primmel::Verdict', 'VERDICT-001'],
        ['primmel::Evidence', 'EVIDENCE-001'],
      ],
    );
    const limit = std.profileInstances.find(i => i.type === 'primmel::Limit')!;
    assert.equal(
      limit.attributes.find(a => a.key === 'expression')!.value.value,
      'moisture <= 15 %',
    );
  });

  it('mixed-profile: selm::Node is preserved beside the lowered primmel::Requirement', () => {
    const std = load(readFixture('mixed-profile', 'canonical'));
    assert.equal(std.requirements.length, 1);
    assert.equal(std.requirements[0]!.id, 'REQ-001');
    const node = std.profileInstances.find(i => i.type === 'selm::Node')!;
    assert.ok(node);
    assert.equal(node.name, 'req-node');
    assert.deepEqual(
      Object.fromEntries(
        node.attributes.map(a => [
          a.key,
          (a.value as { value?: string }).value,
        ]),
      ),
      {
        type: 'primmel.requirement',
        id: 'REQ-001',
        title: 'Moisture limit',
      },
    );
  });

  it('selm-profile: foreign selm:: instances and core class/instance both survive load', () => {
    const std = load(readFixture('selm-profile', 'canonical'));
    assert.equal(std.dataclasses.length, 1);
    assert.equal(std.dataclasses[0]!.id, 'Sample');
    assert.deepEqual(
      std.dataclasses[0]!.attributes.map(a => [a.id, a.type]),
      [
        ['mass', 'String'],
        ['moisture', 'String'],
      ],
    );
    assert.equal(std.instances.length, 1);
    assert.equal(std.instances[0]!.id, 'sample-1');
    assert.equal(std.instances[0]!.of, 'Sample');
    assert.equal(std.instances[0]!.has.attributes['mass']!.value, '2.5 g');
    assert.deepEqual(
      std.profileInstances
        .filter(i => i.type.startsWith('selm::'))
        .map(i => [i.type, i.name]),
      [
        ['selm::Node', 'scope'],
        ['selm::Slot', 'term'],
        ['selm::Region', 'foreword'],
      ],
    );
    const region = std.profileInstances.find(i => i.type === 'selm::Region')!;
    assert.equal(
      region.attributes.find(a => a.key === 'locale')!.value.value,
      'en',
    );
  });

  it('selm-extensions: all nine selm:: extension instances survive load', () => {
    const doc = parseLml(readFixture('selm-extensions', 'canonical'));
    const std = load(readFixture('selm-extensions', 'canonical'));
    assert.deepEqual(
      std.profileInstances.map(normInstance),
      doc.instances.map(normInstance),
    );
    assert.deepEqual(
      std.profileInstances.map(i => i.type),
      [
        'selm::Template',
        'selm::View',
        'selm::Rule',
        'selm::Assertion',
        'selm::Surface',
        'selm::Projection',
        'selm::Data',
        'selm::Security',
        'selm::Evaluation',
      ],
    );
  });

  it('unknown-profile: the AcmeRegistry class lowers and the Widget instance is preserved', () => {
    const std = load(readFixture('unknown-profile', 'canonical'));
    assert.equal(std.dataclasses.length, 1);
    assert.equal(std.dataclasses[0]!.id, 'Widget');
    assert.deepEqual(
      std.dataclasses[0]!.attributes.map(a => [a.id, a.type]),
      [
        ['code', 'String'],
        ['grade', 'String'],
      ],
    );
    const widget = std.profileInstances.find(
      i => i.type === 'AcmeRegistry::Widget',
    )!;
    assert.ok(widget);
    assert.equal(widget.name, 'widget-1');
    assert.deepEqual(
      Object.fromEntries(
        widget.attributes.map(a => [
          a.key,
          (a.value as { value?: string }).value,
        ]),
      ),
      { code: 'W-1', grade: 'A' },
    );
  });

  it('load preserves the shared primmel::Profile and foreign selm::Profile manifests', () => {
    const primmelSrc = readFileSync(
      join(PROFILES, 'primmel', '1.0', 'manifest.lml'),
      'utf8',
    );
    const primmelStd = load(primmelSrc);
    const primmelProfile = primmelStd.profileInstances.find(
      i => i.type === 'primmel::Profile',
    )!;
    assert.ok(primmelProfile);
    assert.equal(primmelProfile.name, 'primmel');
    const primmelAttrs = Object.fromEntries(
      primmelProfile.attributes.map(a => [a.key, normValue(a.value)]),
    );
    assert.equal(
      (primmelAttrs.uri as { string: string }).string,
      'urn:primmel:vocab:',
    );
    assert.ok(
      Array.isArray(primmelAttrs.constructs) &&
        primmelAttrs.constructs.length > 0 &&
        primmelAttrs.constructs.some(
          c => (c as { string: string }).string === 'evidence',
        ),
    );

    const selmSrc = readFileSync(
      join(PROFILES, 'selm', '1.0', 'manifest.lml'),
      'utf8',
    );
    const selmStd = load(selmSrc);
    const selmProfile = selmStd.profileInstances.find(
      i => i.type === 'selm::Profile',
    )!;
    assert.ok(selmProfile);
    assert.equal(selmProfile.name, 'selm');
    assert.equal(
      selmProfile.attributes.find(a => a.key === 'evaluator')!.value.value,
      'selagraph',
    );
  });

  it('legacy-loaded Standards carry empty profile storage', () => {
    const std = load('role author { name "Author" }', { format: 'legacy' });
    assert.deepEqual(std.profileInstances, []);
    assert.deepEqual(std.profileDeclarations, []);
  });
});

describe('cross-language: canonical package loading preserves profile storage', () => {
  it('loadPackage keeps foreign/profile instances from canonical content files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'primmel-cross-lang-'));
    mkdirSync(join(dir, 'model'), { recursive: true });
    writeFileSync(
      join(dir, 'package.primmel'),
      'package {\n  id cross-pkg\n  title "Cross"\n  version "1.0"\n}\n',
    );
    writeFileSync(
      join(dir, 'model', 'mixed.lml'),
      readFixture('mixed-profile', 'canonical'),
    );
    const std = loadPackage(dir);
    assert.equal(std.packageManifest?.id, 'cross-pkg');
    assert.equal(std.requirements.length, 1);
    assert.deepEqual(
      std.profileInstances.map(i => [i.type, i.name]),
      [
        ['selm::Node', 'req-node'],
        ['primmel::Requirement', 'REQ-001'],
      ],
    );
  });
});

describe('cross-language: canonical-form exact bytes', () => {
  it('emits the testsuite RS 3001 canonical bytes for every shared fixture pair and manifest', () => {
    for (const name of CANONICAL_FIXTURES) {
      const input = readFixture(name, 'input');
      const expected = readFixture(name, 'canonical');
      assert.equal(formatLmlDocument(parseLml(input)), expected);
      assert.equal(formatLmlDocument(parseLml(expected)), expected);
    }
    for (const profile of ['primmel', 'selm'] as const) {
      const src = readFileSync(
        join(PROFILES, profile, '1.0', 'manifest.lml'),
        'utf8',
      );
      assert.equal(formatLmlDocument(parseLml(src)), src);
    }
  });
});
