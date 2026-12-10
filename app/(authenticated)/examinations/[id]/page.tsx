import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { DocumentsSection } from '@/app/(authenticated)/_components/documents-section'
import { ExaminationContextCard } from '@/components/examinations/examination-context-card'
import { Breadcrumbs } from '@/components/ui/breadcrumbs'
import { Button } from '@/components/ui/button'
import { ExaminationStatusBadge } from '@/components/ui/examination-status-badge'
import { requireUser } from '@/lib/auth'
import { getSectionsForExamType } from '@/lib/examinations/document-templates'
import { formatDate } from '@/lib/format-date'
import { getLocale, getTranslator } from '@/lib/i18n'
import { tenantDataCapabilities } from '@/lib/permissions/tenant-data'
import { prisma } from '@/lib/prisma'
import { AMENDMENT_REASONS } from '@/lib/examinations/amendment-reasons'
import { parseRiskProfile } from '@/lib/workplaces/risk-profile'
import { formatWorkplaceLabel } from '@/lib/workplaces/format'
import { AmendFisaButton, AmendModeProvider, type AmendLabels } from './amend-mode'
import {
  AmendmentHistory,
  type AmendmentHistoryEntry,
} from './amendment-history'
import { DocumentsPanel } from './documents-panel'
import { ExaminationActions } from './examination-actions'
import { ExaminationStepper } from './examination-stepper'
import { RevokeFisaDialog } from './revoke-fisa-dialog'

interface PageProps {
  params: Promise<{ id: string }>
}

