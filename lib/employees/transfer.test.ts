import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  checkTransferable,
  parseTransferInput,
  planRecallsForTransfer,
  type TransferPreconditionState,
} from './transfer'

const d = (iso: string) => new Date(`${iso}T00:00:00Z`)
const TODAY = d('2026-12-10')

function state(over: Partial<TransferPreconditionState> = {}): TransferPreconditionState {
  return {
    employee: { companyId: 'company-a', archivedAt: null },
    toCompany: { id: 'company-b', isActive: true, deletedAt: null },
    toWorkplace: { id: 'wp-b1', companyId: 'company-b' },
    workplaceRequested: true,
    currentAssignmentStart: d('2024-01-15'),
    transferDate: d('2026-12-10'),
    today: TODAY,
    ...over,
  }
}

// ── parseTransferInput ──────────────────────────────────────────────────────

test('parseTransferInput accepts a complete body', () => {
  const issues: string[] = []
  const parsed = parseTransferInput(
    {
      toCompanyId: 'company-b',
      toWorkplaceId: 'wp-b1',
      transferDate: '2026-12-10',
      notes: '  mutat la noua hala  ',
      requireHiringExam: true,
    },
    issues
  )
  assert.deepEqual(issues, [])
  assert.ok(parsed)
  assert.equal(parsed.toCompanyId, 'company-b')
  assert.equal(parsed.toWorkplaceId, 'wp-b1')
  assert.equal(parsed.transferDate.toISOString(), '2026-12-10T00:00:00.000Z')
  assert.equal(parsed.notes, 'mutat la noua hala')
  assert.equal(parsed.requireHiringExam, true)
})

test('parseTransferInput requires a target company', () => {
  const issues: string[] = []
  const parsed = parseTransferInput({ transferDate: '2026-12-10' }, issues)
  assert.equal(parsed, null)
  assert.ok(issues.some((i) => i.includes('firma')))
})

test('parseTransferInput requires a transfer date', () => {
  const issues: string[] = []
  const parsed = parseTransferInput({ toCompanyId: 'company-b' }, issues)
  assert.equal(parsed, null)
  assert.ok(issues.some((i) => i.includes('data transferului')))
})

test('parseTransferInput rejects a malformed date', () => {
  const issues: string[] = []
  const parsed = parseTransferInput(
    { toCompanyId: 'company-b', transferDate: '10.12.2026' },
    issues
  )
  assert.equal(parsed, null)
  assert.ok(issues.some((i) => i.includes('YYYY-MM-DD')))
})

test('parseTransferInput treats a missing workplace as null, not an error', () => {
  const issues: string[] = []
  const parsed = parseTransferInput(
    { toCompanyId: 'company-b', transferDate: '2026-12-10' },
    issues
  )
  assert.deepEqual(issues, [])
  assert.equal(parsed?.toWorkplaceId, null)
})

test('parseTransferInput defaults requireHiringExam to true when omitted', () => {
  const issues: string[] = []
  const parsed = parseTransferInput(
    { toCompanyId: 'company-b', transferDate: '2026-12-10' },
    issues
  )
  assert.equal(parsed?.requireHiringExam, true)
})

test('parseTransferInput honours an explicit false for requireHiringExam', () => {
  const issues: string[] = []
  const parsed = parseTransferInput(
    {
      toCompanyId: 'company-b',
      transferDate: '2026-12-10',
      requireHiringExam: false,
    },
    issues
  )
  assert.equal(parsed?.requireHiringExam, false)
})

test('parseTransferInput rejects notes over the length cap', () => {
  const issues: string[] = []
  const parsed = parseTransferInput(
    {
      toCompanyId: 'company-b',
      transferDate: '2026-12-10',
      notes: 'x'.repeat(2001),
    },
    issues
  )
  assert.equal(parsed, null)
  assert.ok(issues.some((i) => i.includes('notes')))
})

// ── checkTransferable ───────────────────────────────────────────────────────

test('checkTransferable passes on a well-formed transfer', () => {
  assert.equal(checkTransferable(state()), null)
})

test('checkTransferable refuses a missing employee', () => {
  assert.equal(checkTransferable(state({ employee: null })), 'employee_not_found')
})

test('checkTransferable refuses an archived employee', () => {
  assert.equal(
    checkTransferable(state({ employee: { companyId: 'company-a', archivedAt: d('2026-06-01') } })),
    'employee_archived'
  )
})

test('checkTransferable refuses a company outside the tenant', () => {
  assert.equal(checkTransferable(state({ toCompany: null })), 'company_not_found')
})

test('checkTransferable refuses a soft-deleted company', () => {
  assert.equal(
    checkTransferable(
      state({
        toCompany: { id: 'company-b', isActive: true, deletedAt: d('2026-01-01') },
      })
    ),
    'company_not_found'
  )
})

test('checkTransferable refuses an inactive company', () => {
  assert.equal(
    checkTransferable(
      state({
        toCompany: { id: 'company-b', isActive: false, deletedAt: null },
      })
    ),
    'company_inactive'
  )
})

test('checkTransferable refuses a transfer to the same company', () => {
  assert.equal(
    checkTransferable(state({ employee: { companyId: 'company-b', archivedAt: null } })),
    'same_company'
  )
})

test('same_company is never reported for a company outside the tenant', () => {
  // The employee is already at company-b, but company-b is not in this
  // tenant. The honest answer is "not found", not "same company".
  assert.equal(
    checkTransferable(
      state({
        employee: { companyId: 'company-b', archivedAt: null },
        toCompany: null,
      })
    ),
    'company_not_found'
  )
})

test('checkTransferable refuses a workplace from another company', () => {
  assert.equal(
    checkTransferable(state({ toWorkplace: { id: 'wp-a1', companyId: 'company-a' } })),
    'workplace_other_company'
  )
})

