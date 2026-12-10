'use client'

import { ChevronDown } from 'lucide-react'
import { useState } from 'react'
import { examinationFieldLabel } from '@/lib/examinations/field-labels'

/**
 * „Istoric corecturi" — the provenance of a rectified fișă.
 *
 * Collapsed by default: on a fișă that was corrected once for a typo, this is
 * reference material, not something the practitioner needs in their way. But
 * it is on the examination page rather than buried in the audit log, because
 * „what did this document say before" is a clinical and legal question the
 * cabinet will be asked years later, by someone who has no audit-log access.
 *
 * Values are rendered as they were stored (ISO dates are reformatted, JSON
 * sub-objects are listed key by key). No attempt is made to translate stored
 * clinical values — showing the raw stored text is the honest thing for a
 * provenance record, and a prettified guess could misrepresent it.
 */

export interface AmendmentHistoryEntry {
  id: string
  createdAt: string
  authorName: string
  reasonLabel: string
  reasonText: string | null
  /** `{ field: { before, after } }` as stored by POST /amend. */
  changes: Record<string, { before: unknown; after: unknown }>
}

export interface AmendmentHistoryLabels {
  title: string
  count: string
  by: string
  reason: string
  changedFields: string
  empty: string
  show: string
  hide: string
}

interface Props {
  entries: AmendmentHistoryEntry[]
  locale: string
  labels: AmendmentHistoryLabels
}

/** ISO timestamps/dates become local dates; everything else stays verbatim. */
function renderValue(value: unknown, locale: string): string {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'boolean') return value ? '✓' : '✗'
  if (typeof value === 'string') {
    if (/^\d{4}-\d{2}-\d{2}(T|$)/.test(value)) {
      const d = new Date(value)
      if (!Number.isNaN(d.getTime())) {
        return d.toLocaleDateString(locale === 'en' ? 'en-GB' : 'ro-RO', {
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
        })
      }
    }
    return value
  }
  if (Array.isArray(value)) {
    return value.length === 0 ? '—' : value.map((v) => renderValue(v, locale)).join(', ')
  }
  return JSON.stringify(value)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function ChangeRow({
  field,
  change,
  locale,
}: {
  field: string
  change: { before: unknown; after: unknown }
  locale: string
}) {
  const label = examinationFieldLabel(field, locale)

  // JSONB fields are stored narrowed to the keys that differ (see
  // lib/examinations/amendment-diff), so each key gets its own before → after
  // line rather than two dumps of the whole form.
  if (isPlainObject(change.before) || isPlainObject(change.after)) {
    const before = isPlainObject(change.before) ? change.before : {}
    const after = isPlainObject(change.after) ? change.after : {}
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
    return (
      <li className="space-y-0.5">
        <span className="font-medium">{label}</span>
        <ul className="ml-4 space-y-0.5">
          {keys.map((key) => (
            <li key={key} className="text-muted-foreground">
              <span className="font-mono text-[11px]">{key}</span>:{' '}
              <span className="line-through">{renderValue(before[key], locale)}</span>
              {' → '}
              <span className="text-foreground">{renderValue(after[key], locale)}</span>
            </li>
          ))}
        </ul>
      </li>
    )
  }

  return (
    <li>
      <span className="font-medium">{label}</span>:{' '}
      <span className="text-muted-foreground line-through">
        {renderValue(change.before, locale)}
      </span>
      {' → '}
      <span>{renderValue(change.after, locale)}</span>
    </li>
  )
}

export function AmendmentHistory({ entries, locale, labels }: Props) {
  const [open, setOpen] = useState(false)
  if (entries.length === 0) return null

  const intlLocale = locale === 'en' ? 'en-GB' : 'ro-RO'

  return (
    <section className="rounded-lg border border-amber-200 bg-amber-50/40 dark:border-amber-900 dark:bg-amber-950/20">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
      >
        <span className="font-semibold text-amber-900 dark:text-amber-200">
          {labels.title}{' '}
          <span className="font-normal text-amber-900/70 dark:text-amber-200/70">
            ({labels.count.replace('{count}', String(entries.length))})
          </span>
        </span>
        <span className="flex items-center gap-1 text-xs text-amber-900/70 dark:text-amber-200/70">
          {open ? labels.hide : labels.show}
          <ChevronDown className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`} />
        </span>
      </button>

      {open && (
        <ol className="space-y-4 border-t border-amber-200 px-4 py-3 dark:border-amber-900">
          {entries.map((entry) => (
            <li key={entry.id} className="space-y-1 text-sm">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium">
                  {new Date(entry.createdAt).toLocaleString(intlLocale, {
                    day: '2-digit',
                    month: '2-digit',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
                <span className="text-muted-foreground">
                  {labels.by} {entry.authorName}
                </span>
              </div>
              <p>
                <span className="text-muted-foreground">{labels.reason}: </span>
                {entry.reasonLabel}
                {entry.reasonText ? ` — ${entry.reasonText}` : ''}
              </p>
              <div>
                <p className="text-muted-foreground">{labels.changedFields}:</p>
                <ul className="ml-4 list-disc space-y-1">
                  {Object.entries(entry.changes).map(([field, change]) => (
                    <ChangeRow key={field} field={field} change={change} locale={locale} />
                  ))}
                </ul>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
