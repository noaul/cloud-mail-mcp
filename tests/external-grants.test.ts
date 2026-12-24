import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { z } from 'zod/v3'
import { api } from '../src/admin'
import {
  externalGrant,
  externalList,
  getExternalGrant,
  isExternalConfigured,
  listExternalGrants,
  registerClientExternalTools,
  type ExternalAccountList,
} from '../src/external-grants'
import { registerMailTools, type MailContext } from '../src/mail'
import { type Client, digest, type Env, origin, Problem, Store } from '../src/store'

async function setupDb(extraEnv: Partial<Env> = {}) {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'test-db',
          modules: true,
          compatibilityDate: '2026-12-01',
          d1Databases: ['DB'],
          script: 'export default { fetch() { return new Response("ok") } }',
        },
      ],
    }),
  )
  const d1 = (await mf.getD1Database('DB', 'test-db')) as unknown as D1Database
  const m001 = readFileSync(new URL('../migrations/001.sql', import.meta.url), 'utf8')
  const m002 = readFileSync(new URL('../migrations/002.sql', import.meta.url), 'utf8')
  const m003 = readFileSync(new URL('../migrations/003.sql', import.meta.url), 'utf8')
  const m004 = readFileSync(new URL('../migrations/004.sql', import.meta.url), 'utf8')
  await d1.exec(m001)
  await d1.exec(m002)
  await d1.exec(m003)
  await d1.exec(m004)
  // Ensure 004.sql is idempotent
  await d1.exec(m004)

  const env: Env = {
    DB: d1,
    OAUTH_KV: {} as KVNamespace,
    OAUTH_PROVIDER: {} as Env['OAUTH_PROVIDER'],
    MAIL: { call: async () => [] },
    ...extraEnv,
  }
  return { mf, db: new Store(env), env }
}

const sampleAccounts: ExternalAccountList = {
  accounts: [
    { id: 'cn:1', email: 'cn@example.cn', name: 'CN Box', unread: 3 },
    { id: 'global:2', email: 'global@example.com', name: 'Global Box', unread: 0 },
  ],
  errors: [],
}

function mailFixture(): MailContext {
  return {
    permissions: ['read'],
    settings: { defaultDomain: 'example.org', randomLength: 10, allowDelete: false, enabled: true },
    call: async (action) => (action === 'domains' ? ['example.org'] : []),
    allowed: async () => false,
    created: async () => {},
    group: async () => '',
    quota: async () => {},
    draft: async () => ({ id: 'd1' }),
    drafts: async () => [],
    audit: async () => {},
  }
}

test('004.sql creates external_grants and external_drafts with unique dedupe', async () => {
  const { mf, db } = await setupDb()
  try {
    await db
      .stmt(
        'INSERT INTO external_drafts (id, client, account, remote, created, dedupe) VALUES (?, ?, ?, ?, ?, ?)',
        'ed-1',
        'c-1',
        'cn:1',
        'rem-1',
        1000,
        'dedupe-key-1',
      )
      .run()
    await db
      .stmt(
        'INSERT INTO external_drafts (id, client, account, remote, created, dedupe) VALUES (?, ?, ?, ?, ?, ?)',
        'ed-2',
        'c-1',
        'cn:1',
        null,
        1001,
        null,
      )
      .run()
    await assert.rejects(
      db
        .stmt(
          'INSERT INTO external_drafts (id, client, account, remote, created, dedupe) VALUES (?, ?, ?, ?, ?, ?)',
          'ed-3',
          'c-1',
          'cn:1',
          'rem-3',
          1002,
          'dedupe-key-1',
        )
        .run(),
      /UNIQUE/i,
    )
  } finally {
    await mf.dispose()
  }
})

