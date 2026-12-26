import assert from 'node:assert/strict'
import test from 'node:test'
import {
  cleanupUnapprovedOAuthClients,
  DEFAULT_MCP_ORIGINS,
  formatOAuthErrorTool,
  isAllowedMcpOrigin,
  normalizeDcrRequest,
} from '../src/oauth-compat'

test('isAllowedMcpOrigin allows server calls, current origin, mainstream agents, and extra env origins', () => {
  const gateway = 'https://mails.example.org'
  assert.equal(isAllowedMcpOrigin(null, gateway), true)
  assert.equal(isAllowedMcpOrigin(gateway, gateway), true)
  for (const agentOrigin of [
    'https://chatgpt.com',
    'https://gemini.google.com',
    'https://claude.ai',
    'https://agent.meta.ai',
    'https://www.perplexity.ai',
    'https://cursor.com',
    'https://chat.deepseek.com',
    'https://kimi.com',
  ]) {
    assert.ok(DEFAULT_MCP_ORIGINS.includes(agentOrigin))
    assert.equal(isAllowedMcpOrigin(agentOrigin, gateway), true)
  }
  assert.equal(isAllowedMcpOrigin('https://evil.example', gateway), false)
  assert.equal(
    isAllowedMcpOrigin('https://custom-agent.example', gateway, 'https://custom-agent.example, http://bad.example'),
    true,
  )
  assert.equal(
    isAllowedMcpOrigin('http://bad.example', gateway, 'https://custom-agent.example, http://bad.example'),
    false,
  )
})

test('normalizeDcrRequest strips null/blank optional fields and narrows extra response_types', async () => {
  const req = new Request('https://mails.example.org/oauth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Muse',
      redirect_uris: ['https://agent.meta.ai/api/hatch/oauth/callback'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code', 'token'],
      token_endpoint_auth_method: 'none',
      logo_uri: null,
      client_uri: '',
      tos_uri: '   ',
      policy_uri: null,
      jwks_uri: '',
      contacts: ['', '  '],
      'logo_uri#zh-CN': '',
    }),
  })
  const { request, keys } = await normalizeDcrRequest(req)
  assert.ok(keys.includes('logo_uri'))
  assert.ok(keys.includes('redirect_uris'))
  const body = (await request.json()) as Record<string, unknown>
  assert.deepEqual(body, {
    client_name: 'Muse',
    redirect_uris: ['https://agent.meta.ai/api/hatch/oauth/callback'],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  })
})

test('formatOAuthErrorTool sanitizes output and excludes values', () => {
  const tag = formatOAuthErrorTool('register', 400, 'invalid_client_metadata', 'bad_logo_uri', [
    'client_name',
    'redirect_uris',
    'logo_uri',
  ])
  assert.equal(tag, 'oauth.register:400:invalid_client_metadata:bad_logo_uri[client_name,redirect_uris,logo_uri]')
})

test('cleanupUnapprovedOAuthClients removes only clients without active grants', async () => {
  const now = Math.floor(Date.now() / 1000)
  const store = new Map<string, string>([
    ['grant:owner:g1', JSON.stringify({ id: 'g1', clientId: 'approved-cli' })],
    ['client:approved-cli', JSON.stringify({ clientId: 'approved-cli', registrationDate: now - 7200 })],
    ['client:stale-muse-1', JSON.stringify({ clientId: 'stale-muse-1', registrationDate: now - 7200 })],
    ['client:fresh-muse-2', JSON.stringify({ clientId: 'fresh-muse-2', registrationDate: now - 30 })],
  ])
  const kv = {
    async list({ prefix }: { prefix?: string } = {}) {
      const keys = [...store.keys()]
        .filter((k) => !prefix || k.startsWith(prefix))
        .map((name) => ({ name }))
      return { keys, list_complete: true }
    },
    async get(key: string) {
      const v = store.get(key)
      return v ? JSON.parse(v) : null
    },
    async delete(key: string) {
      store.delete(key)
    },
  } as unknown as KVNamespace

  // Scheduled mode respects minAgeSeconds -> removes stale-muse-1, keeps approved-cli and fresh-muse-2
  const scheduled = await cleanupUnapprovedOAuthClients({ OAUTH_KV: kv }, { minAgeSeconds: 3600 })
  assert.deepEqual(scheduled, { removedClients: 1, keptClients: 2 })
  assert.ok(store.has('client:approved-cli'))
  assert.ok(!store.has('client:stale-muse-1'))
  assert.ok(store.has('client:fresh-muse-2'))

  // Manual mode (minAgeSeconds: 0) removes fresh-muse-2 as well, keeping approved-cli
  const manual = await cleanupUnapprovedOAuthClients({ OAUTH_KV: kv }, { minAgeSeconds: 0 })
  assert.deepEqual(manual, { removedClients: 1, keptClients: 1 })
  assert.ok(store.has('client:approved-cli'))
  assert.ok(!store.has('client:fresh-muse-2'))
})
