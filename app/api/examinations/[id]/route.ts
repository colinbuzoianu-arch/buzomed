import { type NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getApiUser } from '@/lib/auth'
import {
  canReadTenantData,
  canWriteAdministrative,
  canWriteClinical,
} from '@/lib/permissions/tenant-data'
import { asObject } from '@/lib/validation'
import { parseExaminationFieldsInput } from '@/lib/examinations/editable-fields'

/**
 * Single examination operations.
 *
 *   GET    — full record with all relations
 *   PATCH  — update clinical data, verdict, notes
 *   DELETE — soft-delete; only allowed while UNSIGNED. Signed exams are
 *            legal records and cannot be removed via the API.
 *
 * Immutability after signing: PATCH on a signed examination is refused.
 * Once signed, the fișă has been issued — the worker may already have
 * handed it to their employer — so it cannot be edited in place HERE.
 *
 * There are two ways to correct a signed examination, and they are not
 * interchangeable:
 *
 *   1. POST /api/examinations/[id]/amend — rectification. The fișă keeps its
 *      number and its signing date; the correction is motivated, stores the
 *      old and new value of every changed field, and marks the document as
 *      rectificată. For data that was wrong or arrived late.
 *   2. POST /api/examinations/[id]/revoke — withdrawal, final, for when the
 *      VERDICT is wrong on the merits. Sign a new examination with the right
 *      verdict and point `supersededByExaminationId` at it.
 *
 * This route stays refusing signed examinations either way: an unmotivated,
 * unrecorded in-place edit of an issued document is exactly what must not be
 * possible. /cancel and DELETE refuse signed examinations too.
 */

interface RouteContext {
  params: Promise<{ id: string }>
}

async function loadExaminationForActor(id: string, tenantId: string) {
  return prisma.examination.findFirst({
    where: { id, tenantId, deletedAt: null },
  })
}

export async function GET(_request: NextRequest, ctx: RouteContext) {
  const auth = await getApiUser()
  if (!auth.user) {
    return NextResponse.json(
      { error: 'unauthorized', reason: auth.reason },
      { status: 401 }
    )
  }
  if (!auth.user.tenantId || !canReadTenantData(auth.user, auth.user.tenantId)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }

  const { id } = await ctx.params
  const examination = await prisma.examination.findFirst({
    where: { id, tenantId: auth.user.tenantId, deletedAt: null },
    include: {
      employee: true,
      workplace: {
        include: {
          company: { select: { id: true, name: true } },
        },
      },
      examinationType: true,
      practitioner: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          professionalTitle: true,
          professionalCode: true,
        },
      },
      location: true,
    },
  })

  if (!examination) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 })
  }
  return NextResponse.json({ examination })
}

export async function PATCH(request: NextRequest, ctx: RouteContext) {
  const auth = await getApiUser()
  if (!auth.user) {
    return NextResponse.json(
      { error: 'unauthorized', reason: auth.reason },
      { status: 401 }
    )
  }
  // Clinical write — only practitioner/practice_admin can edit examination
  // fields. Assistants are blocked.
  if (!auth.user.tenantId || !canWriteClinical(auth.user, auth.user.tenantId)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }

  const { id } = await ctx.params
  const existing = await loadExaminationForActor(id, auth.user.tenantId)
  if (!existing) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 })
  }

  if (existing.signedAt) {
    return NextResponse.json(
      {
        error: 'already_signed',
        message:
          'This examination has been signed and cannot be edited in place. To correct its data, POST /api/examinations/[id]/amend with a reason (the fișă keeps its number and signing date and is marked as rectified). If the verdict itself is wrong, sign a new examination and POST /api/examinations/[id]/revoke on this one, referencing the new one.',
      },
      { status: 409 }
    )
  }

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

  // One parser, shared with POST /amend — see lib/examinations/editable-fields.
  const issues: string[] = []
  const updateData = parseExaminationFieldsInput(body, issues)

  if (issues.length > 0) {
    return NextResponse.json(
      { error: 'validation_failed', issues },
      { status: 400 }
    )
  }

  if (Object.keys(updateData).length === 0) {
    return NextResponse.json({ examination: existing })
  }

  // Cross-field: if verdict is inapt_temporar, inaptTemporarUntil is
  // expected (but not strictly required at the PATCH level — sign step
  // will enforce). Don't block here.

  // Include signedAt: null in WHERE so a concurrent sign that lands
  // between the check above and this update causes count=0 → 409 instead
  // of silently overwriting a signed (immutable) record.
  const patchResult = await prisma.examination.updateMany({
    where: { id, signedAt: null, deletedAt: null, tenantId: auth.user.tenantId },
    data: updateData,
  })
  if (patchResult.count === 0) {
    return NextResponse.json(
      { error: 'already_signed', message: 'This examination was signed by a concurrent request and is now immutable.' },
      { status: 409 }
    )
  }

  const updated = await prisma.examination.findFirst({ where: { id } })
  return NextResponse.json({ examination: updated })
}

export async function DELETE(_request: NextRequest, ctx: RouteContext) {
  const auth = await getApiUser()
  if (!auth.user) {
    return NextResponse.json(
      { error: 'unauthorized', reason: auth.reason },
      { status: 401 }
    )
  }
  // Administrative — assistants can delete misclicked examination records
  // (only those not yet started). Clinical deletion of in-progress/signed
  // exams is blocked downstream by the immutability check.
  if (!auth.user.tenantId || !canWriteAdministrative(auth.user, auth.user.tenantId)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }

  const { id } = await ctx.params
  const existing = await loadExaminationForActor(id, auth.user.tenantId)
  if (!existing) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 })
  }

  // Hard rule: signed exams cannot be deleted via this endpoint.
  if (existing.signedAt) {
    return NextResponse.json(
      {
        error: 'already_signed',
        message:
          'Signed examinations cannot be deleted. They are legal records.',
      },
      { status: 409 }
    )
  }

  await prisma.examination.update({
    where: { id },
    data: {
      deletedAt: new Date(),
      status: 'cancelled',
    },
  })

  return NextResponse.json({ ok: true })
}
