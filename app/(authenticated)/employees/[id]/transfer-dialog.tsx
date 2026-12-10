'use client'

/**
 * "Transferă la altă firmă" — the one-step move of an employee to another
 * client company.
 *
 * Before this existed the move took two separate actions (edit the employee's
 * company, then assign a workplace), and doing them in the wrong order hit the
 * `company_mismatch` guard. Worse, neither step touched the employee's open
 * recalls, so the old employer kept receiving due-date emails about a worker
 * who had left. This dialog posts once to /api/employees/[id]/transfer, which
 * does the whole move in a single transaction.
 *
 * The summary line is deliberate: a practitioner needs to see, before
 * confirming, both what moves (the person) and what does not (the medical
 * history).
 */

import { ArrowRightLeft } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useMemo, useState, useTransition } from 'react'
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

export interface TransferCompanyOption {
  id: string
  name: string
  cui: string | null
  workplaces: Array<{ id: string; name: string; department: string | null }>
}

export interface TransferLabels {
  button: string
  dialogTitle: string
  dialogDescription: string
  companyLabel: string
  companySearchPlaceholder: string
  companyPlaceholder: string
  companyNoResults: string
  workplaceLabel: string
  workplacePlaceholder: string
  workplaceNone: string
  workplaceOptionalHint: string
  dateLabel: string
  notesLabel: string
  hiringExamLabel: string
  hiringExamHint: string
  summaryPrefix: string
  summaryHistoryKept: string
  recallsMovedHint: string
  recallsCancelledHint: string
  submit: string
  submitting: string
  cancel: string
  errorMessage: string
  successToast: string
}

interface Props {
  employeeId: string
  employeeName: string
  /** Null when the employee is not attached to any company yet. */
  currentCompanyId: string | null
  currentCompanyName: string | null
  /** YYYY-MM-DD, the earliest date the transfer may carry. */
  currentAssignmentStart: string | null
  companies: TransferCompanyOption[]
  labels: TransferLabels
}

