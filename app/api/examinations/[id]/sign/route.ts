import { type NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getApiUser } from '@/lib/auth'
import { canWriteTenantData } from '@/lib/permissions/tenant-data'
import { computeNextExaminationDueDate } from '@/lib/examinations/recall'
import { upsertRecallFromExamination } from '@/lib/recalls/upsert-from-examination'
import { writeAuditLog, getClientIp } from '@/lib/audit/log'
import { deliverWebhook } from '@/lib/webhooks/deliver'
import { logSystemError } from '@/lib/system-log/error-log'
import { runInBackground } from '@/lib/background'

/**
 * Sign an examination. This is the legal commitment point — fișa de
 * aptitudine becomes valid, the worker can take it to their employer,
 * and the record becomes immutable.
 *
 * Required state to sign:
 *   - status in {scheduled, in_progress, completed}
 *   - not already signed
 *   - verdict is set
 *   - if verdict is inapt_temporar, inaptTemporarUntil is set
 *
 * Side effects on sign:
 *   - signedAt = now()
 *   - signedByUserId = the signer
 *   - status = completed
 *   - completedAt = now() (if not already)
 *   - nextExaminationDueDate = computed if apt / apt_conditionat AND
 *     not already manually set by practitioner
 *
 * Authorization: only a user with practitioner OR practice_admin role
 * can sign. Assistant cannot. Ideally we'd also restrict to "the
 * assigned practitioner OR a delegated signer" but that's overkill
 * for MVP — any practitioner-capable user in the tenant can sign.
 */

interface RouteContext {
  params: Promise<{ id: string }>
}

export async function POST(request: NextRequest, ctx: RouteContext) {
  const auth = await getApiUser()
  if (!auth.user) {
    return NextResponse.json(
      { error: 'unauthorized', reason: auth.reason },
      { status: 401 }
    )
  }
  if (!auth.user.tenantId || !canWriteTenantData(auth.user, auth.user.tenantId)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }

  // Only practitioner / practice_admin can sign. canWriteTenantData
  // already includes practitioners + practice_admins, so any user
  // who passes that check is authorized for sign.

  const { id } = await ctx.params

  try {
  const existing = await prisma.examination.findFirst({
    where: { id, tenantId: auth.user.tenantId, deletedAt: null },
    include: {
      workplace: { select: { examinationIntervalMonths: true } },
    },
  })

  if (!existing) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 })
  }

  if (existing.signedAt) {
    return NextResponse.json(
      {
        error: 'already_signed',
        message: 'This examination is already signed.',
      },
      { status: 409 }
    )
  }

  // Pre-sign validation.
  const issues: string[] = []
  if (existing.status === 'cancelled' || existing.status === 'no_show') {
    issues.push(`Cannot sign an examination with status '${existing.status}'`)
  }
  if (!existing.verdict) {
    issues.push('verdict must be set before signing')
  }
  if (existing.verdict === 'inapt_temporar' && !existing.inaptTemporarUntil) {
    issues.push('inaptTemporarUntil is required when verdict is inapt_temporar')
  }
  // examinedAt must be set explicitly before signing. Without this check,
  // a practitioner who never touches the date field silently gets
  // resolveExaminationDate's completedAt fallback printed on the fișă —
  // and completedAt is set to `now` right below, at sign time, so that
  // fallback is just signedAt under another name. That is exactly the
  // bug examinedAt was introduced to fix (see lib/examinations/examined-at.ts),
  // so it cannot be left to a silent fallback: the practitioner must
  // confirm the real consultation date before the document is issued.
  if (!existing.examinedAt) {
    issues.push('examinedAt must be set before signing')
  }
  if (issues.length > 0) {
    return NextResponse.json(
      { error: 'cannot_sign', issues },
      { status: 400 }
    )
  }

  const now = new Date()

  // Q4: auto-calculate nextExaminationDueDate if not already set.
  let nextDue = existing.nextExaminationDueDate
  if (!nextDue && existing.verdict) {
    nextDue = computeNextExaminationDueDate({
      verdict: existing.verdict,
      signedAt: now,
      workplaceIntervalMonths: existing.workplace.examinationIntervalMonths,
    })
  }

  // Sign + create recall in a single transaction so the Recall row is
  // guaranteed to exist alongside any signed examination that warrants
  // one. Failures in either roll back together.
  //
  // updateMany with signedAt: null in WHERE makes the sign atomic:
  // if two requests race, only one will match the row (the other sees
  // count=0 and throws CONCURRENT_SIGN → caught below → 409).
  const updated = await prisma.$transaction(async (tx) => {
    const signResult = await tx.examination.updateMany({
      where: { id, signedAt: null, deletedAt: null, tenantId: existing.tenantId },
      data: {
        signedAt: now,
        signedByUserId: auth.user!.id,
        status: 'completed',
        completedAt: existing.completedAt ?? now,
        nextExaminationDueDate: nextDue,
      },
    })
    if (signResult.count === 0) {
      throw new Error('CONCURRENT_SIGN')
    }

    const exam = await tx.examination.findFirst({
      where: { id },
      include: {
        employee: { select: { id: true, firstName: true, lastName: true } },
        examinationType: { select: { id: true, nameRo: true } },
      },
    })
    if (!exam) throw new Error('CONCURRENT_SIGN')

    // Recall side-effect. Idempotent — safe to re-run on duplicate signs
    // (though signedAt being set above prevents that anyway).
    await upsertRecallFromExamination(tx, {
      examinationId: exam.id,
      tenantId: exam.tenantId,
      employeeId: exam.employeeId,
      workplaceId: exam.workplaceId,
      examinationTypeId: exam.examinationTypeId,
      verdict: exam.verdict,
      nextExaminationDueDate: exam.nextExaminationDueDate,
    })

    return exam
  })

  await writeAuditLog({
    tenantId: auth.user.tenantId,
    userId: auth.user.id,
    action: 'sign',
    entityType: 'examination',
    entityId: id,
    entitySummary: `Semnare fișă aptitudine — examinare ${existing.examinationNumber ?? id}`,
    ipAddress: getClientIp(request),
  })

  // Read out of `auth.user` eagerly: the background task runs after this
  // handler has returned, and the tenantId narrowing from the guard above
  // does not survive into the closure.
  const webhookTenantId = auth.user.tenantId
  runInBackground(
    () => deliverWebhook(webhookTenantId, 'examination.signed', {
      examinationId: id,
      examinationNumber: updated.examinationNumber,
      employeeId: updated.employeeId,
      employeeName: `${updated.employee.firstName} ${updated.employee.lastName}`,
      verdict: updated.verdict,
      signedAt: updated.signedAt,
      nextExaminationDueDate: updated.nextExaminationDueDate,
    }),
    'webhook examination.signed'
  )

  return NextResponse.json({ examination: updated })
  } catch (err) {
    if ((err as Error).message === 'CONCURRENT_SIGN') {
      return NextResponse.json(
        { error: 'already_signed', message: 'This examination was signed by a concurrent request.' },
        { status: 409 }
      )
    }
    runInBackground(
      () => logSystemError({
        tenantId: auth.user.tenantId,
        route: '/api/examinations/[id]/sign',
        method: 'POST',
        error: err,
        context: { examinationId: id },
      }),
      'system-error'
    )
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
}