export default async function ExaminationDetailPage({ params }: PageProps) {
  const user = await requireUser()
  const locale = await getLocale()
  const t = getTranslator(locale)

  if (user.roles.includes('super_admin')) redirect('/super-admin')
  if (!user.tenantId) redirect('/')

  const caps = tenantDataCapabilities(user, user.tenantId)
  if (!caps.canRead) redirect('/')

  const { id } = await params

  const examination = await prisma.examination.findFirst({
    where: { id, tenantId: user.tenantId, deletedAt: null },
    include: {
      employee: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          jobTitle: true,
          employerRequirements: true,
          birthDate: true,
          gender: true,
          addressLine1: true,
          city: true,
          phone: true,
          disabilityDegree: true,
          cnpEncrypted: true,
          idDocumentNumber: true,
          medicCurantName: true,
          medicCurantPhone: true,
        },
      },
      workplace: {
        select: {
          id: true,
          name: true,
          department: true,
          riskProfile: true,
          examinationIntervalMonths: true,
          riskAssessmentSignedByCompany: true,
          riskAssessmentSignedAt: true,
          company: { select: { id: true, name: true, addressLine1: true, city: true } },
          workSite: { select: { name: true } },
        },
      },
      examinationType: {
        select: { code: true, nameRo: true, nameEn: true },
      },
      practitioner: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          professionalTitle: true,
          professionalCode: true,
          signatureImageUrl: true,
        },
      },
      revokedBy: {
        select: { firstName: true, lastName: true, professionalTitle: true },
      },
      amendedBy: {
        select: { firstName: true, lastName: true, professionalTitle: true },
      },
      supersededBy: {
        select: { id: true, examinationNumber: true },
      },
    },
  })

  if (!examination) notFound()

  // Most recent prior examination for the same employee (excluding cancelled/no_show/this one)
  const priorExam = await prisma.examination.findFirst({
    where: {
      tenantId: user.tenantId,
      employeeId: examination.employeeId,
      id: { not: examination.id },
      status: { notIn: ['cancelled', 'no_show'] },
      deletedAt: null,
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      examinationNumber: true,
      createdAt: true,
      signedAt: true,
      verdict: true,
      verdictConditions: true,
      vitalSigns: true,
      clinicalFindings: true,
      recommendations: true,
      examinationType: { select: { nameRo: true, nameEn: true } },
    },
  })

  // Derive which form sections are relevant given the workplace hazard profile
  const rp = parseRiskProfile(examination.workplace.riskProfile)
  const hazardHintLabels: Record<string, string> = {}
  if (rp.physical.noise.present) {
    hazardHintLabels['hearing'] = t('examinations.form.hazardHintHearing')
  }
  if (
    rp.chemical.dust.present ||
    rp.chemical.fumes.present ||
    rp.chemical.vapors.present ||
    rp.chemical.solvents.present
  ) {
    hazardHintLabels['lung'] = t('examinations.form.hazardHintLung')
  }
  if (
    Object.values(rp.chemical).some((h) => h.present) ||
    Object.values(rp.biological).some((h) => h.present)
  ) {
    hazardHintLabels['additional'] = t('examinations.form.hazardHintAdditional')
  }

  const isSigned = examination.signedAt !== null
  const isRevoked = examination.revokedAt !== null
  const isLocked =
    isSigned || examination.status === 'cancelled' || examination.status === 'no_show'
  const isAmended = examination.amendmentCount > 0

  // Rectification: same preconditions the /amend route enforces, so a button
  // is never offered for an action the API would refuse. A withdrawn fișă is
  // excluded on purpose — it has been disowned, and the honest correction is a
  // new examination.
  const canAmend =
    caps.canWriteClinical &&
    isSigned &&
    !isRevoked &&
    examination.status !== 'cancelled' &&
    examination.status !== 'no_show'

  // Correction history. Only queried for a fișă that actually has one.
  const amendments = isAmended
    ? await prisma.examinationAmendment.findMany({
        where: { tenantId: user.tenantId, examinationId: examination.id },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          createdAt: true,
          reasonCode: true,
          reasonText: true,
          changes: true,
          user: { select: { firstName: true, lastName: true, professionalTitle: true } },
        },
      })
    : []

  const amendReasonLabels: Record<string, string> = {}
  const amendReasonPlaceholders: Record<string, string> = {}
  for (const reason of AMENDMENT_REASONS) {
    amendReasonLabels[reason.code] = t(reason.labelKey)
    amendReasonPlaceholders[reason.code] = t(reason.placeholderKey)
  }

  const amendmentEntries: AmendmentHistoryEntry[] = amendments.map((a) => ({
    id: a.id,
    createdAt: a.createdAt.toISOString(),
    authorName: `${a.user.professionalTitle ?? ''} ${a.user.lastName} ${a.user.firstName}`.trim(),
    reasonLabel: amendReasonLabels[a.reasonCode] ?? a.reasonCode,
    reasonText: a.reasonText,
    changes: (a.changes ?? {}) as AmendmentHistoryEntry['changes'],
  }))

  const amendLabels: AmendLabels = {
    button: t('examinations.amend.button'),
    dialogTitle: t('examinations.amend.dialogTitle'),
    dialogIntro: t('examinations.amend.dialogIntro'),
    dialogRevokeHint: t('examinations.amend.dialogRevokeHint'),
    dialogRevokeLink: t('examinations.amend.dialogRevokeLink'),
    reasonLabel: t('examinations.amend.reasonLabel'),
    reasonRequired: t('examinations.amend.reasonRequired'),
    detailsLabel: t('examinations.amend.detailsLabel'),
    detailsRequired: t('examinations.amend.detailsRequired'),
    detailsTooShort: t('examinations.amend.detailsTooShort'),
    continue: t('examinations.amend.continue'),
    cancel: t('examinations.amend.cancel'),
    reasons: amendReasonLabels,
    reasonPlaceholders: amendReasonPlaceholders,
    bannerTitle: t('examinations.amend.bannerTitle'),
    bannerReason: t('examinations.amend.bannerReason'),
    save: t('examinations.amend.save'),
    saving: t('examinations.amend.saving'),
    exit: t('examinations.amend.exit'),
    savedToast: t('examinations.amend.savedToast'),
    error: t('examinations.amend.error'),
    unsavedWarning: t('examinations.amend.unsavedWarning'),
  }

  // Candidates for "which fișă replaces this one" in the withdrawal dialog:
  // the same employee's other signed examinations. Only queried when the
  // dialog can actually be shown, so an ordinary (unsigned, or already
  // withdrawn) examination page doesn't pay for it.
  const canRevoke = caps.canWriteClinical && isSigned && !isRevoked
  const revokeCandidates = canRevoke
    ? await prisma.examination.findMany({
        where: {
          tenantId: user.tenantId,
          employeeId: examination.employeeId,
          id: { not: examination.id },
          signedAt: { not: null },
          revokedAt: null,
          deletedAt: null,
        },
        orderBy: { signedAt: 'desc' },
        take: 20,
        select: { id: true, examinationNumber: true },
      })
    : []

  // HR-portal downloads of this fișă (for the "Descărcată de HR" line). The
  // audit entries are written by the HR download routes with changes.hrDownload.
  const hrDownloads = isSigned
    ? await prisma.auditLogEntry.findMany({
        where: {
          tenantId: user.tenantId,
          entityType: 'examination',
          entityId: examination.id,
          action: 'read',
          changes: { path: ['hrDownload'], equals: true },
        },
        orderBy: { occurredAt: 'desc' },
        take: 10,
        select: { occurredAt: true, user: { select: { firstName: true, lastName: true } } },
      })
    : []
  const latestHrDownload = hrDownloads[0]

  const examSections = getSectionsForExamType(examination.examinationType.code)
  const prefillEnabled =
    !isLocked &&
    (examination.status === 'scheduled' ||
      examination.status === 'in_progress' ||
      examination.status === 'completed') &&
    (examSections.showAnamnesis || examSections.showVitalSigns)

  const maternityRiskLabels: Record<string, string> = {
    categoryPhysical: t('examinations.form.maternityRisk.categoryPhysical'),
    categoryBiological: t('examinations.form.maternityRisk.categoryBiological'),
    categoryChemical: t('examinations.form.maternityRisk.categoryChemical'),
    categoryWorkConditions: t('examinations.form.maternityRisk.categoryWorkConditions'),
    socuri: t('examinations.form.maternityRisk.socuri'),
    manipulareGreutati: t('examinations.form.maternityRisk.manipulareGreutati'),
    zgomot: t('examinations.form.maternityRisk.zgomot'),
    radiatiiIonizante: t('examinations.form.maternityRisk.radiatiiIonizante'),
    radiatiiNeionizante: t('examinations.form.maternityRisk.radiatiiNeionizante'),
    temperatureExtreme: t('examinations.form.maternityRisk.temperatureExtreme'),
    posturiFortat: t('examinations.form.maternityRisk.posturiFortat'),
    ortostatism: t('examinations.form.maternityRisk.ortostatism'),
    rubeola: t('examinations.form.maternityRisk.rubeola'),
    toxoplasma: t('examinations.form.maternityRisk.toxoplasma'),
    hepatitaB: t('examinations.form.maternityRisk.hepatitaB'),
    bacteriiCongenitale: t('examinations.form.maternityRisk.bacteriiCongenitale'),
    substanteR40: t('examinations.form.maternityRisk.substanteR40'),
    substanteR61: t('examinations.form.maternityRisk.substanteR61'),
    mercur: t('examinations.form.maternityRisk.mercur'),
    citostatice: t('examinations.form.maternityRisk.citostatice'),
    monoxidCarbon: t('examinations.form.maternityRisk.monoxidCarbon'),
    plumb: t('examinations.form.maternityRisk.plumb'),
    actSubterana: t('examinations.form.maternityRisk.actSubterana'),
    lucruNocturn: t('examinations.form.maternityRisk.lucruNocturn'),
  }

  const examTypeName =
    locale === 'en'
      ? (examination.examinationType.nameEn ?? examination.examinationType.nameRo)
      : examination.examinationType.nameRo

  // JSONB fields can be `null` even though schema defaults to {} — handle both.
  const jsonOrEmpty = (v: unknown): Record<string, unknown> =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  const jsonOrEmptyArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

  const practitionerFullName = `${examination.practitioner.lastName} ${examination.practitioner.firstName}${
    examination.practitioner.professionalTitle
      ? ` (${examination.practitioner.professionalTitle})`
      : ''
  }`

  // Read-only identity shown on the Dosar-medical block (angajare).
  const emp = examination.employee
  const birth = emp.birthDate
  let dosarAge = ''
  if (birth) {
    const when = examination.examinedAt ?? new Date()
    let age = when.getFullYear() - birth.getFullYear()
    const monthDiff = when.getMonth() - birth.getMonth()
    if (monthDiff < 0 || (monthDiff === 0 && when.getDate() < birth.getDate())) age--
    dosarAge = String(age)
  }
  const disabilityLabels: Record<string, string> = {
    usor: 'Ușor',
    mediu: 'Mediu',
    accentuat: 'Accentuat',
    grav: 'Grav',
  }
  const dosarIdentity = {
    unitate: examination.workplace.company.name,
    sectia: examination.workplace.department ?? '',
    nume: emp.lastName,
    prenume: emp.firstName,
    dataNasterii: birth ? formatDate(birth, 'medium', 'ro') : '',
    varsta: dosarAge,
    sex: emp.gender ?? '',
    adresa: [emp.addressLine1, emp.city].filter(Boolean).join(', '),
    telefon: emp.phone ?? '',
    ocupatia: emp.jobTitle ?? '',
    cnpPresent: !!(emp.cnpEncrypted || emp.idDocumentNumber),
    disabilityLabel: emp.disabilityDegree
      ? (disabilityLabels[emp.disabilityDegree] ?? emp.disabilityDegree)
      : null,
    employeeEditHref: `/employees/${emp.id}/edit`,
    companyEditHref: `/companies/${examination.workplace.company.id}/edit`,
  }

  const examinationActionsNode =
    caps.canWriteAdministrative && !isLocked ? (
      <ExaminationActions
        examinationId={examination.id}
        examinationNumber={examination.examinationNumber}
        currentStatus={examination.status}
        verdictSet={examination.verdict !== null}
        examinedAtSet={examination.examinedAt !== null}
        inaptTemporarUntilMissing={
          examination.verdict === 'inapt_temporar' && examination.inaptTemporarUntil === null
        }
        canWriteClinical={caps.canWriteClinical}
        labels={{
          start: t('examinations.actions.start'),
          starting: t('examinations.actions.starting'),
          cancel: t('examinations.actions.cancel'),
          cancelConfirm: t('examinations.actions.cancelConfirm'),
          noShow: t('examinations.actions.noShow'),
          noShowConfirm: t('examinations.actions.noShowConfirm'),
          sign: t('examinations.actions.sign'),
          signing: t('examinations.actions.signing'),
          signConfirm: t('examinations.actions.signConfirm'),
          signRequirementsNotMet: t('examinations.actions.signRequirementsNotMet'),
          signNote: t('examinations.actions.signNote'),
          signNoteNoSignature: t('examinations.actions.signNoteNoSignature'),
          signTodoIntro: t('examinations.actions.signTodoIntro'),
          signNeedsVerdict: t('examinations.actions.signNeedsVerdict'),
          signNeedsExamDate: t('examinations.actions.signNeedsExamDate'),
          signNeedsInaptUntil: t('examinations.actions.signNeedsInaptUntil'),
          signBlockedStatus: t('examinations.actions.signBlockedStatus'),
          errorMessage: t('examinations.form.errorMessage'),
        }}
        practitionerHasSignature={!!examination.practitioner?.signatureImageUrl}
      />
    ) : null

  return (
    <AmendModeProvider
      examinationId={examination.id}
      canAmend={canAmend}
      signedAtLabel={
        examination.signedAt
          ? formatDate(examination.signedAt, 'medium', locale === 'ro' ? 'ro' : 'en')
          : '—'
      }
      labels={amendLabels}
      revokeAnchor="fisa-actions"
    >
    <div className="space-y-6">
      <div>
        <Breadcrumbs
          items={[
            { label: t('nav.examinations'), href: '/examinations' },
            { label: `${examination.employee.lastName} ${examination.employee.firstName}` },
          ]}
        />
        <div className="flex items-start justify-between mt-2 gap-4 flex-wrap">
          <div className="min-w-0">
            <div className="flex items-baseline gap-3 flex-wrap">
              <h1 className="text-3xl font-bold">{examTypeName}</h1>
              <span className="font-mono text-sm text-muted-foreground">
                #{examination.examinationNumber}
              </span>
            </div>
            <div className="text-muted-foreground mt-1">
              <Link href={`/employees/${examination.employee.id}`} className="hover:underline">
                {examination.employee.lastName} {examination.employee.firstName}
              </Link>
              {' • '}
              <Link
                href={`/companies/${examination.workplace.company.id}/workplaces/${examination.workplace.id}`}
                className="hover:underline"
              >
                {formatWorkplaceLabel(examination.workplace)}
              </Link>
              {' — '}
              <Link
                href={`/companies/${examination.workplace.company.id}`}
                className="hover:underline"
              >
                {examination.workplace.company.name}
              </Link>
            </div>
            <div className="mt-2 flex items-center gap-2 flex-wrap text-xs">
              <ExaminationStatusBadge
                status={examination.status}
                scheduledAt={examination.scheduledAt}
                startedAt={examination.startedAt}
                completedAt={examination.completedAt}
                signedAt={examination.signedAt}
                locale={locale === 'en' ? 'en' : 'ro'}
              />
              {isSigned && !isRevoked && (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border text-emerald-700 bg-emerald-50 border-emerald-200">
                  ✓ {t('examinations.signedBadge')}
                </span>
              )}
              {/* A withdrawn fișă replaces the "signed" badge rather than
                  sitting next to it — showing both would read as a valid
                  certificate that also happens to be withdrawn. */}
              {isRevoked && (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border text-red-700 bg-red-50 border-red-200 dark:text-red-300 dark:bg-red-950 dark:border-red-900">
                  {t('examinations.revoke.badge')}
                </span>
              )}
              {/* A rectified fișă is still a valid fișă, so this badge sits
                  ALONGSIDE the signed badge rather than replacing it (unlike
                  the withdrawal badge). What it adds is that the document in
                  circulation may be an earlier version of this one. */}
              {isAmended && (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border text-amber-800 bg-amber-50 border-amber-300 dark:text-amber-200 dark:bg-amber-950 dark:border-amber-800">
                  {t('examinations.amend.badge')}
                </span>
              )}
              {isAmended && examination.amendedAt && (
                <span className="text-muted-foreground">
                  {t('examinations.amend.lastAmended')}:{' '}
                  {formatDate(examination.amendedAt, 'datetime', locale === 'ro' ? 'ro' : 'en')}
                  {examination.amendedBy &&
                    `, ${examination.amendedBy.professionalTitle ?? ''} ${examination.amendedBy.lastName} ${examination.amendedBy.firstName}`.replace(
                      /\s+/g,
                      ' '
                    )}
                </span>
              )}
              {examination.scheduledAt && (
                <span className="text-muted-foreground">
                  {t('examinations.scheduledFor')}:{' '}
                  {formatDate(examination.scheduledAt, 'datetime', locale === 'ro' ? 'ro' : 'en')}
                </span>
              )}
              {examination.signedAt && (
                <span className="text-muted-foreground">
                  {t('examinations.signedOn')}:{' '}
                  {formatDate(examination.signedAt, 'datetime', locale === 'ro' ? 'ro' : 'en')}
                </span>
              )}
              {latestHrDownload && (
                <span className="text-muted-foreground">
                  {t('examinations.hrDownloadedBy')}:{' '}
                  {latestHrDownload.user
                    ? `${latestHrDownload.user.lastName} ${latestHrDownload.user.firstName}`
                    : '—'}
                  , {formatDate(latestHrDownload.occurredAt, 'datetime', locale === 'ro' ? 'ro' : 'en')}
                  {hrDownloads.length > 1 && ` (+${hrDownloads.length - 1})`}
                </span>
              )}
            </div>
          </div>

          <div id="fisa-actions" className="flex items-center gap-2 flex-wrap scroll-mt-24">
            {isSigned && (
              <Button asChild variant="outline">
                <Link href={`/examinations/${examination.id}/fisa`}>
                  {t('examinations.viewFisa')}
                </Link>
              </Button>
            )}
            {/* Second entry point for the same dialog — the doctors asked for
                the button in the Verdict step, but it also has to be findable
                from here, next to „Vezi fișa" / „Retrage fișa". */}
            <AmendFisaButton />
            {canRevoke && (
              <RevokeFisaDialog
                examinationId={examination.id}
                candidates={revokeCandidates}
                minReasonLength={10}
                labels={{
                  button: t('examinations.revoke.button'),
                  dialogTitle: t('examinations.revoke.dialogTitle'),
                  dialogIntro: t('examinations.revoke.dialogIntro'),
                  reasonLabel: t('examinations.revoke.reasonLabel'),
                  reasonPlaceholder: t('examinations.revoke.reasonPlaceholder'),
                  reasonTooShort: t('examinations.revoke.reasonTooShort'),
                  supersededByLabel: t('examinations.revoke.supersededByLabel'),
                  supersededByNone: t('examinations.revoke.supersededByNone'),
                  confirm: t('examinations.revoke.confirm'),
                  cancel: t('examinations.revoke.cancel'),
                  submitting: t('examinations.revoke.submitting'),
                  error: t('examinations.revoke.error'),
                }}
              />
            )}
          </div>
        </div>
      </div>

      {/* Withdrawal notice. Sits above the clinical content so it is the
          first thing read on a withdrawn examination. */}
      {isRevoked && examination.revokedAt && (
        <div className="rounded-lg border border-red-300 bg-red-50 p-4 dark:border-red-900 dark:bg-red-950/40">
          <h2 className="font-semibold text-red-900 dark:text-red-200">
            {t('examinations.revoke.revokedNoticeTitle')}
          </h2>
          <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            <div>
              <dt className="inline text-red-900/70 dark:text-red-200/70">
                {t('examinations.fisa.revokedAtLabel')}:{' '}
              </dt>
              <dd className="inline text-red-900 dark:text-red-200">
                {formatDate(
                  examination.revokedAt,
                  'datetime',
                  locale === 'ro' ? 'ro' : 'en'
                )}
              </dd>
            </div>
            {examination.revokedBy && (
              <div>
                <dt className="inline text-red-900/70 dark:text-red-200/70">
                  {t('examinations.fisa.revokedByLabel')}:{' '}
                </dt>
                <dd className="inline text-red-900 dark:text-red-200">
                  {examination.revokedBy.professionalTitle ?? ''}{' '}
                  {examination.revokedBy.lastName}{' '}
                  {examination.revokedBy.firstName}
                </dd>
              </div>
            )}
            {examination.supersededBy && (
              <div>
                <dt className="inline text-red-900/70 dark:text-red-200/70">
                  {t('examinations.fisa.supersededByLabel')}:{' '}
                </dt>
                <dd className="inline">
                  <Link
                    href={`/examinations/${examination.supersededBy.id}`}
                    className="font-mono text-red-900 underline dark:text-red-200"
                  >
                    #{examination.supersededBy.examinationNumber}
                  </Link>
                </dd>
              </div>
            )}
          </dl>
          {examination.revocationReason && (
            <p className="mt-2 text-sm text-red-900 dark:text-red-200">
              <span className="text-red-900/70 dark:text-red-200/70">
                {t('examinations.fisa.revocationReasonLabel')}:{' '}
              </span>
              {examination.revocationReason}
            </p>
          )}
        </div>
      )}

      {/* Compact, read-only context card */}
      <ExaminationContextCard
        requestSource={examination.requestSource}
        examinationTypeName={examTypeName}
        referringDocumentNumber={examination.referringDocumentNumber}
        workplaceName={examination.workplace.name}
        medicCurantName={examination.employee.medicCurantName}
        medicCurantPhone={examination.employee.medicCurantPhone}
        practitionerName={practitionerFullName}
        workplace={examination.workplace}
        hazardHintLabels={hazardHintLabels}
        priorExam={priorExam}
        locale={locale}
        t={t}
      />

      <ExaminationStepper
        examinationId={examination.id}
        employeeId={examination.employeeId}
        examinationTypeCode={examination.examinationType.code}
        locked={isLocked}
        prefillEnabled={prefillEnabled}
        maternityRiskLabels={maternityRiskLabels}
        initialValues={{
          // JSONB → structured form values
          anamnesis: jsonOrEmpty(examination.anamnesis),
          vitalSigns: jsonOrEmpty(examination.vitalSigns),
          visionTest: jsonOrEmpty(examination.visionTest),
          hearingTest: jsonOrEmpty(examination.hearingTest),
          lungFunction: jsonOrEmpty(examination.lungFunction),
          additionalTests: jsonOrEmpty(examination.additionalTests),
          maternityRisk: jsonOrEmpty(examination.maternityRisk),
          clinicalExam: jsonOrEmpty(examination.clinicalExam),
          diagnoses: jsonOrEmptyArray(examination.diagnoses) as string[],
          clinicalFindings: examination.clinicalFindings ?? '',
          recommendations: examination.recommendations ?? '',
          notes: examination.notes ?? '',
          verdict: examination.verdict,
          verdictConditions: examination.verdictConditions ?? '',
          employerRequirementsOnFisa: examination.employerRequirementsOnFisa ?? '',
          inaptTemporarUntil: examination.inaptTemporarUntil
            ? examination.inaptTemporarUntil.toISOString().slice(0, 10)
            : '',
          nextExaminationDueDate: examination.nextExaminationDueDate
            ? examination.nextExaminationDueDate.toISOString().slice(0, 10)
            : '',
          // examinedAt is required before signing (see sign/route.ts). For an
          // unsigned exam that doesn't have one yet, default the field to
          // today rather than leaving it blank, so the practitioner starts
          // from a sensible value and only has to correct it when the
          // consultation actually happened on a different day. A signed
          // exam that predates this column keeps printing blank/fallback —
          // defaulting it here would fabricate a date for an already-issued
          // document.
          examinedAt: examination.examinedAt
            ? examination.examinedAt.toISOString().slice(0, 10)
            : isSigned
              ? ''
              : new Date().toISOString().slice(0, 10),
        }}
        defaultIntervalMonths={examination.workplace.examinationIntervalMonths}
        jobTitle={examination.employee.jobTitle}
        employerRequirements={
          examination.employerRequirementsSnapshot ?? examination.employee.employerRequirements
        }
        employeeHasCnp={
          !!(examination.employee.cnpEncrypted || examination.employee.idDocumentNumber)
        }
        companyAddressPresent={
          !!(
            examination.workplace.company.addressLine1 || examination.workplace.company.city
          )
        }
        employeeEditHref={`/employees/${examination.employee.id}/edit`}
        companyEditHref={`/companies/${examination.workplace.company.id}/edit`}
        dosarIdentity={dosarIdentity}
        hazardHintLabels={hazardHintLabels}
        labels={{
          sectionAnamnesis: t('examinations.form.sectionAnamnesis'),
          sectionVitalSigns: t('examinations.form.sectionVitalSigns'),
          sectionVision: t('examinations.form.sectionVision'),
          sectionHearing: t('examinations.form.sectionHearing'),
          sectionLung: t('examinations.form.sectionLung'),
          sectionAdditional: t('examinations.form.sectionAdditional'),
          sectionFindings: t('examinations.form.sectionFindings'),
          sectionVerdict: t('examinations.form.sectionVerdict'),
          fieldGeneralHistory: t('examinations.form.fieldGeneralHistory'),
          fieldChronicConditions: t('examinations.form.fieldChronicConditions'),
          fieldMedications: t('examinations.form.fieldMedications'),
          fieldAllergies: t('examinations.form.fieldAllergies'),
          fieldFamilyHistory: t('examinations.form.fieldFamilyHistory'),
          fieldOccupationalHistory: t('examinations.form.fieldOccupationalHistory'),
          fieldAdditionalNotes: t('examinations.form.fieldAdditionalNotes'),
          fieldHeight: t('examinations.form.fieldHeight'),
          fieldWeight: t('examinations.form.fieldWeight'),
          fieldBmi: t('examinations.form.fieldBmi'),
          fieldBpSystolic: t('examinations.form.fieldBpSystolic'),
          fieldBpDiastolic: t('examinations.form.fieldBpDiastolic'),
          fieldPulse: t('examinations.form.fieldPulse'),
          fieldVisionLeft: t('examinations.form.fieldVisionLeft'),
          fieldVisionRight: t('examinations.form.fieldVisionRight'),
          fieldVisionWithCorrection: t('examinations.form.fieldVisionWithCorrection'),
          fieldVisionColor: t('examinations.form.fieldVisionColor'),
          fieldHearingLeft: t('examinations.form.fieldHearingLeft'),
          fieldHearingRight: t('examinations.form.fieldHearingRight'),
          fieldLungFev1: t('examinations.form.fieldLungFev1'),
          fieldLungFvc: t('examinations.form.fieldLungFvc'),
          fieldLungRatio: t('examinations.form.fieldLungRatio'),
          fieldAdditionalLab: t('examinations.form.fieldAdditionalLab'),
          fieldAdditionalImaging: t('examinations.form.fieldAdditionalImaging'),
          fieldAdditionalOther: t('examinations.form.fieldAdditionalOther'),
          fieldClinicalFindings: t('examinations.form.fieldClinicalFindings'),
          fieldDiagnoses: t('examinations.form.fieldDiagnoses'),
          fieldDiagnosesHelp: t('examinations.form.fieldDiagnosesHelp'),
          fieldRecommendations: t('examinations.form.fieldRecommendations'),
          fieldNotes: t('examinations.form.fieldNotes'),
          fieldVerdict: t('examinations.form.fieldVerdict'),
          fieldVerdictApt: t('examinations.form.verdict.apt'),
          fieldVerdictAptConditionat: t('examinations.form.verdict.apt_conditionat'),
          fieldVerdictInaptTemporar: t('examinations.form.verdict.inapt_temporar'),
          fieldVerdictInapt: t('examinations.form.verdict.inapt'),
          fieldVerdictConditions: t('examinations.form.fieldVerdictConditions'),
          fieldInaptTemporarUntil: t('examinations.form.fieldInaptTemporarUntil'),
          fieldNextDueDate: t('examinations.form.fieldNextDueDate'),
          fieldNextDueDateHelp: t('examinations.form.fieldNextDueDateHelp'),
          fieldExaminedAt: t('examinations.form.examinedAtLabel'),
          fieldExaminedAtHelp: t('examinations.form.examinedAtHelp'),
          saveButton: t('examinations.form.saveButton'),
          saving: t('examinations.form.saving'),
          savedToast: t('examinations.form.savedToast'),
          errorMessage: t('examinations.form.errorMessage'),
          // Initial intake
          sectionInitialIntake: t('examinations.form.sectionInitialIntake'),
          fieldIntakeRutaProfesionala: t('examinations.form.fieldIntakeRutaProfesionala'),
          fieldIntakeMedicFamilie: t('examinations.form.fieldIntakeMedicFamilie'),
          fieldIntakeFumat: t('examinations.form.fieldIntakeFumat'),
          fieldIntakeAlcool: t('examinations.form.fieldIntakeAlcool'),
          fieldIntakeCafea: t('examinations.form.fieldIntakeCafea'),
          fieldIntakeDroguri: t('examinations.form.fieldIntakeDroguri'),
          fieldIntakeEnergizant: t('examinations.form.fieldIntakeEnergizant'),
          fieldIntakeAlergii: t('examinations.form.fieldIntakeAlergii'),
          fieldIntakeSportPerformanta: t('examinations.form.fieldIntakeSportPerformanta'),
          fieldIntakeTratamenteUrmate: t('examinations.form.fieldIntakeTratamenteUrmate'),
          fieldIntakeBoliProfesionale: t('examinations.form.fieldIntakeBoliProfesionale'),
          fieldIntakeBoliProfesionaleDiagnostic: t(
            'examinations.form.fieldIntakeBoliProfesionaleDiagnostic'
          ),
          fieldIntakeAccidenteMunca: t('examinations.form.fieldIntakeAccidenteMunca'),
          fieldIntakeAccidenteMuncaDiagnostic: t(
            'examinations.form.fieldIntakeAccidenteMuncaDiagnostic'
          ),
          fieldIntakeStagiuMilitar: t('examinations.form.fieldIntakeStagiuMilitar'),
          optYes: t('examinations.form.optYes'),
          optNo: t('examinations.form.optNo'),
          optOccasional: t('examinations.form.optOccasional'),
          // Maternity risk
          sectionMaternityRisk: t('examinations.form.sectionMaternityRisk'),
          // Certificate
          sectionCertificate: t('examinations.form.sectionCertificate'),
          certApt: t('examinations.form.certApt'),
          certInapt: t('examinations.form.certInapt'),
          certAptConditionat: t('examinations.form.certAptConditionat'),
          certInaptTemporar: t('examinations.form.certInaptTemporar'),
          // AI prefill
          prefillLoading: t('examinations.form.prefillLoading'),
          prefillReady: t('examinations.form.prefillReady'),
          prefillApply: t('examinations.form.prefillApply'),
          prefillIgnore: t('examinations.form.prefillIgnore'),
          prefillNoData: t('examinations.form.prefillNoData'),
          prefillTooltip: t('examinations.form.prefillTooltip'),
          stepAnamnesis: t('examinations.form.stepAnamnesis'),
          stepClinical: t('examinations.form.stepClinical'),
          stepFindings: t('examinations.form.stepFindings'),
          stepVerdict: t('examinations.form.stepVerdict'),
          stepBack: t('examinations.form.stepBack'),
          stepContinue: t('examinations.form.stepContinue'),
          stepAutoSaved: t('examinations.form.stepAutoSaved'),
          clinExamSystemsTitle: t('examinations.form.clinExamSystemsTitle'),
          clinExamAllNormal: t('examinations.form.clinExamAllNormal'),
          clinExamAllNormalToast: t('examinations.form.clinExamAllNormalToast'),
          clinExamNormalLine: t('examinations.form.clinExamNormalLine'),
          clinExamEdit: t('examinations.form.clinExamEdit'),
          clinExamNoteRequired: t('examinations.form.clinExamNoteRequired'),
          clinExamNotePlaceholder: t('examinations.form.clinExamNotePlaceholder'),
          clinExamConclusionTitle: t('examinations.form.clinExamConclusionTitle'),
          obesityLabel: t('examinations.form.obesityLabel'),
          asymptomaticLabel: t('examinations.form.asymptomaticLabel'),
          suppExamsTitle: t('examinations.form.suppExamsTitle'),
          glycemiaLabel: t('examinations.form.glycemiaLabel'),
          specialtyConclusionTitle: t('examinations.form.specialtyConclusionTitle'),
          sheetLegend: t('examinations.form.sheetLegend'),
          dosarLegend: t('examinations.form.dosarLegend'),
          sheetNonPrinting: t('examinations.form.sheetNonPrinting'),
          sheetStepAnamnesis: t('examinations.form.sheetStepAnamnesis'),
          sheetStepClinic: t('examinations.form.sheetStepClinic'),
          sheetStepInvestigatii: t('examinations.form.sheetStepInvestigatii'),
          sheetStepAviz: t('examinations.form.sheetStepAviz'),
          funcLabel: t('examinations.form.funcLabel'),
          funcMissing: t('examinations.form.funcMissing'),
          sheetSmallBox: t('examinations.form.sheetSmallBox'),
          sheetNoteOnly: t('examinations.form.sheetNoteOnly'),
          viewSheet: t('examinations.form.viewSheet'),
          preSignTitle: t('examinations.form.preSignTitle'),
          preSignAllDone: t('examinations.form.preSignAllDone'),
          preSignFisaBlock: t('examinations.form.preSignFisaBlock'),
          preSignFoaieBlock: t('examinations.form.preSignFoaieBlock'),
          preSignDismiss: t('examinations.form.preSignDismiss'),
          preSignUndismiss: t('examinations.form.preSignUndismiss'),
          preSignDismissed: t('examinations.form.preSignDismissed'),
          preSignReverify: t('examinations.form.preSignReverify'),
          preSignNextDateInfo: t('examinations.form.preSignNextDateInfo'),
          preSignPrintWithout: t('examinations.form.preSignPrintWithout'),
          sheetName: t(
            examination.examinationType.code === 'angajare'
              ? 'examinations.form.sheetNameAngajare'
              : 'examinations.form.sheetNamePeriodic'
          ),
          dosarTitle: t('examinations.form.dosarTitle'),
          dosarIdentitySection: t('examinations.form.dosarIdentitySection'),
          dosarFixEmployee: t('examinations.form.dosarFixEmployee'),
          dosarFixCompany: t('examinations.form.dosarFixCompany'),
          dosarCnpPresent: t('examinations.form.dosarCnpPresent'),
          dosarRutaTitle: t('examinations.form.dosarRutaTitle'),
          dosarRutaLegacy: t('examinations.form.dosarRutaLegacy'),
          employerRequirementsTitle: t('examinations.form.employerRequirementsTitle'),
          employerRequirementsAdd: t('examinations.form.employerRequirementsAdd'),
          employerRequirementsHelp: t('examinations.form.employerRequirementsHelp'),
          employerRequirementsOnFisaLabel: t('examinations.form.employerRequirementsOnFisaLabel'),
          employerRequirementsRemove: t('examinations.form.employerRequirementsRemove'),
          employerRequirementsPrintNote: t('examinations.form.employerRequirementsPrintNote'),
        }}
        documentsPanel={
          <DocumentsPanel
            examinationTypeCode={examination.examinationType.code}
            examinationId={examination.id}
            employeeFullName={`${examination.employee.lastName} ${examination.employee.firstName}`}
            locked={isLocked}
            isCancelled={examination.status === 'cancelled' || examination.status === 'no_show'}
            labels={{
              title: t('examinations.documentsPanel.title'),
              downloadBlank: t('examinations.documentsPanel.downloadBlank'),
              generateFilled: t('examinations.documentsPanel.generateFilled'),
              generateFilledTooltip: t('examinations.documentsPanel.generateFilledTooltip'),
              generating: t('examinations.documentsPanel.generating'),
              unsignedWarning: t('examinations.documentsPanel.unsignedWarning'),
              badgeRequired: t('examinations.documentsPanel.badgeRequired'),
              badgeOptional: t('examinations.documentsPanel.badgeOptional'),
            }}
          />
        }
        documentsSection={
          <DocumentsSection
            entityType="examination"
            entityId={examination.id}
            tenantId={user.tenantId}
            canWrite={caps.canWriteAdministrative}
            locale={locale}
          />
        }
        examinationActions={examinationActionsNode}
      />

      {/* Correction provenance, under the stepper so it reads directly below
          the Verdict step the corrections are usually made in. Renders nothing
          when the fișă has never been rectified. */}
      <AmendmentHistory
        entries={amendmentEntries}
        locale={locale}
        labels={{
          title: t('examinations.amend.historyTitle'),
          count: t('examinations.amend.historyCount'),
          by: t('examinations.amend.historyBy'),
          reason: t('examinations.amend.historyReason'),
          changedFields: t('examinations.amend.historyChangedFields'),
          empty: t('examinations.amend.historyEmpty'),
          show: t('examinations.amend.historyShow'),
          hide: t('examinations.amend.historyHide'),
        }}
      />
    </div>
    </AmendModeProvider>
  )
}
