import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  checkAmendable,
  computeAmendmentDiff,
  validateAmendedSignableState,
} from './amendment-diff'

// ─── before/after diff ──────────────────────────────────────────────────────

test('reports only the fields that actually changed', () => {
  const current = {
    verdict: 'apt',
    recommendations: 'Control la 12 luni',
    notes: 'nimic',
  }
  const diff = computeAmendmentDiff(current, {
    verdict: 'apt_conditionat',
    recommendations: 'Control la 12 luni', // unchanged — must not appear
    notes: 'nimic',
  })
  assert.deepEqual(Object.keys(diff), ['verdict'])
  assert.deepEqual(diff.verdict, { before: 'apt', after: 'apt_conditionat' })
})

test('a payload that changes nothing produces an empty diff (→ 400 no_changes)', () => {
  // The stepper posts every field on every save, so this is the common case
  // when the doctor opens correction mode and saves without editing.
  const current = {
    verdict: 'apt',
    clinicalFindings: 'normal',
    vitalSigns: { height: 180, weight: 80 },
    diagnoses: ['Z00'],
    examinedAt: new Date('2026-11-02T00:00:00.000Z'),
  }
  const diff = computeAmendmentDiff(current, {
    verdict: 'apt',
    clinicalFindings: 'normal',
    // Key order deliberately reversed: order is not a change.
    vitalSigns: { weight: 80, height: 180 },
    diagnoses: ['Z00'],
    examinedAt: new Date('2026-11-02T00:00:00.000Z'),
  })
  assert.deepEqual(diff, {})
})

test('dates compare by instant and are stored as ISO strings', () => {
  const diff = computeAmendmentDiff(
    { inaptTemporarUntil: new Date('2026-12-01T00:00:00.000Z') },
    { inaptTemporarUntil: new Date('2027-01-15T00:00:00.000Z') }
  )
  assert.deepEqual(diff.inaptTemporarUntil, {
    before: '2026-12-01T00:00:00.000Z',
    after: '2027-01-15T00:00:00.000Z',
  })
})

test('clearing a date is a change; a null that stays null is not', () => {
  assert.deepEqual(
    computeAmendmentDiff(
      { nextExaminationDueDate: new Date('2027-05-01T00:00:00.000Z') },
      { nextExaminationDueDate: null }
    ).nextExaminationDueDate,
    { before: '2027-05-01T00:00:00.000Z', after: null }
  )
  assert.deepEqual(
    computeAmendmentDiff({ nextExaminationDueDate: null }, { nextExaminationDueDate: null }),
    {}
  )
})

test('JSONB changes are narrowed to the keys that differ', () => {
  // clinicalExam holds dozens of keys; a correction to one of them must not
  // record the whole form.
  const diff = computeAmendmentDiff(
    {
      clinicalExam: { cardiovascular: 'normal', respirator: 'normal', digestiv: 'normal' },
    },
    {
      clinicalExam: { cardiovascular: 'normal', respirator: 'raluri bazale', digestiv: 'normal' },
    }
  )
  assert.deepEqual(diff.clinicalExam, {
    before: { respirator: 'normal' },
    after: { respirator: 'raluri bazale' },
  })
})

test('a JSONB key that is newly added records null → value', () => {
  const diff = computeAmendmentDiff(
    { additionalTests: {} },
    { additionalTests: { lab: 'glicemie 92' } }
  )
  assert.deepEqual(diff.additionalTests, {
    before: { lab: null },
    after: { lab: 'glicemie 92' },
  })
})

test('a legacy NULL JSONB column does not read as a full-form change', () => {
  // Prisma hands back null for a NULL column even though the schema defaults
  // to {} — without normalization every correction on an old row would claim
  // the entire sub-form changed.
  assert.deepEqual(computeAmendmentDiff({ visionTest: null }, { visionTest: {} }), {})
  assert.deepEqual(computeAmendmentDiff({ diagnoses: null }, { diagnoses: [] }), {})
})

test('arrays are stored whole, not narrowed', () => {
  const diff = computeAmendmentDiff({ diagnoses: ['Z00'] }, { diagnoses: ['Z00', 'I10'] })
  assert.deepEqual(diff.diagnoses, { before: ['Z00'], after: ['Z00', 'I10'] })
})

test("'' and null are the same emptiness for text fields", () => {
  assert.deepEqual(computeAmendmentDiff({ notes: null }, { notes: null }), {})
  assert.deepEqual(computeAmendmentDiff({ notes: '' }, { notes: null }), {})
  assert.deepEqual(computeAmendmentDiff({ notes: 'ceva' }, { notes: null }).notes, {
    before: 'ceva',
    after: null,
  })
})

test('fields absent from the payload are never diffed', () => {
  // PATCH/amend semantics: a key the client did not send means "leave alone",
  // which can never be a correction.
  const diff = computeAmendmentDiff({ verdict: 'apt', notes: 'x' }, { notes: 'y' })
  assert.deepEqual(Object.keys(diff), ['notes'])
})

// ─── preconditions ──────────────────────────────────────────────────────────

function exam(over: Partial<Parameters<typeof checkAmendable>[0] & object> = {}) {
  return {
    signedAt: new Date('2026-11-05T09:00:00.000Z'),
    revokedAt: null,
    deletedAt: null,
    status: 'completed',
    ...over,
  }
}

test('a signed, live examination can be rectified', () => {
  assert.equal(checkAmendable(exam()), null)
})

test('an UNSIGNED examination cannot be rectified (PATCH is its path)', () => {
  assert.equal(checkAmendable(exam({ signedAt: null })), 'not_signed')
})

test('a WITHDRAWN fișă can never be rectified', () => {
  // Withdrawal is final: the cabinet has disowned the document, and correcting
  // it would put a disowned certificate back into a half-valid state.
  assert.equal(checkAmendable(exam({ revokedAt: new Date('2026-11-20T10:00:00.000Z') })), 'revoked')
})

test('cancelled / no_show examinations cannot be rectified', () => {
  assert.equal(checkAmendable(exam({ status: 'cancelled' })), 'cancelled_status')
  assert.equal(checkAmendable(exam({ status: 'no_show' })), 'cancelled_status')
})

test('a soft-deleted or missing examination is simply not found', () => {
  assert.equal(checkAmendable(exam({ deletedAt: new Date() })), 'not_found')
  assert.equal(checkAmendable(null), 'not_found')
})

// ─── post-correction sign-time validity ─────────────────────────────────────

test('the post-correction state must still satisfy the sign requirements', () => {
  const issues: string[] = []
  validateAmendedSignableState(
    { verdict: null, inaptTemporarUntil: null, examinedAt: null },
    issues
  )
  assert.equal(issues.length, 2) // missing verdict + missing examinedAt
  assert.ok(issues.some((i) => i.includes('verdict')))
  assert.ok(issues.some((i) => i.includes('examinedAt')))
})

test('inapt_temporar without an end date is refused after a correction too', () => {
  const issues: string[] = []
  validateAmendedSignableState(
    {
      verdict: 'inapt_temporar',
      inaptTemporarUntil: null,
      examinedAt: new Date('2026-11-02T00:00:00.000Z'),
    },
    issues
  )
  assert.deepEqual(issues, ['inaptTemporarUntil is required when verdict is inapt_temporar'])
})

test('a complete post-correction state passes', () => {
  const issues: string[] = []
  validateAmendedSignableState(
    {
      verdict: 'apt',
      inaptTemporarUntil: null,
      examinedAt: new Date('2026-11-02T00:00:00.000Z'),
    },
    issues
  )
  assert.deepEqual(issues, [])
})
