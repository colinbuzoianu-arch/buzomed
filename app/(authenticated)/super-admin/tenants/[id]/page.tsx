import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import type { UserRole } from '@prisma/client'
import { EmptyState } from '@/components/ui/empty-state'
import { Skeleton } from '@/components/ui/skeleton'
import { requireRole } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { getLocale, getTranslator } from '@/lib/i18n'
import { writeAuditLog } from '@/lib/audit/log'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { invitableRoles } from '@/lib/permissions/invites'
import { canManageUser, ASSIGNABLE_ROLES } from '@/lib/permissions/user-admin'
import { TeamInviteSection } from '@/app/(authenticated)/team/team-invite-section'
import { UserAdminActions } from '@/app/(authenticated)/team/user-admin-actions'
import { createServiceClient } from '@/lib/supabase/admin'
import { PlatformInvoicesTab } from './platform-invoices-tab'
import { Reset2faButton } from './reset-2fa-button'
import { TenantManagementActions } from './tenant-management-actions'
import { TenantDetailsForm } from './tenant-details-form'
import { SubscriptionActions } from './subscription-actions'
import { formatDate } from '@/lib/format-date'
import { formatBillingLabel } from '@/lib/subscription'
import { Breadcrumbs } from '@/components/ui/breadcrumbs'
import { runInBackground } from '@/lib/background'

interface PageProps {
  params: Promise<{ id: string }>
}

