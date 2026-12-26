import assert from "node:assert/strict";
import test from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { listExternalAccounts, registerExternalTools, type ExternalGrant } from "../src/damail";
import type { Client, Env } from "../src/store";

type ExternalDraftRow = {
  id: string;
  client: string;
  account: string;
  remote: string | null;
  created: number;
  dedupe: string | null;
};

type LogRow = {
  tool: string;
  client: string;
  ok: number;
  accountId: number | null;
  created: number;
};

function createMockD1() {
  const externalDrafts = new Map<string, ExternalDraftRow>();
  const dedupeIndex = new Map<string, string>();
  const logs: LogRow[] = [];

  function runSql(sql: string, bindings: unknown[]) {
    const norm = sql.replace(/\s+/g, " ").trim();
    if (norm.startsWith("INSERT OR IGNORE INTO external_drafts")) {
      const [id, client, account, created, dedupe] = bindings as [string, string, string, number, string];
      if (externalDrafts.has(id) || (dedupe && dedupeIndex.has(dedupe))) {
        return { success: true, meta: { changes: 0 } };
      }
      externalDrafts.set(id, { id, client, account, remote: null, created, dedupe });
      if (dedupe) dedupeIndex.set(dedupe, id);
      return { success: true, meta: { changes: 1 } };
    }
    if (norm.startsWith("UPDATE external_drafts SET dedupe=NULL")) {
      const row = externalDrafts.get(String(bindings[0]));
      if (!row || row.client!==bindings[1]) throw new Error("different client");
      if (row.dedupe) dedupeIndex.delete(row.dedupe);
      row.dedupe=null;
      return { success:true, meta:{changes:1} };
    }
    if (norm.startsWith("UPDATE external_drafts SET remote = ? WHERE id = ? AND client = ?")) {
      const [remote, id, client] = bindings as [string, string, string];
      const row = externalDrafts.get(id);
      if (!row || row.client !== client) return { success: true, meta: { changes: 0 } };
      row.remote = remote;
      return { success: true, meta: { changes: 1 } };
    }
    if (norm.startsWith("DELETE FROM external_drafts WHERE id = ? AND client = ? AND remote IS NULL")) {
      const [id, client] = bindings as [string, string];
      const row = externalDrafts.get(id);
      if (!row || row.client !== client || row.remote !== null) return { success: true, meta: { changes: 0 } };
      externalDrafts.delete(id);
      if (row.dedupe) dedupeIndex.delete(row.dedupe);
      return { success: true, meta: { changes: 1 } };
    }
    if (norm.startsWith("INSERT INTO logs VALUES")) {
      const [tool, client, ok, accountId, created] = bindings as [string, string, number, number | null, number];
      logs.push({ tool, client, ok, accountId, created });
      return { success: true, meta: { changes: 1 } };
    }
    throw new Error("Unexpected SQL run: " + norm);
  }

  function firstSql(sql: string, bindings: unknown[]) {
    const norm = sql.replace(/\s+/g, " ").trim();
    if (norm.startsWith("SELECT id, client, account, remote, created FROM external_drafts WHERE id = ? AND client = ?")) {
      const [id, client] = bindings as [string, string];
      const row = externalDrafts.get(id);
      return row && row.client === client ? { ...row } : null;
    }
    if (norm.startsWith("SELECT id, client, account, remote, created FROM external_drafts WHERE dedupe = ? AND client = ?")) {
      const [dedupe, client] = bindings as [string, string];
      const id = dedupeIndex.get(dedupe);
      const row = id ? externalDrafts.get(id) : undefined;
      return row && row.client === client ? { ...row } : null;
    }
    if (norm.startsWith("SELECT signature FROM mail_signatures")) return null;
    throw new Error("Unexpected SQL first: " + norm);
  }

  function allSql(sql: string, bindings: unknown[]) {
    const norm = sql.replace(/\s+/g, " ").trim();
    if (norm.startsWith("SELECT id, client, account, remote, created FROM external_drafts WHERE client = ? ORDER BY created DESC LIMIT 50")) {
      const [client] = bindings as [string];
      const results = [...externalDrafts.values()]
        .filter(r => r.client === client)
        .sort((a, b) => b.created - a.created)
        .slice(0, 50)
        .map(r => ({ ...r }));
      return { results };
    }
    throw new Error("Unexpected SQL all: " + norm);
  }

  const db = {
    prepare(sql: string) {
      let bindings: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          bindings = args;
          return stmt;
        },
        async run() {
          return runSql(sql, bindings);
        },
        async first<T = unknown>() {
          return firstSql(sql, bindings) as T | null;
        },
        async all<T = unknown>() {
          return allSql(sql, bindings) as { results: T[] };
        },
      };
      return stmt;
    },
  } as unknown as D1Database;

  return { db, externalDrafts, logs };
}

function makeClient(id = "client-a", name = "Client A"): Client {
  return {
    id,
    name,
    kind: "oauth",
    mode: "managed",
    accounts: [],
    permissions: ["read"],
    created: 1_700_000_000_000,
  };
}

