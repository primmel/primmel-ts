// ─────────────────────────────────────────────────────────────────────
// The primmel/1.0 profile registry, manifest and diagnostics.
//
// The profile contract of MN 115: the profile model declares every
// profile class/enum; a document declares `require "primmel/1.0"` and
// the reserved `primmel` namespace; profile instances validate against
// the model; foreign profiles are preserved and their execution is
// delegated or refused with PRFL-009.
// ─────────────────────────────────────────────────────────────────────

import type {
  LmlDiagnostic,
  LmlDocument,
  LmlInstance,
  LmlValue,
} from './types';
import {
  PRIMMEL_NAMESPACE_PREFIX,
  PRIMMEL_NAMESPACE_URI,
  PRIMMEL_PROFILE_ID,
  PRIMMEL_PROFILE_NAME,
  PRIMMEL_PROFILE_URI,
  PRIMMEL_PROFILE_VERSION,
  PROFILE_CLASSES,
  PROFILE_ENUMS,
  isForeignProfileType,
  isProfileClass,
  profileClassOf,
} from './profile-model';

export {
  PRIMMEL_NAMESPACE_PREFIX,
  PRIMMEL_NAMESPACE_URI,
  PRIMMEL_PROFILE_ID,
  PRIMMEL_PROFILE_NAME,
  PRIMMEL_PROFILE_URI,
  PRIMMEL_PROFILE_VERSION,
};

/** A supporting class's base attributes are always admissible on a
 *  profile instance (base class primmel::Object). */
const BASE_ATTRIBUTES = new Set([
  'id',
  'label',
  'definition',
  'refs',
  'span',
  'extensions',
]);

export interface ProfileCapability {
  id: string;
  description: string;
  required: boolean;
}

/** The primmel/1.0 capability declarations (MN 115 clause 6.3). */
export const PRIMMEL_CAPABILITIES: ProfileCapability[] = [
  {
    id: 'expressions.structured',
    description: 'Expressions are structured primmel::Expression data.',
    required: true,
  },
  {
    id: 'quantities.structured',
    description: 'Quantities and units are structured profile data.',
    required: true,
  },
  {
    id: 'foreign.preserve',
    description: 'Foreign profiles are preserved losslessly.',
    required: true,
  },
  {
    id: 'canonical.form',
    description: 'Canonical LML form is deterministic and a fixed point.',
    required: true,
  },
  {
    id: 'profile.manifest',
    description:
      'The profile manifest is a canonical primmel::Profile instance.',
    required: true,
  },
  {
    id: 'migration.legacy',
    description:
      'Legacy .prl documents are readable during the migration window.',
    required: false,
  },
];

/** The evaluator capabilities the primmel-ts reference evaluator provides. */
export const PRIMMEL_EVALUATOR_CAPABILITIES = [
  'expression.evaluate',
  'quantity.normalize',
  'check.evaluate',
  'verdict.recompute',
  'evidence.record',
  'twin.runtime',
  'sst.runtime',
];

export interface ForeignProfileRegistration {
  name: string;
  namespaceUri?: string;
  evaluator?: {
    name: string;
    capabilities: string[];
  };
}

const foreignProfiles = new Map<string, ForeignProfileRegistration>();

/** Register a foreign profile evaluator (for delegation). Without a
 *  registered evaluator foreign-profile execution is refused (PRFL-009). */
export function registerForeignProfile(reg: ForeignProfileRegistration): void {
  foreignProfiles.set(reg.name, reg);
}

/** Look up a registered foreign profile by namespace prefix. */
export function foreignProfile(
  name: string,
): ForeignProfileRegistration | undefined {
  return foreignProfiles.get(name);
}

/** The profile prefixes present in a document's requires/namespaces. */
export function documentProfilePrefixes(doc: LmlDocument): string[] {
  const out = new Set<string>();
  for (const req of doc.requires) {
    if (!req.startsWith('primmel/')) {
      const name = req.split('/')[0]!;
      out.add(name);
    }
  }
  for (const ns of doc.namespaces) {
    if (ns.prefix && ns.prefix !== PRIMMEL_NAMESPACE_PREFIX) {
      out.add(ns.prefix);
    }
  }
  for (const inst of doc.instances) {
    if (isForeignProfileType(inst.type)) {
      out.add(inst.type.split('::')[0]!);
    }
  }
  return [...out];
}

/** Whether a document carries any foreign-profile content. */
export function hasForeignProfiles(doc: LmlDocument): boolean {
  if (doc.foreign.length > 0) {
    return true;
  }
  if (doc.instances.some(i => isForeignProfileType(i.type) || i.foreign)) {
    return true;
  }
  return documentProfilePrefixes(doc).length > 0;
}

