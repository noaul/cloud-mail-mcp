import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { api } from '../src/admin'
import {
  connectDaMailWithLogin,
  DAMAIL_ALL_SCOPES,
  getExternalConnectorStatuses,
  handleExternalConfig,
  resolveExternalConnectors,
} from '../src/external-connectors'
import { digest, type Env, origin, Problem, Store } from '../src/store'

async function setupDb(extraEnv: Partial<Env> = {}) {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'test-ext-connectors',
          modules: true,
          compatibilityDate: '2026-12-01',
          d1Databases: ['DB'],
          script: 'export default { fetch() { return new Response("ok") } }',
        },
      ],
    }),
  )
  const d1 = (await mf.getD1Database('DB', 'test-ext-connectors')) as unknown as D1Database
  for (const m of ['001', '002', '003', '004', '005', '006']) {
    await d1.exec(readFileSync(new URL(`../migrations/${m}.sql`, import.meta.url), 'utf8'))
  }
  const env: Env = {
    DB: d1,
    OAUTH_KV: {} as KVNamespace,
    OAUTH_PROVIDER: {} as Env['OAUTH_PROVIDER'],
    MAIL: { call: async () => [] },
    ...extraEnv,
  }
  const db = new Store(env)
  const sessionSecret = 'ext-connector-admin-secret'
  await db
    .stmt("INSERT INTO sessions VALUES (?, 'admin', NULL, ?)", await digest(sessionSecret), Date.now() + 60_000)
    .run()
  const cookie = `__Host-session=${sessionSecret}`
  return { mf, db, env, cookie }
}

async function withMockFetch<T>(
  handler: (url: URL, init: RequestInit) => Promise<Response> | Response,
  fn: () => Promise<T>,
): Promise<T> {
  const original = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    return handler(new URL(urlStr), init ?? {})
  }) as typeof fetch
  try {
    return await fn()
  } finally {
    globalThis.fetch = original
  }
}

test('external connectors support manual key replacement, validation, clear, and reset to env', async () => {
  const { mf, db, env, cookie } = await setupDb({
    DAMAIL_CN_KEY: 'dm_env_cn_fallback_key_123456',
  })
  try {
    const initial = await getExternalConnectorStatuses(env)
    assert.equal(initial.cn.configured, true)
    assert.equal(initial.cn.source, 'env')
    assert.equal(initial.cn.keyPreview, 'dm_env_cn_…')
    assert.equal(initial.global.configured, false)
    assert.equal(initial.global.source, 'none')

    const seenAuth: string[] = []
    await withMockFetch((url, init) => {
      const headers = new Headers(init.headers)
      const auth = headers.get('authorization') ?? ''
      seenAuth.push(`${url.origin}${url.pathname}:${auth}`)
      if (auth === 'Bearer dm_new_manual_key_abcdef123456') {
        return Response.json([
          { id: 1, email: 'a@example.org', name: 'A', inboxUnread: 0 },
          { id: 2, email: 'b@example.org', name: 'B', inboxUnread: 3 },
        ])
      }
      if (auth === 'Bearer dm_env_cn_fallback_key_123456') {
        return Response.json([{ id: 1, email: 'a@example.org', name: 'A', inboxUnread: 0 }])
      }
      return Response.json({ error: 'unauthorized' }, { status: 401 })
    }, async () => {
      // Invalid key rejected before saving; env fallback remains intact.
      await assert.rejects(
        handleExternalConfig(env, {
          action: 'save',
          instance: 'cn',
          apiKey: 'dm_wrong_key_12345678901234',
        }),
        (err: unknown) => err instanceof Problem && err.status === 400,
      )
      assert.equal((await getExternalConnectorStatuses(env)).cn.source, 'env')

      // Valid key + custom origin verified and saved; plaintext key never returned.
      const saved = await handleExternalConfig(env, {
        action: 'save',
        instance: 'cn',
        origin: 'https://cn-new.example.org/',
        apiKey: 'dm_new_manual_key_abcdef123456',
      })
      assert.equal(saved.accountCount, 2)
      assert.equal(saved.connector.source, 'db')
      assert.equal(saved.connector.origin, 'https://cn-new.example.org')
      assert.equal(saved.connector.customOrigin, true)
      assert.equal(saved.connector.keyPreview, 'dm_new_man…')
      assert.doesNotMatch(JSON.stringify(saved), /dm_new_manual_key_abcdef123456/)

      // Resolved env uses the D1 override.
      const resolved = await resolveExternalConnectors(env)
      assert.equal(resolved.env.DAMAIL_CN_KEY, 'dm_new_manual_key_abcdef123456')
      assert.equal(resolved.env.DAMAIL_CN_ORIGIN, 'https://cn-new.example.org')

      // Admin GET /api/externalConfig never leaks full keys.
      const cfgRes = await api(
        new Request(`${origin}/api/externalConfig`, { method: 'GET', headers: { Cookie: cookie } }),
        db,
      )
      assert.equal(cfgRes.status, 200)
      const cfgText = await cfgRes.text()
      assert.doesNotMatch(cfgText, /dm_new_manual_key_abcdef123456|dm_env_cn_fallback_key_123456/)

      // Clearing explicitly disables the connector even though env fallback exists.
      const cleared = await handleExternalConfig(env, {
        action: 'clear',
        instance: 'cn',
        keepOrigin: true,
      })
      assert.equal(cleared.connector.configured, false)
      assert.equal(cleared.connector.source, 'none')
      assert.equal(cleared.connector.hasEnvFallback, true)
      assert.equal((await resolveExternalConnectors(env)).env.DAMAIL_CN_KEY, undefined)

      // Resetting removes D1 override and restores env fallback + default origin.
      const reset = await handleExternalConfig(env, {
        action: 'reset',
        instance: 'cn',
      })
      assert.equal(reset.connector.configured, true)
      assert.equal(reset.connector.source, 'env')
      assert.equal(reset.connector.origin, 'https://damail.example.org')

      // Test action verifies active env key.
      const tested = await handleExternalConfig(env, { action: 'test', instance: 'cn' })
      assert.equal(tested.accountCount, 1)
    })
  } finally {
    await mf.dispose()
  }
})