/** Today in local time as YYYY-MM-DD, for the date input's default and max. */
function todayIso(): string {
  const now = new Date()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${m}-${d}`
}

export function TransferEmployeeDialog({
  employeeId,
  employeeName,
  currentCompanyId,
  currentCompanyName,
  currentAssignmentStart,
  companies,
  labels,
}: Props) {
  const router = useRouter()
  const [, startTransition] = useTransition()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [toCompanyId, setToCompanyId] = useState('')
  const [toWorkplaceId, setToWorkplaceId] = useState('')
  const [transferDate, setTransferDate] = useState(todayIso())
  const [notes, setNotes] = useState('')
  const [requireHiringExam, setRequireHiringExam] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // The employee's own company can never be the destination, so it is not
  // offered at all — a disabled option the user has to understand is worse
  // than one that simply is not there.
  const selectable = useMemo(
    () => companies.filter((c) => c.id !== currentCompanyId),
    [companies, currentCompanyId]
  )

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return selectable
    return selectable.filter(
      (c) => c.name.toLowerCase().includes(q) || (c.cui ?? '').toLowerCase().includes(q)
    )
  }, [selectable, search])

  const chosen = selectable.find((c) => c.id === toCompanyId) ?? null
  const workplaces = chosen?.workplaces ?? []

  function reset() {
    setSearch('')
    setToCompanyId('')
    setToWorkplaceId('')
    setTransferDate(todayIso())
    setNotes('')
    setRequireHiringExam(true)
    setError(null)
  }

  function onOpenChange(next: boolean) {
    setOpen(next)
    if (next) reset()
    else setError(null)
  }

  async function handleSubmit() {
    if (!toCompanyId || !transferDate) return
    setSubmitting(true)
    setError(null)
    try {
      const response = await fetch(`/api/employees/${employeeId}/transfer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          toCompanyId,
          toWorkplaceId: toWorkplaceId || null,
          transferDate,
          notes: notes.trim() || null,
          requireHiringExam,
        }),
      })
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        const issues = (data.issues as string[] | undefined)?.join('; ')
        setError(issues || data.message || data.error || labels.errorMessage)
        setSubmitting(false)
        return
      }
      setOpen(false)
      startTransition(() => {
        router.refresh()
      })
    } catch (err) {
      console.error('Transfer failed', err)
      setError(labels.errorMessage)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <>
      <Button variant="outline" onClick={() => onOpenChange(true)}>
        <ArrowRightLeft className="h-4 w-4" />
        {labels.button}
      </Button>

      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{labels.dialogTitle}</DialogTitle>
            <DialogDescription>{labels.dialogDescription}</DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            {/* ── Destination company, with search ── */}
            <div className="space-y-2">
              <Label htmlFor="transferCompanySearch">{labels.companyLabel}</Label>
              <input
                id="transferCompanySearch"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={labels.companySearchPlaceholder}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
              <select
                id="transferCompanyId"
                value={toCompanyId}
                onChange={(e) => {
                  setToCompanyId(e.target.value)
                  // The old workplace belongs to the old company; never carry
                  // it across a company change.
                  setToWorkplaceId('')
                }}
                size={filtered.length > 6 ? 6 : undefined}
                className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              >
                <option value="">{labels.companyPlaceholder}</option>
                {filtered.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.cui ? ` (${c.cui})` : ''}
                  </option>
                ))}
              </select>
              {filtered.length === 0 && (
                <p className="text-xs text-muted-foreground">{labels.companyNoResults}</p>
              )}
            </div>

            {/* ── Workplace at the destination, optional ── */}
            <div className="space-y-2">
              <Label htmlFor="transferWorkplaceId">{labels.workplaceLabel}</Label>
              <select
                id="transferWorkplaceId"
                value={toWorkplaceId}
                onChange={(e) => setToWorkplaceId(e.target.value)}
                disabled={!chosen || workplaces.length === 0}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm disabled:opacity-50"
              >
                <option value="">
                  {chosen && workplaces.length === 0
                    ? labels.workplaceNone
                    : labels.workplacePlaceholder}
                </option>
                {workplaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                    {w.department ? ` (${w.department})` : ''}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">{labels.workplaceOptionalHint}</p>
            </div>

            {/* ── Effective date ── */}
            <div className="space-y-2">
              <Label htmlFor="transferDate">{labels.dateLabel}</Label>
              <input
                id="transferDate"
                type="date"
                value={transferDate}
                max={todayIso()}
                min={currentAssignmentStart ?? undefined}
                onChange={(e) => setTransferDate(e.target.value)}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>

            {/* ── Hiring examination at the new employer ── */}
            <div className="space-y-1 rounded-md border border-input p-3">
              <label
                htmlFor="requireHiringExam"
                className="flex items-start gap-2 text-sm font-medium"
              >
                <input
                  id="requireHiringExam"
                  type="checkbox"
                  checked={requireHiringExam}
                  onChange={(e) => setRequireHiringExam(e.target.checked)}
                  className="mt-0.5"
                />
                <span>{labels.hiringExamLabel}</span>
              </label>
              <p className="pl-6 text-xs text-muted-foreground">{labels.hiringExamHint}</p>
            </div>

            {/* ── Notes ── */}
            <div className="space-y-2">
              <Label htmlFor="transferNotes">{labels.notesLabel}</Label>
              <textarea
                id="transferNotes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                maxLength={2000}
                className="flex min-h-[70px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>

            {/* ── Summary: what moves, and what does not ── */}
            {chosen && (
              <div className="rounded-md border border-indigo-200 bg-indigo-50 p-3 text-sm dark:border-indigo-900 dark:bg-indigo-950/30">
                <p className="font-medium">
                  {labels.summaryPrefix
                    .replace('{name}', employeeName)
                    .replace('{from}', currentCompanyName ?? '—')
                    .replace('{to}', chosen.name)}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">{labels.summaryHistoryKept}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {requireHiringExam && toWorkplaceId
                    ? labels.recallsCancelledHint
                    : labels.recallsMovedHint}
                </p>
              </div>
            )}

            {error && (
              <div className="rounded-md border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive">
                {error}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {labels.cancel}
            </Button>
            <Button
              type="button"
              onClick={handleSubmit}
              disabled={submitting || !toCompanyId || !transferDate}
            >
              {submitting ? labels.submitting : labels.submit}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