export default async function TenantDetailPage({ params }: PageProps) {
  const actor = await requireRole('super_admin')
  const { id } = await params
  const locale = await getLocale()
  const t = getTranslator(locale)

  const tenant = await prisma.tenant.findFirst({
    where: { id, deletedAt: null },
    include: {
      users: {
        where: { deletedAt: null },
        orderBy: [{ isActive: 'desc' }, { lastLoginAt: 'desc' }],
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          roles: true,
          isActive: true,
          lastLoginAt: true,
          createdAt: true,
          authUserId: true,
          professionalTitle: true,
        },
      },
    },
    // GDPR consent + retention fields
    // (Prisma includes all scalar fields by default when using `include`,
    // but listing them explicitly makes the query intent clear)
  })

  if (!tenant) notFound()

  // Which users have a verified 2FA factor? Queried via the service-role admin
  // API (factors live in Supabase Auth, not our DB). Best-effort: if the admin
  // API is unavailable the page still renders, just without 2FA badges.
  const mfaEnabledUserIds = new Set<string>()
  await Promise.all(
    tenant.users.map(async (u) => {
      const authUserId = u.authUserId
      if (!authUserId) return
      try {
        const admin = createServiceClient()
        const { data } = await admin.auth.admin.mfa.listFactors({ userId: authUserId })
        const hasVerified = (data?.factors ?? []).some(
          (f) => f.status === 'verified' && f.factor_type === 'totp'
        )
        if (hasVerified) mfaEnabledUserIds.add(u.id)
      } catch {
        // ignore — treat as "unknown / not enabled"
      }
    })
  )

  runInBackground(
    () => writeAuditLog({
      tenantId: null,
      userId: actor.id,
      action: 'read',
      entityType: 'tenant',
      entityId: tenant.id,
      entitySummary: tenant.name,
    }),
    'audit read tenant'
  )

  // Activity metrics — moved into TenantActivityDashboard below (streams in
  // behind its own Suspense boundary; isolated from everything else on this
  // page, verified nothing else here reads these values).
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)

  const lastActive = tenant.users.reduce<Date | null>((best, u) => {
    if (!u.lastLoginAt) return best
    return best === null || u.lastLoginAt > best ? u.lastLoginAt : best
  }, null)

  const rawSubscription = await prisma.subscription.findFirst({
    where: { tenantId: tenant.id },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      status: true,
      tier: true,
      trialEndsAt: true,
      notes: true,
      billingMode: true,
      platformPricePerExam: true,
    },
  })
  const subscription = rawSubscription
    ? {
        ...rawSubscription,
        platformPricePerExam: rawSubscription.platformPricePerExam
          ? Number(rawSubscription.platformPricePerExam)
          : null,
      }
    : null

  const inviteLabels = {
    sectionTitle: t('tenantDetail.invitations.sectionTitle'),
    inviteButton: t('tenantDetail.invitations.inviteButton'),
    noPending: t('tenantDetail.invitations.noPending'),
    columnEmail: t('common.email'),
    columnRole: t('tenantDetail.invitations.columnRole'),
    columnInvitedBy: t('tenantDetail.invitations.columnInvitedBy'),
    columnExpiresAt: t('tenantDetail.invitations.columnExpiresAt'),
    columnActions: t('common.actions'),
    revokeAction: t('tenantDetail.invitations.revoke'),
    revokeConfirm: t('tenantDetail.invitations.revokeConfirm'),
    dialogTitle: t('tenantDetail.invitations.dialogTitle'),
    dialogDescription: t('tenantDetail.invitations.dialogDescription'),
    fieldEmail: t('tenantDetail.invitations.fieldEmail'),
    fieldEmailPlaceholder: t('tenantDetail.invitations.fieldEmailPlaceholder'),
    fieldName: t('tenantDetail.invitations.fieldName'),
    fieldNamePlaceholder: t('tenantDetail.invitations.fieldNamePlaceholder'),
    fieldNameOptional: t('tenantDetail.invitations.fieldNameOptional'),
    fieldRole: t('tenantDetail.invitations.fieldRole'),
    sendInvite: t('tenantDetail.invitations.sendInvite'),
    sending: t('tenantDetail.invitations.sending'),
    cancel: t('common.cancel'),
    successMessage: t('tenantDetail.invitations.successMessage'),
    errorMessage: t('tenantDetail.invitations.errorMessage'),
    errorAlreadyActive: t('tenantDetail.invitations.errorAlreadyActive'),
    errorInvalidEmail: t('tenantDetail.invitations.errorInvalidEmail'),
    rolePracticeAdmin: t('tenantDetail.invitations.rolePracticeAdmin'),
    rolePractitioner: t('tenantDetail.invitations.role_practitioner'),
    roleAssistant: t('tenantDetail.invitations.role_assistant'),
    roleCompanyHr: t('tenantDetail.invitations.role_company_hr'),
    locale,
  }

  // super_admin can now add practice_admin, practitioner, or assistant
  // accounts directly to a tenant — e.g. a Buzomed operator joining as
  // practitioner to help with a data import — and remove them again
  // afterwards via UserAdminActions below. See lib/permissions/invites.ts.
  const allowedRolesToInvite = invitableRoles(
    { roles: actor.roles, tenantId: actor.tenantId },
    tenant.id
  )

  const userAdminLabels = {
    editAction: t('team.userAdmin.edit'),
    archiveAction: t('team.userAdmin.archive'),
    archiveConfirm: t('team.userAdmin.archiveConfirm'),
    dialogTitle: t('team.userAdmin.dialogTitle'),
    dialogDescription: t('team.userAdmin.dialogDescription'),
    fieldRoles: t('team.userAdmin.fieldRoles'),
    fieldRolesHelp: t('team.userAdmin.fieldRolesHelp'),
    fieldIsActive: t('team.userAdmin.fieldIsActive'),
    fieldIsActiveHelp: t('team.userAdmin.fieldIsActiveHelp'),
    fieldProfessionalTitle: t('team.userAdmin.fieldProfessionalTitle'),
    submit: t('team.userAdmin.submit'),
    saving: t('team.userAdmin.saving'),
    archiving: t('team.userAdmin.archiving'),
    cancel: t('common.cancel'),
    successUpdated: t('team.userAdmin.successUpdated'),
    successArchived: t('team.userAdmin.successArchived'),
    errorMessage: t('team.userAdmin.errorMessage'),
    errorLastAdmin: t('team.userAdmin.errorLastAdmin'),
    rolePracticeAdmin: t('tenantDetail.invitations.role_practice_admin'),
    rolePractitioner: t('tenantDetail.invitations.role_practitioner'),
    roleAssistant: t('tenantDetail.invitations.role_assistant'),
  }

  const detailsLabels = {
    title: t('tenantDetail.details.title'),
    help: t('tenantDetail.details.help'),
    name: t('tenantDetail.details.name'),
    legalName: t('tenantDetail.details.legalName'),
    cui: t('createTenant.cuiLabel'),
    regCom: t('createTenant.registrationLabel'),
    email: t('common.email'),
    phone: t('common.phone'),
    addressLine1: t('tenantDetail.address.addressLine1'),
    addressLine2: t('tenantDetail.address.addressLine2'),
    city: t('tenantDetail.address.city'),
    county: t('tenantDetail.address.county'),
    postalCode: t('tenantDetail.address.postalCode'),
    save: t('tenantDetail.details.save'),
    saving: t('tenantDetail.address.saving'),
    success: t('tenantDetail.details.success'),
    error: t('tenantDetail.details.error'),
    anafFound: t('tenantDetail.details.anafFound'),
    anafInactive: t('tenantDetail.details.anafInactive'),
  }

  return (
    <div className="space-y-8">
      <Breadcrumbs items={[{ label: t('nav.superAdmin'), href: '/super-admin' }, { label: tenant.name }]} />

      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold flex items-center gap-3">
            {tenant.name}
            {tenant.isDemo && (
              <span className="inline-block px-2 py-0.5 text-sm rounded bg-violet-100 text-violet-700 border border-violet-200 dark:bg-violet-950 dark:text-violet-300">
                demo
              </span>
            )}
          </h1>
          <p className="text-muted-foreground mt-1">
            {tenant.legalName || tenant.slug}
          </p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <span className="text-sm text-muted-foreground">
            {formatBillingLabel(subscription)}
          </span>
          <span
            className={`inline-flex items-center gap-1.5 text-sm ${
              tenant.subscriptionStatus === 'active'
                ? 'text-green-700'
                : 'text-muted-foreground'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                tenant.subscriptionStatus === 'active'
                  ? 'bg-green-600'
                  : 'bg-gray-400'
              }`}
            />
            {tenant.subscriptionStatus}
          </span>
          {tenant.subscriptionStatus !== 'active' && (
            <span className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] font-medium ${
              tenant.subscriptionStatus === 'suspended'
                ? 'border-amber-200/70 bg-amber-50/70 text-amber-900'
                : 'border-red-200/70 bg-red-50/70 text-red-900'
            }`}>
              <span className={`h-1.5 w-1.5 rounded-full ${
                tenant.subscriptionStatus === 'suspended' ? 'bg-amber-500' : 'bg-red-500'
              }`} aria-hidden />
              {tenant.subscriptionStatus === 'suspended' ? 'Suspendat' : 'Anulat'}
            </span>
          )}
        </div>
      </div>

      {/* Activity dashboard */}
      <section className="space-y-4">
        <h2 className="text-xl font-semibold">{t('tenantDetail.activityTitle')}</h2>
        <Suspense fallback={<ActivityDashboardSkeleton />}>
          <TenantActivityDashboard
            tenantId={tenant.id}
            lastActive={lastActive}
            sevenDaysAgo={sevenDaysAgo}
            locale={locale}
            t={t}
          />
        </Suspense>
      </section>

      {/* Cabinet details — fully editable (identity + address). Address
          fields also write the primary Location so the change reaches the
          fișă de aptitudine; a CUI triggers ANAF autofill. */}
      <div className="space-y-2">
        <TenantDetailsForm
          tenantId={tenant.id}
          labels={detailsLabels}
          current={{
            name: tenant.name,
            legalName: tenant.legalName,
            cui: tenant.cui,
            registrationNumber: tenant.registrationNumber,
            email: tenant.email,
            phone: tenant.phone,
            addressLine1: tenant.addressLine1,
            addressLine2: tenant.addressLine2,
            city: tenant.city,
            county: tenant.county,
            postalCode: tenant.postalCode,
          }}
        />
        <p className="text-xs text-muted-foreground px-1">
          {t('common.createdAt')}: {formatDate(tenant.createdAt, 'medium', locale === 'ro' ? 'ro' : 'en')}
        </p>
      </div>

      {/* GDPR compliance status */}
      <section className="space-y-3">
        <h2 className="text-[11px] font-medium uppercase tracking-[0.1em] text-muted-foreground">
          Conformitate GDPR
        </h2>
        <div className="rounded-lg border bg-card divide-y">
          {(
            [
              {
                label: 'Termeni și condiții',
                accepted: tenant.termsAcceptedAt,
                version: tenant.termsVersion,
                by: null,
              },
              {
                label: 'Politică confidențialitate',
                accepted: tenant.privacyAcceptedAt,
                version: tenant.privacyVersion,
                by: null,
              },
              {
                label: 'Acord prelucrare date (DPA)',
                accepted: tenant.dpaAcceptedAt,
                version: null,
                by: tenant.dpaAcceptedBy,
              },
            ] as Array<{ label: string; accepted: Date | null; version: string | null; by: string | null }>
          ).map(item => (
            <div key={item.label} className="flex items-center justify-between px-4 py-3 gap-4">
              <span className="text-sm text-foreground">{item.label}</span>
              <div className="text-right">
                {item.accepted ? (
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-green-700">
                    <span className="h-1.5 w-1.5 rounded-full bg-green-600" />
                    Acceptat {formatDate(item.accepted, 'medium', locale === 'ro' ? 'ro' : 'en')}
                    {item.version && <span className="text-muted-foreground"> · v{item.version}</span>}
                    {item.by && <span className="text-muted-foreground"> · {item.by}</span>}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-destructive">
                    <span className="h-1.5 w-1.5 rounded-full bg-destructive" />
                    Neacceptat
                  </span>
                )}
              </div>
            </div>
          ))}
          <div className="flex items-center justify-between px-4 py-3 gap-4">
            <span className="text-sm text-foreground">Retenție date</span>
            <span className="text-sm tabular-nums text-muted-foreground">
              {tenant.dataRetentionYears} ani
            </span>
          </div>
        </div>
      </section>

      {/* Subscription management */}
      <section className="space-y-3">
        <h2 className="text-[11px] font-medium uppercase tracking-[0.1em] text-muted-foreground">
          Abonament
        </h2>
        <SubscriptionActions
          tenantId={tenant.id}
          tenantName={tenant.name}
          subscription={subscription}
        />
      </section>

      {/* Members with last-seen */}
      <section className="space-y-3">
        <h2 className="text-xl font-semibold">
          {t('tenantDetail.membersSectionTitle')}{' '}
          <span className="text-muted-foreground font-normal text-base">
            ({tenant.users.length})
          </span>
        </h2>

        {tenant.users.length === 0 ? (
          <EmptyState
            illustration="team"
            title={t('team.emptyTitle')}
            description={t('team.emptyDescription')}
          />
        ) : (
          <div className="border rounded-lg">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('common.name')}</TableHead>
                  <TableHead>{t('common.email')}</TableHead>
                  <TableHead>{t('tenantDetail.membersTable.roles')}</TableHead>
                  <TableHead>{t('tenantDetail.membersTable.accountStatus')}</TableHead>
                  <TableHead>{t('account.security.twoFactorColumn')}</TableHead>
                  <TableHead>{t('tenantDetail.membersTable.lastSeen')}</TableHead>
                  <TableHead className="text-right">
                    {t('common.actions')}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tenant.users.map((user) => {
                  const isActivated = user.authUserId !== null
                  const isRecentlyActive =
                    user.lastLoginAt && user.lastLoginAt > sevenDaysAgo
                  return (
                    <TableRow key={user.id}>
                      <TableCell className="font-medium">
                        {user.firstName} {user.lastName}
                      </TableCell>
                      <TableCell className="text-muted-foreground text-sm">
                        {user.email}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {user.roles.map((role) => (
                            <span
                              key={role}
                              className="inline-block px-2 py-0.5 text-xs rounded bg-secondary text-secondary-foreground"
                            >
                              {t(`tenantDetail.invitations.role_${role}`)}
                            </span>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell>
                        <span
                          className={`inline-flex items-center gap-1.5 text-sm ${
                            isActivated ? 'text-green-700' : 'text-amber-700'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              isActivated ? 'bg-green-600' : 'bg-amber-500'
                            }`}
                          />
                          {isActivated
                            ? t('tenantDetail.membersTable.activated')
                            : t('tenantDetail.membersTable.pending')}
                        </span>
                      </TableCell>
                      <TableCell>
                        {(() => {
                          const hasMfa = mfaEnabledUserIds.has(user.id)
                          return (
                            <div className="flex flex-col items-start gap-1">
                              <span
                                className={`inline-flex items-center gap-1.5 text-sm ${
                                  hasMfa ? 'text-green-700' : 'text-muted-foreground'
                                }`}
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${
                                    hasMfa ? 'bg-green-600' : 'bg-muted-foreground/40'
                                  }`}
                                />
                                {hasMfa
                                  ? t('account.security.twoFactorOn')
                                  : t('account.security.twoFactorOff')}
                              </span>
                              {hasMfa && (
                                <Reset2faButton
                                  userId={user.id}
                                  userDisplayName={`${user.firstName} ${user.lastName}`}
                                  labels={{
                                    resetButton: t('account.security.resetButton'),
                                    confirm: t('account.security.resetConfirm'),
                                    success: t('account.security.resetSuccess'),
                                    error: t('account.security.resetError'),
                                    resetting: t('account.security.resetting'),
                                  }}
                                />
                              )}
                            </div>
                          )
                        })()}
                      </TableCell>
                      <TableCell>
                        {user.lastLoginAt ? (
                          <span
                            className={`text-sm ${
                              isRecentlyActive ? 'text-green-700' : 'text-muted-foreground'
                            }`}
                          >
                            {formatDate(user.lastLoginAt, 'datetime', locale === 'ro' ? 'ro' : 'en')}
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground italic">
                            {t('superAdmin.tenantsTable.neverActive')}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {(() => {
                          const check = canManageUser(
                            { id: actor.id, roles: actor.roles, tenantId: actor.tenantId },
                            { id: user.id, roles: user.roles, tenantId: tenant.id }
                          )
                          if (!check.allowed) {
                            return (
                              <span className="text-xs text-muted-foreground">
                                —
                              </span>
                            )
                          }
                          return (
                            <UserAdminActions
                              userId={user.id}
                              userDisplayName={`${user.firstName} ${user.lastName}`}
                              currentRoles={user.roles}
                              currentIsActive={user.isActive}
                              currentProfessionalTitle={
                                user.professionalTitle ?? ''
                              }
                              assignableRoles={ASSIGNABLE_ROLES}
                              labels={userAdminLabels}
                            />
                          )
                        })()}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <Suspense fallback={<InviteSectionSkeleton />}>
        <PendingInvitationsLoader
          tenantId={tenant.id}
          tenantName={tenant.name}
          allowedRoles={allowedRolesToInvite}
          labels={inviteLabels}
        />
      </Suspense>

      {/* Facturare platformă */}
      <section className="space-y-4">
        <h2 className="text-[13px] font-medium uppercase tracking-[0.08em] text-[hsl(var(--text-muted))]">
          Facturare platformă
        </h2>
        <PlatformInvoicesTab tenantId={tenant.id} tenantName={tenant.name} />
      </section>

      {/* Management cabinet — acțiuni administrative */}
      <TenantManagementActions
        tenantId={tenant.id}
        tenantName={tenant.name}
        currentStatus={tenant.subscriptionStatus}
      />
    </div>
  )
}

