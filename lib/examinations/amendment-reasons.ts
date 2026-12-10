/**
 * The reasons a practitioner may give for rectifying an already-signed fișă
 * de aptitudine.
 *
 * Single source of truth for the API (which validates `reasonCode` against
 * it), the confirmation dialog (which renders the radio list), and the
 * "Istoric corecturi" section (which turns a stored code back into a label).
 * A free-text-only reason was rejected on purpose: a fixed list makes the
 * corrections countable, so a cabinet can see that half of them are
 * „Rezultate investigații primite ulterior" and fix the workflow instead of
 * the documents.
 *
 * The codes are stored as plain text in `examination_amendments.reason_code`,
 * not as a Postgres enum, so adding a reason here needs no migration. Codes
 * are never renamed — a stored row must stay readable years later.
 */

export const AMENDMENT_REASON_CODES = [
  'typo',
  'employee_data_updated',
  'late_results',
  'employer_request',
  'other',
] as const

export type AmendmentReasonCode = (typeof AMENDMENT_REASON_CODES)[number]

export interface AmendmentReasonDef {
  code: AmendmentReasonCode
  /** i18n key for the option label (messages/*.json). */
  labelKey: string
  /** i18n key for the "Detalii" placeholder shown when this reason is picked. */
  placeholderKey: string
}

export const AMENDMENT_REASONS: readonly AmendmentReasonDef[] = [
  {
    code: 'typo',
    labelKey: 'examinations.amend.reasons.typo',
    placeholderKey: 'examinations.amend.reasonPlaceholders.typo',
  },
  {
    code: 'employee_data_updated',
    labelKey: 'examinations.amend.reasons.employee_data_updated',
    placeholderKey: 'examinations.amend.reasonPlaceholders.employee_data_updated',
  },
  {
    code: 'late_results',
    labelKey: 'examinations.amend.reasons.late_results',
    placeholderKey: 'examinations.amend.reasonPlaceholders.late_results',
  },
  {
    code: 'employer_request',
    labelKey: 'examinations.amend.reasons.employer_request',
    placeholderKey: 'examinations.amend.reasonPlaceholders.employer_request',
  },
  {
    code: 'other',
    labelKey: 'examinations.amend.reasons.other',
    placeholderKey: 'examinations.amend.reasonPlaceholders.other',
  },
]

/**
 * Minimum length of the written detail — deliberately its own constant and
 * deliberately much lower than revocation's MIN_REASON_LENGTH (10, in
 * revoke/route.ts, which must NOT be changed to match this). A withdrawal
 * disowns a document and has nothing but the free text to explain itself; a
 * rectification already carries a reason code and a before/after diff, so the
 * detail only has to add what the code cannot say.
 */
export const MIN_AMEND_REASON_LENGTH = 5

export const MAX_AMEND_REASON_LENGTH = 2000

export function isAmendmentReasonCode(value: unknown): value is AmendmentReasonCode {
  return typeof value === 'string' && (AMENDMENT_REASON_CODES as readonly string[]).includes(value)
}

/**
 * Is a written detail required for this reason code? Only for `other`, where
 * the code itself says nothing.
 */
export function amendmentReasonTextRequired(code: AmendmentReasonCode): boolean {
  return code === 'other'
}
