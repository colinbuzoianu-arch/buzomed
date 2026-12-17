import { after } from 'next/server'

/**
 * Runs `task` after the response has been sent, while keeping the serverless
 * function alive until it finishes (Next.js `after` → platform `waitUntil`).
 *
 * Use this instead of `void fn()` for fire-and-forget work (audit logs,
 * webhooks, AI usage metering, system error logs). On Vercel a bare `void`
 * promise is frozen the moment the response goes out: the work resumes only
 * on the next invocation of that instance — which is why Prisma reported
 * multi-minute "query durations" — or is lost entirely if the instance is
 * recycled first. `after` is the supported way to say "run this, but don't
 * make the client wait".
 *
 * Behaviour of the underlying `next/server` `after` (verified against
 * next@16.2.4, node_modules/next/dist/server/after/):
 *   - It throws *synchronously* when called outside a request scope
 *     (no workAsyncStorage store) — scripts, seeds, tests, module-load code,
 *     and the Prisma `$on('query')` hook when a query runs outside a request.
 *   - It also throws synchronously when the runtime has no `waitUntil`
 *     available for the current environment.
 *   - A task that rejects is reported through Next's own task-error handling
 *     and does not reject at the call site.
 *
 * Both throw cases are handled identically here: fall back to running the
 * task immediately (plain fire-and-forget), which is exactly the old
 * behaviour and the only thing that makes sense when there is no response
 * lifecycle to attach to. The task is always wrapped so it can never reject
 * unhandled, in either path.
 *
 * This never awaits the task: callers keep returning their response
 * immediately.
 */
export function runInBackground(task: () => Promise<unknown>, label?: string): void {
  const safe = async () => {
    try {
      await task()
    } catch (err) {
      console.error(`[background]${label ? ` ${label}` : ''} failed:`, err)
    }
  }
  try {
    after(safe)
  } catch {
    // Outside a request scope (or no waitUntil): run it now, detached.
    void safe()
  }
}
