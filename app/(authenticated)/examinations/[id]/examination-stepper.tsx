'use client'

import type { ExaminationVerdict } from '@prisma/client'
import {
  Check,
  ClipboardList,
  FileText,
  Gavel,
  HeartPulse,
  Pencil,
  Printer,
  Stethoscope,
  X,
} from 'lucide-react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from 'react'
import { ExaminationHistorySummary } from '@/components/ai/ExaminationHistorySummary'
import { InvestigationRecommender } from '@/components/ai/InvestigationRecommender'
import { Button } from '@/components/ui/button'
import { useExaminationPrefill } from '@/hooks/useExaminationPrefill'
import { getSectionsForExamType } from '@/lib/examinations/document-templates'
import { computeSheetChecks } from '@/lib/examinations/sheet-checks'
import { toastSuccess } from '@/lib/toast'
import { useAmendMode } from './amend-mode'
import { calculateBmi, getStr } from './examination-field-components'
import { AnamnesisStep } from './steps/anamnesis-step'
import { ClinicalStep } from './steps/clinical-step'
import type { DosarIdentity } from './steps/dosar-medical-intake'
import { FindingsStep } from './steps/findings-step'
import { PreSignChecklist } from './steps/pre-sign-checklist'
import { VerdictStep } from './steps/verdict-step'

/**
 * Stepper shell for the examination detail form.
 *
 * Owns form state, save/prefill logic, and step navigation. Split out of
 * the original single-scroll examination-form.tsx so the doctor sees
 * 5-8 fields per step instead of ~30+ at once. Step content lives in
 * ./steps/*, shared field primitives in ./examination-field-components.
 */

// ─── Types (shared with steps/*) ───────────────────────────────────────────

export interface ExaminationFormValues {
  anamnesis: Record<string, unknown>
  vitalSigns: Record<string, unknown>
  visionTest: Record<string, unknown>
  hearingTest: Record<string, unknown>
  lungFunction: Record<string, unknown>
  additionalTests: Record<string, unknown>
  maternityRisk: Record<string, unknown>
  /** Periodic-sheet systems exam (sections 1–11). Empty {} for other types. */
  clinicalExam: Record<string, unknown>
  diagnoses: string[]
  clinicalFindings: string
  recommendations: string
  notes: string
  verdict: ExaminationVerdict | null
  verdictConditions: string
  /** Employer requirements printed on the fișă. '' = not on the fișă. */
  employerRequirementsOnFisa: string
  inaptTemporarUntil: string
  nextExaminationDueDate: string
  /**
   * The date the consultation actually took place, as YYYY-MM-DD. Empty
   * string means "not set" — the fișă then falls back to completedAt /
   * createdAt, matching the behaviour before this field existed.
   */
  examinedAt: string
}

