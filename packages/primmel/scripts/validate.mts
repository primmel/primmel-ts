#!/usr/bin/env node
// primmel validate — emit a structured Recommendation validation report.
//
// Usage: primmel validate [--strict] [--audit] [--with <pkg-id>=<dir>]... <package-dir>
// Exits 0 when valid (no non-KNOWN errors), 1 when validation finds errors,
// 2 for usage/unreadable input.
import { statSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { validateRecommendation } from '../src/validator';

const USAGE =
  'Usage: primmel validate [--strict] [--audit] [--with <pkg-id>=<dir>]... <package-dir>';

function usage(message?: string): never {
  if (message) console.error(message);
  console.error(USAGE);
  process.exit(2);
}

const args = process.argv.slice(2);
const flags = new Set<string>();
const locator = new Map<string, string>();
let dir: string | undefined;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--strict' || a === '--audit') { flags.add(a); continue; }
  if (a === '--with') {
    const spec = args[++i];
    const eq = spec?.indexOf('=') ?? -1;
    if (!spec || eq <= 0) usage('invalid --with locator');
    locator.set(spec!.slice(0, eq), spec!.slice(eq + 1));
    continue;
  }
  if (a.startsWith('--')) usage(`unknown flag: ${a}`);
  if (dir) usage('only one package directory is accepted');
  dir = a;
}
if (!dir) usage();

function readablePackage(dirPath: string, needsManifest: boolean): boolean {
  try {
    if (!statSync(dirPath).isDirectory()) return false;
    readdirSync(dirPath);
  } catch {
    return false;
  }
  return !needsManifest || existsSync(join(dirPath, 'package.primmel'));
}

if (!readablePackage(dir, false)) usage(`cannot read package at ${dir}`);
for (const target of locator.values()) {
  if (!readablePackage(target, true)) usage(`cannot read package at ${target}`);
}

let report;
try {
  report = validateRecommendation(dir, {
    strictness: flags.has('--audit') ? 'audit' : 'normal',
    strict: flags.has('--strict'),
    ...(locator.size > 0 ? { resolvePackage: (id: string) => locator.get(id) } : {}),
  });
} catch (e) {
  console.error((e as Error).message);
  process.exit(2);
}
console.log(JSON.stringify(report, null, 2));
process.exit(report.valid ? 0 : 1);