function ActivityCard({
  label,
  value,
  sub,
  tone = 'default',
}: {
  label: string
  value: string
  sub?: string
  tone?: 'default' | 'success' | 'destructive'
}) {
  return (
    <div
      className={`border rounded-lg p-4 ${
        tone === 'destructive' ? 'border-destructive bg-destructive/5' : ''
      }`}
    >
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div
        className={`text-xl font-bold mt-1 ${
          tone === 'destructive' ? 'text-destructive' : tone === 'success' ? 'text-green-700' : ''
        }`}
      >
        {value}
      </div>
      {sub && (
        <div className="text-xs text-muted-foreground mt-0.5">{sub}</div>
      )}
    </div>
  )
}

function ActivityDashboardSkeleton() {
  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-20 rounded-lg" />
        ))}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mt-3">
        {[1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-20 rounded-lg" />
        ))}
      </div>
    </>
  )
}

// Isolated from everything else on the page — nothing outside this section
// (tenant info, GDPR section, SubscriptionActions, members table, invite
// section, PlatformInvoicesTab) reads any of these values.
async function TenantActivityDashboard({
  tenantId,
  lastActive,
  sevenDaysAgo,
  locale,
  t,
}: {
  tenantId: string
  lastActive: Date | null
  sevenDaysAgo: Date
  locale: 'ro' | 'en'
  t: (key: string) => string
}) {
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)

  const [
    totalExaminations,
    examsThisMonth,
    examsThisWeek,
    signedThisMonth,
    totalEmployees,
    totalCompanies,
    recallCounts,
  ] = await Promise.all([
    prisma.examination.count({
      where: { tenantId, deletedAt: null },
    }),
    prisma.examination.count({
      where: { tenantId, deletedAt: null, createdAt: { gte: thirtyDaysAgo } },
    }),
    prisma.examination.count({
      where: { tenantId, deletedAt: null, createdAt: { gte: sevenDaysAgo } },
    }),
    prisma.examination.count({
      where: { tenantId, deletedAt: null, signedAt: { gte: thirtyDaysAgo } },
    }),
    prisma.employee.count({
      where: { tenantId, deletedAt: null, archivedAt: null },
    }),
    prisma.company.count({
      where: { tenantId, deletedAt: null },
    }),
    // Single groupBy instead of two counts differing only by status.
    prisma.recall.groupBy({
      by: ['status'],
      where: { tenantId, deletedAt: null, status: { in: ['overdue', 'pending'] } },
      _count: true,
    }),
  ])
  const overdueRecalls = recallCounts.find((c) => c.status === 'overdue')?._count ?? 0
  const pendingRecalls = recallCounts.find((c) => c.status === 'pending')?._count ?? 0

  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <ActivityCard
          label={t('tenantDetail.activity.totalExams')}
          value={String(totalExaminations)}
        />
        <ActivityCard
          label={t('tenantDetail.activity.examsThisMonth')}
          value={String(examsThisMonth)}
          sub={`${examsThisWeek} ${t('tenantDetail.activity.thisWeek')}`}
        />
        <ActivityCard
          label={t('tenantDetail.activity.signedThisMonth')}
          value={String(signedThisMonth)}
        />
        <ActivityCard
          label={t('tenantDetail.activity.overdueRecalls')}
          value={String(overdueRecalls)}
          tone={overdueRecalls > 0 ? 'destructive' : 'default'}
          sub={`${pendingRecalls} ${t('tenantDetail.activity.pending')}`}
        />
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mt-3">
        <ActivityCard
          label={t('tenantDetail.activity.employees')}
          value={String(totalEmployees)}
        />
        <ActivityCard
          label={t('tenantDetail.activity.companies')}
          value={String(totalCompanies)}
        />
        <ActivityCard
          label={t('tenantDetail.activity.lastActive')}
          value={lastActive ? formatDate(lastActive, 'datetime', locale === 'ro' ? 'ro' : 'en') : '—'}
          tone={
            lastActive && lastActive > sevenDaysAgo
              ? 'success'
              : 'default'
          }
        />
      </div>
    </>
  )
}