export interface Labels {
  sectionAnamnesis: string
  sectionVitalSigns: string
  sectionVision: string
  sectionHearing: string
  sectionLung: string
  sectionAdditional: string
  sectionFindings: string
  sectionVerdict: string
  fieldGeneralHistory: string
  fieldChronicConditions: string
  fieldMedications: string
  fieldAllergies: string
  fieldFamilyHistory: string
  fieldOccupationalHistory: string
  fieldAdditionalNotes: string
  fieldHeight: string
  fieldWeight: string
  fieldBmi: string
  fieldBpSystolic: string
  fieldBpDiastolic: string
  fieldPulse: string
  fieldVisionLeft: string
  fieldVisionRight: string
  fieldVisionWithCorrection: string
  fieldVisionColor: string
  fieldHearingLeft: string
  fieldHearingRight: string
  fieldLungFev1: string
  fieldLungFvc: string
  fieldLungRatio: string
  fieldAdditionalLab: string
  fieldAdditionalImaging: string
  fieldAdditionalOther: string
  fieldClinicalFindings: string
  fieldDiagnoses: string
  fieldDiagnosesHelp: string
  fieldRecommendations: string
  fieldNotes: string
  fieldVerdict: string
  fieldVerdictApt: string
  fieldVerdictAptConditionat: string
  fieldVerdictInaptTemporar: string
  fieldVerdictInapt: string
  fieldVerdictConditions: string
  fieldInaptTemporarUntil: string
  fieldNextDueDate: string
  fieldNextDueDateHelp: string
  fieldExaminedAt: string
  fieldExaminedAtHelp: string
  saveButton: string
  saving: string
  savedToast: string
  errorMessage: string
  sectionInitialIntake: string
  fieldIntakeRutaProfesionala: string
  fieldIntakeMedicFamilie: string
  fieldIntakeFumat: string
  fieldIntakeAlcool: string
  fieldIntakeCafea: string
  fieldIntakeDroguri: string
  fieldIntakeEnergizant: string
  fieldIntakeAlergii: string
  fieldIntakeSportPerformanta: string
  fieldIntakeTratamenteUrmate: string
  fieldIntakeBoliProfesionale: string
  fieldIntakeBoliProfesionaleDiagnostic: string
  fieldIntakeAccidenteMunca: string
  fieldIntakeAccidenteMuncaDiagnostic: string
  fieldIntakeStagiuMilitar: string
  optYes: string
  optNo: string
  optOccasional: string
  sectionMaternityRisk: string
  sectionCertificate: string
  certApt: string
  certInapt: string
  certAptConditionat: string
  certInaptTemporar: string
  prefillLoading: string
  prefillReady: string
  prefillApply: string
  prefillIgnore: string
  prefillNoData: string
  prefillTooltip: string
  stepAnamnesis: string
  stepClinical: string
  stepFindings: string
  stepVerdict: string
  stepBack: string
  stepContinue: string
  stepAutoSaved: string
  // Periodic clinical systems exam (Clinic + Anamneză, control_periodic only)
  clinExamSystemsTitle: string
  clinExamAllNormal: string
  clinExamAllNormalToast: string
  clinExamNormalLine: string
  clinExamEdit: string
  clinExamNoteRequired: string
  clinExamNotePlaceholder: string
  clinExamConclusionTitle: string
  obesityLabel: string
  asymptomaticLabel: string
  suppExamsTitle: string
  glycemiaLabel: string
  specialtyConclusionTitle: string
  // Periodic sheet map (UX spec Phase A)
  sheetLegend: string
  dosarLegend: string
  sheetNonPrinting: string
  sheetStepAnamnesis: string
  sheetStepClinic: string
  sheetStepInvestigatii: string
  sheetStepAviz: string
  funcLabel: string
  funcMissing: string
  sheetSmallBox: string
  sheetNoteOnly: string
  viewSheet: string
  preSignTitle: string
  preSignAllDone: string
  preSignFisaBlock: string
  preSignFoaieBlock: string
  preSignDismiss: string
  preSignUndismiss: string
  preSignDismissed: string
  preSignReverify: string
  preSignNextDateInfo: string
  preSignPrintWithout: string
  sheetName: string
  dosarTitle: string
  dosarIdentitySection: string
  dosarFixEmployee: string
  dosarFixCompany: string
  dosarCnpPresent: string
  dosarRutaTitle: string
  dosarRutaLegacy: string
  // Employer requirements box (verdict step)
  employerRequirementsTitle: string
  employerRequirementsAdd: string
  employerRequirementsHelp: string
  employerRequirementsOnFisaLabel: string
  employerRequirementsRemove: string
  employerRequirementsPrintNote: string
}

interface Props {
  examinationId: string
  employeeId: string
  examinationTypeCode: string
  locked: boolean
  initialValues: ExaminationFormValues
  defaultIntervalMonths: number
  jobTitle?: string | null
  /** Employer's requested conditions (snapshot) shown read-only in the verdict step. */
  employerRequirements?: string | null
  employeeHasCnp?: boolean
  companyAddressPresent?: boolean
  employeeEditHref?: string
  companyEditHref?: string
  dosarIdentity?: DosarIdentity
  labels: Labels
  hazardHintLabels?: Record<string, string>
  maternityRiskLabels?: Record<string, string>
  prefillEnabled: boolean
  documentsPanel?: ReactNode
  documentsSection?: ReactNode
  examinationActions?: ReactNode
  /** Optional note shown under the „Vezi foaia" action (used by the sandbox
   *  demo to explain that a sample sheet opens). Real pages omit it. */
  viewSheetNote?: ReactNode
}

const STEP_COUNT = 4

// ─── Main component ─────────────────────────────────────────────────────────

