// ─────────────────────────────────────────────────────────────────────
// `package` manifest construct (Primmel v2, gap G8) — singleton, parsed
// into ctx.packageManifest:
//
//   package {
//     id oiml-r60
//     title "OIML R 60 — Metrological regulation for load cells"
//     version "2021"
//     editions { 2021 2017 2000 }
//     baseUrn "urn:oiml:pub:r:60:2021"
//     extends oiml-core
//     description "Load cell Recommendation package"
//     source { collection "sources/r060/collection.yml" parts { 1 2 3 a } }
//   }
//
// Product reference packages (TODO.roadmap/36, doctrine ch. 15) add the
// supply-chain facets:
//
//   package {
//     id acme-lc500
//     kind product_reference
//     manufacturer "ACME Weighing GmbH"
//     product "LC-500"
//     maps_to { oiml-r60 }
//     ...
//   }
//
// and a consumer's ABSTRACT IMPORT pins the product's edition inline in
// `uses` — `uses { acme-lc500@2021 }` (the pin lands in manifest.usePins;
// C83 abstract-import-pinned).
//
// Certification program packages (TODO.v2/01, twin-certification-design
// Q4) reuse the same mapping-only shape and add the ISO/IEC 17067
// self-classification:
//
//   package {
//     id oiml-twin-cert
//     kind certification_program
//     scheme_type type_5
//     maps_to { oiml-r60 }
//     uses { acme-lc500@2021 }
//     ...
//   }
//
// Licensed external-standard packages (smart TODO.external-refs/04, the
// entitlement facet) declare the facet pair the entitlement catalog
// projects — the key the platform's license gate reads and the content's
// copyright owner. A package without them is public content:
//
//   package {
//     id iec-60068-2-30
//     kind core
//     license_key "std:iec-60068-2-30"
//     license_holder "IEC"
//     ...
//   }
// ─────────────────────────────────────────────────────────────────────

import tokenize from '../tokenize';
import { EDITION_STATUSES, PACKAGE_KINDS } from './manifestSchema';
import { skipUnknownValue } from '../parse-block';
import { escapeString, unwrapBlock, stripWrapping } from '../tokenize';
import { parseRef, foldRefIntoLegacy } from './ref';
import { dumpCorrespondences, parseCorresponds } from './correspondence';
import { dumpBareSafe } from './field-parser';
import type {
  PackageKind,
  PackageManifest,
  PackageSource,
} from '../../types/Package';
import type { Parser } from '../types';
import { canonicalManifestDocs } from '../../lml/state';
import { formatLmlDocument, legacySourceToLml } from '../../lml/index';

function readList(block: string, facet?: string): string[] {
  // CRITIQUE-2 #2 (TODO.lang-gaps/21): the manifest's list facets take
  // ONE shape — the block list. The line-run spelling (`provides a b`)
  // read ONE name and silently dropped the rest (a truncating parse,
  // the worst kind); with the corpus fully block-form the spelling
  // refuses at parse instead.
  if (facet !== undefined && !block.startsWith('{')) {
    throw new Error(
      `Parsing error: package manifest facet ${facet} takes the block list form — ${facet} { ${stripWrapping(block)} … } (the bare line-run spelling refuses at parse: it read one name and silently dropped the rest)`,
    );
  }
  return tokenize(stripWrapping(block))
    .map(stripWrapping)
    .filter(s => s.length > 0);
}

/** One URN or a `{ … }` list of them (supersedes/replaces/superseded_by). */
function readUrnList(token: string): string[] {
  return token.startsWith('{') ? readList(token) : [stripWrapping(token)];
}

