/**
 * POST /api/employees/[id]/transfer — move an employee to another client company.
 *
 * One endpoint, one transaction, because the intermediate states are not
 * merely untidy — one of them discloses data to a third party. See the long
 * comment at the top of `lib/employees/transfer.ts` for why; in short, an open
 * recall left pointing at the old company's workplace keeps emailing the old
 * employer about a worker who has left.
 *
 * This route is the ONLY place allowed to put an employee's `companyId` and
 * their current workplace assignment out of step, and only momentarily inside
 * the transaction. The `company_mismatch` guard in
 * POST /api/employees/[id]/assignments stays exactly as it is: for ordinary
 * assignments, crossing companies is still a mistake.
 *
 * What is deliberately NOT touched: examinations, signed fise, documents,
 * vaccinations and medical events. Each carries its own company snapshot, so
 * the medical history stays attached to the employer it was created under.
 */

import type { Prisma } from '@prisma/client'
import { type NextRequest, NextResponse } from 'next/server'
import { getRequestMeta, writeAuditLog } from '@/lib/audit/log'
import { getApiUser } from '@/lib/auth'
import {
  checkTransferable,
  parseTransferInput,
  planRecallsForTransfer,
  type TransferBlockedReason,
} from '@/lib/employees/transfer'
import { canWriteAdministrative } from '@/lib/permissions/tenant-data'
import { prisma } from '@/lib/prisma'
import { logSystemError } from '@/lib/system-log/error-log'
import { asObject } from '@/lib/validation'

/** Recall states that still represent "this worker owes us an examination". */
const OPEN_RECALL_STATUSES = ['pending', 'scheduled', 'overdue'] as const

/**
 * Romanian messages for each precondition failure, with the HTTP status the
 * rest of the API uses for that class of problem. Kept next to the reasons so
 * a new reason cannot be added without a message.
 */
const BLOCKED: Record<TransferBlockedReason, { status: number; error: string; message: string }> = {
  employee_not_found: {
    status: 404,
    error: 'not_found',
    message: 'Angajatul nu a fost găsit.',
  },
  employee_archived: {
    status: 409,
    error: 'employee_archived',
    message: 'Angajatul este arhivat. Reactivează-l înainte de a-l transfera la altă firmă.',
  },
  same_company: {
    status: 400,
    error: 'same_company',
    message: 'Angajatul este deja la această firmă. Alege o firmă diferită.',
  },
  company_not_found: {
    status: 404,
    error: 'company_not_found',
    message: 'Firma selectată nu a fost găsită în acest cabinet.',
  },
  company_inactive: {
    status: 400,
    error: 'company_inactive',
    message: 'Firma selectată este inactivă. Reactivează firma sau alege alta.',
  },
  workplace_not_found: {
    status: 404,
    error: 'workplace_not_found',
    message: 'Locul de muncă selectat nu a fost găsit.',
  },
  workplace_other_company: {
    status: 400,
    error: 'workplace_other_company',
    message:
      'Locul de muncă selectat aparține altei firme. Alege un loc de muncă din firma la care se face transferul.',
  },
  date_in_future: {
    status: 400,
    error: 'date_in_future',
    message: 'Data transferului nu poate fi în viitor.',
  },
  date_before_current_assignment: {
    status: 400,
    error: 'date_before_current_assignment',
    message: 'Data transferului nu poate fi înaintea începerii alocării curente.',
  },
}

