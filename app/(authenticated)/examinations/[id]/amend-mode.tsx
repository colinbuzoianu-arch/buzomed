'use client'

import { Pencil } from 'lucide-react'
import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import {
  AMENDMENT_REASONS,
  type AmendmentReasonCode,
  amendmentReasonTextRequired,
  MAX_AMEND_REASON_LENGTH,
  MIN_AMEND_REASON_LENGTH,
} from '@/lib/examinations/amendment-reasons'

/**
 * Rectification mode for a signed fișă de aptitudine — the client-side half.
 *
 * Why a context rather than local state in the stepper: the doctors asked for
 * the „Corectează fișa" button in the Verdict step (where they are when they
 * notice the mistake), and it also has to be findable from the page header
 * next to „Vezi fișa" / „Retrage fișa". Those two live on opposite sides of a
 * server component, so the mode they both switch on cannot be owned by either.
 * The provider wraps the whole examination page; the two buttons and the
 * stepper are its consumers, and there is exactly one dialog.
 *
 * `useAmendMode()` returns null outside a provider. That is the normal case for
 * the public sandbox demo, which reuses ExaminationStepper without this wrapper
 * and therefore shows no rectification affordances at all.
 */

export interface AmendLabels {
  button: string
  dialogTitle: string
  dialogIntro: string
  dialogRevokeHint: string
  dialogRevokeLink: string
  reasonLabel: string
  reasonRequired: string
  detailsLabel: string
  detailsRequired: string
  detailsTooShort: string
  continue: string
  cancel: string
  reasons: Record<string, string>
  reasonPlaceholders: Record<string, string>
  // Banner + save, used by the stepper.
  bannerTitle: string
  bannerReason: string
  save: string
  saving: string
  exit: string
  savedToast: string
  error: string
  unsavedWarning: string
}

/** The confirmed reason a rectification is being made under. */
export interface AmendSession {
  reasonCode: AmendmentReasonCode
  reasonText: string | null
  /** Human label of the chosen reason, for the banner. */
  reasonLabel: string
}

interface AmendModeValue {
  examinationId: string
  canAmend: boolean
  /** Non-null while the practitioner is editing a signed fișă. */
  session: AmendSession | null
  openDialog: () => void
  /** Leave rectification mode (nothing is sent). */
  exit: () => void
  /** Formatted signing date, shown in the banner. */
  signedAtLabel: string
  labels: AmendLabels
}

const AmendModeContext = createContext<AmendModeValue | null>(null)

export function useAmendMode(): AmendModeValue | null {
  return useContext(AmendModeContext)
}

interface ProviderProps {
  examinationId: string
  /** Signed, not revoked, not cancelled, and the user has clinical write. */
  canAmend: boolean
  signedAtLabel: string
  labels: AmendLabels
  /** Anchor of the page-header action row, for the „retrage fișa" pointer. */
  revokeAnchor?: string
  children: ReactNode
}

export function AmendModeProvider({
  examinationId,
  canAmend,
  signedAtLabel,
  labels,
  revokeAnchor,
  children,
}: ProviderProps) {
  const [dialogOpen, setDialogOpen] = useState(false)
  const [session, setSession] = useState<AmendSession | null>(null)

  const openDialog = useCallback(() => setDialogOpen(true), [])
  const exit = useCallback(() => setSession(null), [])

  const value = useMemo<AmendModeValue>(
    () => ({ examinationId, canAmend, session, openDialog, exit, signedAtLabel, labels }),
    [examinationId, canAmend, session, openDialog, exit, signedAtLabel, labels]
  )

  return (
    <AmendModeContext.Provider value={value}>
      {children}
      {canAmend && (
        <AmendReasonDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          labels={labels}
          revokeAnchor={revokeAnchor}
          onConfirm={(next) => {
            setSession(next)
            setDialogOpen(false)
          }}
        />
      )}
    </AmendModeContext.Provider>
  )
}

/**
 * „Corectează fișa". Rendered in two places (page header and Verdict step);
 * both open the provider's single dialog. Hidden once rectification mode is
 * already on — the banner is the control from then on.
 */
