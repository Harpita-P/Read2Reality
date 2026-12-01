import type { PlanError, PlanErrorCode, PlanValidationIssueCode } from '@wonderpages/shared';
import { MAX_REPORTED_ISSUES, classifyIssue } from '../analysis/errors';
import type { PlanValidationIssue } from './validator';

export function makePlanError(
  code: PlanErrorCode,
  message: string,
  details: Readonly<Record<string, unknown>> = {},
): PlanError {
  return { code, message, details };
}

type Family = 'segmentation' | 'schema' | 'placement' | 'grounding' | 'integrity';

function familyOf(code: PlanValidationIssueCode): Family {
  switch (code) {
    case 'PLACEMENT_UNRESOLVABLE':
      return 'placement';
    case 'ACTIVITY_GROUNDING_INVALID':
      return 'grounding';
    case 'ASSET_CONFLICT':
      return 'integrity';
    case 'ACTIVITY_CATEGORY_RETIRED':
    case 'ACTIVITY_CATEGORY_MISMATCH': // surfaces as SCHEMA_INVALID (design: Error Handling)
      return 'schema';
    case 'INTERACTION_CONFLICT': // raised by the Compiler, never by the validator
      return 'schema';
    default:
      return classifyIssue(code);
  }
}

const FAMILY_TO_CODE: Record<Family, PlanErrorCode> = {
  segmentation: 'SEGMENTATION_MISMATCH',
  schema: 'SCHEMA_INVALID',
  placement: 'PLACEMENT_UNRESOLVABLE',
  grounding: 'ACTIVITY_GROUNDING_INVALID',
  integrity: 'INTEGRITY_VIOLATION',
};

const PRECEDENCE: readonly Family[] = ['segmentation', 'schema', 'placement', 'grounding', 'integrity'];

/**
 * Maps validator issues to one PlanError. Precedence: SEGMENTATION_MISMATCH, SCHEMA_INVALID
 * (including dangling references, category mismatches, bad prompts/words/durations),
 * PLACEMENT_UNRESOLVABLE, ACTIVITY_GROUNDING_INVALID, INTEGRITY_VIOLATION (including ASSET_CONFLICT).
 * Malformed data is reported before geometry or grounding because those checks assume well-formed input.
 */
export function planIssuesToError(issues: readonly PlanValidationIssue[]): PlanError {
  const present = new Set(issues.map((i) => familyOf(i.code)));
  const family = PRECEDENCE.find((f) => present.has(f)) ?? 'schema';
  return makePlanError(
    FAMILY_TO_CODE[family],
    `Scene plan intent failed validation (${issues.length} issue${issues.length === 1 ? '' : 's'}).`,
    { issues: issues.slice(0, MAX_REPORTED_ISSUES), issueCount: issues.length },
  );
}