test('connectDaMailWithLogin logs in, issues all-account all-scope key without logging out, and saves it', async () => {
  const { mf, env } = await setupDb()
  try {
    const requests: { method: string; path: string; body?: unknown; headers: Record<string, string | null> }[] = []
    const issuedSecret = 'dm_issued_by_login_all_accounts_987654321'

    await withMockFetch(async (url, init) => {
      const headers = new Headers(init.headers)
      const method = init.method ?? 'GET'
      const body = init.body ? JSON.parse(String(init.body)) : undefined
      requests.push({
        method,
        path: `${url.origin}${url.pathname}`,
        body,
        headers: {
          cookie: headers.get('cookie'),
          'x-damail': headers.get('x-damail'),
          authorization: headers.get('authorization'),
        },
      })

      if (url.pathname === '/api/auth/login' && method === 'POST') {
        if (body.username === 'admin' && body.password === 'correct-pass') {
          return new Response(JSON.stringify({ id: 1, username: 'admin' }), {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'Set-Cookie': 'dm_session=sess_tok_abc123; Path=/; HttpOnly; Secure; SameSite=Lax',
            },
          })
        }
        return Response.json({ error: 'wrong' }, { status: 401 })
      }
      if (url.pathname === '/api/admin/api-keys' && method === 'POST') {
        assert.equal(headers.get('cookie'), 'dm_session=sess_tok_abc123')
        assert.equal(headers.get('x-damail'), '1')
        assert.deepEqual(body.scopes, [...DAMAIL_ALL_SCOPES])
        assert.equal(body.accountIds, null)
        return Response.json({ id: 9, name: body.name, key: issuedSecret }, { status: 201 })
      }
      if (url.pathname === '/api/v1/accounts' && method === 'GET') {
        assert.equal(headers.get('authorization'), `Bearer ${issuedSecret}`)
        return Response.json([
          { id: 1, email: 'a@example.org', name: 'A', inboxUnread: 1 },
          { id: 2, email: 'b@example.org', name: 'B', inboxUnread: 0 },
          { id: 3, email: 'c@example.org', name: 'C', inboxUnread: 4 },
        ])
      }
      return new Response('not found', { status: 404 })
    }, async () => {
      // Wrong password returns 401 cleanly.
      await assert.rejects(
        connectDaMailWithLogin(env, {
          instance: 'global',
          username: 'admin',
          password: 'wrong',
        }),
        (err: unknown) => err instanceof Problem && err.status === 401 && /密码错误/.test(err.message),
      )

      // Valid login issues all-account, all-scope key and saves it.
      const res = await connectDaMailWithLogin(env, {
        instance: 'global',
        origin: 'https://dmails.example.org',
        username: 'admin',
        password: 'correct-pass',
        keyName: 'Mail Hub MCP global',
      })
      assert.equal(res.accountCount, 3)
      assert.equal(res.allAccounts, true)
      assert.deepEqual(res.scopes, [...DAMAIL_ALL_SCOPES])
      assert.equal(res.connector.source, 'db')
      assert.equal(res.connector.configured, true)
      assert.doesNotMatch(JSON.stringify(res), new RegExp(issuedSecret))
      // Must NOT call /api/auth/logout (which would revoke user's own browser sessions on DaMail).
      assert.ok(!requests.some((r) => r.path.endsWith('/api/auth/logout')))

      const resolved = await resolveExternalConnectors(env)
      assert.equal(resolved.env.DAMAIL_GLOBAL_KEY, issuedSecret)
    })
  } finally {
    await mf.dispose()
  }
})