function makeEnv(
  db: D1Database,
  keys: { DAMAIL_CN_KEY?: string; DAMAIL_GLOBAL_KEY?: string } = {},
): Env {
  return {
    DB: db,
    OAUTH_KV: {} as KVNamespace,
    OAUTH_PROVIDER: {} as Env["OAUTH_PROVIDER"],
    MAIL: { call: async () => { throw new Error("unexpected MAIL RPC"); } },
    ...keys,
  } as Env;
}

async function withMockFetch<T>(
  handler: (url: URL, init: RequestInit) => Promise<Response> | Response,
  fn: () => Promise<T>,
): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return handler(new URL(urlStr), init ?? {});
  }) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

async function withMcpClient<T>(
  env: Env,
  client: Client,
  grant: ExternalGrant,
  fn: (mcp: McpClient) => Promise<T>,
): Promise<T> {
  const info = { name: "test", version: "1.0.0" };
  const server = new McpServer(info);
  // Mirror serveMcp where built-in mail tools are already registered so tools/list is always active.
  server.registerTool("builtin_ping", { description: "baseline" }, async () => ({
    content: [{ type: "text", text: "pong" }],
  }));
  registerExternalTools(server, env, client, grant);
  const mcp = new McpClient(info);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await mcp.connect(b);
  try {
    return await fn(mcp);
  } finally {
    await mcp.close();
    await server.close();
  }
}

async function listExternalToolNames(mcp: McpClient): Promise<string[]> {
  return (await mcp.listTools()).tools
    .map(t => t.name)
    .filter(name => name.startsWith("external_"))
    .sort();
}

function parseToolResult(res: Awaited<ReturnType<McpClient["callTool"]>>) {
  const content = res.content as Array<{ type: string; text: string }>;
  const text = content[0]?.text ?? "";
  return { isError: Boolean(res.isError), text, json: res.isError ? null : JSON.parse(text) };
}