test('existing all/managed MCP clients and REST API keys have no external access by default', async () => {
  const { mf, db } = await setupDb({ DAMAIL_CN_KEY: 'cn-secret', DAMAIL_GLOBAL_KEY: 'global-secret' })
  try {
    const allId = await db.addClient('Legacy All', { mode: 'all', accounts: [], permissions: ['read', 'send'] }, 'h1')
    const managedId = await db.addClient('Legacy Managed', { mode: 'managed', accounts: [], permissions: ['read'] }, null)
    const apiKeyId = 'api:' + crypto.randomUUID()
    await db
      .stmt(
        'INSERT INTO api_keys VALUES (?, ?, ?, ?, 1, ?)',
        apiKeyId,
        'REST App',
        'h-api',
        JSON.stringify({ permissions: ['read'], perMinute: 30, createLimit: 0, ai: false }),
        Date.now(),
      )
      .run()

    assert.equal(await getExternalGrant(db, allId), null)
    assert.equal(await getExternalGrant(db, managedId), null)
    assert.equal(await getExternalGrant(db, apiKeyId), null)

    let registerCalls = 0
    const server = new McpServer({ name: 'test', version: '1' })
    for (const cid of [allId, managedId]) {
      const client = await db.getClient(cid)
      const registered = await registerClientExternalTools(server, db, client, async () => {
        registerCalls++
      })
      assert.equal(registered, false)
    }
    const apiClient: Client = {
      id: apiKeyId,
      name: 'REST App',
      kind: 'api',
      mode: 'all',
      accounts: [],
      permissions: ['read'],
      created: Date.now(),
    }
    assert.equal(
      await registerClientExternalTools(server, db, apiClient, async () => {
        registerCalls++
      }),
      false,
    )
    assert.equal(registerCalls, 0)
  } finally {
    await mf.dispose()
  }
})

test('unconfigured env never calls external services for list or MCP registration', async () => {
  const { mf, db } = await setupDb()
  try {
    assert.equal(isExternalConfigured(db.env), false)
    const cid = await db.addClient('Client', { mode: 'managed', accounts: [], permissions: ['read'] }, 'h1')
    await db
      .stmt(
        'INSERT INTO external_grants VALUES (?, ?, ?, ?)',
        cid,
        JSON.stringify(['cn:1']),
        JSON.stringify(['read']),
        Date.now(),
      )
      .run()

    let listCalls = 0
    const listed = await externalList(db, async () => {
      listCalls++
      return sampleAccounts
    })
    assert.equal(listCalls, 0)
    assert.deepEqual(listed, {
      configured: false,
      accounts: [],
      grants: [{ clientId: cid, accounts: ['cn:1'], permissions: ['read'] }],
      errors: [],
    })

    let registerCalls = 0
    const server = new McpServer({ name: 'test', version: '1' })
    const client = await db.getClient(cid)
    assert.equal(
      await registerClientExternalTools(server, db, client, async () => {
        registerCalls++
      }),
      false,
    )
    assert.equal(registerCalls, 0)
  } finally {
    await mf.dispose()
  }
})

test('externalGrant validates MCP clients, real accounts, permissions, and supports offline revoke', async () => {
  const { mf, db, env } = await setupDb({
    DAMAIL_CN_KEY: 'super-secret-cn-key',
    DAMAIL_GLOBAL_KEY: 'super-secret-global-key',
  })
  try {
    const cid = await db.addClient('MCP App', { mode: 'selected', accounts: [], permissions: ['read'] }, 'h1')
    const listAccounts = async () => sampleAccounts

    // Unknown client rejected
    await assert.rejects(
      externalGrant(
        db,
        { clientId: crypto.randomUUID(), accounts: ['cn:1'], permissions: ['read'] },
        listAccounts,
      ),
      (err: unknown) => err instanceof Problem && err.status === 404,
    )

    // REST API key ID rejected
    await assert.rejects(
      externalGrant(
        db,
        { clientId: 'api:' + crypto.randomUUID(), accounts: ['cn:1'], permissions: ['read'] },
        listAccounts,
      ),
    )

    // Disallowed permissions rejected (no send/create/delete)
    for (const badPerm of ['send', 'create', 'delete', 'admin']) {
      await assert.rejects(
        externalGrant(db, { clientId: cid, accounts: ['cn:1'], permissions: [badPerm] }, listAccounts),
      )
    }

    // Fake external account rejected
    await assert.rejects(
      externalGrant(db, { clientId: cid, accounts: ['cn:999'], permissions: ['read'] }, listAccounts),
      (err: unknown) => err instanceof Problem && err.status === 400,
    )

    // Valid grant with deduplication
    const granted = await externalGrant(
      db,
      {
        clientId: cid,
        accounts: ['cn:1', 'global:2', 'cn:1'],
        permissions: ['read', 'attachment', 'manage', 'draft', 'read'],
      },
      listAccounts,
    )
    assert.deepEqual(granted, {
      clientId: cid,
      accounts: ['cn:1', 'global:2'],
      permissions: ['read', 'attachment', 'manage', 'draft'],
    })

    // externalList returns accounts, grants, and redacts any leaked secret from errors
    const listed = await externalList(db, async () => ({
      accounts: sampleAccounts.accounts,
      errors: ['auth failed for super-secret-cn-key'],
    }))
    assert.equal(listed.configured, true)
    assert.deepEqual(listed.accounts, sampleAccounts.accounts)
    assert.deepEqual(listed.grants, [granted])
    assert.deepEqual(listed.errors, ['auth failed for [redacted]'])
    assert.doesNotMatch(JSON.stringify(listed), /super-secret-cn-key|super-secret-global-key/)

    // Offline revoke works when remote throws and even when unconfigured
    env.DAMAIL_CN_KEY = undefined
    env.DAMAIL_GLOBAL_KEY = undefined
    let remoteCalled = false
    const revoked = await externalGrant(
      db,
      { clientId: cid, accounts: [], permissions: [] },
      async () => {
        remoteCalled = true
        throw new Error('offline')
      },
    )
    assert.equal(remoteCalled, false)
    assert.deepEqual(revoked, { clientId: cid, accounts: [], permissions: [] })
    assert.equal(await getExternalGrant(db, cid), null)

    // Re-grant then revoke by empty permissions array offline
    env.DAMAIL_CN_KEY = 'super-secret-cn-key'
    await externalGrant(db, { clientId: cid, accounts: ['cn:1'], permissions: ['read'] }, async () => ({
      accounts: [sampleAccounts.accounts[0]],
      errors: [],
    }))
    await externalGrant(db, { clientId: cid, accounts: ['cn:1'], permissions: [] }, async () => {
      throw new Error('should not call remote on revoke')
    })
    assert.equal(await getExternalGrant(db, cid), null)
  } finally {
    await mf.dispose()
  }
})

