// ─────────────────────────────────────────────────────────────────────
// Generate (or --check) the canonical primmel/1.0 profile model package:
//
//   packages/primmel/profile/primmel-1.0.lml        the profile model
//   packages/primmel/profile/primmel-1.0.primmel    the primmel::Profile manifest
//   packages/primmel/profile/capabilities.json      the capability manifest
//
// The generator derives the classes/enums from PROFILE_CLASSES /
// PROFILE_ENUMS and the construct descriptors from the kernel registry
// (CONSTRUCTS), so drift between the profile package and the kernel
// types fails `profile-package --check` in CI.
// ─────────────────────────────────────────────────────────────────────

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PRIMMEL_CAPABILITIES,
  PRIMMEL_EVALUATOR_CAPABILITIES,
  PRIMMEL_NAMESPACE_PREFIX,
  PRIMMEL_NAMESPACE_URI,
  PRIMMEL_PROFILE_ID,
  PRIMMEL_PROFILE_NAME,
  PRIMMEL_PROFILE_URI,
  PRIMMEL_PROFILE_VERSION,
} from '../src/lml/profile.ts';
import { PROFILE_CLASSES, PROFILE_ENUMS } from '../src/lml/profile-model.ts';
import {
  KEYWORD_TO_CLASS,
  LML_NATIVE_KEYWORDS,
} from '../src/lml/legacy-keywords.ts';
import { CONSTRUCTS } from '../src/ser-des/config/index.ts';
import type { LmlDocument, LmlInstance } from '../src/lml/types.ts';
import { formatLmlDocument } from '../src/lml/formatter.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROFILE_DIR = resolve(HERE, '..', 'profile');