export function AmendFisaButton({
  size = 'default',
  className,
}: {
  size?: 'default' | 'sm'
  className?: string
}) {
  const amend = useAmendMode()
  if (!amend?.canAmend || amend.session) return null
  return (
    <Button
      type="button"
      variant="outline"
      size={size}
      className={className}
      onClick={amend.openDialog}
    >
      <Pencil className="h-4 w-4" />
      {amend.labels.button}
    </Button>
  )
}

/**
 * The confirmation step. Deliberately a real dialog with a mandatory,
 * pre-selected-by-nothing reason list: correcting an issued medical
 * certificate should take a deliberate decision, and the reason has to be
 * chosen before the fields unlock, not asked for afterwards when the
 * practitioner has already moved on.
 */
function AmendReasonDialog({
  open,
  onOpenChange,
  labels,
  revokeAnchor,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (next: boolean) => void
  labels: AmendLabels
  revokeAnchor?: string
  onConfirm: (session: AmendSession) => void
}) {
  // No default: an unchosen reason must be visibly unchosen.
  const [reasonCode, setReasonCode] = useState<AmendmentReasonCode | null>(null)
  const [details, setDetails] = useState('')

  const trimmed = details.trim()
  const detailsRequired = reasonCode ? amendmentReasonTextRequired(reasonCode) : false
  const detailsTooShort = detailsRequired && trimmed.length < MIN_AMEND_REASON_LENGTH
  const detailsTooLong = trimmed.length > MAX_AMEND_REASON_LENGTH
  const valid = reasonCode !== null && !detailsTooShort && !detailsTooLong

  function reset() {
    setReasonCode(null)
    setDetails('')
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset()
        onOpenChange(next)
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{labels.dialogTitle}</DialogTitle>
          <DialogDescription>{labels.dialogIntro}</DialogDescription>
        </DialogHeader>

        {/* When the verdict is wrong on the merits, rectification is the wrong
            tool — point at withdrawal instead of letting the practitioner
            discover that after the fact. */}
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
          {labels.dialogRevokeHint}
          {revokeAnchor && (
            <>
              {' '}
              <a
                href={`#${revokeAnchor}`}
                className="font-medium underline"
                onClick={() => {
                  reset()
                  onOpenChange(false)
                }}
              >
                {labels.dialogRevokeLink}
              </a>
            </>
          )}
        </p>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{labels.reasonLabel}</legend>
          {AMENDMENT_REASONS.map((reason) => (
            <label
              key={reason.code}
              className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm ${
                reasonCode === reason.code ? 'border-primary bg-primary/5' : 'border-input'
              }`}
            >
              <input
                type="radio"
                name="amend-reason"
                value={reason.code}
                checked={reasonCode === reason.code}
                onChange={() => setReasonCode(reason.code)}
              />
              <span>{labels.reasons[reason.code] ?? reason.code}</span>
            </label>
          ))}
          {reasonCode === null && (
            <p className="text-xs text-muted-foreground">{labels.reasonRequired}</p>
          )}
        </fieldset>

        <div className="space-y-1">
          <Label htmlFor="amend-details">
            {labels.detailsLabel}
            {detailsRequired && <span className="text-destructive"> *</span>}
          </Label>
          <textarea
            id="amend-details"
            rows={3}
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            placeholder={
              reasonCode
                ? (labels.reasonPlaceholders[reasonCode] ?? '')
                : labels.reasonPlaceholders.other
            }
            className="w-full rounded-md border bg-background px-3 py-2 text-sm"
          />
          {detailsRequired && (
            <p className="text-xs text-muted-foreground">{labels.detailsRequired}</p>
          )}
          {detailsTooShort && trimmed.length > 0 && (
            <p className="text-xs text-destructive">{labels.detailsTooShort}</p>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              reset()
              onOpenChange(false)
            }}
          >
            {labels.cancel}
          </Button>
          <Button
            type="button"
            disabled={!valid}
            onClick={() => {
              if (!reasonCode) return
              onConfirm({
                reasonCode,
                reasonText: trimmed === '' ? null : trimmed,
                reasonLabel: labels.reasons[reasonCode] ?? reasonCode,
              })
              reset()
            }}
          >
            {labels.continue}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