/** Refusal diagnostic for executing a foreign-profile capability when no
 *  foreign evaluator is registered (PRFL-009). Data interchange still
 *  works: this only guards execution. */
export function refuseForeignExecution(
  doc: LmlDocument,
  capability: string,
): LmlDiagnostic | null {
  const prefixes = documentProfilePrefixes(doc);
  const foreignTypes = new Set(
    doc.instances
      .filter(i => isForeignProfileType(i.type) || i.foreign)
      .map(i => i.type),
  );
  for (const p of prefixes) {
    const reg = foreignProfiles.get(p);
    if (reg?.evaluator?.capabilities.includes(capability)) {
      continue;
    }
    return {
      code: 'PRFL-009',
      message: `foreign profile "${p}" does not provide capability "${capability}" — execution refused, data preserved`,
      span: doc.span,
      severity: 'error',
    };
  }
  for (const t of foreignTypes) {
    const p = t.split('::')[0]!;
    const reg = foreignProfiles.get(p);
    if (!reg?.evaluator?.capabilities.includes(capability)) {
      return {
        code: 'PRFL-009',
        message: `foreign profile class "${t}" is not executable for capability "${capability}" — execution refused, data preserved`,
        span: doc.span,
        severity: 'error',
      };
    }
  }
  return null;
}

function valueStrings(value: LmlValue): string[] {
  if (value.kind === 'string' || value.kind === 'raw') {
    return [value.value ?? ''];
  }
  if (value.kind === 'list') {
    return (value.items ?? []).flatMap(valueStrings);
  }
  return [];
}

function instanceAttr(inst: LmlInstance, key: string): LmlValue | undefined {
  return inst.attributes.find(a => a.key === key)?.value;
}

/** The manifest validation (PRFL-012 / C195): required attributes and
 *  their expected values for a primmel::Profile instance, following the
 *  LutaML Profile 1 RS 3010 manifest contract (name, version, namespace,
 *  uri, optional evaluator, constructs). */
export function validateProfileManifestInstance(
  inst: LmlInstance,
): LmlDiagnostic[] {
  const diagnostics: LmlDiagnostic[] = [];
  const required = ['name', 'version', 'namespace', 'uri', 'constructs'];
  for (const key of required) {
    if (!inst.attributes.some(a => a.key === key)) {
      diagnostics.push({
        code: 'PRFL-012',
        message: `profile manifest is missing required attribute "${key}"`,
        span: inst.span,
        severity: 'error',
      });
    }
  }
  const str = (key: string): string | undefined => {
    const v = instanceAttr(inst, key);
    return v?.kind === 'string' ? v.value : undefined;
  };
  if (str('name') !== PRIMMEL_PROFILE_NAME) {
    diagnostics.push({
      code: 'PRFL-012',
      message: `profile manifest name must be "${PRIMMEL_PROFILE_NAME}"`,
      span: inst.span,
      severity: 'error',
    });
  }
  if (str('version') !== PRIMMEL_PROFILE_VERSION) {
    diagnostics.push({
      code: 'PRFL-012',
      message: `profile manifest version must be "${PRIMMEL_PROFILE_VERSION}"`,
      span: inst.span,
      severity: 'error',
    });
  }
  if (str('namespace') !== PRIMMEL_NAMESPACE_PREFIX) {
    diagnostics.push({
      code: 'PRFL-012',
      message: `profile manifest namespace must be "${PRIMMEL_NAMESPACE_PREFIX}"`,
      span: inst.span,
      severity: 'error',
    });
  }
  if (str('uri') !== PRIMMEL_NAMESPACE_URI) {
    diagnostics.push({
      code: 'PRFL-012',
      message: `profile manifest uri must be "${PRIMMEL_NAMESPACE_URI}"`,
      span: inst.span,
      severity: 'error',
    });
  }
  // evaluator is optional in the Profile 1 contract; when present it is
  // the semantics-provider identifier string. A legacy evaluator instance
  // is still checked for the declared reference evaluator capabilities.
  const evaluator = instanceAttr(inst, 'evaluator');
  if (evaluator !== undefined) {
    if (evaluator.kind === 'string') {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(evaluator.value ?? '')) {
        diagnostics.push({
          code: 'PRFL-012',
          message: `profile manifest evaluator identifier "${evaluator.value ?? ''}" is malformed`,
          span: inst.span,
          severity: 'error',
        });
      }
    } else if (evaluator.kind === 'instance' && evaluator.instance) {
      const ev = evaluator.instance;
      const evName = instanceAttr(ev, 'name');
      if (evName?.kind === 'string' && evName.value === 'primmel-ts') {
        const caps = instanceAttr(ev, 'capabilities');
        const list = caps ? valueStrings(caps) : [];
        for (const cap of PRIMMEL_EVALUATOR_CAPABILITIES) {
          if (!list.includes(cap) && list.length > 0) {
            diagnostics.push({
              code: 'PRFL-007',
              message: `evaluator "${evName.value}" does not declare capability "${cap}"`,
              span: ev.span,
              severity: 'error',
            });
          }
        }
      }
    } else {
      diagnostics.push({
        code: 'PRFL-012',
        message: 'profile manifest evaluator must be a string identifier',
        span: inst.span,
        severity: 'error',
      });
    }
  }
  // constructs must be a non-empty list of construct names
  const constructs = instanceAttr(inst, 'constructs');
  if (constructs !== undefined) {
    if (constructs.kind !== 'list') {
      diagnostics.push({
        code: 'PRFL-012',
        message: 'profile manifest constructs must be a list',
        span: inst.span,
        severity: 'error',
      });
    } else {
      const items = constructs.items ?? [];
      if (items.length === 0) {
        diagnostics.push({
          code: 'PRFL-012',
          message: 'profile manifest constructs list is empty',
          span: inst.span,
          severity: 'error',
        });
      }
      for (const item of items) {
        if (item.kind !== 'string') {
          diagnostics.push({
            code: 'PRFL-012',
            message: 'profile manifest constructs entries must be strings',
            span: item.span ?? inst.span,
            severity: 'error',
          });
        }
      }
    }
  }
  return diagnostics;
}