test('client revocation and Store.clean remove external_grants rows', async () => {
  const { mf, db } = await setupDb({ DAMAIL_CN_KEY: 'cn-key' })
  try {
    const c1 = await db.addClient('C1', { mode: 'managed', accounts: [], permissions: ['read'] }, 'h1')
    const c2 = await db.addClient('C2', { mode: 'managed', accounts: [], permissions: ['read'] }, 'h2')
    const listAccounts = async () => ({ accounts: [sampleAccounts.accounts[0]], errors: [] })
    await externalGrant(db, { clientId: c1, accounts: ['cn:1'], permissions: ['read'] }, listAccounts)
    await externalGrant(db, { clientId: c2, accounts: ['cn:1'], permissions: ['draft'] }, listAccounts)

    await db.revokeClient(c1)
    assert.equal(await getExternalGrant(db, c1), null)
    const row1 = await db.stmt('SELECT * FROM external_grants WHERE client=?', c1).first()
    assert.equal(row1, null)

    // Simulate orphaned grant after raw client deletion
    await db.stmt('DELETE FROM clients WHERE id=?', c2).run()
    assert.deepEqual(await listExternalGrants(db), [])
    await db.clean()
    const row2 = await db.stmt('SELECT * FROM external_grants WHERE client=?', c2).first()
    assert.equal(row2, null)
  } finally {
    await mf.dispose()
  }
})

