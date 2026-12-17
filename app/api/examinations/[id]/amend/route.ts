import type { ExaminationVerdict, Prisma } from '@prisma/client'
import { type NextRequest, NextResponse } from 'next/server'
import { getClientIp, writeAuditLog } from '@/lib/audit/log'
import { getApiUser } from '@/lib/auth'
import { runInBackground } from '@/lib/background'
import {
  checkAmendable,
  computeAmendmentDiff,
  planAmendedRecall,
  validateAmendedSignableState,
} from '@/lib/examinations/amendment-diff'
import {
  amendmentReasonTextRequired,
  isAmendmentReasonCode,
  MAX_AMEND_REASON_LENGTH,
  MIN_AMEND_REASON_LENGTH,
} from '@/lib/examinations/amendment-reasons'
import { parseExaminationFieldsInput } from '@/lib/examinations/editable-fields'
import { canWriteClinical } from '@/lib/permissions/tenant-data'
import { prisma } from '@/lib/prisma'
import {
  cancelRecallsFromExamination,
  upsertRecallFromExamination,
} from '@/lib/recalls/upsert-from-examination'
import { logSystemError } from '@/lib/system-log/error-log'
import { asObject } from '@/lib/validation'
import { deliverWebhook } from '@/lib/webhooks/deliver'

/**
 * POST /api/examinations/[id]/amend
 *
 * Rectify (rectifica) an already-signed fișă de aptitudine.
 *
 * The gap this fills: a signed examination is immutable, for good reasons
 * (see PATCH in ../route.ts). But "immutable" meant that a misspelled
 * workplace, a lab result that arrived two days late, or an updated job title
 * could only be fixed by WITHDRAWING the certificate and running a whole new
 * examination. Cabinets told us that is what they were doing, routinely, for
 * clerical corrections — which is both pointless work and bad record-keeping:
 * the register fills with retracted fișe and duplicate examinations that never
 * happened.
 *
 * So rectification sits beside withdrawal rather than replacing it:
 *
 *   - rectification (here): the document stays THE SAME document. Same
 *     examinationNumber, same signedAt, same signer. The data on it changes,
 *     under a stated reason, with the old and new value of every changed field
 *     recorded in ExaminationAmendment, and the fișă marked „Rectificată"
 *     everywhere it is shown, printed or downloaded.
 *   - withdrawal (/revoke): the document is disowned. For a verdict that is
 *     wrong on the merits, where the worker may already have handed the fișă
 *     to their employer and the honest answer is a new examination.
 *
 * What is NOT negotiable here:
 *   - the signature. signedAt / signedByUserId are never written. A
 *     rectification records WHO corrected it and WHEN, separately
 *     (amendedAt / amendedByUserId / amendmentCount).
 *   - the sign-time requirements. A correction cannot leave the fișă in a
 *     state the sign route would have refused to issue.
 *   - the previously issued PDF. The archived copy is soft-deleted, not
 *     removed: it is the copy that was actually handed out, and it keeps its
 *     row (and its Storage object) as part of the record. The next download
 *     generates version N+1.
 *
 * Authorization: clinical write (practitioner / practice_admin). An assistant
 * cannot rectify a medical attestation any more than they can sign one.
 */

interface RouteContext {
  params: Promise<{ id: string }>
}

/** Everything the diff and the side effects need. */
const AMEND_SELECT = {
  id: true,
  tenantId: true,
  employeeId: true,
  workplaceId: true,
  examinationTypeId: true,
  examinationNumber: true,
  status: true,
  signedAt: true,
  revokedAt: true,
  deletedAt: true,
  // Editable fields — the "before" side of the diff.
  verdict: true,
  verdictConditions: true,
  inaptTemporarUntil: true,
  nextExaminationDueDate: true,
  examinedAt: true,
  clinicalFindings: true,
  recommendations: true,
  notes: true,
  employerRequirementsOnFisa: true,
  referringDocumentNumber: true,
  anamnesis: true,
  vitalSigns: true,
  visionTest: true,
  hearingTest: true,
  lungFunction: true,
  additionalTests: true,
  maternityRisk: true,
  diagnoses: true,
  clinicalExam: true,
  workplace: { select: { examinationIntervalMonths: true } },
  employee: { select: { firstName: true, lastName: true } },
} satisfies Prisma.ExaminationSelect