function validateInstance(
  inst: LmlInstance,
  out: LmlDiagnostic[],
  seen: Set<LmlInstance>,
): void {
  if (seen.has(inst)) {
    return;
  }
  seen.add(inst);
  if (isForeignProfileType(inst.type) || inst.foreign) {
    // foreign nodes are preserved; recurse into any nested primmel
    // instances but never reject them
    for (const a of inst.attributes) {
      if (a.value.kind === 'instance' && a.value.instance) {
        validateInstance(a.value.instance, out, seen);
      }
    }
    return;
  }
  if (inst.type.startsWith('primmel::')) {
    const cls = profileClassOf(inst.type);
    if (cls && !isProfileClass(inst.type)) {
      out.push({
        code: 'PRFL-005',
        message: `profile class "${inst.type}" is not declared by the primmel/1.0 profile model`,
        span: inst.span,
        severity: 'error',
      });
    } else if (cls) {
      const def = PROFILE_CLASSES[cls]!;
      const declared = new Set<string>([...def.attributes, ...BASE_ATTRIBUTES]);
      for (const a of inst.attributes) {
        if (a.key.startsWith('__')) {
          continue;
        }
        if (!declared.has(a.key)) {
          out.push({
            code: 'PRFL-006',
            message: `attribute "${a.key}" is not declared by profile class "${inst.type}"`,
            span: a.span,
            severity: 'error',
          });
        }
        // enum-valued attributes: check declared enum vocabulary when the
        // profile class types the attribute
        const typeName = def.types?.[a.key];
        if (typeName && PROFILE_ENUMS[typeName] && a.value.kind === 'string') {
          const vals = PROFILE_ENUMS[typeName]!;
          if (!vals.includes(a.value.value ?? '')) {
            out.push({
              code: 'PRFL-006',
              message: `attribute "${a.key}" of "${inst.type}" has value "${a.value.value}" not in enum ${typeName} (${vals.join(', ')})`,
              span: a.span,
              severity: 'error',
            });
          }
        }
        // structured expressions: closed dialect, verbatim source
        if (a.value.kind === 'instance' && a.value.instance) {
          checkExpressionInstance(a.value.instance, out);
          validateInstance(a.value.instance, out, seen);
        }
      }
      if (inst.type === 'primmel::Profile') {
        out.push(...validateProfileManifestInstance(inst));
      }
    }
  } else {
    // LML core / unqualified instance: recurse
    for (const a of inst.attributes) {
      if (a.value.kind === 'instance' && a.value.instance) {
        validateInstance(a.value.instance, out, seen);
      }
    }
  }
}