test('checkTransferable refuses a workplace id that does not resolve', () => {
  assert.equal(
    checkTransferable(state({ toWorkplace: null, workplaceRequested: true })),
    'workplace_not_found'
  )
})

test('checkTransferable allows no workplace at all', () => {
  assert.equal(checkTransferable(state({ toWorkplace: null, workplaceRequested: false })), null)
})

test('checkTransferable refuses a future date', () => {
  assert.equal(checkTransferable(state({ transferDate: d('2026-12-11') })), 'date_in_future')
})

test('checkTransferable allows today', () => {
  assert.equal(checkTransferable(state({ transferDate: TODAY })), null)
})

test('checkTransferable refuses a date before the current assignment started', () => {
  assert.equal(
    checkTransferable(state({ transferDate: d('2023-12-31') })),
    'date_before_current_assignment'
  )
})

test('checkTransferable allows a date equal to the assignment start', () => {
  assert.equal(checkTransferable(state({ transferDate: d('2024-01-15') })), null)
})

test('checkTransferable ignores the assignment-start rule when there is none', () => {
  assert.equal(
    checkTransferable(state({ currentAssignmentStart: null, transferDate: d('2020-01-01') })),
    null
  )
})

// ── planRecallsForTransfer ──────────────────────────────────────────────────

test('planRecallsForTransfer moves a recall and recomputes a shorter interval', () => {
  // Office worker (24 months) moves to a noise-exposed post (12 months).
  // The recall must come closer, not stay where the old interval put it.
  const plans = planRecallsForTransfer({
    openRecalls: [
      {
        id: 'recall-1',
        dueDate: d('2027-06-01'),
        sourceSignedAt: d('2025-06-01'),
      },
    ],
    newWorkplaceId: 'wp-b1',
    newIntervalMonths: 12,
  })
  assert.equal(plans.length, 1)
  assert.equal(plans[0].action, 'move')
  assert.equal(plans[0].newWorkplaceId, 'wp-b1')
  assert.equal(plans[0].newDueDate?.toISOString(), '2026-06-01T00:00:00.000Z')
  assert.equal(plans[0].dueDateChanged, true)
})

test('planRecallsForTransfer keeps the date when the interval matches', () => {
  const plans = planRecallsForTransfer({
    openRecalls: [
      {
        id: 'recall-1',
        dueDate: d('2026-06-01'),
        sourceSignedAt: d('2025-06-01'),
      },
    ],
    newWorkplaceId: 'wp-b1',
    newIntervalMonths: 12,
  })
  assert.equal(plans[0].action, 'move')
  assert.equal(plans[0].newDueDate?.toISOString(), '2026-06-01T00:00:00.000Z')
  assert.equal(plans[0].dueDateChanged, false)
})

test('planRecallsForTransfer cancels when no workplace was chosen', () => {
  const plans = planRecallsForTransfer({
    openRecalls: [
      {
        id: 'recall-1',
        dueDate: d('2027-06-01'),
        sourceSignedAt: d('2025-06-01'),
      },
    ],
    newWorkplaceId: null,
    newIntervalMonths: null,
  })
  assert.equal(plans[0].action, 'cancel')
  assert.equal(plans[0].newWorkplaceId, undefined)
  assert.equal(plans[0].dueDateChanged, false)
})

test('planRecallsForTransfer keeps an imported recall date with no source exam', () => {
  // Came from an Excel import of an external fisa expiry: there is no signing
  // date to anchor to, so the date HR gave us is kept rather than invented.
  const plans = planRecallsForTransfer({
    openRecalls: [{ id: 'recall-1', dueDate: d('2027-03-01'), sourceSignedAt: null }],
    newWorkplaceId: 'wp-b1',
    newIntervalMonths: 12,
  })
  assert.equal(plans[0].action, 'move')
  assert.equal(plans[0].newDueDate?.toISOString(), '2027-03-01T00:00:00.000Z')
  assert.equal(plans[0].dueDateChanged, false)
})

test('planRecallsForTransfer handles several open recalls independently', () => {
  const plans = planRecallsForTransfer({
    openRecalls: [
      { id: 'r1', dueDate: d('2027-06-01'), sourceSignedAt: d('2025-06-01') },
      { id: 'r2', dueDate: d('2027-09-01'), sourceSignedAt: null },
    ],
    newWorkplaceId: 'wp-b1',
    newIntervalMonths: 6,
  })
  assert.equal(plans.length, 2)
  assert.equal(plans[0].newDueDate?.toISOString(), '2025-12-01T00:00:00.000Z')
  assert.equal(plans[0].dueDateChanged, true)
  assert.equal(plans[1].newDueDate?.toISOString(), '2027-09-01T00:00:00.000Z')
  assert.equal(plans[1].dueDateChanged, false)
})

test('planRecallsForTransfer returns nothing when there are no open recalls', () => {
  assert.deepEqual(
    planRecallsForTransfer({
      openRecalls: [],
      newWorkplaceId: 'wp-b1',
      newIntervalMonths: 12,
    }),
    []
  )
})

test('month-end rollover does not produce an invalid date', () => {
  // 31 Aug + 6 months lands in February; JS rolls it forward rather than
  // producing an invalid date. Assert the real behaviour so a future change
  // to addMonthsUtc cannot silently alter stored due dates.
  const plans = planRecallsForTransfer({
    openRecalls: [{ id: 'r1', dueDate: d('2027-01-01'), sourceSignedAt: d('2025-08-31') }],
    newWorkplaceId: 'wp-b1',
    newIntervalMonths: 6,
  })
  assert.equal(plans[0].newDueDate?.toISOString(), '2026-03-03T00:00:00.000Z')
})