function InviteSectionSkeleton() {
  return (
    <div className="space-y-3">
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-24 rounded-lg" />
    </div>
  )
}

// Sequential/isolated in the original page — feeds only TeamInviteSection's
// initial prop, nothing else reads pendingInvitations.
//
// Reuses the /team invite section rather than duplicating it: super_admin
// now picks a role (practice_admin, practitioner, or assistant — see
// invitableRoles) the same way a practice_admin does on /team. `companies`
// is always empty here because company_hr isn't in allowedRoles for
// super_admin, so the per-company picker it would gate never renders.
async function PendingInvitationsLoader({
  tenantId,
  tenantName,
  allowedRoles,
  labels,
}: {
  tenantId: string
  tenantName: string
  allowedRoles: UserRole[]
  labels: React.ComponentProps<typeof TeamInviteSection>['labels']
}) {
  const now = new Date()
  const pendingInvitations = await prisma.invitation.findMany({
    where: {
      tenantId,
      acceptedAt: null,
      revokedAt: null,
      expiresAt: { gt: now },
    },
    orderBy: { createdAt: 'desc' },
    include: {
      invitedBy: { select: { firstName: true, lastName: true } },
    },
  })

  return (
    <TeamInviteSection
      tenantId={tenantId}
      tenantName={tenantName}
      allowedRoles={allowedRoles}
      labels={labels}
      companies={[]}
      initialPendingInvitations={pendingInvitations.map((inv) => ({
        id: inv.id,
        email: inv.email,
        role: inv.role,
        invitedByName: `${inv.invitedBy.firstName} ${inv.invitedBy.lastName}`,
        expiresAt: inv.expiresAt.toISOString(),
      }))}
    />
  )
}
