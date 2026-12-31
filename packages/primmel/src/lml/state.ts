// WeakMap of Standards loaded from canonical LML → their canonical
// document (so dump() re-emits canonical LML and preserves foreign nodes).
import type Standard from '../types/Standard';
import type { LmlDocument } from './types';

export const canonicalDocuments = new WeakMap<Standard, LmlDocument>();

/** Canonical manifest documents for PackageManifest objects loaded from a
 *  canonical LML package.primmel (dumpPackage re-emits canonical LML). */
export const canonicalManifestDocs = new WeakMap<object, LmlDocument>();
