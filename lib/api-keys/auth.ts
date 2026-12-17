import type { NextRequest } from 'next/server'
import { createHash } from 'crypto'
import { runInBackground } from '@/lib/background'
import { prisma } from '@/lib/prisma'

export async function getApiUserFromKey(
  request: NextRequest
): Promise<{ tenantId: string; scopes: string[]; keyId: string } | null> {
  const authHeader = request.headers.get('authorization')
  if (!authHeader?.startsWith('Bearer bz_live_')) return null

  const raw = authHeader.slice(7)
  const hash = createHash('sha256').update(raw).digest('hex')

  const key = await prisma.apiKey.findUnique({
    where: { keyHash: hash },
    select: { id: true, tenantId: true, scopes: true, revokedAt: true, expiresAt: true },
  })
  if (!key) return null
  if (key.revokedAt) return null
  if (key.expiresAt && key.expiresAt < new Date()) return null

  // Touch lastUsedAt without making the caller wait. This runs on nearly
  // every API-key request, so it must stay off the response path — but a
  // bare `void` here meant the write was frozen with the response on Vercel
  // and frequently never landed, leaving lastUsedAt stale.
  //
  // The timestamp is taken now rather than inside the task: it records when
  // the key was used, not when the background write happened to run.
  const lastUsedAt = new Date()
  runInBackground(
    () => prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt } }),
    'api-key last-used'
  )

  return { tenantId: key.tenantId, scopes: key.scopes, keyId: key.id }
}
