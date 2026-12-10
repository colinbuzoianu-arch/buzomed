/**
 * Moving an employee from one client company to another.
 *
 * Why this is a dedicated action rather than "edit the employee, then
 * reassign them": doing it by hand leaves the record in a state the rest of
 * the system reads as a contradiction, and one of those contradictions leaks
 * data to a third party.
 *
 *   1. `Employee.companyId` is the only LIVE company link. Flipping it alone
 *      leaves the current workplace assignment pointing at a workplace of the
 *      OLD company, with `isCurrent = true`. That is exactly the state the
 *      `company_mismatch` guard in POST /assignments refuses to create, and
 *      it stays refused — this module is the one place allowed to cross that
 *      boundary, and only because it closes the old assignment in the same
 *      transaction.
 *
 *   2. Worse: an open recall keeps pointing at the old workplace, and
 *      `lib/recalls/send-due-notifications.ts` resolves the notification
 *      recipient as `recall.workplace.company`. So the OLD employer keeps
 *      receiving emails naming a worker who no longer works for them. That is
 *      a disclosure to a third party, not just an inconsistency, which is why
 *      recall handling is part of the transaction and not a follow-up task.
 *
 * What a transfer deliberately does NOT touch: examinations, signed fise,
 * documents, vaccinations and medical events. Each of those carries its own
 * company — examinations and recalls through `workplace`, medical events
 * through their own `companyId` column — so the medical history stays
 * attached to the employer it was created under. All three fisa renderings
 * (official AcroForm, the react-pdf copy and the HTML page) read the company
 * via `examination.workplace.company`, never via `employee.companyId`, so an
 * old fisa keeps naming the old company with no extra work.
 */

import { optionalDate, optionalString } from '@/lib/validation'

/** Max length of the free-text note, matching other employee text fields. */
export const MAX_TRANSFER_NOTES_LENGTH = 2000

export interface TransferInput {
  toCompanyId: string
  /** Optional: the new company may have no workplaces defined yet. */
  toWorkplaceId: string | null
  transferDate: Date
  notes: string | null
  /**
   * Whether to raise an `angajare` recall at the new company, due on the
   * transfer date. HG 355/2007 requires a hiring examination when the
   * workplace changes, but a transfer in Buzomed is sometimes a data
   * correction or a restructuring inside one group of companies, so the
   * practitioner decides. The dialog defaults this to true.
   */
  requireHiringExam: boolean
}

/**
 * Parses the request body. Pure shape/type validation only — every check
 * that needs database state (does the company exist, is it active, does the
 * workplace belong to it) happens in the route, where that state is loaded.
 */
export function parseTransferInput(
  body: Record<string, unknown>,
  issues: string[]
): TransferInput | null {
  const toCompanyId = optionalString('toCompanyId', body.toCompanyId, issues, {
    maxLength: 64,
  })
  if (!toCompanyId) {
    issues.push('Selectează firma la care se transferă angajatul.')
  }

  const toWorkplaceId =
    optionalString('toWorkplaceId', body.toWorkplaceId, issues, {
      maxLength: 64,
    }) ?? null

  const transferDate = optionalDate('transferDate', body.transferDate, issues)
  if (!transferDate) {
    issues.push('Completează data transferului.')
  }

  const notes =
    optionalString('notes', body.notes, issues, {
      maxLength: MAX_TRANSFER_NOTES_LENGTH,
    }) ?? null

  if (body.requireHiringExam !== undefined && typeof body.requireHiringExam !== 'boolean') {
    issues.push('requireHiringExam must be a boolean')
  }

  if (issues.length > 0 || !toCompanyId || !transferDate) return null

  return {
    toCompanyId,
    toWorkplaceId,
    transferDate,
    notes,
    // Absent means true: the dialog ships it explicitly, but an API caller
    // that omits it gets the legally safer behaviour rather than silently
    // skipping a required hiring exam.
    requireHiringExam: body.requireHiringExam !== false,
  }
}

/** Why a transfer cannot proceed. Each maps to a Romanian message in the route. */
export type TransferBlockedReason =
  | 'employee_not_found'
  | 'employee_archived'
  | 'same_company'
  | 'company_not_found'
  | 'company_inactive'
  | 'workplace_not_found'
  | 'workplace_other_company'
  | 'date_in_future'
  | 'date_before_current_assignment'

export interface TransferPreconditionState {
  employee: {
    companyId: string | null
    archivedAt: Date | null
  } | null
  /** The target company, as loaded from this tenant. Null = not in tenant. */
  toCompany: { id: string; isActive: boolean; deletedAt: Date | null } | null
  /** The chosen workplace, if any. Null when none was chosen OR not found. */
  toWorkplace: { id: string; companyId: string } | null
  /** True when a workplace id was sent but nothing came back from the DB. */
  workplaceRequested: boolean
  /** Start date of the assignment being closed, if there is one. */
  currentAssignmentStart: Date | null
  transferDate: Date
  /** Today at UTC midnight, passed in so the check is testable. */
  today: Date
}

