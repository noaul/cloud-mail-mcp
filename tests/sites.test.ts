import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveSites, serviceSites } from '../src/sites'
import { listExternalAccounts } from '../src/damail'
import type { Env } from '../src/store'

test('resolveSites defaults to example.org and supports MAIL_ZONE and explicit origin overrides', () => {
  assert.deepEqual(resolveSites(), serviceSites('example.org'))
  assert.deepEqual(resolveSites({}), serviceSites('example.org'))

  assert.deepEqual(resolveSites({ MAIL_ZONE: 'ACME.EXAMPLE' }), {
    gateway: 'https://mails.acme.example',
    mail: 'https://mail.acme.example',
    cn: 'https://damail.acme.example',
    global: 'https://dmails.acme.example',
  })

  // Empty strings fall back to MAIL_ZONE / default zone; trailing slashes are normalized.
  assert.deepEqual(
    resolveSites({
      MAIL_ZONE: 'acme.example',
      GATEWAY_ORIGIN: 'https://mcp.custom.example/',
      MAIL_ORIGIN: 'https://webmail.custom.example',
      DAMAIL_CN_ORIGIN: '',
      DAMAIL_GLOBAL_ORIGIN: '   ',
    }),
    {
      gateway: 'https://mcp.custom.example',
      mail: 'https://webmail.custom.example',
      cn: 'https://damail.acme.example',
      global: 'https://dmails.acme.example',
    },
  )

  // Explicit DaMail origins override defaults independently.
  assert.deepEqual(
    resolveSites({
      GATEWAY_ORIGIN: 'https://cloud-mail-mcp.demo.workers.dev',
      MAIL_ORIGIN: 'https://mail.demo.example',
      DAMAIL_CN_ORIGIN: 'https://cn-mail.demo.example',
      DAMAIL_GLOBAL_ORIGIN: 'https://global-mail.demo.example',
    }),
    {
      gateway: 'https://cloud-mail-mcp.demo.workers.dev',
      mail: 'https://mail.demo.example',
      cn: 'https://cn-mail.demo.example',
      global: 'https://global-mail.demo.example',
    },
  )
})

test('resolveSites rejects non-HTTPS, path, query, fragment, credential, or invalid zone values', () => {
  for (const bad of [
    { MAIL_ZONE: 'https://example.org' },
    { MAIL_ZONE: 'localhost' },
    { GATEWAY_ORIGIN: 'http://mails.example.org' },
    { GATEWAY_ORIGIN: 'https://mails.example.org/mcp' },
    { MAIL_ORIGIN: 'https://mail.example.org?x=1' },
    { DAMAIL_CN_ORIGIN: 'https://user:pass@damail.example.org' },
    { DAMAIL_GLOBAL_ORIGIN: 'https://dmails.example.org#frag' },
  ]) {
    assert.throws(() => resolveSites(bad))
  }
})

test('listExternalAccounts uses runtime DAMAIL_*_ORIGIN from env', async () => {
  const seen: string[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    seen.push(url)
    return Response.json([{ id: 7, email: 'ext@custom.example', name: 'Custom', inboxUnread: 2 }])
  }) as typeof fetch

  try {
    const env = {
      DB: {} as D1Database,
      OAUTH_KV: {} as KVNamespace,
      OAUTH_PROVIDER: {} as Env['OAUTH_PROVIDER'],
      MAIL: { call: async () => [] },
      DAMAIL_CN_KEY: 'dm_runtime_cn_secret_key',
      DAMAIL_CN_ORIGIN: 'https://custom-cn.example.net/',
    } as Env
    const result = await listExternalAccounts(env)
    assert.deepEqual(seen, ['https://custom-cn.example.net/api/v1/accounts'])
    assert.deepEqual(result, {
      accounts: [{ id: 'cn:7', email: 'ext@custom.example', name: 'Custom', unread: 2 }],
      errors: [],
    })
  } finally {
    globalThis.fetch = original
  }
})