test("listExternalAccounts handles unconfigured, single-instance, offline isolation, redirects, and field minimization", async () => {
  const { db } = createMockD1();
  const calls: { url: string; auth: string | null; redirect: string | undefined }[] = [];

  await withMockFetch((url, init) => {
    const headers = new Headers(init.headers);
    calls.push({ url: url.toString(), auth: headers.get("authorization"), redirect: init.redirect });
    if (url.origin === "https://damail.example.org" && url.pathname === "/api/v1/accounts") {
      return Response.json([
        {
          id: 1,
          email: "cn1@example.org",
          name: "QQ主箱",
          inboxUnread: 5,
          lastError: "secret-internal-error",
          aliases: [{ email: "alias@example.org" }],
          provider: "qq",
        },
      ]);
    }
    if (url.origin === "https://dmails.example.org" && url.pathname === "/api/v1/accounts") {
      throw new TypeError("fetch failed");
    }
    return new Response("not found", { status: 404 });
  }, async () => {
    // Neither configured -> zero network calls.
    assert.deepEqual(await listExternalAccounts(makeEnv(db)), { accounts: [], errors: [] });
    assert.equal(calls.length, 0);

    // Only CN configured -> does not touch global, returns minimized fields only.
    const cnOnly = await listExternalAccounts(makeEnv(db, { DAMAIL_CN_KEY: "dm_cn_secret_key" }));
    assert.deepEqual(cnOnly, {
      accounts: [{ id: "cn:1", email: "cn1@example.org", name: "QQ主箱", unread: 5 }],
      errors: [],
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.auth, "Bearer dm_cn_secret_key");
    assert.equal(calls[0]!.redirect, "manual");
    assert.doesNotMatch(JSON.stringify(cnOnly), /secret-internal-error|alias@example\.org|provider/);

    // Both configured, global offline -> cn still succeeds, global error reported without leaking keys.
    const partial = await listExternalAccounts(makeEnv(db, {
      DAMAIL_CN_KEY: "dm_cn_secret_key",
      DAMAIL_GLOBAL_KEY: "dm_global_secret_key",
    }));
    assert.deepEqual(partial.accounts, [{ id: "cn:1", email: "cn1@example.org", name: "QQ主箱", unread: 5 }]);
    assert.equal(partial.errors.length, 1);
    assert.match(partial.errors[0]!, /global/);
    assert.doesNotMatch(partial.errors[0]!, /dm_global_secret_key/);
  });

  // Redirect response on global must be rejected without following Location.
  await withMockFetch((url) => {
    if (url.origin === "https://damail.example.org") {
      return Response.json([{ id: 2, email: "ok@example.net", name: "163", inboxUnread: 1 }]);
    }
    return new Response(null, { status: 302, headers: { Location: "https://evil.example/steal" } });
  }, async () => {
    const res = await listExternalAccounts(makeEnv(db, {
      DAMAIL_CN_KEY: "dm_cn_key",
      DAMAIL_GLOBAL_KEY: "dm_global_key",
    }));
    assert.deepEqual(res.accounts, [{ id: "cn:2", email: "ok@example.net", name: "163", unread: 1 }]);
    assert.equal(res.errors.length, 1);
    assert.match(res.errors[0]!, /重定向/);
  });
});

test("unauthorized or unconfigured clients see zero external_* tools; permissions strictly gate visibility", async () => {
  const { db } = createMockD1();
  const client = makeClient();
  const envBoth = makeEnv(db, { DAMAIL_CN_KEY: "dm_cn", DAMAIL_GLOBAL_KEY: "dm_global" });
  const envNone = makeEnv(db);
  const envCnOnly = makeEnv(db, { DAMAIL_CN_KEY: "dm_cn" });

  // No accounts / no permissions / invalid accounts / forbidden permissions -> invisible.
  for (const [env, grant] of [
    [envBoth, { accounts: [], permissions: ["read", "attachment", "manage", "draft"] }],
    [envBoth, { accounts: ["cn:1"], permissions: [] }],
    [envBoth, { accounts: ["cn:1"], permissions: ["send", "delete", "admin"] }],
    [envBoth, { accounts: ["http://evil.com:1", "cn:0", "cn:-1", "us:1", "cn:01"], permissions: ["read"] }],
    [envNone, { accounts: ["cn:1"], permissions: ["read"] }],
    [envCnOnly, { accounts: ["global:1"], permissions: ["read"] }],
  ] as [Env, ExternalGrant][]) {
    await withMcpClient(env, client, grant, async mcp => {
      assert.deepEqual(await listExternalToolNames(mcp), []);
    });
  }

  // Read-only grant: no attachment, manage, or draft tools.
  await withMcpClient(envBoth, client, { accounts: ["cn:1"], permissions: ["read"] }, async mcp => {
    assert.deepEqual(
      await listExternalToolNames(mcp),
      ["external_email_read", "external_email_search", "external_inbox_list"],
    );
  });

  // Attachment without read: attachment tool stays hidden.
  await withMcpClient(envBoth, client, { accounts: ["cn:1"], permissions: ["attachment"] }, async mcp => {
    assert.deepEqual(await listExternalToolNames(mcp), []);
  });

  // Read + attachment: attachment tool appears.
  await withMcpClient(envBoth, client, { accounts: ["cn:1"], permissions: ["read", "attachment"] }, async mcp => {
    assert.deepEqual(
      await listExternalToolNames(mcp),
      ["external_email_attachment", "external_email_read", "external_email_search", "external_inbox_list"],
    );
  });

  // Full external permissions: 7 tools total, no direct send or delete tool.
  await withMcpClient(envBoth, client, {
    accounts: ["cn:1", "global:2"],
    permissions: ["read", "attachment", "manage", "draft"],
  }, async mcp => {
    const names = await listExternalToolNames(mcp);
    assert.deepEqual(names, [
      "external_email_attachment",
      "external_email_draft",
      "external_email_organize",
      "external_email_read",
      "external_email_search",
      "external_email_status",
      "external_inbox_list",
    ]);
  });
});

test("inbox list, search, read, and attachment enforce account ownership, mask OTP codes, and drop raw fields", async () => {
  const { db } = createMockD1();
  const env = makeEnv(db, { DAMAIL_CN_KEY: "dm_cn", DAMAIL_GLOBAL_KEY: "dm_global" });
  const client = makeClient();
  const grant: ExternalGrant = { accounts: ["cn:1"], permissions: ["read", "attachment"] };
  const requests: string[] = [];

  await withMockFetch((url) => {
    requests.push(`${url.origin}${url.pathname}${url.search}`);
    if (url.origin === "https://damail.example.org" && url.pathname === "/api/v1/accounts") {
      return Response.json([
        { id: 1, email: "mine@example.org", name: "Mine", inboxUnread: 2, lastError: "private-err" },
        { id: 2, email: "other@example.org", name: "Other", inboxUnread: 99 },
      ]);
    }
    if (url.origin === "https://damail.example.org" && url.pathname === "/api/v1/messages") {
      return Response.json({
        items: [
          {
            id: 101,
            accountId: 1,
            subject: "登录验证码 123456",
            fromName: "Auth",
            fromAddress: "no-reply@example.com",
            to: [{ address: "mine@example.org" }],
            date: "2026-12-24T01:00:00.000Z",
            snippet: "Your code is A4B7DE and 876543",
            seen: false,
            flagged: true,
            hasAttachments: true,
            summary: "AI summary with 123456",
            risk: "safe",
          },
          {
            // Simulated upstream leak of another account; must be filtered out!
            id: 202,
            accountId: 2,
            subject: "Secret from account 2",
            fromAddress: "boss@example.com",
            to: [{ address: "other@example.org" }],
            date: "2026-12-24T01:00:00.000Z",
            snippet: "leaked",
            seen: true,
            flagged: false,
            hasAttachments: false,
          },
        ],
        nextCursor: "abc_123",
      });
    }
    if (url.origin === "https://damail.example.org" && url.pathname === "/api/v1/messages/101") {
      return Response.json({
        id: 101,
        accountId: 1,
        subject: "登录验证码 123456",
        from: { name: "Auth", address: "no-reply@example.com" },
        to: [{ address: "mine@example.org" }],
        cc: [],
        date: "2026-12-24T01:00:00.000Z",
        seen: false,
        flagged: true,
        text: "您的验证码为：１２３４５６，备用 OTP: A4B7DE，流水号 876543。",
        html: "<p>RAW HTML 123456</p>",
        insight: { extracted: { codes: ["123456"] }, summary: "secret-insight" },
        security: { verdict: "safe" },
        rawPath: "/var/lib/damail/raw/101.eml",
        attachments: [
          { index: 0, filename: "inline.png", contentType: "image/png", size: 10, cid: "c1", inline: true },
          { index: 1, filename: "code-123456.txt", contentType: "text/plain", size: 5, cid: null, inline: false },
        ],
      });
    }
    if (url.origin === "https://damail.example.org" && url.pathname === "/api/v1/messages/202") {
      // Belongs to account 2 (not cn:1)!
      return Response.json({
        id: 202,
        accountId: 2,
        subject: "Foreign account message",
        from: { address: "x@example.com" },
        to: [{ address: "other@example.org" }],
        date: "2026-12-24T01:00:00.000Z",
        seen: true,
        flagged: false,
        text: "Top secret",
        attachments: [{ index: 0, filename: "secret.txt", contentType: "text/plain", size: 6, inline: false }],
      });
    }
    if (url.origin === "https://damail.example.org" && url.pathname === "/api/v1/messages/101/attachments/1") {
      return new Response("hello", {
        status: 200,
        headers: {
          "content-type": "text/plain",
          "content-disposition": 'attachment; filename="code-123456.txt"',
        },
      });
    }
    return new Response("not found", { status: 404 });
  }, async () => {
    await withMcpClient(env, client, grant, async mcp => {
      // 1. Inbox list only returns granted cn:1 and never touches global.
      const inboxRes = parseToolResult(await mcp.callTool({ name: "external_inbox_list", arguments: {} }));
      assert.equal(inboxRes.isError, false);
      assert.deepEqual(inboxRes.json, {
        accounts: [{ id: "cn:1", email: "mine@example.org", name: "Mine", unread: 2 }],
        errors: [],
      });
      assert.ok(requests.every(r => r.startsWith("https://damail.example.org/")));

      // 2. Search rejects unauthorized account, filters leaked foreign account, masks codes, omits raw fields.
      const badSearch = parseToolResult(await mcp.callTool({
        name: "external_email_search",
        arguments: { accountId: "cn:2" },
      }));
      assert.equal(badSearch.isError, true);
      assert.match(badSearch.text, /未授权/);

      const searchRes = parseToolResult(await mcp.callTool({
        name: "external_email_search",
        arguments: { accountId: "cn:1", query: "验证码", unread: true, folder: "inbox" },
      }));
      assert.equal(searchRes.isError, false);
      assert.equal(searchRes.json.items.length, 1);
      assert.equal(searchRes.json.items[0].id, 101);
      assert.equal(searchRes.json.nextCursor, "abc_123");
      assert.doesNotMatch(searchRes.text, /123456|A4B7DE|876543|Secret from account 2|AI summary|risk/);

      // 3. Read masks codes, hides inline attachment & raw fields, rejects cross-account messageId 202.
      const readOk = parseToolResult(await mcp.callTool({
        name: "external_email_read",
        arguments: { accountId: "cn:1", messageId: 101 },
      }));
      assert.equal(readOk.isError, false);
      assert.equal(readOk.json.attachments.length, 1);
      assert.equal(readOk.json.attachments[0].index, 1);
      assert.doesNotMatch(readOk.text, /123456|１２３４５６|A4B7DE|876543|RAW HTML|secret-insight|rawPath|inline\.png/);

      const readCross = parseToolResult(await mcp.callTool({
        name: "external_email_read",
        arguments: { accountId: "cn:1", messageId: 202 },
      }));
      assert.equal(readCross.isError, true);
      assert.match(readCross.text, /不属于指定账号/);
      assert.doesNotMatch(readCross.text, /Top secret/);

      // 4. Attachment verifies message ownership BEFORE fetching attachment endpoint.
      const attCross = parseToolResult(await mcp.callTool({
        name: "external_email_attachment",
        arguments: { accountId: "cn:1", messageId: 202, attachmentIndex: 0 },
      }));
      assert.equal(attCross.isError, true);
      assert.ok(!requests.some(r => r.includes("/messages/202/attachments/")));

      const attOk = parseToolResult(await mcp.callTool({
        name: "external_email_attachment",
        arguments: { accountId: "cn:1", messageId: 101, attachmentIndex: 1 },
      }));
      assert.equal(attOk.isError, false);
      assert.deepEqual(attOk.json, {
        index: 1,
        filename: "code-******.txt",
        contentType: "text/plain",
        size: 5,
        base64: btoa("hello"),
      });
    });
  });
});

test("organize allows only read/unread/star/unstar and verifies message ownership before mutating", async () => {
  const { db } = createMockD1();
  const env = makeEnv(db, { DAMAIL_CN_KEY: "dm_cn" });
  const client = makeClient();
  const grant: ExternalGrant = { accounts: ["cn:1"], permissions: ["manage"] };
  const batchCalls: unknown[] = [];

  await withMockFetch(async (url, init) => {
    if (url.pathname === "/api/v1/messages/10") {
      return Response.json({ id: 10, accountId: 1, subject: "ok" });
    }
    if (url.pathname === "/api/v1/messages/20") {
      return Response.json({ id: 20, accountId: 2, subject: "foreign" });
    }
    if (url.pathname === "/api/v1/messages/batch" && init.method === "POST") {
      batchCalls.push(JSON.parse(String(init.body)));
      return Response.json({ updated: 1 });
    }
    return new Response("not found", { status: 404 });
  }, async () => {
    await withMcpClient(env, client, grant, async mcp => {
      // Delete / trash / archive must be rejected by schema.
      for (const badAction of ["delete", "trash", "archive", "move"]) {
        const res = parseToolResult(await mcp.callTool({
          name: "external_email_organize",
          arguments: { accountId: "cn:1", messageId: 10, action: badAction },
        }));
        assert.equal(res.isError, true);
      }

      // Cross-account message 20 must fail without calling /messages/batch.
      const cross = parseToolResult(await mcp.callTool({
        name: "external_email_organize",
        arguments: { accountId: "cn:1", messageId: 20, action: "star" },
      }));
      assert.equal(cross.isError, true);
      assert.equal(batchCalls.length, 0);

      // Valid star on owned message 10 succeeds.
      const ok = parseToolResult(await mcp.callTool({
        name: "external_email_organize",
        arguments: { accountId: "cn:1", messageId: 10, action: "star" },
      }));
      assert.equal(ok.isError, false);
      assert.deepEqual(ok.json, { accountId: "cn:1", messageId: 10, action: "star", ok: true });
      assert.deepEqual(batchCalls, [{ ids: [10], action: "star" }]);
    });
  });
});

test("drafts support create/reply/forward, client isolation, dedupe, attachment auth, and web-approval submit only", async () => {
  const { db, externalDrafts } = createMockD1();
  const env = makeEnv(db, { DAMAIL_CN_KEY: "dm_cn", DAMAIL_GLOBAL_KEY: "dm_global" });
  const clientA = makeClient("client-a", "Agent A");
  const clientB = makeClient("client-b", "Agent B");

  let nextRemoteId = 500;
  const remoteDrafts = new Map<number, Record<string, unknown>>([
    // Pre-existing human web draft that neither client should ever see.
    [999, {
      id: 999,
      accountId: 1,
      mode: "new",
      status: "draft",
      to: [{ address: "human@example.com" }],
      cc: [],
      subject: "Human private draft",
      body: "Private human body",
      attachments: [],
    }],
  ]);
  const apiCalls: { method: string; path: string; body?: unknown }[] = [];

  await withMockFetch(async (url, init) => {
    const method = init.method ?? "GET";
    apiCalls.push({ method, path: `${url.origin}${url.pathname}` });

    // Never allow /send or DELETE!
    assert.notEqual(method, "DELETE", "DELETE must never be called");
    assert.ok(!url.pathname.endsWith("/send"), "/send must never be called");

    if (url.origin === "https://damail.example.org" && url.pathname === "/api/v1/messages/301") {
      return Response.json({
        id: 301,
        accountId: 1,
        subject: "Original thread",
        text: "Hello",
        attachments: [],
      });
    }
    if (url.origin === "https://damail.example.org" && url.pathname === "/api/v1/messages/302") {
      return Response.json({
        id: 302,
        accountId: 1,
        subject: "Has file",
        text: "See attached",
        attachments: [{ index: 0, filename: "doc.pdf", contentType: "application/pdf", size: 100, inline: false }],
      });
    }
    if (url.origin === "https://damail.example.org" && url.pathname === "/api/v1/messages/303") {
      return Response.json({
        id: 303,
        accountId: 2,
        subject: "Other account message",
        text: "Private",
        attachments: [],
      });
    }
    if (url.origin === "https://damail.example.org" && url.pathname === "/api/v1/drafts" && method === "GET") {
      return Response.json([...remoteDrafts.values()]);
    }
    if (url.origin === "https://damail.example.org" && url.pathname === "/api/v1/drafts" && method === "POST") {
      const reqBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      const id = nextRemoteId++;
      const rec: Record<string, unknown> = {
        id,
        accountId: reqBody.accountId,
        mode: reqBody.mode ?? "new",
        sourceMessageId: reqBody.sourceMessageId ?? null,
        status: "draft",
        to: (reqBody.to as string[] | undefined)?.map(a => ({ address: a })) ?? [{ address: "reply@example.com" }],
        cc: (reqBody.cc as string[] | undefined)?.map(a => ({ address: a })) ?? [],
        subject: reqBody.subject ?? "Re: Original thread",
        body: reqBody.body ?? "",
        quoteText: "RAW QUOTE SECRET",
        attachments: [],
        note: reqBody.note ?? null,
        error: null,
        sendAt: null,
        sentAt: null,
        createdByKeyId: 7,
      };
      remoteDrafts.set(id, rec);
      return Response.json(rec, { status: 201 });
    }
    const attMatch = /^\/api\/v1\/drafts\/(\d+)\/attachments$/.exec(url.pathname);
    if (url.origin === "https://damail.example.org" && attMatch && method === "POST") {
      const rid = Number(attMatch[1]);
      const rec = remoteDrafts.get(rid)!;
      assert.ok(init.body instanceof FormData);
      const file = init.body.get("file");
      assert.ok(file instanceof File);
      const atts = rec.attachments as unknown[];
      atts.push({ path: `uploads/${rid}/${file.name}`, filename: file.name, contentType: file.type, size: file.size });
      return Response.json(rec);
    }
    const submitMatch = /^\/api\/v1\/drafts\/(\d+)\/submit$/.exec(url.pathname);
    if (url.origin === "https://damail.example.org" && submitMatch && method === "POST") {
      const rid = Number(submitMatch[1]);
      const rec = remoteDrafts.get(rid)!;
      const reqBody = JSON.parse(String(init.body)) as { note?: string };
      rec.status = "pending";
      if (reqBody.note !== undefined) rec.note = reqBody.note;
      return Response.json(rec);
    }
    const getMatch = /^\/api\/v1\/drafts\/(\d+)$/.exec(url.pathname);
    if (url.origin === "https://damail.example.org" && getMatch && method === "GET") {
      const rec = remoteDrafts.get(Number(getMatch[1]));
      return rec ? Response.json(rec) : Response.json({ error: "not found" }, { status: 404 });
    }
    return new Response("not found", { status: 404 });
  }, async () => {
    let draftAId = "";

    // Client A with read + draft (NO attachment permission yet).
    await withMcpClient(env, clientA, { accounts: ["cn:1"], permissions: ["read", "draft"] }, async mcpA => {
      // 1. Create draft + dedupe on identical retry.
      const createArgs = {
        action: "create",
        accountId: "cn:1",
        to: ["dest@example.com"],
        subject: "审批测试 654321",
        body: "请帮我确认后发出",
      };
      const first = parseToolResult(await mcpA.callTool({ name: "external_email_draft", arguments: createArgs }));
      assert.equal(first.isError, false);
      assert.equal(first.json.deduplicated, false);
      assert.equal(first.json.status, "draft");
      assert.doesNotMatch(first.text, /654321|RAW QUOTE SECRET|createdByKeyId|请帮我确认后发出/);
      draftAId = first.json.id;

      const createsBefore = apiCalls.filter(c => c.method === "POST" && c.path.endsWith("/api/v1/drafts")).length;
      const dup = parseToolResult(await mcpA.callTool({ name: "external_email_draft", arguments: createArgs }));
      assert.equal(dup.isError, false);
      assert.equal(dup.json.id, draftAId);
      assert.equal(dup.json.deduplicated, true);
      const createsAfter = apiCalls.filter(c => c.method === "POST" && c.path.endsWith("/api/v1/drafts")).length;
      assert.equal(createsAfter, createsBefore, "duplicate create must not POST again");

      // 2. Reply to owned message 301 succeeds; reply to foreign message 303 fails.
      const replyOk = parseToolResult(await mcpA.callTool({
        name: "external_email_draft",
        arguments: { action: "create", accountId: "cn:1", mode: "reply", sourceMessageId: 301, body: "收到" },
      }));
      assert.equal(replyOk.isError, false);
      assert.equal(replyOk.json.mode, "reply");

      const replyForeign = parseToolResult(await mcpA.callTool({
        name: "external_email_draft",
        arguments: { action: "create", accountId: "cn:1", mode: "reply", sourceMessageId: 303, body: "偷看" },
      }));
      assert.equal(replyForeign.isError, true);
      assert.match(replyForeign.text, /不属于指定账号/);

      // 3. Forwarding message 302 (which has non-inline attachment) without attachment permission is rejected!
      const fwdNoAttPerm = parseToolResult(await mcpA.callTool({
        name: "external_email_draft",
        arguments: {
          action: "create",
          accountId: "cn:1",
          mode: "forward",
          sourceMessageId: 302,
          to: ["boss@example.com"],
          body: "请查收",
        },
      }));
      assert.equal(fwdNoAttPerm.isError, true);
      assert.match(fwdNoAttPerm.text, /attachment/);

      // 4. Uploading attachment without attachment permission is rejected!
      const uploadNoAttPerm = parseToolResult(await mcpA.callTool({
        name: "external_email_draft",
        arguments: {
          action: "create",
          accountId: "cn:1",
          to: ["boss@example.com"],
          subject: "With file",
          body: "hi",
          attachments: [{ name: "a.txt", base64: btoa("abc") }],
        },
      }));
      assert.equal(uploadNoAttPerm.isError, true);
      assert.match(uploadNoAttPerm.text, /attachment/);

      // 5. Submit draftAId for DaMail web approval -> status becomes pending.
      const submitted = parseToolResult(await mcpA.callTool({
        name: "external_email_draft",
        arguments: { action: "submit", id: draftAId, note: "请审批 123456" },
      }));
      assert.equal(submitted.isError, false);
      assert.equal(submitted.json.status, "pending");
      assert.doesNotMatch(submitted.text, /123456/);

      // 6. Status via external_email_status reflects pending.
      const st = parseToolResult(await mcpA.callTool({
        name: "external_email_status",
        arguments: { id: draftAId },
      }));
      assert.equal(st.isError, false);
      assert.equal(st.json.status, "pending");

      // 7. List only shows Client A's drafts (never human draft 999).
      const listA = parseToolResult(await mcpA.callTool({
        name: "external_email_draft",
        arguments: { action: "list" },
      }));
      assert.equal(listA.isError, false);
      assert.equal(listA.json.drafts.length, 2);
      assert.doesNotMatch(listA.text, /Human private draft/);
    });

    // Client B (same account cn:1, draft + read + attachment) is completely isolated from Client A's drafts!
    await withMcpClient(env, clientB, { accounts: ["cn:1"], permissions: ["read", "draft", "attachment"] }, async mcpB => {
      const listB = parseToolResult(await mcpB.callTool({
        name: "external_email_draft",
        arguments: { action: "list" },
      }));
      assert.equal(listB.isError, false);
      assert.deepEqual(listB.json.drafts, []);

      // Client B cannot read status or submit Client A's draft.
      for (const call of [
        { name: "external_email_status", arguments: { id: draftAId } },
        { name: "external_email_draft", arguments: { action: "status", id: draftAId } },
        { name: "external_email_draft", arguments: { action: "submit", id: draftAId } },
      ]) {
        const res = parseToolResult(await mcpB.callTool(call));
        assert.equal(res.isError, true);
        assert.match(res.text, /不存在|无权/);
      }

      // Client B with attachment permission CAN create draft with attachment & forward message 302.
      const withAtt = parseToolResult(await mcpB.callTool({
        name: "external_email_draft",
        arguments: {
          action: "create",
          accountId: "cn:1",
          to: ["boss@example.com"],
          subject: "Attached file",
          body: "see attached",
          attachments: [{ name: "note.txt", base64: btoa("hello world"), contentType: "text/plain" }],
        },
      }));
      assert.equal(withAtt.isError, false);
      assert.equal(withAtt.json.attachmentCount, 1);
      assert.doesNotMatch(withAtt.text, /uploads\//);

      const fwdOk = parseToolResult(await mcpB.callTool({
        name: "external_email_draft",
        arguments: {
          action: "create",
          accountId: "cn:1",
          mode: "forward",
          sourceMessageId: 302,
          to: ["boss@example.com"],
          body: "转发给你",
        },
      }));
      assert.equal(fwdOk.isError, false);
      assert.equal(fwdOk.json.mode, "forward");

      // If attachment permission is later revoked, Client B cannot submit a draft that has attachments!
      const attDraftId = withAtt.json.id as string;
      await withMcpClient(env, clientB, { accounts: ["cn:1"], permissions: ["draft"] }, async mcpBNoAtt => {
        const blocked = parseToolResult(await mcpBNoAtt.callTool({
          name: "external_email_draft",
          arguments: { action: "submit", id: attDraftId },
        }));
        assert.equal(blocked.isError, true);
        assert.match(blocked.text, /attachment/);
      });
    });

    // If account cn:1 is removed from Client A's grant (e.g. only global:2 remains), Client A loses access to draftAId.
    await withMcpClient(env, clientA, { accounts: ["global:2"], permissions: ["draft"] }, async mcpARevoked => {
      const blocked = parseToolResult(await mcpARevoked.callTool({
        name: "external_email_status",
        arguments: { id: draftAId },
      }));
      assert.equal(blocked.isError, true);
      assert.match(blocked.text, /未授权/);
    });

    // Verify all persisted rows in external_drafts have non-null remote IDs.
    assert.equal(externalDrafts.size, 4);
    assert.ok([...externalDrafts.values()].every(r => r.remote !== null));
  });
});

test("failed remote draft creation cleans up reservation so retry succeeds, and draft-only cannot reply", async () => {
  const { db, externalDrafts } = createMockD1();
  const env = makeEnv(db, { DAMAIL_CN_KEY: "dm_cn" });
  const client = makeClient();
  let attempts = 0;

  await withMockFetch((url, init) => {
    if (url.pathname === "/api/v1/drafts" && init.method === "POST") {
      attempts++;
      if (attempts === 1) return Response.json({ error: "temporary outage" }, { status: 503 });
      return Response.json({
        id: 777,
        accountId: 1,
        mode: "new",
        status: "draft",
        to: [{ address: "a@example.com" }],
        cc: [],
        subject: "Retryable",
        attachments: [],
      }, { status: 201 });
    }
    return new Response("not found", { status: 404 });
  }, async () => {
    await withMcpClient(env, client, { accounts: ["cn:1"], permissions: ["draft"] }, async mcp => {
      // Reply without read permission must fail before hitting upstream.
      const noReadReply = parseToolResult(await mcp.callTool({
        name: "external_email_draft",
        arguments: { action: "create", accountId: "cn:1", mode: "reply", sourceMessageId: 10, body: "hi" },
      }));
      assert.equal(noReadReply.isError, true);
      assert.match(noReadReply.text, /read/);

      const args = {
        action: "create",
        accountId: "cn:1",
        to: ["a@example.com"],
        subject: "Retryable",
        body: "hello",
      };
      const failed = parseToolResult(await mcp.callTool({ name: "external_email_draft", arguments: args }));
      assert.equal(failed.isError, true);
      assert.equal(externalDrafts.size, 0, "failed reservation should be cleaned up");

      const retried = parseToolResult(await mcp.callTool({ name: "external_email_draft", arguments: args }));
      assert.equal(retried.isError, false);
      assert.equal(retried.json.deduplicated, false);
      assert.equal(externalDrafts.size, 1);
    });
  });
});

test("an interrupted upload cannot be listed or submitted as a complete draft", async () => {
  const { db, externalDrafts } = createMockD1();
  const env = makeEnv(db, { DAMAIL_CN_KEY: "dm_cn" });
  const client = makeClient();
  let created = 0;
  await withMockFetch((url) => {
    if (url.pathname === "/api/v1/drafts") {
      created++;
      return Response.json({ id: 9, accountId: 1, status: "draft", attachments: [] });
    }
    return new Response("upload failed", { status: 503 });
  }, async () => {
    await withMcpClient(env, client, { accounts: ["cn:1"], permissions: ["draft", "attachment"] }, async mcp => {
      const draft = (args: Record<string, unknown>) => mcp.callTool({ name: "external_email_draft", arguments: args }).then(parseToolResult);
      const args = { action: "create", accountId: "cn:1", to: ["a@example.com"], subject: "Upload", body: "See file",
        attachments: [{ name: "test.txt", base64: btoa("hello") }] };
      const first = await draft(args);
      assert.equal(first.isError, true);
      assert.match(first.text, /未完成/);
      assert.deepEqual((await draft({ action: "list" })).json.drafts, []);
      const id = [...externalDrafts.keys()][0];
      assert.ok(id);
      assert.equal((await draft({ action: "submit", id })).isError, true);
      assert.equal((await draft(args)).isError, true);
      assert.equal(created, 1);
    });
  });
});

test("regional formatted drafts update in place without sending or leaking content",async()=>{
  const {db}=createMockD1();
  const env=makeEnv(db,{DAMAIL_GLOBAL_KEY:"test-global"});
  const remote={id:42,accountId:9,status:"draft",revision:1};
  let writes=0;
  await withMockFetch((url,init)=>{
    assert.equal(url.origin,"https://dmails.example.org");
    if(init.method==="GET")return Response.json(remote);
    const payload=JSON.parse(String(init.body));
    assert.equal(payload.bodyFormat,"html");
    if(init.method==="POST"){
      assert.equal(url.pathname,"/api/v1/drafts");
      assert.match(payload.bodyHtml,/Times New Roman/);
      assert.match(payload.bodyHtml,/line-height:1.5/);
      assert.match(payload.body,/confidential/);
      assert.equal(payload.includeSignature,false);
    }else{
      assert.equal(init.method,"PATCH");
      assert.equal(url.pathname,"/api/v1/drafts/42");
      assert.match(payload.bodyHtml,/Microsoft YaHei/);
      assert.equal(payload.body,"revised");
      assert.equal(payload.accountId,undefined);
      remote.revision++;
    }
    writes++;
    return Response.json({...remote,...payload});
  },async()=>{
    await withMcpClient(env,makeClient(),{accounts:["global:9"],permissions:["draft"]},async mcp=>{
      const call=async(args:Record<string,unknown>)=>parseToolResult(await mcp.callTool({name:"external_email_draft",arguments:args}));
      const input={accountId:"global:9",subject:"New",to:["a@example.org"],html:"<p>confidential</p>",template:"academic",includeSignature:false};
      const created=await call(input);
      assert.equal(created.isError,false,created.text);
      assert.doesNotMatch(created.text,/confidential|bodyHtml/);
      const edit={action:"update",id:created.json.id,body:"revised",template:"business",revision:1};
      for(const extra of [{revision:5},{accountId:"global:9"},{html:"<img src=x>"},{body:undefined}]){
        assert.equal((await call({...edit,...extra})).isError,true);
      }
      assert.equal((await call(edit)).json.revision,2);
      remote.status="pending";
      assert.equal((await call({...edit,revision:2})).isError,true);
      assert.equal(writes,2);
    });
  });
});
