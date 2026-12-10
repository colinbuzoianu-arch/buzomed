import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planAmendedRecall } from './amendment-diff'

/**
 * What a rectification does to the recall schedule. The transitions that
 * matter are apt→inapt (the schedule must be retired) and inapt→apt (it must
 * be established), both of which only happen through a correction — the sign
 * action never sees them.
 */

const SIGNED_AT = new Date('2026-11-05T09:00:00.000Z')
const INTERVAL = 12

function plan(over: Partial<Parameters<typeof planAmendedRecall>[0]> = {}) {
  return planAmendedRecall({
    changedFields: ['verdict'],
    verdict: 'apt',
    storedDue: null,
    signedAt: SIGNED_AT,
    workplaceIntervalMonths: INTERVAL,
    ...over,
  })
}

test('a correction that touches nothing schedule-related leaves the recall alone', () => {
  const result = plan({
    changedFields: ['clinicalFindings', 'recommendations'],
    storedDue: new Date('2027-11-05T00:00:00.000Z'),
  })
  assert.equal(result.touched, false)
  assert.equal(result.action, 'none')
  assert.equal(result.recomputed, false)
  // The stored date is carried through untouched.
  assert.equal(result.nextDue?.toISOString(), '2027-11-05T00:00:00.000Z')
})

test('the interval runs from the ORIGINAL signing date, not from the correction', () => {
  // The fișă was issued on 2026-11-05; correcting it in December must not push
  // the next control to December + 12 months.
  const result = plan({ verdict: 'apt', storedDue: null })
  assert.equal(result.nextDue?.toISOString().slice(0, 10), '2027-11-05')
  assert.equal(result.recomputed, true)
  assert.equal(result.action, 'upsert')
})

test('apt → inapt retires the schedule (the production-relevant transition)', () => {
  const result = plan({
    verdict: 'inapt',
    storedDue: new Date('2027-11-05T00:00:00.000Z'),
  })
  assert.equal(result.touched, true)
  assert.equal(result.nextDue, null)
  assert.equal(result.recomputed, true, 'clearing the stored date is a change')
  assert.equal(result.action, 'cancel')
})

test('apt → inapt_temporar also retires the schedule', () => {
  const result = plan({
    changedFields: ['verdict', 'inaptTemporarUntil'],
    verdict: 'inapt_temporar',
    storedDue: new Date('2027-11-05T00:00:00.000Z'),
  })
  assert.equal(result.nextDue, null)
  assert.equal(result.action, 'cancel')
})

test('inapt → apt establishes the schedule from the signing date', () => {
  const result = plan({ verdict: 'apt', storedDue: null })
  assert.equal(result.action, 'upsert')
  assert.equal(result.nextDue?.toISOString().slice(0, 10), '2027-11-05')
})

test('apt_conditionat warrants a recall just like apt', () => {
  const result = plan({ verdict: 'apt_conditionat', storedDue: null })
  assert.equal(result.action, 'upsert')
  assert.ok(result.nextDue)
})

test('a date the practitioner set in the same correction wins over the computed one', () => {
  const manual = new Date('2027-03-01T00:00:00.000Z')
  const result = plan({
    changedFields: ['verdict', 'nextExaminationDueDate'],
    verdict: 'apt',
    storedDue: new Date('2027-11-05T00:00:00.000Z'),
    manualDue: manual,
  })
  assert.equal(result.nextDue?.toISOString(), manual.toISOString())
  assert.equal(result.recomputed, false, 'their value is not re-derived or re-logged')
  assert.equal(result.action, 'upsert')
})

test('a practitioner who clears the date deliberately gets no recall', () => {
  const result = plan({
    changedFields: ['nextExaminationDueDate'],
    verdict: 'apt',
    storedDue: new Date('2027-11-05T00:00:00.000Z'),
    manualDue: null,
  })
  assert.equal(result.nextDue, null)
  assert.equal(result.action, 'cancel')
})

test('clearing the verdict entirely clears the schedule', () => {
  // The route refuses this case earlier (a signed fișă must carry a verdict),
  // but the plan must not invent a date from a null verdict regardless.
  const result = plan({ verdict: null, storedDue: new Date('2027-11-05T00:00:00.000Z') })
  assert.equal(result.nextDue, null)
  assert.equal(result.action, 'cancel')
})

test('recomputing to the same date is not reported as a change', () => {
  // Correcting inaptTemporarUntil on an apt fișă re-derives the same due date;
  // that must not add a phantom row to the correction history.
  const result = plan({
    changedFields: ['inaptTemporarUntil'],
    verdict: 'apt',
    storedDue: new Date('2027-11-05T00:00:00.000Z'),
  })
  assert.equal(result.recomputed, false)
  assert.equal(result.action, 'upsert')
})