function scalarType(type: string | undefined): string {
  if (!type) {
    return 'String';
  }
  const cleaned = type.replace(/`/g, '').trim();
  if (!cleaned) {
    return 'String';
  }
  if (cleaned in PROFILE_CLASSES || cleaned in PROFILE_ENUMS) {
    return cleaned;
  }
  return 'String';
}

function buildProfileModel(): string {
  const doc: LmlDocument = {
    lmlVersion: '1.0',
    requires: [],
    namespaces: [
      {
        name: PRIMMEL_NAMESPACE_PREFIX,
        uri: PRIMMEL_NAMESPACE_URI,
        prefix: PRIMMEL_NAMESPACE_PREFIX,
        span: { line: 1, column: 1, offset: 0 },
      },
    ],
    models: [
      {
        name: 'Primmel',
        members: [
          ...Object.entries(PROFILE_ENUMS)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([name, values]) => ({
              kind: 'block' as const,
              header: `enum ${name}`,
              keyword: 'enum',
              text: `enum ${name}`,
              members: values.map(v => ({
                kind: 'line' as const,
                text: `value ${/^[A-Za-z0-9_-]+$/.test(v) ? v : JSON.stringify(v)}`,
                keyword: 'value',
                span: { line: 1, column: 1, offset: 0 },
              })),
              span: { line: 1, column: 1, offset: 0 },
            })),
          ...Object.entries(PROFILE_CLASSES)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([name, def]) => ({
              kind: 'block' as const,
              header: `class ${name}`,
              keyword: 'class',
              text: `class ${name}`,
              members: def.attributes.map(attr => ({
                kind: 'line' as const,
                text: `attribute ${attr}, ${scalarType(def.types?.[attr])}`,
                keyword: 'attribute',
                span: { line: 1, column: 1, offset: 0 },
              })),
              span: { line: 1, column: 1, offset: 0 },
            })),
        ],
        span: { line: 1, column: 1, offset: 0 },
      },
    ],
    declarations: [],
    instances: [],
    foreign: [],
    diagnostics: [],
    sourceForm: 'canonical',
    span: { line: 1, column: 1, offset: 0 },
  };
  return formatLmlDocument(doc);
}

interface DescriptorRow {
  keyword: string;
  name: string;
  kind: 'native' | 'profile' | 'special';
  since?: string;
}

function buildDescriptors(): DescriptorRow[] {
  const rows: DescriptorRow[] = [];
  const seen = new Set<string>();
  const add = (row: DescriptorRow): void => {
    if (seen.has(row.keyword)) {
      return;
    }
    seen.add(row.keyword);
    rows.push(row);
  };
  // The four special declarations (MN 114 clause 9.2).
  add({ keyword: 'root', name: 'models', kind: 'special' });
  add({
    keyword: 'version',
    name: 'primmel::Package.version',
    kind: 'special',
  });
  add({ keyword: 'metadata', name: 'primmel::Package', kind: 'special' });
  add({ keyword: 'package', name: 'primmel::Package', kind: 'special' });
  // LML-native carrier constructs.
  for (const kw of [
    'class',
    'enum',
    'instance',
    'mapping',
    'string_format',
    'namespace',
  ]) {
    add({ keyword: kw, name: kw, kind: 'native' });
  }
  // Every kernel construct keyword + its registered aliases.
  for (const c of CONSTRUCTS) {
    const kw = c.keyword;
    const cls = KEYWORD_TO_CLASS[kw];
    if (LML_NATIVE_KEYWORDS.has(kw)) {
      add({ keyword: kw, name: kw, kind: 'native' });
    } else if (cls) {
      add({ keyword: kw, name: `primmel::${cls}`, kind: 'profile' });
    } else {
      add({ keyword: kw, name: `primmel::${kw}`, kind: 'profile' });
    }
    for (const alias of c.aliases ?? []) {
      const acls = KEYWORD_TO_CLASS[alias];
      if (LML_NATIVE_KEYWORDS.has(alias)) {
        add({ keyword: alias, name: alias, kind: 'native' });
      } else {
        add({
          keyword: alias,
          name: `primmel::${acls ?? cls ?? kw}`,
          kind: 'profile',
        });
      }
      if (!(alias in KEYWORD_TO_CLASS) && alias !== 'view') {
        // alias table-driven name still resolves to the canonical class
        rows[rows.length - 1]!.name = `primmel::${cls ?? kw}`;
      }
    }
  }
  // Aliases of MN 114 Annex A that are not kernel aliases.
  add({ keyword: 'view', name: 'primmel::ViewProfile', kind: 'profile' });
  return rows;
}

function buildManifest(): string {
  const span = { line: 1, column: 1, offset: 0 };
  const descriptors = buildDescriptors();
  const attrs = (
    pairs: Array<[string, LmlInstance['attributes'][number]['value']]>,
  ): LmlInstance['attributes'] =>
    pairs.map(([key, value]) => ({ key, value, span }));
  const str = (s: string) => ({ kind: 'string' as const, value: s });
  const list = (items: string[]) => ({
    kind: 'list' as const,
    items: items.map(s => ({ kind: 'string' as const, value: s })),
  });
  const instance = (
    type: string,
    fields: Array<[string, LmlInstance['attributes'][number]['value']]>,
  ) => ({
    kind: 'instance' as const,
    instance: { type, attributes: attrs(fields), span },
  });
  const manifest: LmlInstance = {
    name: PRIMMEL_PROFILE_ID,
    type: 'primmel::Profile',
    span,
    attributes: attrs([
      ['name', str(PRIMMEL_PROFILE_NAME)],
      ['version', str(PRIMMEL_PROFILE_VERSION)],
      ['namespace', str(PRIMMEL_NAMESPACE_URI)],
      ['prefix', str(PRIMMEL_NAMESPACE_PREFIX)],
      ['uri', str(PRIMMEL_PROFILE_URI)],
      ['lml', str('1.0')],
      ['status', str('draft')],
      [
        'evaluator',
        instance('primmel::Evaluator', [
          ['name', str('primmel-ts')],
          ['role', str('semantic-evaluator')],
          ['capabilities', list(PRIMMEL_EVALUATOR_CAPABILITIES)],
          ['foreign', str('delegate-or-refuse')],
        ]),
      ],
      [
        'capabilities',
        {
          kind: 'list',
          items: PRIMMEL_CAPABILITIES.map(c =>
            instance('primmel::ProfileCapability', [
              ['id', str(c.id)],
              ['description', str(c.description)],
              ['required', { kind: 'boolean', boolean: c.required }],
            ]),
          ),
        },
      ],
      ['requires', list([PRIMMEL_PROFILE_ID])],
      [
        'constructs',
        {
          kind: 'list',
          items: descriptors.map(d =>
            instance('primmel::ConstructDescriptor', [
              ['keyword', str(d.keyword)],
              ['name', str(d.name)],
              ['kind', str(d.kind)],
            ]),
          ),
        },
      ],
      [
        'definition',
        {
          kind: 'block',
          text:
            'The Primmel canonical LML profile, version 1.0. Every Primmel\n' +
            'package is a canonical LML document requiring this profile.',
        },
      ],
    ]),
  };
  const doc: LmlDocument = {
    lmlVersion: '1.0',
    requires: [PRIMMEL_PROFILE_ID],
    namespaces: [
      {
        name: PRIMMEL_NAMESPACE_PREFIX,
        uri: PRIMMEL_NAMESPACE_URI,
        prefix: PRIMMEL_NAMESPACE_PREFIX,
        span,
      },
    ],
    models: [],
    declarations: [],
    instances: [manifest],
    foreign: [],
    diagnostics: [],
    sourceForm: 'canonical',
    span,
  };
  return formatLmlDocument(doc);
}

function buildCapabilitiesManifest(model: string, manifest: string): string {
  const sha = (text: string): string =>
    createHash('sha256').update(text, 'utf8').digest('hex');
  return (
    JSON.stringify(
      {
        name: PRIMMEL_PROFILE_NAME,
        version: PRIMMEL_PROFILE_VERSION,
        id: PRIMMEL_PROFILE_ID,
        namespace: PRIMMEL_NAMESPACE_URI,
        prefix: PRIMMEL_NAMESPACE_PREFIX,
        lml: '1.0',
        uri: PRIMMEL_PROFILE_URI,
        evaluator: {
          name: 'primmel-ts',
          role: 'semantic-evaluator',
          capabilities: PRIMMEL_EVALUATOR_CAPABILITIES,
          foreign: 'delegate-or-refuse',
        },
        capabilities: PRIMMEL_CAPABILITIES,
        requires: [PRIMMEL_PROFILE_ID],
        classes: Object.keys(PROFILE_CLASSES).length,
        enums: Object.keys(PROFILE_ENUMS).length,
        constructs: buildDescriptors().length,
        files: {
          model: 'primmel-1.0.lml',
          manifest: 'primmel-1.0.primmel',
          model_sha256: sha(model),
          manifest_sha256: sha(manifest),
        },
      },
      null,
      2,
    ) + '\n'
  );
}

function main(): void {
  const check = process.argv.includes('--check');
  const model = buildProfileModel();
  const manifest = buildManifest();
  const capabilities = buildCapabilitiesManifest(model, manifest);
  const files: Record<string, string> = {
    'primmel-1.0.lml': model,
    'primmel-1.0.primmel': manifest,
    'capabilities.json': capabilities,
  };
  if (!check) {
    mkdirSync(PROFILE_DIR, { recursive: true });
  }
  let drift = 0;
  for (const [name, content] of Object.entries(files)) {
    const path = join(PROFILE_DIR, name);
    if (check) {
      const existing = existsSync(path) ? readFileSync(path, 'utf8') : null;
      if (existing !== content) {
        process.stderr.write(
          `profile-package: ${name} is stale (run profile-package)\n`,
        );
        drift += 1;
      }
    } else {
      writeFileSync(path, content);
      process.stdout.write(`profile-package: wrote ${path}\n`);
    }
  }
  if (check) {
    if (drift > 0) {
      process.exit(1);
    }
    process.stdout.write('profile-package: up to date\n');
  }
}

main();
