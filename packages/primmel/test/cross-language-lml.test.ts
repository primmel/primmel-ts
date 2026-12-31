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
import { readFileSync } from 'node:fs';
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
