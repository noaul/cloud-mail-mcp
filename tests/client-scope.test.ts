import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider'
import { api } from '../src/admin'
import { runMail } from '../src/mail'
import { consent } from '../src/oauth'
import { digest, type Env, origin, Problem, Store } from '../src/store'

async function setupEnv() {
  const accounts: { id: number; email: string; name: string; primary: boolean; unread: number }[] = [
    { id: 1, email: 'root@example.org', name: '主账号', primary: true, unread: 0 },
    { id: 2, email: 'team@example.org', name: '团队1', primary: false, unread: 0 },
    { id: 3, email: 'team@example.net', name: '团队2', primary: false, unread: 0 },
    { id: 4, email: 'team01@example.org', name: '团队01', primary: false, unread: 0 },
    { id: 5, email: 'vip88@example.org', name: 'VIP', primary: false, unread: 0 },
    { id: 6, email: 'other@example.org', name: '其他', primary: false, unread: 0 },
    { id: 7, email: 'manual@example.org', name: '原邮箱手动', primary: false, unread: 0 },
  ]
  const calls: string[] = []

  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'test-client-scope',
          modules: true,
          compatibilityDate: '2026-12-01',
          d1Databases: ['DB'],
          script: 'export default { fetch() { return new Response("ok") } }',
        },
      ],
    }),
  )
  const d1 = (await mf.getD1Database('DB', 'test-client-scope')) as unknown as D1Database
  for (const m of ['001', '002', '003', '004', '005']) {
    await d1.exec(readFileSync(new URL(`../migrations/${m}.sql`, import.meta.url), 'utf8'))
  }

  // Seed boxes metadata:
  // id 2,3 managed in group '科研'; id 4 managed in group '测试'; id 5 unmanaged in group 'VIP组';
  // id 6 managed with empty group; id 7 has no row in boxes -> default group '手动创建'
  await d1.batch([
    d1.prepare("INSERT INTO boxes VALUES (2, 1, '科研', 100)"),
    d1.prepare("INSERT INTO boxes VALUES (3, 1, '科研', 100)"),
    d1.prepare("INSERT INTO boxes VALUES (4, 1, '测试', 100)"),
    d1.prepare("INSERT INTO boxes VALUES (5, 0, 'VIP组', 100)"),
    d1.prepare("INSERT INTO boxes VALUES (6, 1, '', 100)"),
  ])

  const env: Env = {
    DB: d1,
    OAUTH_KV: {} as KVNamespace,
    OAUTH_PROVIDER: {} as Env['OAUTH_PROVIDER'],
    MAIL: {
      async call(action, args) {
        calls.push(action)
        if (action === 'domains') return ['example.org', 'example.net']
        if (action === 'accounts') return [...accounts]
        if (action === 'list') return []
        throw new Error('Unexpected action ' + action + ' ' + JSON.stringify(args))
      },
    },
  }

  const db = new Store(env)
  const sessionSecret = 'scope-admin-secret'
  await db
    .stmt("INSERT INTO sessions VALUES (?, 'admin', NULL, ?)", await digest(sessionSecret), Date.now() + 60_000)
    .run()
  const cookie = `__Host-session=${sessionSecret}`

  async function post(path: string, body: unknown) {
    const res = await api(
      new Request(`${origin}/api/${path}`, {
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: origin,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
      db,
    )
    return { status: res.status, data: (await res.json()) as any }
  }

  function createMockOAuth(): OAuthHelpers {
    const reqObj = {
      responseType: 'code',
      clientId: 'cli-1',
      redirectUri: 'https://gemini.google.com/callback',
      scope: ['mail'],
      state: 'st1',
      codeChallenge: 'challenge',
      codeChallengeMethod: 'S256',
    }
    return {
      parseAuthRequest: async () => reqObj as any,
      describeConsent: async () =>
        ({
          clientName: 'Gemini Web',
          redirectUri: 'https://gemini.google.com/callback',
          redirectHost: 'gemini.google.com',
          redirectIsLoopback: false,
        }) as any,
      beginConsent: async () => ({
        handle: 'handle-123',
        headers: new Headers(),
      }) as any,
      approveConsent: async (_req, handle) => {
        assert.equal(handle, 'handle-123')
        return { request: reqObj, headers: new Headers() } as any
      },
      denyConsent: async () => ({ headers: new Headers({ Location: 'https://gemini.google.com/denied' }) }) as any,
      completeAuthorization: async ({ metadata }) => ({
        redirectTo: `https://gemini.google.com/callback?code=ok&cid=${(metadata as any).id}`,
      }) as any,
    } as OAuthHelpers
  }

  return { mf, db, env, cookie, calls, post, createMockOAuth }
}

test('client scope supports multi-prefix and multi-group rules while protecting primary mailbox', async () => {
  const { mf, db, post } = await setupEnv()
  try {
    // 1. Multi-prefix + multi-group in selected mode; primary prefix 'root' must NOT grant primary account
    const created = await post('clients', {
      name: 'Gemini',
      permissions: ['read', 'manage'],
      mode: 'selected',
      accounts: [],
      groups: ['手动创建'],
      prefixes: ['TEAM', 'vip', 'root'],
    })
    assert.equal(created.status, 200)
    const client = await db.getClient(created.data.id)
    assert.deepEqual(client.prefixes, ['team', 'vip', 'root'])
    assert.deepEqual(client.groups, ['手动创建'])

    const s = await db.settings()
    const ctx = await db.context(client, s)
    const visible = (await runMail(ctx, 'inbox_list', {})) as { id: number; email: string }[]
    assert.deepEqual(
      visible.map((a) => a.id).sort((a, b) => a - b),
      [2, 3, 4, 5, 7],
    )
    // Primary mailbox (1) and unrelated mailbox (6) remain denied
    assert.equal(await ctx.allowed(1), false)
    assert.equal(await ctx.allowed(6), false)

    // 2. Dynamic group membership change takes effect immediately
    await post('manage', { action: 'group', accountId: 6, group: '手动创建' })
    const ctx2 = await db.context(client, s)
    assert.equal(await ctx2.allowed(6), true)
    await post('manage', { action: 'group', accountId: 6, group: '别的分组' })
    const ctx3 = await db.context(client, s)
    assert.equal(await ctx3.allowed(6), false)

    // 3. Explicit account selection can still include primary if user specifically selects it
    await post('clients/update', {
      id: client.id,
      permissions: ['read'],
      mode: 'selected',
      accounts: [1],
      groups: ['科研'],
      prefixes: [],
    })
    const updated = await db.getClient(client.id)
    const ctx4 = await db.context(updated, s)
    const visible2 = (await runMail(ctx4, 'inbox_list', {})) as { id: number }[]
    assert.deepEqual(
      visible2.map((a) => a.id).sort((a, b) => a - b),
      [1, 2, 3],
    )

    // 4. Switching to 'all' clears accounts/groups/prefixes cleanly
    await post('clients/update', {
      id: client.id,
      permissions: ['read'],
      mode: 'all',
      accounts: [2],
      groups: ['科研'],
      prefixes: ['team'],
    })
    const allClient = await db.getClient(client.id)
    assert.deepEqual(allClient.accounts, [])
    assert.deepEqual(allClient.groups, [])
    assert.deepEqual(allClient.prefixes, [])

    // 5. Legacy policy JSON without groups/prefixes parses cleanly
    await db
      .stmt('INSERT INTO clients VALUES (?,?,?,?,?,?)', '00000000-0000-4000-8000-000000000001', 'legacy', 'token', null, JSON.stringify({ permissions: ['read'], mode: 'managed', accounts: [5] }), Date.now())
      .run()
    const legacy = await db.getClient('00000000-0000-4000-8000-000000000001')
    assert.deepEqual(legacy.groups, [])
    assert.deepEqual(legacy.prefixes, [])
    const legacyCtx = await db.context(legacy, s)
    assert.equal(await legacyCtx.allowed(5), true)
    assert.equal(await legacyCtx.allowed(2), true)
    assert.equal(await legacyCtx.allowed(1), false)
  } finally {
    await mf.dispose()
  }
})

test('OAuth does not offer managed read access if mailbox loading fails', async () => {
  const { mf, db, cookie, createMockOAuth } = await setupEnv()
  try {
    db.env.MAIL.call = async () => { throw new Error('offline') }
    const response = await consent(new Request(origin + '/oauth/authorize', {
      headers: { Cookie: cookie },
    }), db, createMockOAuth())
    const html = await response.text()
    assert.match(html, /自建邮箱列表加载失败/)
    assert.doesNotMatch(html, /<input[^>]*name="grant"/)
    assert.match(html, /value="approve" disabled/)
    assert.match(html, /value="deny"/)
  } finally {
    await mf.dispose()
  }
})

test('OAuth consent renders mailbox/group/prefix selectors and saves chosen scope', async () => {
  const { mf, db, cookie, createMockOAuth } = await setupEnv()
  try {
    const oauth = createMockOAuth()

    // GET renders mailboxes, groups, and prefixes
    const getRes = await consent(
      new Request(`${origin}/oauth/authorize?client_id=cli-1`, {
        method: 'GET',
        headers: { Cookie: cookie },
      }),
      db,
      oauth,
    )
    assert.equal(getRes.status, 200)
    const html = await getRes.text()
    assert.match(html, /team@example\.org/)
    assert.match(html, /name="group" value="科研"/)
    assert.match(html, /name="prefix" value="team"/)
    assert.match(html, /name="customPrefixes"/)
    assert.match(html, /name="suffix" value="example\.org"/)
    assert.match(html, /name="account" value="1"/)

    // POST with selected mode + multi-group + multi-prefix + custom prefix + explicit account
    const params = new URLSearchParams()
    params.set('handle', 'handle-123')
    params.set('decision', 'approve')
    params.append('grant', 'read')
    params.append('grant', 'manage')
    params.set('mode', 'selected')
    params.append('group', '科研')
    params.append('group', 'VIP组')
    params.append('prefix', 'team')
    params.set('customPrefixes', 'manual, other')
    params.append('suffix', 'example.org')
    params.append('account', '1')

    const postRes = await consent(
      new Request(`${origin}/oauth/authorize`, {
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: origin,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
      }),
      db,
      oauth,
    )
    assert.equal(postRes.status, 303)
    const loc = new URL(postRes.headers.get('Location')!)
    const clientId = loc.searchParams.get('cid')!
    assert.ok(clientId)

    const client = await db.getClient(clientId)
    assert.equal(client.mode, 'selected')
    assert.deepEqual(client.permissions, ['read', 'manage'])
    assert.deepEqual(client.accounts, [1])
    assert.deepEqual(client.groups, ['科研', 'VIP组'])
    assert.deepEqual(client.prefixes, ['team', 'manual', 'other'])
    assert.deepEqual(client.suffixes, ['example.org'])

    // Verify enforcement via MailContext
    const ctx = await db.context(client, await db.settings())
    const visible = (await runMail(ctx, 'inbox_list', {})) as { id: number }[]
    assert.deepEqual(
      visible.map((a) => a.id).sort((a, b) => a - b),
      [1, 2, 3, 4, 5, 6, 7],
    )

    // POST with selected mode and nothing chosen must fail
    const emptySelected = new URLSearchParams({
      handle: 'handle-123',
      decision: 'approve',
      grant: 'read',
      mode: 'selected',
    })
    await assert.rejects(
      consent(
        new Request(`${origin}/oauth/authorize`, {
          method: 'POST',
          headers: {
            Cookie: cookie,
            Origin: origin,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: emptySelected.toString(),
        }),
        db,
        oauth,
      ),
      (err: unknown) => err instanceof Problem && /至少勾选/.test(err.message),
    )

    // POST with nonexistent account ID must fail
    const badAcc = new URLSearchParams({
      handle: 'handle-123',
      decision: 'approve',
      grant: 'read',
      mode: 'selected',
      account: '9999',
    })
    await assert.rejects(
      consent(
        new Request(`${origin}/oauth/authorize`, {
          method: 'POST',
          headers: {
            Cookie: cookie,
            Origin: origin,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: badAcc.toString(),
        }),
        db,
        oauth,
      ),
      (err: unknown) => err instanceof Problem && /不存在/.test(err.message),
    )

    // Legacy minimal POST (no mode/accounts/groups/prefixes) remains compatible -> defaults to managed
    const legacyPost = new URLSearchParams({
      handle: 'handle-123',
      decision: 'approve',
      grant: 'read',
    })
    const legacyRes = await consent(
      new Request(`${origin}/oauth/authorize`, {
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: origin,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: legacyPost.toString(),
      }),
      db,
      oauth,
    )
    assert.equal(legacyRes.status, 303)
    const legacyId = new URL(legacyRes.headers.get('Location')!).searchParams.get('cid')!
    const legacyClient = await db.getClient(legacyId)
    assert.equal(legacyClient.mode, 'managed')
    assert.deepEqual(legacyClient.accounts, [])
    assert.deepEqual(legacyClient.groups, [])
    assert.deepEqual(legacyClient.prefixes, [])
  } finally {
    await mf.dispose()
  }
})
