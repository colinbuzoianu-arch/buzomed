import type { ExaminationVerdict } from '@prisma/client'
import {
  parseClinicalExamInput,
  validateAdditionalTestsPeriodic,
  validateAnamnesisPeriodic,
  validateHearingTestPeriodic,
  validateVisionTestPeriodic,
} from '@/lib/examinations/clinical-exam'
import { validateDosarAnamnesis } from '@/lib/examinations/dosar-medical'
import { parseExaminedAt } from '@/lib/examinations/examined-at'
import { optionalDate } from '@/lib/validation'

/**
 * The set of examination fields a practitioner may write, and the one parser
 * that validates them.
 *
 * Extracted from `PATCH /api/examinations/[id]` when rectification
 * (`POST /api/examinations/[id]/amend`) arrived. The two routes must accept
 * EXACTLY the same fields with EXACTLY the same validation: if amend were a
 * second, slightly different parser, a correction could slip in a value the
 * ordinary edit path rejects — on an already-issued legal document, which is
 * the worst place for the two to disagree. So there is one parser, and the
 * field list below is what "editable" means for an examination, full stop.
 *
 * Deliberately NOT in here, and not writable by either route:
 * `examinationNumber`, `signedAt`, `signedByUserId`, `employeeId`,
 * `examinationTypeId`, `tenantId`. Identity and signature are not data.
 */

/** Clearable top-level text fields. '' or null clears; undefined leaves alone. */
export const TOP_LEVEL_STRING_FIELDS = [
  'clinicalFindings',
  'recommendations',
  'verdictConditions',
  // Employer requirements printed on the fișă (null/'' clears it). Composed
  // with verdictConditions/recommendations only at render time.
  'employerRequirementsOnFisa',
  'referringDocumentNumber',
  'notes',
] as const

export const JSONB_FIELDS = [
  'anamnesis',
  'vitalSigns',
  'visionTest',
  'hearingTest',
  'lungFunction',
  'additionalTests',
  'maternityRisk',
  'diagnoses',
  'clinicalExam',
] as const

/** Date-valued fields, which need `getTime()` comparison rather than `===`. */
export const DATE_FIELDS = ['inaptTemporarUntil', 'examinedAt', 'nextExaminationDueDate'] as const

export const MAX_TEXT_LENGTH = 8000

// Per-field validators for JSONB sub-forms. A field not listed here is stored
// as the client sends it (the long-standing "client is the source of truth for
// the structure" contract). Listed fields run through a validator that either
// fully governs the object (clinicalExam) or checks just the periodic-sheet
// keys and passes everything else through (anamnesis/visionTest/hearingTest/
// additionalTests). Each validator returns the value to store and pushes
// human-readable messages onto `issues` for anything rejected.
const JSONB_VALIDATORS: Partial<
  Record<(typeof JSONB_FIELDS)[number], (value: object, issues: string[]) => unknown>
> = {
  clinicalExam: parseClinicalExamInput,
  // Anamneză carries both the periodic "asymptomatic" key and the angajare
  // Dosar-medical intake_* keys; validate both (each ignores keys it doesn't own).
  anamnesis: (value, issues) =>
    validateDosarAnamnesis(validateAnamnesisPeriodic(value, issues), issues),
  visionTest: validateVisionTestPeriodic,
  hearingTest: validateHearingTestPeriodic,
  additionalTests: validateAdditionalTestsPeriodic,
}

export const VALID_VERDICTS: ExaminationVerdict[] = [
  'apt',
  'apt_conditionat',
  'inapt_temporar',
  'inapt',
]

/**
 * Parses a request body into a Prisma `data` object for an Examination update.
 *
 * Only keys actually present in `body` appear in the result, so the caller can
 * distinguish "set to null" from "leave alone". Problems are pushed onto
 * `issues` in the repo's usual style (no zod); the caller decides whether a
 * non-empty `issues` is a 400.
 *
 * Note this performs no state checks at all — whether the examination may be
 * written to (unsigned for PATCH, signed-and-not-revoked for amend) is the
 * route's business, not the parser's.
 */
export function parseExaminationFieldsInput(
  body: Record<string, unknown>,
  issues: string[]
): Record<string, unknown> {
  const updateData: Record<string, unknown> = {}

  // Clearable string fields — empty/null clears, undefined leaves alone.
  for (const field of TOP_LEVEL_STRING_FIELDS) {
    if (!(field in body)) continue
    const incoming = body[field]
    if (incoming === null || incoming === '') {
      updateData[field] = null
    } else if (typeof incoming === 'string') {
      const trimmed = incoming.trim()
      if (trimmed === '') {
        updateData[field] = null
      } else if (trimmed.length > MAX_TEXT_LENGTH) {
        issues.push(`${field} too long (max ${MAX_TEXT_LENGTH} chars)`)
      } else {
        updateData[field] = trimmed
      }
    } else {
      issues.push(`${field} must be a string`)
    }
  }

  // JSONB sub-forms: the client sends the whole object and we store it as a
  // whole-object replacement (no merge). Fields without a validator are still
  // trusted as-is; fields in JSONB_VALIDATORS are sanitized first.
  for (const field of JSONB_FIELDS) {
    if (!(field in body)) continue
    const incoming = body[field]
    if (incoming === null) {
      updateData[field] = field === 'diagnoses' ? [] : {}
    } else if (typeof incoming === 'object') {
      const validator = JSONB_VALIDATORS[field]
      updateData[field] = validator ? validator(incoming, issues) : incoming
    } else {
      issues.push(`${field} must be an object or array`)
    }
  }

  // Verdict.
  if ('verdict' in body) {
    if (body.verdict === null || body.verdict === '') {
      updateData.verdict = null
      // Clearing verdict also clears inaptTemporarUntil.
      updateData.inaptTemporarUntil = null
    } else if (
      typeof body.verdict !== 'string' ||
      !VALID_VERDICTS.includes(body.verdict as ExaminationVerdict)
    ) {
      issues.push(`verdict must be one of: ${VALID_VERDICTS.join(', ')}`)
    } else {
      updateData.verdict = body.verdict
    }
  }

  // inapt_temporar end date.
  if ('inaptTemporarUntil' in body) {
    if (body.inaptTemporarUntil === null || body.inaptTemporarUntil === '') {
      updateData.inaptTemporarUntil = null
    } else {
      const parsed = optionalDate('inaptTemporarUntil', body.inaptTemporarUntil, issues)
      if (parsed) updateData.inaptTemporarUntil = parsed
    }
  }

  // examinedAt — the real consultation date, which may legitimately differ
  // from createdAt when the cabinet enters a consultation later. Bounded
  // (no silent deep backdating; future dates allowed) in
  // lib/examinations/examined-at.ts.
  if ('examinedAt' in body) {
    const parsed = parseExaminedAt(body.examinedAt, issues)
    // undefined means "absent or invalid"; invalid already pushed an issue,
    // and absent can't happen inside this branch. null means explicit clear.
    if (parsed !== undefined) {
      updateData.examinedAt = parsed
    }
  }

  // nextExaminationDueDate override (Q4 — practitioner can override).
  if ('nextExaminationDueDate' in body) {
    if (body.nextExaminationDueDate === null || body.nextExaminationDueDate === '') {
      updateData.nextExaminationDueDate = null
    } else {
      const parsed = optionalDate('nextExaminationDueDate', body.nextExaminationDueDate, issues)
      if (parsed) updateData.nextExaminationDueDate = parsed
    }
  }

  return updateData
}