/** Today at UTC midnight, to compare against a `@db.Date` transfer date. */
function todayUtc(): Date {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
}

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params

  const auth = await getApiUser()
  if (!auth.user) {
    return NextResponse.json({ error: 'unauthorized', reason: auth.reason }, { status: 401 })
  }
  const tenantId = auth.user.tenantId
  if (!tenantId || !canWriteAdministrative(auth.user, tenantId)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }
  const actorId = auth.user.id

  let body: Record<string, unknown> | null
  try {
    body = asObject(await request.json())
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 })
  }
  if (!body) {
    return NextResponse.json(
      { error: 'validation_failed', issues: ['Body must be a JSON object'] },
      { status: 400 }
    )
  }

  const issues: string[] = []
  const input = parseTransferInput(body, issues)
  if (!input) {
    return NextResponse.json({ error: 'validation_failed', issues }, { status: 400 })
  }

  try {
    // ── Load everything the preconditions need, all tenant-scoped ──────────
    const [employee, toCompany, toWorkplace] = await Promise.all([
      prisma.employee.findFirst({
        where: { id, tenantId, deletedAt: null },
        select: {
          id: true,
          companyId: true,
          archivedAt: true,
          firstName: true,
          lastName: true,
          company: { select: { name: true } },
        },
      }),
      prisma.company.findFirst({
        where: { id: input.toCompanyId, tenantId },
        select: { id: true, name: true, isActive: true, deletedAt: true },
      }),
      input.toWorkplaceId
        ? prisma.workplace.findFirst({
            where: { id: input.toWorkplaceId, tenantId, deletedAt: null },
            select: {
              id: true,
              name: true,
              companyId: true,
              examinationIntervalMonths: true,
            },
          })
        : Promise.resolve(null),
    ])

    const currentAssignment = employee
      ? await prisma.employeeWorkplaceAssignment.findFirst({
          where: { employeeId: id, tenantId, isCurrent: true },
          select: { id: true, startDate: true },
          orderBy: { startDate: 'desc' },
        })
      : null

    const blocked = checkTransferable({
      employee: employee
        ? { companyId: employee.companyId, archivedAt: employee.archivedAt }
        : null,
      toCompany,
      toWorkplace: toWorkplace ? { id: toWorkplace.id, companyId: toWorkplace.companyId } : null,
      workplaceRequested: input.toWorkplaceId !== null,
      currentAssignmentStart: currentAssignment?.startDate ?? null,
      transferDate: input.transferDate,
      today: todayUtc(),
    })
    if (blocked) {
      const b = BLOCKED[blocked]
      return NextResponse.json({ error: b.error, message: b.message }, { status: b.status })
    }
    // checkTransferable guarantees these; narrowing for TypeScript.
    if (!employee || !toCompany) {
      return NextResponse.json({ error: 'not_found' }, { status: 404 })
    }

    const fromCompanyName = employee.company?.name ?? null
    const employeeName = `${employee.firstName} ${employee.lastName}`

    // ── Open recalls, and what to do with each ─────────────────────────────
    const openRecalls = await prisma.recall.findMany({
      where: {
        tenantId,
        employeeId: id,
        status: { in: [...OPEN_RECALL_STATUSES] },
        deletedAt: null,
      },
      select: {
        id: true,
        dueDate: true,
        createdFromExamination: { select: { signedAt: true } },
      },
    })

    // When a hiring examination is required, the periodic recalls are
    // superseded by it rather than carried over: the hiring exam resets the
    // clock and will create the next periodic recall itself when signed.
    // Keeping both would mean two pending recalls and two notification
    // emails for one worker.
    const hiringExamWanted = input.requireHiringExam && toWorkplace !== null
    const recallPlans = planRecallsForTransfer({
      openRecalls: openRecalls.map((r) => ({
        id: r.id,
        dueDate: r.dueDate,
        sourceSignedAt: r.createdFromExamination?.signedAt ?? null,
      })),
      newWorkplaceId: hiringExamWanted ? null : (toWorkplace?.id ?? null),
      newIntervalMonths: hiringExamWanted ? null : (toWorkplace?.examinationIntervalMonths ?? null),
    })

    // The `angajare` examination type is a system reference row shared by all
    // tenants. If it is missing we still perform the transfer — that is the
    // practitioner's actual intent and it is valid — but we report the skip
    // and log it, rather than failing the whole move over a reference row.
    let hiringType: { id: string } | null = null
    let hiringSkipped: string | null = null
    if (input.requireHiringExam) {
      if (!toWorkplace) {
        hiringSkipped = 'no_workplace'
      } else {
        hiringType = await prisma.examinationType.findFirst({
          where: { code: 'angajare', isActive: true },
          select: { id: true },
        })
        if (!hiringType) {
          hiringSkipped = 'examination_type_missing'
          await logSystemError({
            tenantId,
            route: '/api/employees/[id]/transfer',
            method: 'POST',
            error: new Error(
              'Examination type `angajare` not found or inactive; hiring recall skipped'
            ),
            context: { employeeId: id, toCompanyId: toCompany.id },
          })
        }
      }
    }

    const transferNote = fromCompanyName
      ? `Transfer ${fromCompanyName} → ${toCompany.name} la ${input.transferDate.toISOString().slice(0, 10)}.`
      : `Transfer la ${toCompany.name} la ${input.transferDate.toISOString().slice(0, 10)}.`

    const result = await prisma.$transaction(async (tx) => {
      // Guard against a concurrent transfer or company edit: if the employee's
      // company is no longer what we validated against, abort rather than
      // writing a history row that describes a move that did not happen.
      const moved = await tx.employee.updateMany({
        where: {
          id,
          tenantId,
          deletedAt: null,
          companyId: employee.companyId,
          archivedAt: null,
        },
        data: { companyId: toCompany.id },
      })
      if (moved.count === 0) throw new Error('CONCURRENT_TRANSFER')

      // Close the assignment at the old company. Done even when no new
      // workplace is chosen: leaving it open would keep the employee listed
      // under a workplace of a company they no longer belong to.
      let closedAssignments = 0
      if (currentAssignment) {
        const closed = await tx.employeeWorkplaceAssignment.updateMany({
          where: { employeeId: id, tenantId, isCurrent: true },
          data: { isCurrent: false, endDate: input.transferDate },
        })
        closedAssignments = closed.count
      }

      let newAssignmentId: string | null = null
      if (toWorkplace) {
        const created = await tx.employeeWorkplaceAssignment.create({
          data: {
            tenant: { connect: { id: tenantId } },
            employee: { connect: { id } },
            workplace: { connect: { id: toWorkplace.id } },
            startDate: input.transferDate,
            isCurrent: true,
            reasonForChange: 'transferred',
            notes: input.notes,
          },
          select: { id: true },
        })
        newAssignmentId = created.id
      }

      // Recalls: move + recompute, or cancel. Either way the old employer
      // stops being the notification recipient, which is the point.
      let recallsMoved = 0
      let recallsCancelled = 0
      for (const plan of recallPlans) {
        if (plan.action === 'move' && plan.newWorkplaceId && plan.newDueDate) {
          await tx.recall.update({
            where: { id: plan.recallId },
            data: {
              workplaceId: plan.newWorkplaceId,
              dueDate: plan.newDueDate,
              // Reset the notification counters: this is effectively a new
              // obligation at a new employer, so the new company should be
              // notified on its own schedule.
              notificationSentAt: null,
              notificationCount: 0,
              notes: transferNote,
            },
          })
          recallsMoved++
        } else {
          await tx.recall.update({
            where: { id: plan.recallId },
            data: {
              status: 'cancelled',
              notes: hiringExamWanted
                ? `${transferNote} Înlocuit de examenul la angajare la noua firmă.`
                : `${transferNote} Anulat: nu s-a stabilit un loc de muncă la noua firmă.`,
            },
          })
          recallsCancelled++
        }
      }

      let hiringRecallId: string | null = null
      if (hiringType && toWorkplace) {
        const created = await tx.recall.create({
          data: {
            tenant: { connect: { id: tenantId } },
            employee: { connect: { id } },
            workplace: { connect: { id: toWorkplace.id } },
            examinationType: { connect: { id: hiringType.id } },
            dueDate: input.transferDate,
            status: 'pending',
            notes: `Examen la angajare după transfer de la ${fromCompanyName ?? '—'} la ${toCompany.name}.`,
          },
          select: { id: true },
        })
        hiringRecallId = created.id
      }

      const transfer = await tx.employeeCompanyTransfer.create({
        data: {
          tenant: { connect: { id: tenantId } },
          employee: { connect: { id } },
          ...(employee.companyId ? { fromCompany: { connect: { id: employee.companyId } } } : {}),
          toCompany: { connect: { id: toCompany.id } },
          transferDate: input.transferDate,
          notes: input.notes,
          requiredHiringExam: hiringRecallId !== null,
          user: { connect: { id: actorId } },
        },
        select: { id: true },
      })

      return {
        transferId: transfer.id,
        closedAssignments,
        newAssignmentId,
        recallsMoved,
        recallsCancelled,
        hiringRecallId,
      }
    })

    // ── Audit, after the transaction committed ─────────────────────────────
    const meta = getRequestMeta(request)
    await writeAuditLog({
      tenantId,
      userId: actorId,
      action: 'transfer',
      entityType: 'employee',
      entityId: id,
      entitySummary: `Transfer angajat — ${employeeName}: ${fromCompanyName ?? '—'} → ${toCompany.name}`,
      changes: {
        fromCompanyId: employee.companyId,
        fromCompanyName,
        toCompanyId: toCompany.id,
        toCompanyName: toCompany.name,
        toWorkplaceId: toWorkplace?.id ?? null,
        toWorkplaceName: toWorkplace?.name ?? null,
        transferDate: input.transferDate.toISOString().slice(0, 10),
        notes: input.notes,
        recallsMoved: result.recallsMoved,
        recallsCancelled: result.recallsCancelled,
        hiringRecallCreated: result.hiringRecallId !== null,
      } satisfies Prisma.InputJsonObject,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    })

    return NextResponse.json({
      ok: true,
      transferId: result.transferId,
      fromCompanyName,
      toCompanyName: toCompany.name,
      toWorkplaceName: toWorkplace?.name ?? null,
      recallsMoved: result.recallsMoved,
      recallsCancelled: result.recallsCancelled,
      hiringRecallCreated: result.hiringRecallId !== null,
      hiringRecallSkippedReason: hiringSkipped,
    })
  } catch (err) {
    if (err instanceof Error && err.message === 'CONCURRENT_TRANSFER') {
      return NextResponse.json(
        {
          error: 'conflict',
          message:
            'Datele angajatului s-au schimbat între timp. Reîncarcă pagina și încearcă din nou.',
        },
        { status: 409 }
      )
    }
    await logSystemError({
      tenantId,
      route: '/api/employees/[id]/transfer',
      method: 'POST',
      error: err,
      context: { employeeId: id, toCompanyId: input.toCompanyId },
    })
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
}
