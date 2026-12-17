import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInBackground } from './background'

// These tests all run OUTSIDE a Next.js request scope, so `after` throws and
// runInBackground takes its fallback path. That is the path that scripts,
// seeds, tests and the Prisma query hook actually hit.

test('fallback path: the task still runs when there is no request scope', async () => {
  let ran = false
  runInBackground(async () => {
    ran = true
  })
  // The task is detached, so let the microtask queue drain first.
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(ran, true)
})

test('fallback path: returns immediately, without awaiting the task', async () => {
  let finished = false
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  runInBackground(async () => {
    await gate
    finished = true
  })
  assert.equal(finished, false, 'runInBackground must not await the task')
  release()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(finished, true)
})

test('fallback path: a rejecting task is swallowed and logged, never thrown', async () => {
  const originalError = console.error
  const logged: unknown[][] = []
  console.error = (...args: unknown[]) => {
    logged.push(args)
  }
  try {
    assert.doesNotThrow(() => {
      runInBackground(async () => {
        throw new Error('boom')
      }, 'test-label')
    })
    await new Promise((resolve) => setImmediate(resolve))
  } finally {
    console.error = originalError
  }
  assert.equal(logged.length, 1)
  assert.equal(logged[0][0], '[background] test-label failed:')
  assert.match(String((logged[0][1] as Error).message), /boom/)
})

test('fallback path: a synchronously throwing task is swallowed too', async () => {
  const originalError = console.error
  console.error = () => {}
  try {
    assert.doesNotThrow(() => {
      runInBackground((() => {
        throw new Error('sync boom')
      }) as () => Promise<unknown>)
    })
    await new Promise((resolve) => setImmediate(resolve))
  } finally {
    console.error = originalError
  }
})
