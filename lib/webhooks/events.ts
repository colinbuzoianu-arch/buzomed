export type WebhookEvent =
  | 'examination.signed'
  | 'examination.scheduled'
  | 'examination.completed'
  // A previously signed fișă was withdrawn. Consumers that acted on
  // 'examination.signed' need this to stop relying on that certificate.
  | 'examination.revoked'
  // A signed fișă was rectified in place: same number, same signing date, but
  // at least one field on it changed. Consumers that stored a copy of the
  // certificate need this to re-fetch it.
  | 'examination.amended'
  | 'recall.due_soon'
  | 'employee.created'
  | 'employee.updated'

/**
 * The same list at runtime, for the two routes that validate a tenant's
 * subscription list. Kept here rather than copied into each route so a new
 * event is added in exactly one place — the copies had already drifted-by-
 * omission risk built in.
 */
export const WEBHOOK_EVENTS: readonly WebhookEvent[] = [
  'examination.signed',
  'examination.scheduled',
  'examination.completed',
  'examination.revoked',
  'examination.amended',
  'recall.due_soon',
  'employee.created',
  'employee.updated',
]

export interface WebhookPayload {
  event: WebhookEvent
  timestamp: string
  tenantId: string
  data: Record<string, unknown>
}