function checkExpressionInstance(
  inst: LmlInstance,
  out: LmlDiagnostic[],
): void {
  if (inst.type !== 'primmel::Expression') {
    return;
  }
  const dialect = instanceAttr(inst, 'dialect');
  if (dialect !== undefined) {
    if (
      dialect.kind !== 'string' ||
      !(PROFILE_ENUMS.ExpressionDialect ?? []).includes(dialect.value ?? '')
    ) {
      out.push({
        code: 'PRFL-010',
        message: `primmel::Expression dialect "${String(dialect.value ?? '')}" is not in the closed ExpressionDialect enum`,
        span: inst.span,
        severity: 'error',
      });
    }
  }
  const source = instanceAttr(inst, 'source');
  if (source !== undefined && source.kind !== 'string') {
    out.push({
      code: 'PRFL-010',
      message: 'primmel::Expression source must be a string',
      span: inst.span,
      severity: 'error',
    });
  }
}

/** Validate a parsed canonical LML document against the primmel/1.0
 *  profile contract. Diagnostic codes: PRFL-001 … PRFL-012. */
export function validateLmlDocument(doc: LmlDocument): LmlDiagnostic[] {
  const out: LmlDiagnostic[] = [...doc.diagnostics];

  // PRFL-002 — reserved namespace conflict
  for (const ns of doc.namespaces) {
    const claimsPrimmel =
      ns.name === PRIMMEL_NAMESPACE_PREFIX ||
      ns.prefix === PRIMMEL_NAMESPACE_PREFIX;
    if (claimsPrimmel) {
      if (ns.uri !== undefined && ns.uri !== PRIMMEL_NAMESPACE_URI) {
        out.push({
          code: 'PRFL-002',
          message: `reserved namespace "primmel" declared with uri "${ns.uri}" (expected "${PRIMMEL_NAMESPACE_URI}")`,
          span: ns.span,
          severity: 'error',
        });
      }
      if (ns.prefix !== undefined && ns.prefix !== PRIMMEL_NAMESPACE_PREFIX) {
        out.push({
          code: 'PRFL-002',
          message: `reserved namespace "primmel" declared with prefix "${ns.prefix}" (expected "${PRIMMEL_NAMESPACE_PREFIX}")`,
          span: ns.span,
          severity: 'error',
        });
      }
    }
    if (
      ns.uri === PRIMMEL_NAMESPACE_URI &&
      ns.prefix !== undefined &&
      ns.prefix !== PRIMMEL_NAMESPACE_PREFIX
    ) {
      out.push({
        code: 'PRFL-002',
        message: `namespace uri "${PRIMMEL_NAMESPACE_URI}" claimed with prefix "${ns.prefix}"`,
        span: ns.span,
        severity: 'error',
      });
    }
  }

  // PRFL-003 — profile version resolution
  for (const req of doc.requires) {
    const m = /^([a-z0-9-]+)\/([0-9][^/]*)$/.exec(req);
    if (!m) {
      // a file require (e.g. "model/base.lml") — not a profile
      continue;
    }
    const name = m[1]!;
    const version = m[2]!;
    if (name === PRIMMEL_PROFILE_NAME) {
      if (version !== PRIMMEL_PROFILE_VERSION) {
        out.push({
          code: 'PRFL-003',
          message: `profile "${req}" cannot be resolved (only primmel/${PRIMMEL_PROFILE_VERSION} is available)`,
          span: doc.span,
          severity: 'error',
        });
      }
    } else if (!foreignProfiles.has(name)) {
      // a foreign profile require is preserved; we cannot resolve its model
      out.push({
        code: 'PRFL-003',
        message: `profile "${req}" cannot be resolved to a profile model package`,
        span: doc.span,
        severity: 'warning',
      });
    }
  }

  // A document with profile instances but no profile prologue: PRFL-001/005
  const seen = new Set<LmlInstance>();
  for (const inst of doc.instances) {
    if (
      inst.type.startsWith('primmel::') &&
      !doc.requires.includes(PRIMMEL_PROFILE_ID)
    ) {
      out.push({
        code: 'PRFL-001',
        message: `profile instance "${inst.type}" used without a required primmel/1.0 profile`,
        span: inst.span,
        severity: 'error',
      });
    }
    validateInstance(inst, out, seen);
  }

  // nested/anonymous instances inside instance bodies are covered by
  // validateInstance; also check top-level foreign declarations' types
  for (const f of doc.foreign) {
    if (f.keyword && f.keyword.startsWith('primmel::')) {
      out.push({
        code: 'PRFL-005',
        message: `profile class "${f.keyword}" used as a top-level keyword`,
        span: f.span,
        severity: 'error',
      });
    }
  }

  return out;
}

/** Convenience: validate a manifest document and return only errors. */
export function validateProfileDocument(doc: LmlDocument): LmlDiagnostic[] {
  return validateLmlDocument(doc).filter(d => d.severity === 'error');
}
