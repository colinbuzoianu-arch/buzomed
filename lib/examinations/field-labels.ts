/**
 * Human labels for the examination fields a rectification can change.
 *
 * Its own module, with no imports: the „Istoric corecturi" section is a client
 * component, and pulling the label map out of editable-fields.ts would drag
 * the JSONB validators (and their imports) into the browser bundle for the
 * sake of a dictionary.
 *
 * A field missing from this map falls back to its own name, so a new editable
 * field shows up in the history as `someNewField` rather than disappearing.
 */

export const EXAMINATION_FIELD_LABELS_RO: Record<string, string> = {
  verdict: 'Verdict',
  verdictConditions: 'Condiții / mențiuni',
  inaptTemporarUntil: 'Inapt temporar până la',
  nextExaminationDueDate: 'Data următoarei examinări',
  examinedAt: 'Data examinării',
  clinicalFindings: 'Constatări clinice',
  recommendations: 'Recomandări',
  notes: 'Note interne',
  employerRequirementsOnFisa: 'Cerințe angajator (pe fișă)',
  referringDocumentNumber: 'Nr. document de trimitere',
  anamnesis: 'Anamneză',
  vitalSigns: 'Semne vitale',
  visionTest: 'Examen vedere',
  hearingTest: 'Examen auz',
  lungFunction: 'Funcție pulmonară',
  additionalTests: 'Investigații suplimentare',
  maternityRisk: 'Risc maternitate',
  diagnoses: 'Diagnostice',
  clinicalExam: 'Examen clinic pe aparate',
}

export const EXAMINATION_FIELD_LABELS_EN: Record<string, string> = {
  verdict: 'Verdict',
  verdictConditions: 'Conditions / mentions',
  inaptTemporarUntil: 'Temporarily unfit until',
  nextExaminationDueDate: 'Next examination date',
  examinedAt: 'Examination date',
  clinicalFindings: 'Clinical findings',
  recommendations: 'Recommendations',
  notes: 'Internal notes',
  employerRequirementsOnFisa: 'Employer requirements (on the fișă)',
  referringDocumentNumber: 'Referring document no.',
  anamnesis: 'Anamnesis',
  vitalSigns: 'Vital signs',
  visionTest: 'Vision test',
  hearingTest: 'Hearing test',
  lungFunction: 'Lung function',
  additionalTests: 'Additional tests',
  maternityRisk: 'Maternity risk',
  diagnoses: 'Diagnoses',
  clinicalExam: 'Systems clinical exam',
}

export function examinationFieldLabel(field: string, locale: string): string {
  const map = locale === 'en' ? EXAMINATION_FIELD_LABELS_EN : EXAMINATION_FIELD_LABELS_RO
  return map[field] ?? field
}
