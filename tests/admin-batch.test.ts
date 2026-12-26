import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { api } from '../src/admin'
import { digest, type Env, origin, Problem, Store } from '../src/store'

async function setupAdminEnv() {
  const accounts: { id: number; email: string; name: string; primary: boolean; unread: number }[] = [
    { id: 1, email: 'root@example.org', name: '主账号', primary: true, unread: 0 },
  ]
  let nextId = 10
  const calls: string[] = []

  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'test-admin-batch',
          modules: true,
          compatibilityDate: '2026-12-01',
          d1Databases: ['DB'],
          script: 'export default { fetch() { return new Response("ok") } }',
        },
      ],
    }),
  )
  const d1 = (await mf.getD1Database('DB', 'test-admin-batch')) as unknown as D1Database
  for (const m of ['001', '002', '003', '004', '005']) {
    await d1.exec(readFileSync(new URL(`../migrations/${m}.sql`, import.meta.url), 'utf8'))
  }

  const env: Env = {
    DB: d1,
    OAUTH_KV: {} as KVNamespace,
    OAUTH_PROVIDER: {} as Env['OAUTH_PROVIDER'],
    MAIL: {
      async call(action, args) {
        calls.push(action)
        if (action === 'domains') return ['example.org', 'example.net']
        if (action === 'accounts') return [...accounts]
        if (action === 'create') {
          const email = String(args.email)
          if (accounts.some((a) => a.email === email)) throw new Error('地址已存在')
          const created = { id: nextId++, email, name: '', primary: false, unread: 0 }
          accounts.push(created)
          return created
        }
        if (action === 'rename') {
          const found = accounts.find((a) => a.id === args.accountId)
          if (!found) throw new Error('地址不存在')
          found.name = String(args.name)
          return {}
        }
        if (action === 'delete') {
          const idx = accounts.findIndex((a) => a.id === args.accountId && a.email === args.email)
          if (idx < 0) throw new Error('地址不存在')
          accounts.splice(idx, 1)
          return { ok: true }
        }
        throw new Error('Unexpected action ' + action)
      },
    },
  }

  const db = new Store(env)
  const sessionSecret = 'batch-admin-secret'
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

  return { mf, db, accounts, calls, post }
}

test('inboxes/batch creates same-prefix mailboxes across domains and reports partial conflicts', async () => {
  const { mf, calls, post, db } = await setupAdminEnv()
  try {
    const res1 = await post('inboxes/batch', {
      items: [
        { prefix: 'team', domain: 'example.org' },
        { prefix: 'team', domain: 'example.net' },
        { prefix: 'team01', domain: 'example.org' },
      ],
      name: '项目组',
      group: '科研',
    })
    assert.equal(res1.status, 200)
    assert.equal(res1.data.ok, true)
    assert.equal(res1.data.created.length, 3)
    assert.equal(res1.data.failed.length, 0)
    assert.deepEqual(
      res1.data.created.map((c: any) => c.email),
      ['team@example.org', 'team@example.net', 'team01@example.org'],
    )
    // Memoized domains RPC: called only once for the entire batch
    assert.equal(calls.filter((c) => c === 'domains').length, 1)

    // Partial conflict: team@example.org exists, team02@example.org is new
    const res2 = await post('inboxes/batch', {
      items: [
        { prefix: 'team', domain: 'example.org' },
        { prefix: 'team02', domain: 'example.org' },
      ],
      group: '科研',
    })
    assert.equal(res2.data.created.length, 1)
    assert.equal(res2.data.created[0].email, 'team02@example.org')
    assert.equal(res2.data.failed.length, 1)
    assert.equal(res2.data.failed[0].prefix, 'team')

    const state = await db.state(await db.settings())
    const createdAcc = state.accounts.find((a: any) => a.email === 'team@example.org')
    assert.equal(createdAcc?.group, '科研')
    assert.equal(createdAcc?.name, '项目组')
    assert.equal(createdAcc?.managed, true)
  } finally {
    await mf.dispose()
  }
})

test('manage/batch updates groups, renames, and enforces primary & global delete protections', async () => {
  const { mf, calls, post, db } = await setupAdminEnv()
  try {
    const batch = await post('inboxes/batch', {
      items: [
        { prefix: 'box01', domain: 'example.org' },
        { prefix: 'box02', domain: 'example.org' },
      ],
    })
    const ids = batch.data.created.map((c: any) => c.id)

    // Batch group update (including clearing group)
    const grp = await post('manage/batch', { action: 'group', accountIds: ids, group: '批量分组' })
    assert.deepEqual(grp.data.succeeded, ids)
    let state = await db.state(await db.settings())
    for (const id of ids) {
      assert.equal(state.accounts.find((a: any) => a.id === id)?.group, '批量分组')
    }

    const clr = await post('manage/batch', { action: 'group', accountIds: ids, group: '' })
    assert.deepEqual(clr.data.succeeded, ids)
    state = await db.state(await db.settings())
    for (const id of ids) {
      assert.equal(state.accounts.find((a: any) => a.id === id)?.group, '')
    }

    // Batch rename
    const ren = await post('manage/batch', { action: 'rename', accountIds: ids, name: '统一显示名' })
    assert.deepEqual(ren.data.succeeded, ids)

    // Batch delete blocked when allowDelete is false
    await assert.rejects(
      post('manage/batch', {
        action: 'delete',
        items: [{ accountId: ids[0], confirmEmail: 'box01@example.org' }],
      }),
      (err: unknown) => err instanceof Problem && /禁用/.test(err.message),
    )

    // Enable allowDelete, attempt deleting primary + non-primary -> primary rejected, non-primary deleted
    const s = await db.settings()
    await db.saveSettings({ ...s, allowDelete: true })
    calls.length = 0
    const del = await post('manage/batch', {
      action: 'delete',
      items: [
        { accountId: 1, confirmEmail: 'root@example.org' },
        { accountId: ids[0], confirmEmail: 'box01@example.org' },
        { accountId: ids[1], confirmEmail: 'box02@example.org' },
      ],
    })
    assert.deepEqual(del.data.succeeded, ids)
    assert.equal(del.data.failed.length, 1)
    assert.equal(del.data.failed[0].accountId, 1)
    // Memoized accounts RPC: called only once across all 3 delete checks
    assert.equal(calls.filter((c) => c === 'accounts').length, 1)

    state = await db.state(await db.settings())
    assert.equal(state.accounts.length, 1)
    assert.equal(state.accounts[0].email, 'root@example.org')
  } finally {
    await mf.dispose()
  }
})
