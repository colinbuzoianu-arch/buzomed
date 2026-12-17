import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isNoiseQuery } from './slow-query-log'

test('transaction-control statements are noise', () => {
  assert.equal(isNoiseQuery('BEGIN'), true)
  assert.equal(isNoiseQuery('COMMIT'), true)
  assert.equal(isNoiseQuery('ROLLBACK'), true)
  assert.equal(isNoiseQuery('DEALLOCATE ALL'), true)
  assert.equal(isNoiseQuery('SELECT 1'), true)
})

test('noise matching ignores case, surrounding whitespace and a trailing semicolon', () => {
  assert.equal(isNoiseQuery('begin'), true)
  assert.equal(isNoiseQuery('  BEGIN  '), true)
  assert.equal(isNoiseQuery('BEGIN;'), true)
  assert.equal(isNoiseQuery('deallocate all;'), true)
  assert.equal(isNoiseQuery('\nSELECT 1;\n'), true)
})

test('a real query that merely starts with a noise word is kept', () => {
  assert.equal(isNoiseQuery('SELECT 1 FROM x'), false)
  assert.equal(isNoiseQuery('SELECT 1 FROM "public"."users" WHERE "id" = $1'), false)
  assert.equal(isNoiseQuery('DEALLOCATE ALL_THE_THINGS'), false)
})

test('ordinary queries are never noise', () => {
  assert.equal(
    isNoiseQuery('INSERT INTO "public"."ai_usage_logs" ("id","tenantId") VALUES ($1,$2)'),
    false
  )
  assert.equal(isNoiseQuery('SELECT "public"."webhook_endpoints"."id" FROM "x"'), false)
  assert.equal(isNoiseQuery('UPDATE "public"."employees" SET "lastName" = $1'), false)
  assert.equal(isNoiseQuery(''), false)
})