/**
 * Every precondition, in the order the practitioner would hit them. Returns
 * the first failure, or null when the transfer may proceed.
 */
export function checkTransferable(state: TransferPreconditionState): TransferBlockedReason | null {
  if (!state.employee) return 'employee_not_found'
  if (state.employee.archivedAt) return 'employee_archived'

  if (!state.toCompany || state.toCompany.deletedAt) return 'company_not_found'
  if (!state.toCompany.isActive) return 'company_inactive'

  // Checked after the company exists, so "same company" is never reported for
  // an id that is not even in this tenant.
  if (state.employee.companyId === state.toCompany.id) return 'same_company'

  if (state.workplaceRequested) {
    if (!state.toWorkplace) return 'workplace_not_found'
    if (state.toWorkplace.companyId !== state.toCompany.id) {
      return 'workplace_other_company'
    }
  }

  if (state.transferDate.getTime() > state.today.getTime()) {
    return 'date_in_future'
  }
  if (
    state.currentAssignmentStart &&
    state.transferDate.getTime() < state.currentAssignmentStart.getTime()
  ) {
    return 'date_before_current_assignment'
  }

  return null
}

/**
 * What to do with each recall the employee has open at the moment of transfer.
 *
 *   - `move`:   keep the recall, point it at the new workplace and recompute
 *               its due date from that workplace's interval. Used when a new
 *               workplace was chosen.
 *   - `cancel`: no new workplace, so there is no context in which the recall
 *               can exist. Leaving it on the old workplace would keep
 *               notifying the old employer, so it is cancelled with a note.
 */
export type OpenRecallAction = 'move' | 'cancel'

export interface OpenRecallInput {
  id: string
  /** Due date as currently stored, kept as the fallback. */
  dueDate: Date
  /**
   * When the recall came from an examination, that examination's signing
   * date — the medical anchor the next due date is measured from. Null for
   * recalls created by an Excel import of an external fisa expiry.
   */
  sourceSignedAt: Date | null
}

export interface RecallTransferPlan {
  recallId: string
  action: OpenRecallAction
  /** Only set when action is `move`. */
  newWorkplaceId?: string
  /** Only set when action is `move`. */
  newDueDate?: Date
  /** True when the due date actually changed, for the summary shown to the user. */
  dueDateChanged: boolean
}

export interface PlanRecallsInput {
  openRecalls: OpenRecallInput[]
  /** Null when no workplace was chosen at the new company. */
  newWorkplaceId: string | null
  /** The new workplace's `examinationIntervalMonths`. */
  newIntervalMonths: number | null
}

/**
 * Adds `months` to a UTC date and normalizes to UTC midnight, matching how
 * `computeNextExaminationDueDate` writes `@db.Date` columns. Kept local
 * rather than imported because that helper also decides verdict logic, which
 * does not apply here: a transfer never re-reads the verdict.
 */
function addMonthsUtc(from: Date, months: number): Date {
  const due = new Date(from)
  due.setUTCMonth(due.getUTCMonth() + months)
  return new Date(Date.UTC(due.getUTCFullYear(), due.getUTCMonth(), due.getUTCDate()))
}

/**
 * Decides what happens to the open recalls.
 *
 * Recomputing rather than carrying the date over matters when the risk
 * profile changes: an office worker on a 24-month interval who moves to a
 * noise-exposed post on a 12-month interval would otherwise stay on the old,
 * too-distant date and be under-monitored until their next examination. The
 * anchor stays the source examination's signing date, because that is the
 * medical fact the interval is measured from; the employer changing does not
 * move it.
 *
 * When there is no source examination to anchor to (an imported external
 * fisa expiry), the stored due date is kept — inventing a date from an
 * unknown examination would be worse than leaving the one HR gave us.
 */
export function planRecallsForTransfer(input: PlanRecallsInput): RecallTransferPlan[] {
  return input.openRecalls.map((recall) => {
    if (!input.newWorkplaceId || input.newIntervalMonths == null) {
      return { recallId: recall.id, action: 'cancel', dueDateChanged: false }
    }

    const newDueDate = recall.sourceSignedAt
      ? addMonthsUtc(recall.sourceSignedAt, input.newIntervalMonths)
      : recall.dueDate

    return {
      recallId: recall.id,
      action: 'move',
      newWorkplaceId: input.newWorkplaceId,
      newDueDate,
      dueDateChanged: newDueDate.getTime() !== recall.dueDate.getTime(),
    }
  })
}