export const parsePackage: Parser = function (data) {
  const manifest: PackageManifest = {
    id: '',
    title: '',
    version: '',
    editions: [],
    baseUrn: '',
    extends: '',
    description: '',
    source: null,
  };

  // Accepts either the block payload (`{ ... }`, from the parse loop) or a
  // whole manifest file (`package { ... }`, from loadPackage).
  let t = tokenize(data);
  if (t[0] === 'package') {
    t = t.slice(1);
  }
  if (t[0] && t[0].startsWith('{')) {
    t = tokenize(unwrapBlock(t[0]));
  }
  let i = 0;
  while (i < t.length) {
    const cmd = t[i++];
    if (i >= t.length) {
      break;
    }
    if (cmd === 'id') {
      manifest.id = stripWrapping(t[i++]);
    } else if (cmd === 'title') {
      manifest.title = stripWrapping(t[i++]);
    } else if (cmd === 'version') {
      manifest.version = stripWrapping(t[i++]);
    } else if (cmd === 'language') {
      manifest.language = stripWrapping(t[i++]);
    } else if (cmd === 'editions') {
      manifest.editions = readList(t[i++], 'editions');
    } else if (cmd === 'baseUrn' || cmd === 'base_urn') {
      manifest.baseUrn = stripWrapping(t[i++]);
    } else if (cmd === 'extends') {
      manifest.extends = stripWrapping(t[i++]);
    } else if (cmd === 'uses') {
      // Entries are bare package ids, version-pinned abstract imports
      // `<id>@<edition>` of a product reference package (TODO.roadmap/36
      // — the pin lands in usePins; C83 checks it), or locator-qualified
      // imports `<locator>::<id>` (TODO.lang-spec/15 — the qualifier
      // names a workspace locator endpoint and lands in useLocators;
      // C187 judges the qualifier plane). The forms compose:
      // `<locator>::<id>@<edition>`.
      const ids: string[] = [];
      const pins: Record<string, string> = {};
      const locators: Record<string, string> = {};
      for (const entry of readList(t[i++], 'uses')) {
        let rest = entry;
        let qualifier = '';
        const dc = rest.indexOf('::');
        if (dc !== -1) {
          qualifier = rest.slice(0, dc);
          rest = rest.slice(dc + 2);
          if (
            !qualifier ||
            !rest ||
            rest.includes('::') ||
            qualifier.includes('@')
          ) {
            throw new Error(
              `Parsing error: package: malformed uses entry "${entry}" — the locator-qualified form is <locator>::<package-id>`,
            );
          }
        }
        const at = rest.indexOf('@');
        if (at === -1) {
          ids.push(rest);
        } else {
          const id = rest.slice(0, at);
          const pin = rest.slice(at + 1);
          if (!id || !pin || pin.includes('@')) {
            throw new Error(
              `Parsing error: package: malformed uses entry "${entry}" — the version-pin form is <package-id>@<edition>`,
            );
          }
          ids.push(id);
          if (!(id in pins)) {
            pins[id] = pin;
          }
        }
        if (qualifier) {
          const bare = at === -1 ? rest : rest.slice(0, at);
          if (!(bare in locators)) {
            locators[bare] = qualifier;
          }
        }
      }
      manifest.uses = ids;
      if (Object.keys(pins).length > 0) {
        manifest.usePins = pins;
      }
      if (Object.keys(locators).length > 0) {
        manifest.useLocators = locators;
      }
    } else if (cmd === 'kind') {
      const k = stripWrapping(t[i++]);
      if (!PACKAGE_KINDS.includes(k)) {
        throw new Error(
          `Parsing error: package: Expected kind ${PACKAGE_KINDS.join('|')}, got "${k}"`,
        );
      }
      manifest.kind = k as PackageKind;
    } else if (cmd === 'manufacturer') {
      manifest.manufacturer = stripWrapping(t[i++]);
    } else if (cmd === 'product') {
      manifest.product = stripWrapping(t[i++]);
    } else if (cmd === 'maps_to' || cmd === 'mapsTo') {
      manifest.mapsTo = readList(t[i++], 'maps_to');
    } else if (cmd === 'ref') {
      // The unified typed reference (spec: docs/primmel/18).
      const r = parseRef(t, i, stripWrapping, unwrapBlock);
      if (!foldRefIntoLegacy(manifest as never, r.ref)) {
        (manifest.refs ??= []).push(r.ref);
      }
      i = r.next;
    } else if (cmd === 'corresponds') {
      // The package-level correspondence annotations (MN 114 clause 19.4).
      const cc = parseCorresponds(t, i, stripWrapping);
      (manifest.correspondences ??= []).push(cc.corr);
      i = cc.next;
    } else if (cmd === 'scheme_type' || cmd === 'schemeType') {
      // Certification program self-classification against the ISO/IEC
      // 17067 scheme-type register (TODO.v2/01) — a free token (the
      // kernel stays register-free); C98 reads it.
      manifest.schemeType = stripWrapping(t[i++]);
    } else if (cmd === 'license_key' || cmd === 'licenseKey') {
      // The entitlement catalog key (smart TODO.external-refs/04) — the
      // key the generated standards-license catalog projects and the
      // platform's license gate reads. The shape, the one-per-package
      // rule, and the holder coupling are the linter's (C144–C146); the
      // parse stays permissive (the scheme_type precedent) and records
      // the overwritten earlier declarations for C145.
      if (manifest.licenseKey !== undefined) {
        (manifest.licenseKeyDuplicates ??= []).push(manifest.licenseKey);
      }
      manifest.licenseKey = stripWrapping(t[i++]);
    } else if (cmd === 'license_holder' || cmd === 'licenseHolder') {
      // The copyright owner of the licensed content (smart
      // TODO.external-refs/04) — required with license_key (C146),
      // allowed alone (attribution without an entitlement claim).
      manifest.licenseHolder = stripWrapping(t[i++]);
    } else if (cmd === 'provides') {
      manifest.provides = readList(t[i++], 'provides');
    } else if (cmd === 'requires') {
      manifest.requires = readList(t[i++], 'requires');
    } else if (cmd === 'waives') {
      manifest.waives = readList(t[i++], 'waives');
    } else if (cmd === 'supersedes') {
      manifest.supersedes = readUrnList(t[i++]);
    } else if (cmd === 'replaces') {
      manifest.replaces = readUrnList(t[i++]);
    } else if (cmd === 'superseded_by') {
      manifest.supersededBy = readUrnList(t[i++]);
    } else if (cmd === 'validity') {
      const vblock = unwrapBlock(t[i++]);
      const vt = tokenize(vblock);
      const validity: { from: string; to?: string } = { from: '' };
      let j = 0;
      while (j < vt.length) {
        const vc = vt[j++];
        if (j >= vt.length) {
          break;
        }
        if (vc === 'from') {
          validity.from = stripWrapping(vt[j++]);
        } else if (vc === 'to') {
          validity.to = stripWrapping(vt[j++]);
        } else {
          unwrapBlock(vt[j++]);
        }
      }
      manifest.validity = validity;
    } else if (cmd === 'status') {
      const s = stripWrapping(t[i++]);
      if (!EDITION_STATUSES.includes(s)) {
        throw new Error(
          `Parsing error: package: Expected status ${EDITION_STATUSES.join('|')}, got "${s}"`,
        );
      }
      manifest.status = s as PackageManifest['status'];
    } else if (cmd === 'default_spelling' || cmd === 'defaultSpelling') {
      // ISO 24229 multilinguality (TODO.roadmap/25, doctrine ch. 10):
      // the spelling every inline prose string is authored in.
      manifest.defaultSpelling = stripWrapping(t[i++]);
    } else if (cmd === 'spellings') {
      manifest.spellings = readList(t[i++]);
    } else if (cmd === 'description') {
      manifest.description = stripWrapping(t[i++]);
    } else if (cmd === 'source') {
      const src: PackageSource = { collection: '', parts: [] };
      const sblock = unwrapBlock(t[i++]);
      const st = tokenize(sblock);
      let j = 0;
      while (j < st.length) {
        const sc = st[j++];
        if (j >= st.length) {
          break;
        }
        if (sc === 'collection') {
          src.collection = stripWrapping(st[j++]);
        } else if (sc === 'parts') {
          src.parts = readList(st[j++]);
        } else {
          unwrapBlock(st[j++]);
        }
      }
      manifest.source = src;
    } else {
      i = skipUnknownValue(t, i, cmd);
    }
  }

  return ctx => {
    ctx.packageManifest = manifest;
    return ctx;
  };
};

