import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateRecommendation } from '../src/validator';

function danglingExtendsPackage(): string {
  const dir = mkdtempSync(join(tmpdir(), 'primmel-validator-'));
  writeFileSync(join(dir, 'package.primmel'), 'package { id test }');
  mkdirSync(join(dir, 'model'));
  writeFileSync(
    join(dir, 'model', 'subject.prl'),
    `subject Child {
  extends Ghost
  is { metadata { name "Child" } }
}`,
  );
  return dir;
}

describe('validateRecommendation', () => {
  it('returns the structured report schema and summary counts', () => {
    const report = validateRecommendation(danglingExtendsPackage());
    assert.equal(report.schema, 'primmel-recommendation-validation/1');
    assert.equal(typeof report.target, 'string');
    assert.equal(Array.isArray(report.issues), true);
    assert.equal(report.summary.total, report.issues.length);
    assert.equal(
      report.summary.errors,
      report.issues.filter(i => !i.known && i.severity === 'error').length,
    );
    assert.equal(
      report.summary.warnings,
      report.issues.filter(i => !i.known && i.severity === 'warning').length,
    );
  });

  it('maps check issues to rule metadata and reports invalid under strict mode on a dangling extends', () => {
    const report = validateRecommendation(danglingExtendsPackage(), {
      strict: true,
    });
    const c9 = report.issues.find(i => i.rule === 'C9');
    assert.ok(c9, 'expected C9 dangling-extends issue');
    assert.equal(c9.severity, 'error');
    assert.equal(c9.family, 'anatomy');
    assert.equal(c9.known, false);
    assert.equal(report.valid, false);
  });

  it('accepts strict and audit options', () => {
    const report = validateRecommendation(danglingExtendsPackage(), {
      strict: true,
      strictness: 'audit',
    });
    assert.equal(report.schema, 'primmel-recommendation-validation/1');
    assert.equal(report.valid, false);
  });
});
