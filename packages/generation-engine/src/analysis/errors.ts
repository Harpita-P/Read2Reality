import type {
  AnalysisError,
  AnalysisErrorCode,
  ValidationIssue,
  ValidationIssueCode,
} from '@wonderpages/shared';

/** Maximum number of issues copied into `details.issues`. */
export const MAX_REPORTED_ISSUES = 100;

export function makeError(
  code: AnalysisErrorCode,
  message: string,
  details: Readonly<Record<string, unknown>> = {},
): AnalysisError {
  return { code, message, details };
}

export type IssueClass = 'segmentation' | 'schema' | 'integrity';

const INTEGRITY_CODES: ReadonlySet<ValidationIssueCode> = new Set<ValidationIssueCode>([
  'DUPLICATE_SENTENCE_ID',
  'DUPLICATE_ACTION_ID',
  'DUPLICATE_ENTITY_SLUG',
  'DUPLICATE_VOCAB_WORD',
  'ENTITY_SENTENCE_INCONSISTENT',
  'FIRST_SENTENCE_NOT_MEMBER',
  'VOCAB_NOT_IN_TEXT',
]);

export function classifyIssue(code: ValidationIssueCode): IssueClass {
  if (code === 'SENTENCE_MISMATCH') return 'segmentation';
  if (INTEGRITY_CODES.has(code)) return 'integrity';
  return 'schema';
}

const CLASS_TO_ERROR: Record<IssueClass, AnalysisErrorCode> = {
  segmentation: 'SEGMENTATION_MISMATCH',
  schema: 'SCHEMA_INVALID',
  integrity: 'INTEGRITY_VIOLATION',
};

/**
 * Maps validation issues to one AnalysisError. Precedence:
 * SEGMENTATION_MISMATCH, then SCHEMA_INVALID, then INTEGRITY_VIOLATION.
 * All issues (up to MAX_REPORTED_ISSUES) are carried in `details.issues`.
 */
export function issuesToError(issues: readonly ValidationIssue[]): AnalysisError {
  const classes = new Set(issues.map((i) => classifyIssue(i.code)));
  const cls: IssueClass = classes.has('segmentation')
    ? 'segmentation'
    : classes.has('schema')
      ? 'schema'
      : 'integrity';
  return makeError(
    CLASS_TO_ERROR[cls],
    `Agent output failed validation (${issues.length} issue${issues.length === 1 ? '' : 's'}).`,
    {
      issues: issues.slice(0, MAX_REPORTED_ISSUES),
      issueCount: issues.length,
    },
  );
}
