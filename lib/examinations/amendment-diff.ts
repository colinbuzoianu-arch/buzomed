import { DATE_FIELDS, JSONB_FIELDS } from './editable-fields'
import { computeNextExaminationDueDate } from './recall'

/**
 * The before/after bookkeeping for a rectification of a signed fișă.
 *
 * Pure and dependency-free (no Prisma, no request) so the rules that decide
 * WHAT counts as a change, and WHETHER a rectification is allowed at all, are
 * locked down by unit tests rather than discovered in production on a legal
 * document. The route in app/api/examinations/[id]/amend wires these to the
 * database and nothing more.
 */

/** One changed field, as stored in `examination_amendments.changes`. */
export interface AmendmentFieldChange {
  before: unknown
  after: unknown
}

/** `{ field: { before, after } }` — only fields that actually changed. */
export type AmendmentDiff = Record<string, AmendmentFieldChange>

const JSON_FIELD_SET = new Set<string>(JSONB_FIELDS)
const DATE_FIELD_SET = new Set<string>(DATE_FIELDS)

/** Dates become ISO strings; everything else is already JSON-safe. */
function serialize(value: unknown): unknown {
  return value instanceof Date ? value.toISOString() : value
}

function sameDate(a: unknown, b: unknown): boolean {
  const at = a instanceof Date ? a.getTime() : a === null || a === undefined ? null : NaN
  const bt = b instanceof Date ? b.getTime() : b === null || b === undefined ? null : NaN
  if (at === null || bt === null) return at === bt
  return at === bt
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Stable-key JSON comparison. Key ORDER must not count as a change: the form
 * rebuilds these objects on every render, so an order-sensitive compare would
 * report a correction on a fișă nobody touched.
 */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort()
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`
  }
  return JSON.stringify(value instanceof Date ? value.toISOString() : value) ?? 'null'
}

function jsonEqual(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b)
}

/**
 * For a changed JSONB object, keep only the keys that differ.
 *
 * `clinicalExam` and `anamnesis` hold dozens of keys; storing both whole
 * objects per correction would bloat the history row and bury the one value
 * that moved. Arrays (`diagnoses`) are stored whole — there is no stable key
 * to narrow them by, and "the third item changed" is not a useful record.
 */
function narrowJsonChange(before: unknown, after: unknown): AmendmentFieldChange {
  if (!isPlainObject(before) || !isPlainObject(after)) {
    return { before: serialize(before), after: serialize(after) }
  }
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  const b: Record<string, unknown> = {}
  const a: Record<string, unknown> = {}
  for (const key of keys) {
    if (jsonEqual(before[key], after[key])) continue
    // `undefined` would vanish from the stored JSON; null says "was not set".
    b[key] = before[key] === undefined ? null : serialize(before[key])
    a[key] = after[key] === undefined ? null : serialize(after[key])
  }
  return { before: b, after: a }
}

/**
 * Computes the diff between an examination's current values and the parsed
 * update payload.
 *
 * `updateData` holds only the fields the client actually sent (that is what
 * parseExaminationFieldsInput guarantees), and this returns only those of them
 * whose value really differs. A no-op save therefore produces `{}`, which the
 * route turns into 400 `no_changes` — a rectification with nothing in it would
 * still stamp the fișă as rectificată and add a row to the history, which is a
 * worse outcome than an error.
 */
export function computeAmendmentDiff(
  current: Record<string, unknown>,
  updateData: Record<string, unknown>
): AmendmentDiff {
  const diff: AmendmentDiff = {}

  for (const [field, next] of Object.entries(updateData)) {
    const prev = current[field]

    if (DATE_FIELD_SET.has(field)) {
      if (!sameDate(prev, next)) {
        diff[field] = { before: serialize(prev ?? null), after: serialize(next ?? null) }
      }
      continue
    }

    if (JSON_FIELD_SET.has(field)) {
      // Prisma returns JSON columns as null when the column is NULL even
      // though the schema defaults to {} / [] — normalize before comparing so
      // a legacy null row doesn't read as "the whole form changed".
      const prevNorm = prev ?? (Array.isArray(next) ? [] : {})
      if (!jsonEqual(prevNorm, next)) {
        diff[field] = narrowJsonChange(prevNorm, next)
      }
      continue
    }

    // Plain scalars (text fields, verdict). null and '' both mean "empty"
    // here: the parser already turns '' into null, so a cleared field is
    // only a change when it held something.
    const prevScalar = prev === undefined || prev === '' ? null : prev
    const nextScalar = next === undefined || next === '' ? null : next
    if (prevScalar !== nextScalar) {
      diff[field] = { before: serialize(prevScalar), after: serialize(nextScalar) }
    }
  }

  return diff
}

/** The examination state an amendment precondition check needs. */
export interface AmendablePrecondition {
  signedAt: Date | null
  revokedAt: Date | null
  deletedAt: Date | null
  status: string
}

export type AmendBlockedReason = 'not_found' | 'not_signed' | 'revoked' | 'cancelled_status'

/**
 * May this examination be rectified?
 *
 * The rules, and why each one is here:
 *   - signed: there is no issued document to rectify otherwise; an unsigned
 *     examination is edited with PATCH, which needs no reason and no history.
 *   - not revoked: a withdrawn fișă has been formally disowned. Correcting it
 *     would quietly put a document the cabinet no longer stands behind back
 *     into a half-valid state. The honest path is a new examination.
 *   - not deleted, not cancelled / no_show: there is no attestation in those
 *     states either.
 *
 * Returns null when the examination may be rectified.
 */
export function checkAmendable(
  examination: AmendablePrecondition | null
): AmendBlockedReason | null {
  if (!examination || examination.deletedAt) return 'not_found'
  if (!examination.signedAt) return 'not_signed'
  if (examination.revokedAt) return 'revoked'
  if (examination.status === 'cancelled' || examination.status === 'no_show') {
    return 'cancelled_status'
  }
  return null
}

/** The post-rectification state the sign-time validations are re-run against. */
export interface AmendedSignableState {
  verdict: string | null
  inaptTemporarUntil: Date | null
  examinedAt: Date | null
}

/**
 * Re-runs the sign-time requirements against the values the fișă would carry
 * AFTER the correction.
 *
 * A rectification must not be able to leave an issued document in a state the
 * sign route would have refused to issue — e.g. clearing the verdict, or
 * switching to `inapt temporar` without the end date. Same checks, same
 * wording as sign/route.ts.
 */
export function validateAmendedSignableState(state: AmendedSignableState, issues: string[]): void {
  if (!state.verdict) {
    issues.push('verdict must be set on a signed examination')
  }
  if (state.verdict === 'inapt_temporar' && !state.inaptTemporarUntil) {
    issues.push('inaptTemporarUntil is required when verdict is inapt_temporar')
  }
  if (!state.examinedAt) {
    issues.push('examinedAt must be set on a signed examination')
  }
}

// ─── Recall consequences of a correction ────────────────────────────────────

/** What a rectification implies for the examination's recall schedule. */
export interface AmendedRecallPlan {
  /** Did the correction touch anything the schedule depends on? */
  touched: boolean
  /** The nextExaminationDueDate the fișă should carry afterwards. */
  nextDue: Date | null
  /** True when `nextDue` was derived here rather than entered by the doctor. */
  recomputed: boolean
  /**
   * 'upsert' — the verdict still warrants a periodic recall, create/update it.
   * 'cancel' — it no longer does; retire the recall this examination created.
   * 'none'   — nothing schedule-related changed.
   */
  action: 'upsert' | 'cancel' | 'none'
}

export interface AmendedRecallInput {
  /** Fields the correction actually changed (the diff's keys). */
  changedFields: readonly string[]
  /** The verdict AFTER the correction. */
  verdict: 'apt' | 'apt_conditionat' | 'inapt_temporar' | 'inapt' | null
  /** The due date stored before the correction. */
  storedDue: Date | null
  /**
   * The due date the practitioner set in THIS correction, or undefined if they
   * did not touch the field. `null` means they deliberately cleared it.
   */
  manualDue?: Date | null
  /** The ORIGINAL signing date — a correction does not re-issue the fișă. */
  signedAt: Date
  workplaceIntervalMonths: number
}

/**
 * Decides what a rectification does to the recall schedule.
 *
 * Mirrors the sign action's rule — the interval runs from the signing date,
 * and a date the practitioner entered by hand always wins over the computed
 * one — with one addition sign does not need: a correction can turn an `apt`
 * verdict into `inapt`, which has to RETIRE the schedule the original verdict
 * established. upsertRecallFromExamination cannot do that by itself (it never
 * closes the recall its own examination produced), hence the explicit 'cancel'.
 *
 * Pure so the apt→inapt and inapt→apt transitions are pinned by unit tests
 * rather than by trying them on a live fișă.
 */
export function planAmendedRecall(input: AmendedRecallInput): AmendedRecallPlan {
  const touched =
    input.changedFields.includes('verdict') ||
    input.changedFields.includes('inaptTemporarUntil') ||
    input.changedFields.includes('nextExaminationDueDate')

  if (!touched) {
    return { touched: false, nextDue: input.storedDue, recomputed: false, action: 'none' }
  }

  let nextDue: Date | null
  let recomputed = false
  if (input.manualDue !== undefined) {
    // The doctor set the date in this same correction; respect it, exactly as
    // sign respects a pre-set nextExaminationDueDate.
    nextDue = input.manualDue
  } else {
    nextDue = input.verdict
      ? computeNextExaminationDueDate({
          verdict: input.verdict,
          signedAt: input.signedAt,
          workplaceIntervalMonths: input.workplaceIntervalMonths,
        })
      : null
    recomputed = (nextDue?.getTime() ?? null) !== (input.storedDue?.getTime() ?? null)
  }

  const warrantsRecall =
    (input.verdict === 'apt' || input.verdict === 'apt_conditionat') && nextDue !== null

  return { touched: true, nextDue, recomputed, action: warrantsRecall ? 'upsert' : 'cancel' }
}