export async function POST(request: NextRequest, ctx: RouteContext) {
  const auth = await getApiUser()
  if (!auth.user) {
    return NextResponse.json({ error: 'unauthorized', reason: auth.reason }, { status: 401 })
  }
  if (!auth.user.tenantId || !canWriteClinical(auth.user, auth.user.tenantId)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }
  const tenantId = auth.user.tenantId
  const actorId = auth.user.id

  const { id } = await ctx.params

  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 })
  }
  const body = asObject(raw)
  if (!body) {
    return NextResponse.json(
      { error: 'invalid_json', message: 'Body must be a JSON object' },
      { status: 400 }
    )
  }

  // ─── Reason ──────────────────────────────────────────────────────────────
  // Validated before anything is read from the database: a correction without
  // a motive is not a correction, and there is no point loading the record to
  // find that out.
  if (!isAmendmentReasonCode(body.reasonCode)) {
    return NextResponse.json(
      {
        error: 'invalid_reason',
        message: 'reasonCode must be one of the codes in lib/examinations/amendment-reasons',
      },
      { status: 400 }
    )
  }
  const reasonCode = body.reasonCode

  const issues: string[] = []
  let reasonText: string | null = null
  if (body.reasonText !== undefined && body.reasonText !== null && body.reasonText !== '') {
    if (typeof body.reasonText !== 'string') {
      issues.push('reasonText must be a string')
    } else {
      reasonText = body.reasonText.trim() || null
    }
  }
  // Free text is mandatory only for `other`, where the code says nothing by
  // itself. For every other code it is a welcome-but-optional detail.
  if (amendmentReasonTextRequired(reasonCode)) {
    if (!reasonText || reasonText.length < MIN_AMEND_REASON_LENGTH) {
      issues.push(
        `reasonText is required and must be at least ${MIN_AMEND_REASON_LENGTH} characters when reasonCode is '${reasonCode}'`
      )
    }
  }
  if (reasonText && reasonText.length > MAX_AMEND_REASON_LENGTH) {
    issues.push(`reasonText must be at most ${MAX_AMEND_REASON_LENGTH} characters`)
  }

  const changesBody = asObject(body.changes)
  if (!changesBody) {
    issues.push('changes must be a JSON object of examination fields')
  }

  if (issues.length > 0) {
    return NextResponse.json({ error: 'validation_failed', issues }, { status: 400 })
  }

  try {
    const existing = await prisma.examination.findFirst({
      where: { id, tenantId },
      select: AMEND_SELECT,
    })

    // ─── Preconditions ─────────────────────────────────────────────────────
    const blocked = checkAmendable(existing)
    if (blocked === 'not_found' || !existing) {
      return NextResponse.json({ error: 'not_found' }, { status: 404 })
    }
    if (blocked === 'not_signed') {
      return NextResponse.json(
        {
          error: 'not_signed',
          message:
            'Only a signed examination can be rectified. An unsigned one is still editable with PATCH.',
        },
        { status: 409 }
      )
    }
    if (blocked === 'revoked') {
      return NextResponse.json(
        {
          error: 'revoked',
          message:
            'This fișă has been withdrawn and cannot be rectified. Issue a new examination instead.',
        },
        { status: 409 }
      )
    }
    if (blocked === 'cancelled_status') {
      return NextResponse.json(
        {
          error: 'not_signed',
          message: `Cannot rectify an examination with status '${existing.status}'.`,
        },
        { status: 409 }
      )
    }

    // ─── Field validation (identical to PATCH) ─────────────────────────────
    const fieldIssues: string[] = []
    const updateData = parseExaminationFieldsInput(
      changesBody as Record<string, unknown>,
      fieldIssues
    )
    if (fieldIssues.length > 0) {
      return NextResponse.json({ error: 'validation_failed', issues: fieldIssues }, { status: 400 })
    }

    // The fișă must still satisfy the sign-time requirements afterwards.
    const after = <K extends keyof typeof existing>(field: K) =>
      (field in updateData ? updateData[field as string] : existing[field]) as (typeof existing)[K]
    validateAmendedSignableState(
      {
        verdict: after('verdict'),
        inaptTemporarUntil: after('inaptTemporarUntil'),
        examinedAt: after('examinedAt'),
      },
      fieldIssues
    )
    if (fieldIssues.length > 0) {
      return NextResponse.json({ error: 'validation_failed', issues: fieldIssues }, { status: 400 })
    }

    // ─── Diff ──────────────────────────────────────────────────────────────
    const diff = computeAmendmentDiff(existing as unknown as Record<string, unknown>, updateData)

    // Recall consequences: the verdict, its end date and the schedule itself
    // all feed the next-examination date, which is recomputed exactly as sign
    // does — from the ORIGINAL signedAt, because a correction does not
    // re-issue the document. A date the practitioner set in this same
    // correction always wins. See planAmendedRecall.
    const newVerdict = after('verdict') as ExaminationVerdict | null
    const recallPlan = planAmendedRecall({
      changedFields: Object.keys(diff),
      verdict: newVerdict,
      storedDue: existing.nextExaminationDueDate,
      manualDue:
        'nextExaminationDueDate' in diff
          ? (updateData.nextExaminationDueDate as Date | null)
          : undefined,
      signedAt: existing.signedAt as Date,
      workplaceIntervalMonths: existing.workplace.examinationIntervalMonths,
    })
    if (recallPlan.recomputed) {
      // A date the system derived is still a change to the document, so it
      // belongs in the history alongside the field that caused it.
      updateData.nextExaminationDueDate = recallPlan.nextDue
      diff.nextExaminationDueDate = {
        before: existing.nextExaminationDueDate
          ? existing.nextExaminationDueDate.toISOString()
          : null,
        after: recallPlan.nextDue ? recallPlan.nextDue.toISOString() : null,
      }
    }

    if (Object.keys(diff).length === 0) {
      return NextResponse.json(
        {
          error: 'no_changes',
          message: 'Nothing changed, so there is nothing to rectify.',
        },
        { status: 400 }
      )
    }

    const now = new Date()

    // ─── One transaction ───────────────────────────────────────────────────
    const result = await prisma.$transaction(async (tx) => {
      // signedAt/revokedAt/deletedAt in the WHERE make this atomic against a
      // concurrent /revoke: the loser matches no row and gets a 409 rather
      // than rewriting a fișă that has just been withdrawn.
      const updated = await tx.examination.updateMany({
        where: {
          id,
          tenantId,
          deletedAt: null,
          signedAt: { not: null },
          revokedAt: null,
        },
        data: {
          ...updateData,
          amendedAt: now,
          amendedByUserId: actorId,
          amendmentCount: { increment: 1 },
        },
      })
      if (updated.count === 0) {
        throw new Error('CONCURRENT_AMEND')
      }

      const amendment = await tx.examinationAmendment.create({
        data: {
          tenant: { connect: { id: tenantId } },
          examination: { connect: { id } },
          user: { connect: { id: actorId } },
          reasonCode,
          reasonText,
          // The diff is a plain, JSON-safe object by construction (see
          // computeAmendmentDiff) — Prisma's InputJsonValue just can't see
          // that through the `unknown` leaves.
          changes: diff as unknown as Prisma.InputJsonObject,
        },
        select: { id: true },
      })

      let recallsCancelled = 0
      if (recallPlan.touched) {
        // Always run the upsert: besides creating/updating this examination's
        // own recall it also retires any prior recall for the slot, and it is
        // idempotent.
        await upsertRecallFromExamination(tx, {
          examinationId: id,
          tenantId,
          employeeId: existing.employeeId,
          workplaceId: existing.workplaceId,
          examinationTypeId: existing.examinationTypeId,
          verdict: newVerdict,
          nextExaminationDueDate: recallPlan.nextDue,
        })
        // A verdict that no longer warrants a recall (inapt / inapt_temporar,
        // or the date cleared) must also retire the recall the ORIGINAL
        // verdict created — upsert leaves that one alone by design.
        if (recallPlan.action === 'cancel') {
          recallsCancelled = await cancelRecallsFromExamination(tx, {
            examinationId: id,
            tenantId,
            note: `Anulat automat — fișa ${existing.examinationNumber} a fost rectificată (verdict: ${newVerdict ?? '—'}).`,
          })
        }
      }

      // The archived PDF is now out of date. ensureArchivedFisa is idempotent
      // and would keep serving the stale copy forever, so the previously
      // generated fișă is soft-deleted here: the row and the Storage object
      // survive (it is the copy that was actually issued, and deleting it
      // would erase evidence), but it is no longer "the current archived
      // fișă", so the next download renders version N+1. Done with a direct
      // updateMany on purpose — DELETE /api/documents/[id] refuses generated
      // and official documents, which is the right rule for a user-initiated
      // delete and the wrong one for this supersede.
      const supersededDocs = await tx.document.updateMany({
        where: {
          tenantId,
          entityType: 'examination',
          entityId: id,
          documentType: 'fisa_aptitudine',
          isGenerated: true,
          deletedAt: null,
        },
        data: { deletedAt: now },
      })

      return {
        amendmentId: amendment.id,
        recallsCancelled,
        supersededDocuments: supersededDocs.count,
      }
    })

    const changedFields = Object.keys(diff)

    // Side effects below are individually guarded: the rectification is
    // committed and must not be reported as failed because a log write did.
    try {
      await writeAuditLog({
        tenantId,
        userId: actorId,
        action: 'amend',
        entityType: 'examination',
        entityId: id,
        entitySummary: `Rectificare fișă aptitudine — examinare ${existing.examinationNumber}`,
        changes: { reasonCode, reasonText, diff },
        ipAddress: getClientIp(request),
      })
    } catch (auditErr) {
      runInBackground(
        () => logSystemError({
          tenantId,
          route: '/api/examinations/[id]/amend',
          method: 'POST',
          error: auditErr,
          context: { examinationId: id, stage: 'audit_log' },
        }),
        'system-error'
      )
    }

    runInBackground(
      () => deliverWebhook(tenantId, 'examination.amended', {
        examinationId: id,
        examinationNumber: existing.examinationNumber,
        employeeId: existing.employeeId,
        changedFields,
        verdict: newVerdict,
        amendedAt: now.toISOString(),
        reasonCode,
        reasonText,
      }),
      'webhook examination.amended'
    )

    return NextResponse.json({
      ok: true,
      amendmentId: result.amendmentId,
      changedFields,
      amendedAt: now.toISOString(),
      recallsCancelled: result.recallsCancelled,
      supersededDocuments: result.supersededDocuments,
      // Echoed back because this is the one field the server may have changed
      // on its own (recomputed from the new verdict). The form holds its own
      // copy of the values, so without this the practitioner would keep seeing
      // the old date until a hard reload.
      nextExaminationDueDate: recallPlan.touched
        ? (recallPlan.nextDue?.toISOString().slice(0, 10) ?? null)
        : (existing.nextExaminationDueDate?.toISOString().slice(0, 10) ?? null),
    })
  } catch (err) {
    if ((err as Error).message === 'CONCURRENT_AMEND') {
      return NextResponse.json(
        {
          error: 'revoked',
          message:
            'This examination was withdrawn or changed by a concurrent request; the rectification was not applied.',
        },
        { status: 409 }
      )
    }
    runInBackground(
      () => logSystemError({
        tenantId,
        route: '/api/examinations/[id]/amend',
        method: 'POST',
        error: err,
        context: { examinationId: id },
      }),
      'system-error'
    )
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
}
