// Structured Recommendation validator: the public JSON-oriented wrapper over
// `checkPackage` used by CLI and service consumers. Rule metadata comes from
// the single check-rule catalog; no rule list is duplicated here.
import { checkPackage, type CheckIssue, type CheckOptions } from './check';
import { checkRule } from './check-rules';

export interface ValidatorIssue {
  rule: string;
  name: string;
  family: string;
  severity: 'error' | 'warning';
  known: boolean;
  message: string;
  docs: string;
}

export interface RecommendationValidation {
  schema: 'primmel-recommendation-validation/1';
  target: string;
  valid: boolean;
  summary: {
    errors: number;
    warnings: number;
    known: number;
    total: number;
  };
  issues: ValidatorIssue[];
}

export function validateRecommendation(
  dir: string,
  options: CheckOptions = {},
): RecommendationValidation {
  const raw: CheckIssue[] = checkPackage(dir, options);
  const issues: ValidatorIssue[] = raw.map((i) => {
    const rule = checkRule(i.check);
    return {
      rule: i.check,
      name: rule?.name ?? i.check,
      family: rule?.family ?? 'base',
      severity: i.severity,
      known: Boolean(i.known),
      message: i.message,
      docs: rule?.docs ?? '',
    };
  });
  const counted = issues.filter((i) => !i.known);
  const errors = counted.filter((i) => i.severity === 'error').length;
  const warnings = counted.filter((i) => i.severity === 'warning').length;
  const known = issues.filter((i) => i.known).length;
  return {
    schema: 'primmel-recommendation-validation/1',
    target: dir,
    valid: errors === 0,
    summary: { errors, warnings, known, total: issues.length },
    issues,
  };
}