export function dumpPackage(
  m: PackageManifest,
  options: { format?: 'lml' | 'legacy' } = {},
): string {
  if (options.format === 'lml') {
    const doc = canonicalManifestDocs.get(m);
    return doc
      ? formatLmlDocument(doc)
      : legacySourceToLml(dumpPackageLegacy(m));
  }
  if (options.format !== 'legacy') {
    const doc = canonicalManifestDocs.get(m);
    if (doc) {
      return formatLmlDocument(doc);
    }
  }
  return dumpPackageLegacy(m);
}

function dumpPackageLegacy(m: PackageManifest): string {
  let out = 'package {\n';
  if (m.id) {
    out += '  id ' + m.id + '\n';
  }
  if (m.kind) {
    out += '  kind ' + m.kind + '\n';
  }
  if (m.manufacturer) {
    out +=
      '  manufacturer "' +
      m.manufacturer.replace(/\\/g, '\\\\').replace(/"/g, '\\"') +
      '"\n';
  }
  if (m.product) {
    out +=
      '  product "' +
      m.product.replace(/\\/g, '\\\\').replace(/"/g, '\\"') +
      '"\n';
  }
  if (m.mapsTo && m.mapsTo.length > 0) {
    out += '  maps_to { ' + m.mapsTo.join(' ') + ' }\n';
  }
  // The unified typed references (spec: docs/primmel/18).
  for (const r of m.refs ?? []) {
    out +=
      '  ref ' +
      r.predicate +
      ' "' +
      r.target.replace(/\\/g, '\\\\').replace(/"/g, '\\"') +
      '"' +
      (r.note
        ? ' { note "' +
          r.note.replace(/\\/g, '\\\\').replace(/"/g, '\\"') +
          '" }'
        : '') +
      '\n';
  }
  // The package-level correspondence annotations (MN 114 clause 19.4).
  out += dumpCorrespondences(
    m.correspondences,
    '  ',
    escapeString,
    dumpBareSafe,
  );
  if (m.schemeType) {
    out += '  scheme_type ' + m.schemeType + '\n';
  }
  if (m.licenseKey) {
    out +=
      '  license_key "' +
      m.licenseKey.replace(/\\/g, '\\\\').replace(/"/g, '\\"') +
      '"\n';
  }
  if (m.licenseHolder) {
    out +=
      '  license_holder "' +
      m.licenseHolder.replace(/\\/g, '\\\\').replace(/"/g, '\\"') +
      '"\n';
  }
  if (m.title) {
    out +=
      '  title "' + m.title.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"\n';
  }
  if (m.version) {
    out += '  version "' + m.version + '"\n';
  }
  if (m.editions.length > 0) {
    out += '  editions { ' + m.editions.join(' ') + ' }\n';
  }
  if (m.baseUrn) {
    out += '  baseUrn "' + m.baseUrn + '"\n';
  }
  if (m.extends) {
    out += '  extends ' + m.extends + '\n';
  }
  if (m.uses && m.uses.length > 0) {
    const entry = (u: string): string => {
      let e = m.usePins?.[u] ? `${u}@${m.usePins[u]}` : u;
      if (m.useLocators?.[u]) {
        e = `${m.useLocators[u]}::${e}`;
      }
      return e;
    };
    out += '  uses { ' + m.uses.map(entry).join(' ') + ' }\n';
  }
  if (m.provides && m.provides.length > 0) {
    out += '  provides { ' + m.provides.join(' ') + ' }\n';
  }
  if (m.requires && m.requires.length > 0) {
    out += '  requires { ' + m.requires.join(' ') + ' }\n';
  }
  if (m.waives && m.waives.length > 0) {
    out += '  waives { ' + m.waives.join(' ') + ' }\n';
  }
  if (m.supersedes && m.supersedes.length > 0) {
    out += '  supersedes { ' + m.supersedes.join(' ') + ' }\n';
  }
  if (m.replaces && m.replaces.length > 0) {
    out += '  replaces { ' + m.replaces.join(' ') + ' }\n';
  }
  if (m.supersededBy && m.supersededBy.length > 0) {
    out += '  superseded_by { ' + m.supersededBy.join(' ') + ' }\n';
  }
  if (m.validity && m.validity.from) {
    out +=
      '  validity { from ' +
      m.validity.from +
      (m.validity.to ? ' to ' + m.validity.to : '') +
      ' }\n';
  }
  if (m.status) {
    out += '  status ' + m.status + '\n';
  }
  if (m.defaultSpelling) {
    out += '  default_spelling ' + m.defaultSpelling + '\n';
  }
  if (m.spellings && m.spellings.length > 0) {
    out += '  spellings { ' + m.spellings.join(' ') + ' }\n';
  }
  if (m.description) {
    out +=
      '  description "' +
      m.description.replace(/\\/g, '\\\\').replace(/"/g, '\\"') +
      '"\n';
  }
  if (m.source) {
    out +=
      '  source { collection "' +
      m.source.collection +
      '" parts { ' +
      m.source.parts.join(' ') +
      ' } }\n';
  }
  out += '}\n';
  return out;
}