test('registerClientExternalTools awaits registration, filters unconfigured nodes, and isolates failures', async () => {
  const { mf, db, env } = await setupDb({ DAMAIL_CN_KEY: 'cn-key', DAMAIL_GLOBAL_KEY: 'global-key' })
  try {
    const cid = await db.addClient('OAuth Client', { mode: 'managed', accounts: [], permissions: ['read'] }, null)
    await externalGrant(
      db,
      { clientId: cid, accounts: ['cn:1', 'global:2'], permissions: ['read', 'draft'] },
      async () => sampleAccounts,
    )
    const client = await db.getClient(cid)

    // Only CN configured -> only cn:1 passed
    env.DAMAIL_GLOBAL_KEY = undefined
    const seen: { accounts: string[]; permissions: string[] }[] = []
    const server = new McpServer({ name: 'cloud-mail', version: '1.0.0' })
    registerMailTools(server, mailFixture())
    const ok = await registerClientExternalTools(server, db, client, async (srv, passedEnv, passedClient, grant) => {
      assert.equal(passedEnv, env)
      assert.equal(passedClient.id, cid)
      seen.push(grant)
      srv.registerTool(
        'external_ping',
        { description: 'test external tool', inputSchema: z.object({}).strict() },
        async () => ({ content: [{ type: 'text', text: JSON.stringify(grant) }] }),
      )
    })
    assert.equal(ok, true)
    assert.deepEqual(seen, [{ accounts: ['cn:1'], permissions: ['read', 'draft'] }])

    const mcpClient = new McpClient({ name: 'tester', version: '1' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await server.connect(a)
    await mcpClient.connect(b)
    try {
      const names = (await mcpClient.listTools()).tools.map((t) => t.name)
      assert.equal(names.length, 12)
      assert.ok(names.includes('domain_list'))
      assert.ok(names.includes('external_ping'))
    } finally {
      await mcpClient.close()
      await server.close()
    }

    // Registration failure does not break original tools
    const server2 = new McpServer({ name: 'cloud-mail', version: '1.0.0' })
    registerMailTools(server2, mailFixture())
    const ok2 = await registerClientExternalTools(server2, db, client, async () => {
      throw new Error('upstream boom')
    })
    assert.equal(ok2, false)
    const mcpClient2 = new McpClient({ name: 'tester', version: '1' })
    const [c, d] = InMemoryTransport.createLinkedPair()
    await server2.connect(c)
    await mcpClient2.connect(d)
    try {
      const names = (await mcpClient2.listTools()).tools.map((t) => t.name)
      assert.equal(names.length, 11)
      assert.ok(names.includes('domain_list'))
    } finally {
      await mcpClient2.close()
      await server2.close()
    }
  } finally {
    await mf.dispose()
  }
})

test('admin api handles externalList, externalGrant, auth checks, and revoke cleanup', async () => {
  const { mf, db } = await setupDb()
  try {
    const sessionSecret = 'test-admin-session-secret'
    await db
      .stmt("INSERT INTO sessions VALUES (?, 'admin', NULL, ?)", await digest(sessionSecret), Date.now() + 60_000)
      .run()
    const cookie = `__Host-session=${sessionSecret}`

    // Unauthenticated GET rejected
    await assert.rejects(
      api(new Request(`${origin}/api/externalList`, { method: 'GET' }), db),
      (err: unknown) => err instanceof Problem && err.status === 401,
    )

    const cid = await db.addClient('Admin Test Client', { mode: 'managed', accounts: [], permissions: ['read'] }, 'h1')
    await db
      .stmt(
        'INSERT INTO external_grants VALUES (?, ?, ?, ?)',
        cid,
        JSON.stringify(['cn:1']),
        JSON.stringify(['read']),
        Date.now(),
      )
      .run()

    // Authenticated GET /api/externalList (unconfigured -> no remote call)
    const getRes = await api(
      new Request(`${origin}/api/externalList`, { method: 'GET', headers: { Cookie: cookie } }),
      db,
    )
    assert.equal(getRes.status, 200)
    assert.deepEqual(await getRes.json(), {
      configured: false,
      accounts: [],
      grants: [{ clientId: cid, accounts: ['cn:1'], permissions: ['read'] }],
      errors: [],
    })

    // Authenticated POST /api/externalList
    const postListRes = await api(
      new Request(`${origin}/api/externalList`, {
        method: 'POST',
        headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
      db,
    )
    assert.equal(postListRes.status, 200)
    assert.deepEqual(await postListRes.json(), {
      ok: true,
      configured: false,
      accounts: [],
      grants: [{ clientId: cid, accounts: ['cn:1'], permissions: ['read'] }],
      errors: [],
    })

    // Authenticated POST /api/externalGrant offline revoke
    const revokeGrantRes = await api(
      new Request(`${origin}/api/externalGrant`, {
        method: 'POST',
        headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: cid, accounts: [], permissions: [] }),
      }),
      db,
    )
    assert.equal(revokeGrantRes.status, 200)
    assert.deepEqual(await revokeGrantRes.json(), {
      ok: true,
      clientId: cid,
      accounts: [],
      permissions: [],
    })
    assert.equal(await getExternalGrant(db, cid), null)

    // Re-insert grant, then revoke whole client via /api/revoke
    await db
      .stmt(
        'INSERT INTO external_grants VALUES (?, ?, ?, ?)',
        cid,
        JSON.stringify(['global:2']),
        JSON.stringify(['draft']),
        Date.now(),
      )
      .run()
    const revokeClientRes = await api(
      new Request(`${origin}/api/revoke`, {
        method: 'POST',
        headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: cid }),
      }),
      db,
    )
    assert.equal(revokeClientRes.status, 200)
    assert.equal(await db.stmt('SELECT * FROM external_grants WHERE client=?', cid).first(), null)
  } finally {
    await mf.dispose()
  }
})