export function ExaminationStepper({
  examinationId,
  employeeId,
  examinationTypeCode,
  locked,
  initialValues,
  defaultIntervalMonths,
  jobTitle,
  employerRequirements,
  employeeHasCnp = false,
  companyAddressPresent = false,
  employeeEditHref = '',
  companyEditHref = '',
  dosarIdentity,
  labels,
  hazardHintLabels,
  maternityRiskLabels,
  prefillEnabled,
  documentsPanel,
  documentsSection,
  examinationActions,
  viewSheetNote,
}: Props) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [, startTransition] = useTransition()

  // Rectification of an already-signed fișă (see ./amend-mode). null outside
  // the provider — the sandbox demo reuses this stepper without it.
  const amend = useAmendMode()
  const amendSession = amend?.session ?? null
  const amendMode = amendSession !== null
  // `locked` from the server says "this record is signed/closed"; while a
  // rectification is in progress the fields unlock. Everything else that keys
  // off the signature (the documents panel, the fișă links, the page header)
  // is decided server-side in page.tsx, not from here.
  const fieldsLocked = locked && !amendMode
  // The ordinary live-editing path: autosave, Enter-to-save, the Save button.
  // A rectification is explicitly NOT autosaved — one correction has to be one
  // row in the history, not one per step the doctor passes through.
  const liveEditing = !locked && !amendMode
  const [amendSaving, setAmendSaving] = useState(false)

  const [values, setValues] = useState<ExaminationFormValues>(initialValues)
  const savedValuesRef = useRef<ExaminationFormValues>(initialValues)
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [prefillApplied, setPrefillApplied] = useState(false)
  const [prefillDismissed, setPrefillDismissed] = useState(false)
  const [prefillHighlighted, setPrefillHighlighted] = useState<Map<string, 'med' | 'low'>>(
    new Map()
  )

  const [activeStep, setActiveStep] = useState(() => {
    const fromUrl = parseInt(searchParams.get('step') ?? '', 10)
    return Number.isInteger(fromUrl) && fromUrl >= 0 && fromUrl < STEP_COUNT ? fromUrl : 0
  })

  const sections = getSectionsForExamType(examinationTypeCode)
  const isPeriodic = sections.showClinicalSystemsExam

  // Periodic-sheet legend, dismissible and remembered per browser.
  const [legendDismissed, setLegendDismissed] = useState(false)
  useEffect(() => {
    try {
      if (localStorage.getItem('buzomed:periodicSheetLegendDismissed') === '1') {
        setLegendDismissed(true)
      }
    } catch {
      // ignore unavailable storage (private window, blocked cookies)
    }
  }, [])
  function dismissLegend() {
    setLegendDismissed(true)
    try {
      localStorage.setItem('buzomed:periodicSheetLegendDismissed', '1')
    } catch {
      // ignore
    }
  }

  const { suggestions, status: prefillStatus } = useExaminationPrefill(
    examinationId,
    prefillEnabled
  )
  const prefillCount = Object.keys(suggestions).length
  const showPrefillBanner =
    prefillEnabled &&
    !prefillDismissed &&
    (prefillStatus === 'loading' ||
      (prefillStatus === 'done' && !prefillApplied && prefillCount > 0))

  // ─── Update helpers ─────────────────────────────────────────────────────

  function updateJson<K extends keyof ExaminationFormValues>(
    bucket: K,
    key: string,
    value: unknown
  ) {
    setValues((prev) => {
      const current = prev[bucket] as unknown
      // Initialize the bucket as an object if it's missing/empty rather than
      // silently dropping the write (e.g. a freshly-defaulted clinicalExam {}).
      const base =
        typeof current === 'object' && current !== null && !Array.isArray(current)
          ? (current as Record<string, unknown>)
          : {}
      return { ...prev, [bucket]: { ...base, [key]: value } }
    })
    const dotKey = `${String(bucket)}.${key}`
    setPrefillHighlighted((prev) => {
      if (!prev.has(dotKey)) return prev
      const next = new Map(prev)
      next.delete(dotKey)
      return next
    })
  }

  function updateTop<K extends keyof ExaminationFormValues>(
    key: K,
    value: ExaminationFormValues[K]
  ) {
    setValues((prev) => ({ ...prev, [key]: value }))
  }

  function isHighlighted(bucket: string, key: string): boolean {
    return prefillHighlighted.has(`${bucket}.${key}`)
  }

  // Apply AI prefill suggestions into form state
  function handleApplyPrefill() {
    const nextValues = { ...values }
    const newHighlighted = new Map<string, 'med' | 'low'>()

    for (const [dotKey, suggestion] of Object.entries(suggestions)) {
      const dotIdx = dotKey.indexOf('.')
      if (dotIdx === -1) continue
      const bucket = dotKey.slice(0, dotIdx) as keyof ExaminationFormValues
      const field = dotKey.slice(dotIdx + 1)
      const currentBucket = nextValues[bucket]
      if (
        typeof currentBucket === 'object' &&
        currentBucket !== null &&
        !Array.isArray(currentBucket)
      ) {
        ;(nextValues as Record<string, unknown>)[bucket] = {
          ...(currentBucket as Record<string, unknown>),
          [field]: suggestion.value,
        }
      }
      if (suggestion.confidence !== 'high') {
        newHighlighted.set(dotKey, suggestion.confidence)
      }
    }

    setValues(nextValues)
    setPrefillHighlighted(newHighlighted)
    setPrefillApplied(true)
  }

  // ─── Dirty tracking ─────────────────────────────────────────────────────

  const isDirty = useMemo(
    () => JSON.stringify(values) !== JSON.stringify(savedValuesRef.current),
    [values]
  )

  // ─── Save ───────────────────────────────────────────────────────────────

  /**
   * The field payload, shared by the ordinary PATCH save and the rectification
   * POST. Both have to send the same shape through the same normalization —
   * the amend route validates with the very same parser as PATCH, so a second
   * copy of this would only create a way for the two to disagree.
   */
  const buildPayload = useCallback((): Record<string, unknown> => {
    const numericVitalKeys = ['height', 'weight', 'bpSystolic', 'bpDiastolic', 'pulse'] as const
    const numericLungKeys = ['fev1', 'fvc', 'ratio'] as const

    function normalizeNumeric(
      o: Record<string, unknown>,
      keys: readonly string[]
    ): Record<string, unknown> {
      const out: Record<string, unknown> = { ...o }
      for (const k of keys) {
        const v = out[k]
        if (v === '' || v === null || v === undefined) {
          delete out[k]
        } else if (typeof v === 'string') {
          const n = parseFloat(v)
          if (!Number.isNaN(n)) out[k] = n
        }
      }
      return out
    }

    const bmi = calculateBmi(values.vitalSigns)

    // Append AI pre-fill audit tag to notes on first save after applying
    const notesValue = prefillApplied
      ? [values.notes, '[AI pre-fill aplicat]'].filter(Boolean).join('\n')
      : values.notes

    return {
      anamnesis: values.anamnesis,
      vitalSigns: {
        ...normalizeNumeric(values.vitalSigns, numericVitalKeys),
        ...(bmi ? { bmi: parseFloat(bmi) } : {}),
      },
      visionTest: values.visionTest,
      hearingTest: values.hearingTest,
      lungFunction: normalizeNumeric(values.lungFunction, numericLungKeys),
      additionalTests: values.additionalTests,
      maternityRisk: values.maternityRisk,
      clinicalExam: values.clinicalExam,
      diagnoses: values.diagnoses,
      clinicalFindings: values.clinicalFindings,
      recommendations: values.recommendations,
      notes: notesValue,
      verdict: values.verdict ?? null,
      verdictConditions: values.verdictConditions,
      // Employer requirements the doctor chose to print on the fișă; empty
      // string means "not on the fișă" → stored as null.
      employerRequirementsOnFisa: values.employerRequirementsOnFisa || null,
      inaptTemporarUntil: values.inaptTemporarUntil || null,
      nextExaminationDueDate: values.nextExaminationDueDate || null,
      examinedAt: values.examinedAt || null,
    }
  }, [prefillApplied, values])

  const handleSave = useCallback(
    async (options?: { silent?: boolean }) => {
      // A signed record is never PATCHed — a correction goes through
      // handleAmendSave, which carries a reason and writes the history.
      if (locked || amendMode) return false
      setSaving(true)
      setError(null)
      setSavedAt(null)

      try {
        const response = await fetch(`/api/examinations/${examinationId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(buildPayload()),
        })
        const data = await response.json().catch(() => ({}))
        if (!response.ok) {
          const issues = (data.issues as string[] | undefined)?.join('; ')
          setError(issues || data.message || data.error || labels.errorMessage)
          setSaving(false)
          return false
        }
        savedValuesRef.current = values
        setSavedAt(Date.now())
        if (prefillApplied) setPrefillApplied(false)
        if (options?.silent) toastSuccess(labels.stepAutoSaved)
        startTransition(() => {
          router.refresh()
        })
        return true
      } catch (err) {
        console.error('Save failed', err)
        setError(labels.errorMessage)
        return false
      } finally {
        setSaving(false)
      }
    },
    [amendMode, buildPayload, examinationId, labels, locked, prefillApplied, router, values]
  )

  /**
   * Commit a rectification: ONE request for the whole correction, whatever
   * steps the practitioner touched. On success we leave rectification mode and
   * refresh, so the badge, the history section and the re-locked fields all
   * come from the server rather than from optimistic local state.
   */
  const handleAmendSave = useCallback(async () => {
    if (!amend || !amendSession) return
    setAmendSaving(true)
    setError(null)
    try {
      const response = await fetch(`/api/examinations/${examinationId}/amend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reasonCode: amendSession.reasonCode,
          reasonText: amendSession.reasonText,
          changes: buildPayload(),
        }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        const issues = (data.issues as string[] | undefined)?.join('; ')
        setError(issues || data.message || data.error || amend.labels.error)
        return
      }
      // The server may have recomputed the next-examination date from the new
      // verdict (see planAmendedRecall). Adopt its answer rather than leaving
      // the form showing the superseded one — router.refresh() re-renders the
      // page but does not reset this component's own form state.
      const committed: ExaminationFormValues = {
        ...values,
        nextExaminationDueDate:
          typeof data.nextExaminationDueDate === 'string'
            ? data.nextExaminationDueDate
            : data.nextExaminationDueDate === null
              ? ''
              : values.nextExaminationDueDate,
      }
      setValues(committed)
      savedValuesRef.current = committed
      toastSuccess(amend.labels.savedToast)
      amend.exit()
      startTransition(() => {
        router.refresh()
      })
    } catch (err) {
      console.error('Amend failed', err)
      setError(amend.labels.error)
    } finally {
      setAmendSaving(false)
    }
  }, [amend, amendSession, buildPayload, examinationId, router, values])

  useEffect(() => {
    if (!savedAt) return
    const t = setTimeout(() => setSavedAt(null), 3000)
    return () => clearTimeout(t)
  }, [savedAt])

  // The clinical sheet for this exam type (angajare vs periodic).
  const clinicalSheetDocKey =
    examinationTypeCode === 'angajare' ? 'examen_angajare' : 'examen_periodic'

  // "Vezi foaia": save first if dirty, then open the filled clinical sheet.
  const handleViewSheet = useCallback(async () => {
    // In rectification mode the sheet is opened WITHOUT saving: a correction is
    // committed in one deliberate step, never as a side effect of looking at
    // the sheet. The doctor sees the last committed values there.
    if (liveEditing && isDirty) {
      const ok = await handleSave({ silent: true })
      if (!ok) return // save failed — error already shown, don't open
    }
    window.open(
      `/api/examinations/${examinationId}/documents/${clinicalSheetDocKey}`,
      '_blank'
    )
  }, [liveEditing, isDirty, handleSave, examinationId, clinicalSheetDocKey])

  // ─── Step navigation (auto-saves dirty changes before switching) ──────────

  const goToStep = useCallback(
    async (index: number) => {
      const clamped = Math.max(0, Math.min(STEP_COUNT - 1, index))
      if (clamped === activeStep) return
      // No autosave while rectifying — see handleAmendSave.
      if (liveEditing && isDirty) {
        await handleSave({ silent: true })
      }
      setActiveStep(clamped)
      const params = new URLSearchParams(searchParams.toString())
      params.set('step', String(clamped))
      router.replace(`?${params.toString()}`, { scroll: false })
    },
    [activeStep, handleSave, isDirty, liveEditing, router, searchParams]
  )

  // Jump from a pre-sign-checklist row to the field it names: switch to its
  // step (auto-saving dirty changes), then scroll to and focus the element
  // tagged with the matching data-sheet-key.
  const jumpToField = useCallback(
    async (step: number, fieldKey: string) => {
      await goToStep(step)
      setTimeout(() => {
        const el = document.querySelector<HTMLElement>(`[data-sheet-key="${fieldKey}"]`)
        if (!el) return
        el.scrollIntoView({ behavior: 'smooth', block: 'center' })
        const focusable = el.querySelector<HTMLElement>('input, select, textarea, button')
        focusable?.focus()
      }, 80)
    },
    [goToStep]
  )

  // ─── Keyboard shortcuts (ignored while typing in a field) ─────────────────

  useEffect(() => {
    function handler(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return
      }
      if (e.key === 'ArrowLeft') {
        void goToStep(activeStep - 1)
      } else if (e.key === 'ArrowRight') {
        void goToStep(activeStep + 1)
      } else if (['1', '2', '3', '4'].includes(e.key)) {
        void goToStep(Number(e.key) - 1)
      } else if (e.key === 'Enter' && liveEditing) {
        void handleSave()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [activeStep, goToStep, handleSave, liveEditing])

  // Unsaved-correction guard. A rectification is only sent on „Salvează
  // corecturile", so closing the tab or following a link mid-correction loses
  // the whole thing — the browser prompt is the only warning available for a
  // hard navigation.
  useEffect(() => {
    if (!amendMode || !isDirty) return
    function onBeforeUnload(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [amendMode, isDirty])

  // ─── Step completion (informational only — steps are never gated) ─────────

  const stepDone = [
    getStr(values.anamnesis, 'general') !== '',
    getStr(values.vitalSigns, 'height') !== '' && getStr(values.vitalSigns, 'weight') !== '',
    values.clinicalFindings !== '',
    values.verdict !== null,
  ]

  const steps = [
    { label: labels.stepAnamnesis, Icon: Stethoscope },
    { label: labels.stepClinical, Icon: HeartPulse },
    { label: labels.stepFindings, Icon: ClipboardList },
    { label: labels.stepVerdict, Icon: Gavel },
  ]

  // ─── Pre-sign checklist (control_periodic only) ───────────────────────────
  const dismissedChecks = Array.isArray(
    (values.clinicalExam as Record<string, unknown>)?.dismissedChecks
  )
    ? ((values.clinicalExam as Record<string, unknown>).dismissedChecks as string[])
    : []

  // Hidden while rectifying: the pre-SIGN checklist asks whether the document
  // is ready to be issued, and this one already has been.
  const preSignChecklist = isPeriodic && !amendMode ? (
    <PreSignChecklist
      checks={computeSheetChecks({
        clinicalExam: values.clinicalExam,
        visionTest: values.visionTest,
        hearingTest: values.hearingTest,
        anamnesis: values.anamnesis,
        additionalTests: values.additionalTests,
        vitalSigns: values.vitalSigns,
        clinicalFindings: values.clinicalFindings,
        employeeJobTitle: jobTitle,
        employeeHasCnp,
        companyAddressPresent,
        isAngajare: examinationTypeCode === 'angajare',
        employeeAddressPresent: dosarIdentity ? dosarIdentity.adresa !== '' : undefined,
        birthDatePresent: dosarIdentity ? dosarIdentity.dataNasterii !== '' : undefined,
      })}
      dismissedIds={dismissedChecks}
      locked={fieldsLocked}
      sheetName={labels.sheetName}
      showNextDateInfo={values.nextExaminationDueDate.trim() === ''}
      employeeEditHref={employeeEditHref}
      companyEditHref={companyEditHref}
      onJump={(step, fieldKey) => void jumpToField(step, fieldKey)}
      onDismiss={(id) =>
        updateJson(
          'clinicalExam',
          'dismissedChecks',
          dismissedChecks.includes(id) ? dismissedChecks : [...dismissedChecks, id]
        )
      }
      onUndismiss={(id) =>
        updateJson(
          'clinicalExam',
          'dismissedChecks',
          dismissedChecks.filter((x) => x !== id)
        )
      }
      onReverify={() => router.refresh()}
      labels={labels}
    />
  ) : null

  return (
    <>
      {/* Rectification banner. Sticky at the top of the page for the whole
          correction: the fields of a signed fișă are unlocked, which looks
          exactly like ordinary editing, so what makes this different (and under
          which reason) has to stay on screen the entire time. */}
      {amendMode && amend && amendSession && (
        <div className="sticky top-0 z-30 -mt-2 mb-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 shadow-sm dark:border-amber-800 dark:bg-amber-950">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 text-sm text-amber-900 dark:text-amber-100">
              <p className="font-semibold">
                {amend.labels.bannerTitle.replace('{date}', amend.signedAtLabel)}
              </p>
              <p className="text-xs text-amber-900/80 dark:text-amber-100/80">
                {amend.labels.bannerReason.replace('{reason}', amendSession.reasonLabel)}
                {amendSession.reasonText ? ` — ${amendSession.reasonText}` : ''}
              </p>
              {isDirty && (
                <p className="mt-0.5 text-xs text-amber-900/70 dark:text-amber-100/70">
                  {amend.labels.unsavedWarning}
                </p>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button type="button" onClick={() => void handleAmendSave()} disabled={amendSaving}>
                {amendSaving ? amend.labels.saving : amend.labels.save}
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={amendSaving}
                onClick={() => {
                  // Discard: back to the values the server last gave us, with
                  // no request at all. The fișă is untouched.
                  setValues(savedValuesRef.current)
                  setError(null)
                  amend.exit()
                }}
              >
                {amend.labels.exit}
              </Button>
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[200px_minmax(0,1fr)_260px] gap-6 items-start">
      {/* Mobile: horizontal scrollable pill bar */}
      <nav className="flex lg:hidden gap-2 overflow-x-auto pb-1 -mx-1 px-1">
        {steps.map((step, i) => (
          <button
            key={step.label}
            type="button"
            onClick={() => void goToStep(i)}
            className={`shrink-0 inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
              activeStep === i
                ? 'border-primary bg-primary/10 text-primary'
                : 'border-input text-muted-foreground hover:bg-muted'
            }`}
          >
            {stepDone[i] && activeStep !== i ? (
              <Check className="w-3 h-3 text-emerald-600" />
            ) : (
              <span className="tabular-nums">{i + 1}</span>
            )}
            {step.label}
          </button>
        ))}
      </nav>

      {/* Desktop: vertical step navigation */}
      <nav className="hidden lg:flex lg:flex-col lg:sticky lg:top-24 gap-1">
        {steps.map(({ label, Icon }, i) => {
          const active = activeStep === i
          const done = stepDone[i] && !active
          return (
            <button
              key={label}
              type="button"
              onClick={() => void goToStep(i)}
              className={`flex items-center gap-2.5 rounded-md px-3 py-2 text-sm text-left transition-colors ${
                active
                  ? 'bg-primary/10 text-primary font-medium'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              <span
                className={`inline-flex items-center justify-center w-6 h-6 rounded-full border text-xs shrink-0 ${
                  active
                    ? 'border-primary bg-primary text-primary-foreground'
                    : done
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-600'
                      : 'border-input'
                }`}
              >
                {done ? <Check className="w-3.5 h-3.5" /> : i + 1}
              </span>
              <Icon className="w-4 h-4 shrink-0" />
              <span>{label}</span>
            </button>
          )
        })}
      </nav>

      {/* Active step content */}
      <div className="space-y-8 min-w-0">
        {isPeriodic && !legendDismissed && (
          <div className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-800 dark:border-sky-900 dark:bg-sky-950 dark:text-sky-200">
            <div className="flex items-start justify-between gap-3">
              <span className="flex items-start gap-2">
                <Printer className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {labels.sheetLegend.replace('{sheet}', labels.sheetName)}
              </span>
              <button
                type="button"
                onClick={dismissLegend}
                aria-label="Închide"
                className="shrink-0 rounded p-0.5 hover:bg-sky-100 dark:hover:bg-sky-900"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {examinationTypeCode === 'angajare' && (
              <span className="mt-1.5 flex items-start gap-2 text-rose-700 dark:text-rose-300">
                <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {labels.dosarLegend}
              </span>
            )}
          </div>
        )}
        {activeStep === 0 && (
          <AnamnesisStep
            values={values}
            updateJson={updateJson}
            locked={fieldsLocked}
            labels={labels}
            sections={sections}
            isHighlighted={isHighlighted}
            prefillEnabled={prefillEnabled}
            prefillDismissed={prefillDismissed}
            prefillStatus={prefillStatus}
            prefillCount={prefillCount}
            showPrefillBanner={showPrefillBanner}
            onApplyPrefill={handleApplyPrefill}
            onDismissPrefill={() => setPrefillDismissed(true)}
            dosarIdentity={dosarIdentity}
          />
        )}
        {activeStep === 1 && (
          <ClinicalStep
            values={values}
            updateJson={updateJson}
            locked={fieldsLocked}
            labels={labels}
            sections={sections}
            hazardHintLabels={hazardHintLabels}
            isHighlighted={isHighlighted}
          />
        )}
        {activeStep === 2 && (
          <FindingsStep
            values={values}
            updateJson={updateJson}
            updateTop={updateTop}
            locked={fieldsLocked}
            labels={labels}
            sections={sections}
            hazardHintLabels={hazardHintLabels}
            maternityRiskLabels={maternityRiskLabels}
          />
        )}
        {activeStep === 3 && (
          <VerdictStep
            values={values}
            updateTop={updateTop}
            locked={fieldsLocked}
            labels={labels}
            sections={sections}
            examinationTypeCode={examinationTypeCode}
            defaultIntervalMonths={defaultIntervalMonths}
            jobTitle={jobTitle}
            employerRequirements={employerRequirements}
            preSignChecklist={preSignChecklist}
            documentsPanel={documentsPanel}
            documentsSection={documentsSection}
            examinationActions={examinationActions}
          />
        )}

        {error && (
          <div className="text-sm text-destructive bg-destructive/10 border border-destructive/20 rounded-md p-3">
            {error}
          </div>
        )}

        {(liveEditing || amendMode) && (
          <div className="flex items-center justify-between gap-3 sticky bottom-4 bg-background border rounded-md p-3 shadow-sm">
            <Button
              type="button"
              variant="outline"
              onClick={() => void goToStep(activeStep - 1)}
              disabled={activeStep === 0}
            >
              ← {labels.stepBack}
            </Button>
            <div className="flex items-center gap-3">
              {savedAt && <span className="text-xs text-green-700">{labels.savedToast}</span>}
              {isPeriodic && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void handleViewSheet()}
                  disabled={saving}
                >
                  <FileText className="h-4 w-4" />
                  {labels.viewSheet}
                </Button>
              )}
              {/* In rectification mode the one commit point is the banner's
                  „Salvează corecturile" — a second Save here would look like
                  the ordinary per-step save it deliberately is not. */}
              {amendMode ? (
                <Button type="button" onClick={() => void handleAmendSave()} disabled={amendSaving}>
                  <Pencil className="h-4 w-4" />
                  {amendSaving ? amend?.labels.saving : amend?.labels.save}
                </Button>
              ) : (
                <Button type="button" onClick={() => void handleSave()} disabled={saving}>
                  {saving ? labels.saving : labels.saveButton}
                </Button>
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={() => void goToStep(activeStep + 1)}
              disabled={activeStep === STEP_COUNT - 1}
            >
              {labels.stepContinue} →
            </Button>
          </div>
        )}

        {/* When locked/signed there's no editing bar — still offer the sheet. */}
        {fieldsLocked && isPeriodic && (
          <div className="flex justify-end sticky bottom-4 bg-background border rounded-md p-3 shadow-sm">
            <Button type="button" variant="outline" onClick={() => void handleViewSheet()}>
              <FileText className="h-4 w-4" />
              {labels.viewSheet}
            </Button>
          </div>
        )}

        {viewSheetNote && isPeriodic && (
          <p className="text-xs text-muted-foreground text-right -mt-4">{viewSheetNote}</p>
        )}
      </div>

      {/* AI sidebar — conditional per step */}
      <aside className="space-y-4 lg:sticky lg:top-24">
        {activeStep === 0 && (
          <ExaminationHistorySummary currentExaminationId={examinationId} employeeId={employeeId} />
        )}
        {(activeStep === 1 || activeStep === 2) && (
          <InvestigationRecommender examinationId={examinationId} />
        )}
        {activeStep === 2 && (
          <ExaminationHistorySummary currentExaminationId={examinationId} employeeId={employeeId} />
        )}
      </aside>
      </div>
    </>
  )
}
