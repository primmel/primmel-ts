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

      // Primmel's formatter is deterministic and a textual fixed point on
      // every shared fixture (including the RS 3001 input documents).
      const fromInput = formatLmlDocument(parsedInput);
      assert.equal(formatLmlDocument(parseLml(fromInput)), fromInput);
      const fromExpected = formatLmlDocument(parsedExpected);
      assert.equal(formatLmlDocument(parseLml(fromExpected)), fromExpected);

      // Formatting preserves the parsed model losslessly (same semantic
      // content after a full Primmel round trip).
      assert.deepEqual(
        normDocument(parseLml(fromInput)),
        normDocument(parsedInput),
      );
      assert.deepEqual(
        normDocument(parseLml(fromExpected)),
        normDocument(parsedExpected),
      );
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
    assert.equal(formatLmlDocument(parseLml(out)), out);
    assert.deepEqual(
      parseLml(out).instances.map(normInstance),
      doc.instances.map(normInstance),
    );
  });

  it('known gap: Primmel profile-model validation reports PRFL-005/006 on the shared primmel profile fixture, without rejecting it', () => {
    // The testsuite's pinned primmel profile model declares
    // Subject{name,kind}, Requirement{id,statement,obligation},
    // Limit{id,expression}, ConformanceTest{id,requirement,method},
    // Verdict{id,test,result} and Evidence{id,verdict,artifact}; Primmel's
    // Annex A profile model has a different class/attribute set. Parsing and
    // formatting still preserve the document losslessly (asserted above).
    const doc = parseLml(readFixture('primmel-profile', 'canonical'));
    const codes = validateLmlDocument(doc).map(d => d.code);
    assert.ok(codes.includes('PRFL-005'));
    assert.ok(codes.includes('PRFL-006'));
  });

  it("known gap: the shared primmel profile manifest uses the RS 3010 manifest shape, not Primmel's prefix/lml manifest shape", () => {
    const src = readFileSync(
      join(PROFILES, 'primmel', '1.0', 'manifest.lml'),
      'utf8',
    );
    const codes = validateLmlDocument(parseLml(src)).map(d => d.code);
    assert.ok(codes.includes('PRFL-012'));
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
    assert.match(out, /instance "asciimath" selm::Surface/);
    assert.match(out, /instance "has-samples" selm::Assertion/);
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
    assert.match(out, /instance "widget-1" AcmeRegistry::Widget/);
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

describe('cross-language: canonical-form divergence (identified)', () => {
  it('Primmel canonical form is a fixed point but is textually distinct from the testsuite RS 3001 bytes', () => {
    // Primmel's formatter (MN 115 clause 11) emits top-level
    // `instance "name" Type`, quoted namespace scalars, profile attribute
    // order and no blank lines between instance attributes; the testsuite
    // fixtures use the RS 3001 canonical form (`instances { Type "name" }`,
    // bare namespace scalars, authored order, one blank line between
    // members). Both forms parse to the same semantic model (asserted above).
    for (const name of [
      'primmel-profile',
      'mixed-profile',
      'selm-extensions',
      'unknown-profile',
    ] as const) {
      const expected = readFixture(name, 'canonical');
      const input = readFixture(name, 'input');
      const out = formatLmlDocument(parseLml(input));
      assert.notEqual(out, expected);
      assert.equal(formatLmlDocument(parseLml(out)), out);
      assert.deepEqual(
        parseLml(out).instances.map(normInstance),
        parseLml(expected).instances.map(normInstance),
      );
    }
  });
});
