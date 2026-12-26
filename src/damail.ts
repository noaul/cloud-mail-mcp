import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import { formatFields, loadSignature, mailBody, type BodyInput } from "./mail-body";
import { resolveSites } from "./sites";
import { recognize } from "./codes";
import { digest, type Client, type Env } from "./store";

export type ExternalGrant = {
  accounts: string[];
  permissions: string[];
};

export type ExternalAccountSummary = {
  id: string;
  email: string;
  name: string;
  unread: number;
};

type InstanceId = "cn" | "global";
type ExternalPermission = "read" | "attachment" | "manage" | "draft";

const INSTANCE_IDS: readonly InstanceId[] = ["cn", "global"];
const EXTERNAL_PERMISSIONS: readonly ExternalPermission[] = ["read", "attachment", "manage", "draft"];
const MAX_INT32 = 2_147_483_647;
const MAX_BODY_CHARS = 50_000;
const MAX_UPLOAD_BYTES = 1024 * 1024;
const MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;
const ATTACHMENT_TIMEOUT_MS = 25_000;

const line = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\x00-\x1f\x7f]+$/);
const accountIdSchema = z.string().regex(/^(cn|global):([1-9]\d*)$/, "账户 ID 格式必须为 cn:数字 或 global:数字");
const messageIdSchema = z.number().int().positive().safe();
const draftIdSchema = line(128);
const emailSchema = z.string().trim().max(254).email();
const cursorSchema = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/, "cursor 格式无效");
const filenameSchema = line(255).regex(/^(?!\.+$)[^/\\:;"<>|?*\u202a-\u202e\u2066-\u2069]+$/);
const mimeSchema = z.string().trim().max(128).regex(/^[\w.+-]+\/[\w.+-]+$/);

function validBase64(s: string): boolean {
  if (!s.length || s.length > Math.ceil(MAX_UPLOAD_BYTES / 3) * 4) return false;
  try {
    const bytes = atob(s);
    return bytes.length > 0 && bytes.length <= MAX_UPLOAD_BYTES && btoa(bytes) === s;
  } catch {
    return false;
  }
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

const attachmentInputSchema = z.object({
  name: filenameSchema,
  base64: z.string().refine(validBase64, "请提供有效 Base64，单个附件最多 1 MiB"),
  contentType: mimeSchema.optional(),
}).strict();

function isExternalPermission(value: string): value is ExternalPermission {
  return (EXTERNAL_PERMISSIONS as readonly string[]).includes(value);
}

function parseAccountId(value: string): { instance: InstanceId; accountId: number } | null {
  const match = /^(cn|global):([1-9]\d*)$/.exec(value);
  if (!match) return null;
  const instance = match[1] as InstanceId;
  const accountId = Number(match[2]);
  if (!Number.isSafeInteger(accountId) || accountId <= 0 || accountId > MAX_INT32) return null;
  return { instance, accountId };
}

function instanceKey(env: Env, instance: InstanceId): string | null {
  const raw = instance === "cn" ? env.DAMAIL_CN_KEY : env.DAMAIL_GLOBAL_KEY;
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  return trimmed ? trimmed : null;
}

function instanceOrigin(env: Env, instance: InstanceId): string {
  if (instance !== "cn" && instance !== "global") {
    throw new Error("不支持的外部实例");
  }
  return resolveSites(env)[instance];
}

function buildDaMailUrl(env: Env, instance: InstanceId, path: string, query?: Record<string, string | undefined>): string {
  const base = instanceOrigin(env, instance);
  if (!path.startsWith("/api/v1/") || /[\x00-\x1f\x7f\\?#\s@]/.test(path) || path.includes("..")) {
    throw new Error("无效的上游请求路径");
  }
  const url = new URL(path, base);
  if (url.protocol !== "https:" || url.origin !== base || !url.pathname.startsWith("/api/v1/")) {
    throw new Error("拒绝非法的上游主机或协议");
  }
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== "") url.searchParams.set(k, v);
    }
  }
  return url.toString();
}

function sanitizeUpstreamError(message: string, env?: Env): string {
  let out = message
    .replace(/\bdm_[A-Za-z0-9\-._~+/=]+\b/g, "[redacted]")
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/=]+/gi, "Bearer [redacted]");
  if (env) {
    for (const secret of [env.DAMAIL_CN_KEY, env.DAMAIL_GLOBAL_KEY]) {
      const trimmed = secret?.trim();
      if (trimmed) out = out.replaceAll(trimmed, "[redacted]");
    }
  }
  return out
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 200);
}

async function fetchDaMail(
  env: Env,
  instance: InstanceId,
  path: string,
  opts: {
    method?: "GET" | "POST" | "PATCH";
    query?: Record<string, string | undefined>;
    jsonBody?: unknown;
    formData?: FormData;
    timeoutMs?: number;
  } = {},
): Promise<Response> {
  const key = instanceKey(env, instance);
  if (!key) throw new Error(`外部实例 ${instance} 未配置`);
  const expectedOrigin = instanceOrigin(env, instance);
  const url = buildDaMailUrl(env, instance, path, opts.query);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    Accept: "application/json, application/octet-stream",
  };
  let body: BodyInit | undefined;
  if (opts.jsonBody !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.jsonBody);
  } else if (opts.formData !== undefined) {
    body = opts.formData;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? REQUEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(url, {
      method: opts.method ?? "GET",
      headers,
      body,
      redirect: "manual",
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(`外部实例 ${instance} 请求超时`);
    }
    throw new Error(`外部实例 ${instance} 连接失败`);
  } finally {
    clearTimeout(timer);
  }
  if (String(res.type) === "opaqueredirect" || res.redirected || (res.status >= 300 && res.status < 400)) {
    throw new Error(`外部实例 ${instance} 返回重定向，已拒绝`);
  }
  if (res.url) {
    let finalUrl: URL;
    try {
      finalUrl = new URL(res.url);
    } catch {
      throw new Error(`外部实例 ${instance} 响应地址无效`);
    }
    if (finalUrl.protocol !== "https:" || finalUrl.origin !== expectedOrigin) {
      throw new Error(`外部实例 ${instance} 响应跳转到非法主机，已拒绝`);
    }
  }
  if (!res.ok) {
    // Provider responses can contain mailbox data or HTML from a reverse proxy.
    await res.body?.cancel().catch(() => {});
    throw new Error(`外部实例 ${instance} 请求失败 (${res.status})`);
  }
  return res;
}

async function fetchDaMailJson<T = unknown>(
  env: Env,
  instance: InstanceId,
  path: string,
  opts: {
    method?: "GET" | "POST" | "PATCH";
    query?: Record<string, string | undefined>;
    jsonBody?: unknown;
    formData?: FormData;
    timeoutMs?: number;
  } = {},
): Promise<T> {
  const res = await fetchDaMail(env, instance, path, opts);
  try {
    return (await res.json()) as T;
  } catch {
    throw new Error(`外部实例 ${instance} 响应格式无效`);
  }
}

function mask(value: unknown): string {
  let text = String(value ?? "");
  const codes = new Set(recognize("", text));
  if (codes.size) {
    text = text.replace(/[a-zA-Z0-9０-９Ａ-Ｚａ-ｚ]{4,8}|[０-９]{3}[ -][０-９]{3}/g,
      word => codes.has(word.normalize("NFKC").replace(/[ -]/g, "")) ? "******" : word);
  }
  return text
    .replace(/(?:验证码|驗證碼|校验码|动态码|安全码|口令|\b(?:otp|passcode|code|one.time password)\b)(?:\s*(?:is|为|是))?[\s:：=-]*([a-z0-9]{4,12})\b/gi,
      (all, code) => all.slice(0, -code.length) + "******")
    .replace(/\b\d{3}[- ]\d{3}\b|\b\d{4,8}\b/g, "******");
}

function truncateText(value: unknown): string {
  const text = String(value ?? "");
  return text.length > MAX_BODY_CHARS ? `${text.slice(0, MAX_BODY_CHARS)}\n…[正文过长已截断]` : text;
}

type RawAddress = { name?: unknown; address?: unknown } | string;

function formatAddress(item: RawAddress | null | undefined): string {
  if (!item) return "";
  if (typeof item === "string") return item;
  const name = typeof item.name === "string" ? item.name.trim() : "";
  const address = typeof item.address === "string" ? item.address.trim() : "";
  if (name && address) return `${name} <${address}>`;
  return address || name;
}

function formatFrom(name: unknown, address: unknown): string {
  const n = typeof name === "string" ? name.trim() : "";
  const a = typeof address === "string" ? address.trim() : "";
  if (n && a) return `${n} <${a}>`;
  return a || n;
}

function formatAddresses(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const item of list) {
    const formatted = formatAddress(item as RawAddress);
    if (formatted) out.push(formatted);
  }
  return out;
}

function parseFilenameFromHeader(header: string | null): string | null {
  if (!header) return null;
  const utf8Match = /filename\*\s*=\s*UTF-8''([^;\s]+)/i.exec(header);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      // fall through
    }
  }
  const plainMatch = /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\s]+)/i.exec(header);
  return plainMatch?.[1] ?? plainMatch?.[2] ?? null;
}

async function fetchInstanceAccounts(env: Env, instance: InstanceId): Promise<ExternalAccountSummary[]> {
  const rows = await fetchDaMailJson<unknown>(env, instance, "/api/v1/accounts");
  if (!Array.isArray(rows)) throw new Error(`外部实例 ${instance} 账户列表格式异常`);
  const out: ExternalAccountSummary[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const id = Number(row.id);
    if (!Number.isSafeInteger(id) || id <= 0 || id > MAX_INT32) continue;
    if (typeof row.email !== "string" || !row.email) continue;
    const name = typeof row.name === "string" && row.name
      ? row.name
      : (typeof row.displayName === "string" ? row.displayName : "");
    const unreadRaw = Number(row.inboxUnread ?? 0);
    const unread = Number.isFinite(unreadRaw) && unreadRaw >= 0 ? Math.trunc(unreadRaw) : 0;
    out.push({
      id: `${instance}:${id}`,
      email: row.email,
      name,
      unread,
    });
  }
  return out;
}

export async function listExternalAccounts(env: Env): Promise<{
  accounts: ExternalAccountSummary[];
  errors: string[];
}> {
  const targets = INSTANCE_IDS.filter(instance => instanceKey(env, instance) !== null);
  const accounts: ExternalAccountSummary[] = [];
  const errors: string[] = [];
  await Promise.all(targets.map(async instance => {
    try {
      const list = await fetchInstanceAccounts(env, instance);
      accounts.push(...list);
    } catch (err) {
      const msg = err instanceof Error ? sanitizeUpstreamError(err.message, env) : "连接失败";
      errors.push(msg.includes(instance) ? msg : `${instance}: ${msg}`);
    }
  }));
  return { accounts, errors };
}

type RawMessageDetail = {
  id: number;
  accountId: number;
  subject?: unknown;
  from?: RawAddress;
  to?: unknown;
  cc?: unknown;
  date?: unknown;
  seen?: unknown;
  flagged?: unknown;
  text?: unknown;
  attachments?: unknown;
};

type RawAttachmentMeta = {
  index?: unknown;
  filename?: unknown;
  contentType?: unknown;
  size?: unknown;
  inline?: unknown;
};

type RawDraft = {
  revision?: number;
  id: number;
  accountId: number;
  mode?: unknown;
  status?: unknown;
  to?: unknown;
  cc?: unknown;
  subject?: unknown;
  attachments?: unknown;
  attachmentCount?: unknown;
  note?: unknown;
  error?: unknown;
  sendAt?: unknown;
  sentAt?: unknown;
};

type LocalDraftRow = {
  id: string;
  client: string;
  account: string;
  remote: string | null;
  created: number;
};

async function loadOwnedMessage(
  env: Env,
  instance: InstanceId,
  expectedAccountId: number,
  messageId: number,
): Promise<RawMessageDetail> {
  let raw: unknown;
  try {
    raw = await fetchDaMailJson(env, instance, `/api/v1/messages/${messageId}`, {
      query: { format: "text" },
    });
  } catch (err) {
    if (err instanceof Error && /\(404\)/.test(err.message)) {
      throw new Error("未找到邮件或不属于指定账号");
    }
    throw err;
  }
  if (!raw || typeof raw !== "object") {
    throw new Error("未找到邮件或不属于指定账号");
  }
  const msg = raw as Record<string, unknown>;
  if (Number(msg.id) !== messageId || Number(msg.accountId) !== expectedAccountId) {
    throw new Error("未找到邮件或不属于指定账号");
  }
  return {
    id: messageId,
    accountId: expectedAccountId,
    subject: msg.subject,
    from: msg.from as RawAddress,
    to: msg.to,
    cc: msg.cc,
    date: msg.date,
    seen: msg.seen,
    flagged: msg.flagged,
    text: msg.text,
    attachments: msg.attachments,
  };
}

function nonInlineAttachments(list: unknown): { index: number; filename: string; contentType: string; size: number }[] {
  if (!Array.isArray(list)) return [];
  const out: { index: number; filename: string; contentType: string; size: number }[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const a = item as RawAttachmentMeta;
    if (a.inline === true) continue;
    const index = Number(a.index);
    if (!Number.isSafeInteger(index) || index < 0) continue;
    const sizeRaw = Number(a.size ?? 0);
    out.push({
      index,
      filename: mask(typeof a.filename === "string" && a.filename ? a.filename : `attachment-${index}`),
      contentType: typeof a.contentType === "string" && a.contentType ? a.contentType : "application/octet-stream",
      size: Number.isFinite(sizeRaw) && sizeRaw >= 0 ? Math.trunc(sizeRaw) : 0,
    });
  }
  return out;
}

function minimizeDraft(local: LocalDraftRow, remote: RawDraft, deduplicated?: boolean) {
  const attachmentCount = Array.isArray(remote.attachments)
    ? remote.attachments.length
    : (Number.isFinite(Number(remote.attachmentCount)) ? Math.max(0, Math.trunc(Number(remote.attachmentCount))) : 0);
  return {
    id: local.id,
    ...(Number.isSafeInteger(remote.revision) ? {revision:remote.revision} : {}),
    accountId: local.account,
    mode: typeof remote.mode === "string" ? remote.mode : "new",
    status: typeof remote.status === "string" ? remote.status : "unknown",
    to: formatAddresses(remote.to),
    cc: formatAddresses(remote.cc),
    subject: mask(remote.subject),
    attachmentCount,
    note: typeof remote.note === "string" && remote.note ? mask(remote.note) : null,
    error: typeof remote.error === "string" && remote.error ? sanitizeUpstreamError(remote.error) : null,
    sendAt: typeof remote.sendAt === "string" ? remote.sendAt : null,
    sentAt: typeof remote.sentAt === "string" ? remote.sentAt : null,
    created: local.created,
    ...(deduplicated !== undefined ? { deduplicated } : {}),
  };
}

async function auditExternal(env: Env, client: Client, tool: string, ok: boolean): Promise<void> {
  try {
    await env.DB.prepare("INSERT INTO logs VALUES(?,?,?,?,?)")
      .bind(tool, client.name, ok ? 1 : 0, null, Date.now())
      .run();
  } catch {
    // Best-effort audit logging; never fail the tool call if logs table is absent in isolated tests.
  }
}

export function registerExternalTools(server: McpServer, env: Env, client: Client, grant: ExternalGrant): void {
  const allowedPermissions = new Set<ExternalPermission>();
  for (const p of grant?.permissions ?? []) {
    if (typeof p === "string" && isExternalPermission(p)) allowedPermissions.add(p);
  }
  const allowedAccounts = new Map<string, { instance: InstanceId; accountId: number }>();
  for (const a of grant?.accounts ?? []) {
    if (typeof a !== "string") continue;
    const parsed = parseAccountId(a);
    if (parsed) allowedAccounts.set(a, parsed);
  }

  // Unauthorized or completely unconfigured clients must not see any external_* tools.
  if (!allowedPermissions.size || !allowedAccounts.size) return;
  const configuredAllowedInstances = INSTANCE_IDS.filter(
    instance => instanceKey(env, instance) !== null && [...allowedAccounts.values()].some(a => a.instance === instance),
  );
  if (!configuredAllowedInstances.length) return;

  function requirePermission(perm: ExternalPermission) {
    if (!allowedPermissions.has(perm)) throw new Error(`缺少权限 ${perm}`);
  }

  function authorizeAccount(accountId: string): { instance: InstanceId; accountId: number } {
    const parsed = allowedAccounts.get(accountId);
    if (!parsed) throw new Error("外部邮箱未授权");
    if (!instanceKey(env, parsed.instance)) throw new Error(`外部实例 ${parsed.instance} 未配置`);
    return parsed;
  }

  async function loadLocalDraft(id: string): Promise<{ row: LocalDraftRow; parsed: { instance: InstanceId; accountId: number } }> {
    const row = await env.DB.prepare(
      "SELECT id, client, account, remote, created FROM external_drafts WHERE id = ? AND client = ?",
    ).bind(id, client.id).first<LocalDraftRow>();
    if (!row || row.client !== client.id || !row.remote) {
      throw new Error("草稿不存在或无权访问");
    }
    const parsed = authorizeAccount(row.account);
    if (!/^[1-9]\d*$/.test(row.remote)) {
      throw new Error("草稿记录无效");
    }
    return { row, parsed };
  }

  async function fetchVerifiedRemoteDraft(
    instance: InstanceId,
    expectedAccountId: number,
    remoteId: string,
  ): Promise<RawDraft> {
    const raw = await fetchDaMailJson<unknown>(env, instance, `/api/v1/drafts/${remoteId}`);
    if (!raw || typeof raw !== "object") throw new Error("草稿不存在或无权访问");
    const draft = raw as Record<string, unknown>;
    if (Number(draft.id) !== Number(remoteId) || Number(draft.accountId) !== expectedAccountId) {
      throw new Error("草稿不存在或无权访问");
    }
    return draft as unknown as RawDraft;
  }

  function register<S extends z.ZodRawShape>(
    name: string,
    description: string,
    requiredPerms: ExternalPermission[],
    shape: S,
    handler: (args: z.output<z.ZodObject<S>>) => Promise<unknown>,
  ) {
    if (!requiredPerms.every(p => allowedPermissions.has(p))) return;
    const inputSchema = z.object(shape).strict();
    server.registerTool(name, { description, inputSchema: inputSchema as z.AnyZodObject }, async rawArgs => {
      let ok = false;
      try {
        for (const p of requiredPerms) requirePermission(p);
        const parsed = inputSchema.safeParse(rawArgs ?? {});
        if (!parsed.success) {
          const issue = parsed.error.issues[0]!;
          throw new Error(
            "参数无效 " + issue.path.join(".") + " " +
            (issue.code === "unrecognized_keys" ? "包含不支持的字段" : issue.message),
          );
        }
        const data = await handler(parsed.data);
        ok = true;
        return { content: [{ type: "text" as const, text: JSON.stringify(data ?? null) }] };
      } catch (err) {
        const text = err instanceof Error ? sanitizeUpstreamError(err.message, env) : "外部邮件操作失败";
        return { isError: true, content: [{ type: "text" as const, text }] };
      } finally {
        await auditExternal(env, client, name, ok);
      }
    });
  }

  // 1. Account list (read)
  register(
    "external_inbox_list",
    "列出已授权的外部邮箱账户及未读数（单台离线不影响另一台）",
    ["read"],
    { instance: z.enum(["cn", "global"]).optional() },
    async ({ instance }) => {
      const targetInstances = INSTANCE_IDS.filter(inst => {
        if (instance && inst !== instance) return false;
        if (!instanceKey(env, inst)) return false;
        return [...allowedAccounts.values()].some(a => a.instance === inst);
      });
      const accounts: ExternalAccountSummary[] = [];
      const errors: string[] = [];
      await Promise.all(targetInstances.map(async inst => {
        try {
          const list = await fetchInstanceAccounts(env, inst);
          for (const item of list) {
            if (allowedAccounts.has(item.id)) accounts.push(item);
          }
        } catch (err) {
          const msg = err instanceof Error ? sanitizeUpstreamError(err.message, env) : "连接失败";
          errors.push(msg.includes(inst) ? msg : `${inst}: ${msg}`);
        }
      }));
      return { accounts, errors };
    },
  );

  // 2. Search emails (read)
  register(
    "external_email_search",
    "搜索指定外部邮箱的邮件，返回遮盖验证码后的摘要列表",
    ["read"],
    {
      accountId: accountIdSchema,
      query: line(256).optional(),
      limit: z.number().int().min(1).max(50).default(20),
      cursor: cursorSchema.optional(),
      unread: z.boolean().optional(),
      folder: z.enum(["inbox", "sent", "archive", "all"]).optional(),
    },
    async args => {
      const parsed = authorizeAccount(args.accountId);
      const view = args.folder ?? (args.unread === true ? "unread" : (args.query ? "all" : "inbox"));
      const qParts: string[] = [];
      if (args.query) qParts.push(args.query);
      if (args.unread === true && view !== "unread") qParts.push("is:unread");
      else if (args.unread === false) qParts.push("is:read");
      const data = await fetchDaMailJson<{ items?: unknown; nextCursor?: unknown }>(
        env,
        parsed.instance,
        "/api/v1/messages",
        {
          query: {
            account: String(parsed.accountId),
            view,
            limit: String(args.limit),
            q: qParts.length ? qParts.join(" ") : undefined,
            cursor: args.cursor,
          },
        },
      );
      if (!Array.isArray(data?.items)) throw new Error("邮件列表响应格式异常");
      const rawItems = data.items;
      const items = [];
      for (const raw of rawItems) {
        if (!raw || typeof raw !== "object") continue;
        const m = raw as Record<string, unknown>;
        if (Number(m.accountId) !== parsed.accountId) continue;
        const id = Number(m.id);
        if (!Number.isSafeInteger(id) || id <= 0) continue;
        items.push({
          id,
          accountId: args.accountId,
          subject: mask(m.subject),
          from: formatFrom(m.fromName, m.fromAddress),
          to: formatAddresses(m.to),
          date: typeof m.date === "string" ? m.date : "",
          read: Boolean(m.seen),
          starred: Boolean(m.flagged),
          hasAttachments: Boolean(m.hasAttachments),
          snippet: mask(m.snippet),
        });
        if (items.length >= args.limit) break;
      }
      return {
        items,
        nextCursor: typeof data?.nextCursor === "string" ? data.nextCursor : null,
      };
    },
  );

  // 3. Read email (read)
  register(
    "external_email_read",
    "读取指定外部邮件的纯文本正文，自动遮盖验证码，附件仅返回元数据",
    ["read"],
    {
      accountId: accountIdSchema,
      messageId: messageIdSchema,
    },
    async args => {
      const parsed = authorizeAccount(args.accountId);
      const msg = await loadOwnedMessage(env, parsed.instance, parsed.accountId, args.messageId);
      return {
        id: msg.id,
        accountId: args.accountId,
        subject: mask(msg.subject),
        from: formatAddress(msg.from),
        to: formatAddresses(msg.to),
        cc: formatAddresses(msg.cc),
        date: typeof msg.date === "string" ? msg.date : "",
        read: Boolean(msg.seen),
        starred: Boolean(msg.flagged),
        text: mask(truncateText(msg.text)),
        attachments: nonInlineAttachments(msg.attachments),
      };
    },
  );

  // 4. Download attachment (independent attachment permission + read)
  register(
    "external_email_attachment",
    "下载指定外部邮件的附件（需独立授予 attachment 与 read 权限）",
    ["attachment", "read"],
    {
      accountId: accountIdSchema,
      messageId: messageIdSchema,
      attachmentIndex: z.number().int().min(0).max(1000),
    },
    async args => {
      const parsed = authorizeAccount(args.accountId);
      const msg = await loadOwnedMessage(env, parsed.instance, parsed.accountId, args.messageId);
      const metaList = Array.isArray(msg.attachments) ? (msg.attachments as RawAttachmentMeta[]) : [];
      const meta = metaList.find(a => a && typeof a === "object" && Number(a.index) === args.attachmentIndex);
      if (!meta) {
        throw new Error("附件不存在");
      }
      if (meta && Number(meta.size) > MAX_DOWNLOAD_BYTES) {
        throw new Error(`附件过大，最多支持 ${MAX_DOWNLOAD_BYTES / 1024 / 1024} MiB`);
      }
      const res = await fetchDaMail(
        env,
        parsed.instance,
        `/api/v1/messages/${args.messageId}/attachments/${args.attachmentIndex}`,
        { timeoutMs: ATTACHMENT_TIMEOUT_MS },
      );
      const contentLength = Number(res.headers.get("content-length"));
      if (Number.isFinite(contentLength) && contentLength > MAX_DOWNLOAD_BYTES) {
        throw new Error(`附件过大，最多支持 ${MAX_DOWNLOAD_BYTES / 1024 / 1024} MiB`);
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength > MAX_DOWNLOAD_BYTES) {
        throw new Error(`附件过大，最多支持 ${MAX_DOWNLOAD_BYTES / 1024 / 1024} MiB`);
      }
      const rawFilename =
        (meta && typeof meta.filename === "string" && meta.filename) ||
        parseFilenameFromHeader(res.headers.get("content-disposition")) ||
        `attachment-${args.attachmentIndex}`;
      const contentType =
        (meta && typeof meta.contentType === "string" && meta.contentType) ||
        res.headers.get("content-type") ||
        "application/octet-stream";
      return {
        index: args.attachmentIndex,
        filename: mask(rawFilename),
        contentType,
        size: bytes.byteLength,
        base64: bytesToBase64(bytes),
      };
    },
  );

  // 5. Organize read/unread/star/unstar (manage; no delete/move)
  register(
    "external_email_organize",
    "修改外部邮件已读或星标状态（仅支持 read、unread、star、unstar，不支持删除）",
    ["manage"],
    {
      accountId: accountIdSchema,
      messageId: messageIdSchema,
      action: z.enum(["read", "unread", "star", "unstar"]),
    },
    async args => {
      const parsed = authorizeAccount(args.accountId);
      await loadOwnedMessage(env, parsed.instance, parsed.accountId, args.messageId);
      await fetchDaMailJson(env, parsed.instance, "/api/v1/messages/batch", {
        method: "POST",
        jsonBody: { ids: [args.messageId], action: args.action },
      });
      return {
        accountId: args.accountId,
        messageId: args.messageId,
        action: args.action,
        ok: true,
      };
    },
  );

  async function renderExternal(account:string, input:BodyInput) {
    const signature = input.includeSignature === false ? "" : await loadSignature(env.DB,account);
    const {text,html} = mailBody(input,"",signature);
    if (text.length > 200000) throw new Error("排版后的正文过长");
    return {
      body:text,
      ...(html ? {bodyHtml:html, bodyFormat:"html"} : {}),
      // Preserve DaMail's own per-account signature unless a Hub signature replaces it.
      ...(signature ? {includeSignature:false} : input.includeSignature!==undefined ? {includeSignature:input.includeSignature} : {}),
    };
  }

  // 6. Draft / reply / forward / list / status / submit for web approval (draft; no direct send/delete)
  register(
    "external_email_draft",
    "管理外部邮件草稿：create 新建/回复/转发，支持 body 或 html 和排版模板。update 按 id 修改未提交草稿，修改样式时须重传正文（按客户端隔离与去重），list 列出本客户端草稿，status 查询状态，submit 提交 DaMail 网页审批（不可直接发信或删除）",
    ["draft"],
    {
      action: z.enum(["create", "update", "list", "status", "submit"]).default("create"),
      id: draftIdSchema.optional(),
      revision: z.number().int().nonnegative().optional(),
      ...formatFields,
      accountId: accountIdSchema.optional(),
      mode: z.enum(["new", "reply", "replyAll", "forward"]).optional(),
      sourceMessageId: messageIdSchema.optional(),
      to: z.array(emailSchema).min(1).max(50).optional(),
      cc: z.array(emailSchema).max(50).optional(),
      bcc: z.array(emailSchema).max(50).optional(),
      subject: line(500).optional(),
      body: z.string().max(200_000).optional(),
      includeQuote: z.boolean().optional(),
      note: z.string().trim().max(2000).optional(),
      attachments: z.array(attachmentInputSchema).max(10).optional(),
    },
    async args => {
      const hasFormat = Object.keys(formatFields).some(k=>Object.hasOwn(args,k));
      if (args.action !== "update" && args.revision !== undefined) throw new Error("仅修改草稿时可指定版本");
      if (args.action === "update") {
        if (!args.id || args.accountId || args.mode || args.sourceMessageId || args.attachments)
          throw new Error("修改草稿需指定 id，不能更换账户、来源或附件");
        const {row,parsed}=await loadLocalDraft(args.id);
        const current=await fetchVerifiedRemoteDraft(parsed.instance,parsed.accountId,row.remote!);
        if (current.status!=="draft") throw new Error("只能修改未提交的草稿");
        if (args.revision!==undefined && args.revision!==current.revision) throw new Error("草稿已变更，请重新确认");
        if ((Array.isArray(current.attachments) && current.attachments.length) || Number(current.attachmentCount)>0)
          requirePermission("attachment");
        const patch:Record<string,unknown>={};
        for (const key of ["to","cc","bcc","subject","note","includeQuote"] as const)
          if(args[key]!==undefined)patch[key]=args[key];
        if (args.html || args.body?.trim()) {
          Object.assign(patch,await renderExternal(row.account,{...args,text:args.body}));
        } else if (hasFormat || args.body!==undefined) throw new Error("修改排版时请提供完整正文");
        if (!Object.keys(patch).length) throw new Error("请提供修改内容");
        // Do not return an edited draft for a subsequent retry of its original content.
        await env.DB.prepare("UPDATE external_drafts SET dedupe=NULL WHERE id=? AND client=?").bind(row.id,client.id).run();
        const updated=await fetchDaMailJson<RawDraft>(env,parsed.instance,`/api/v1/drafts/${row.remote}`,{method:"PATCH",jsonBody:patch});
        if(!updated || Number(updated.id)!==Number(row.remote) || Number(updated.accountId)!==parsed.accountId)
          throw new Error("草稿响应不匹配，请检查原草稿");
        return minimizeDraft(row,updated);
      }
      if (hasFormat && args.action!=="create") throw new Error("仅创建或修改草稿时可指定排版");
      if (args.action === "list") {
        if (
          args.id !== undefined || args.mode !== undefined || args.sourceMessageId !== undefined ||
          args.to !== undefined || args.cc !== undefined || args.bcc !== undefined ||
          args.subject !== undefined || args.body !== undefined || args.includeQuote !== undefined ||
          args.note !== undefined || args.attachments !== undefined
        ) {
          throw new Error("列出草稿仅支持可选的 accountId 参数");
        }
        if (args.accountId) authorizeAccount(args.accountId);
        const query = await env.DB.prepare(
          "SELECT id, client, account, remote, created FROM external_drafts WHERE client = ? ORDER BY created DESC LIMIT 50",
        ).bind(client.id).all<LocalDraftRow>();
        const rows = (query.results ?? []).filter(r => {
          if (!r.remote || !/^[1-9]\d*$/.test(r.remote)) return false;
          if (!allowedAccounts.has(r.account)) return false;
          if (args.accountId && r.account !== args.accountId) return false;
          const p = allowedAccounts.get(r.account)!;
          return instanceKey(env, p.instance) !== null;
        });
        if (!rows.length) return { drafts: [], errors: [] };

        const neededInstances = [...new Set(rows.map(r => allowedAccounts.get(r.account)!.instance))];
        const remoteByInstance = new Map<InstanceId, Map<string, RawDraft>>();
        const errors: string[] = [];
        await Promise.all(neededInstances.map(async inst => {
          try {
            const list = await fetchDaMailJson<unknown>(env, inst, "/api/v1/drafts", { query: { limit: "200" } });
            const map = new Map<string, RawDraft>();
            if (Array.isArray(list)) {
              for (const item of list) {
                if (!item || typeof item !== "object") continue;
                const d = item as Record<string, unknown>;
                const rid = Number(d.id);
                if (Number.isSafeInteger(rid) && rid > 0) map.set(String(rid), d as unknown as RawDraft);
              }
            }
            remoteByInstance.set(inst, map);
          } catch (err) {
            const msg = err instanceof Error ? sanitizeUpstreamError(err.message, env) : "连接失败";
            errors.push(msg.includes(inst) ? msg : `${inst}: ${msg}`);
          }
        }));

        const drafts = [];
        for (const row of rows) {
          const p = allowedAccounts.get(row.account)!;
          const map = remoteByInstance.get(p.instance);
          if (!map) continue;
          const remote = map.get(row.remote!);
          if (!remote || Number(remote.accountId) !== p.accountId) continue;
          drafts.push(minimizeDraft(row, remote));
        }
        return { drafts, errors };
      }

      if (args.action === "status") {
        if (
          args.accountId !== undefined || args.mode !== undefined || args.sourceMessageId !== undefined ||
          args.to !== undefined || args.cc !== undefined || args.bcc !== undefined ||
          args.subject !== undefined || args.body !== undefined || args.includeQuote !== undefined ||
          args.note !== undefined || args.attachments !== undefined
        ) {
          throw new Error("查询草稿状态仅需提供 id");
        }
        if (!args.id) throw new Error("请提供草稿 id");
        const { row, parsed } = await loadLocalDraft(args.id);
        const remote = await fetchVerifiedRemoteDraft(parsed.instance, parsed.accountId, row.remote!);
        return minimizeDraft(row, remote);
      }

      if (args.action === "submit") {
        if (
          args.accountId !== undefined || args.mode !== undefined || args.sourceMessageId !== undefined ||
          args.to !== undefined || args.cc !== undefined || args.bcc !== undefined ||
          args.subject !== undefined || args.body !== undefined || args.includeQuote !== undefined ||
          args.attachments !== undefined
        ) {
          throw new Error("提交审批仅支持 id 和可选 note");
        }
        if (!args.id) throw new Error("请提供草稿 id");
        const { row, parsed } = await loadLocalDraft(args.id);
        const existing = await fetchVerifiedRemoteDraft(parsed.instance, parsed.accountId, row.remote!);
        const hasAtt = (Array.isArray(existing.attachments) && existing.attachments.length > 0) || Number(existing.attachmentCount) > 0;
        if (hasAtt) requirePermission("attachment");
        const submitted = await fetchDaMailJson<unknown>(env, parsed.instance, `/api/v1/drafts/${row.remote}/submit`, {
          method: "POST",
          jsonBody: args.note !== undefined ? { note: args.note } : {},
        });
        if (!submitted || typeof submitted !== "object") throw new Error("提交审批结果异常");
        const draft = submitted as Record<string, unknown>;
        if (Number(draft.id) !== Number(row.remote) || Number(draft.accountId) !== parsed.accountId) {
          throw new Error("提交审批结果异常");
        }
        return minimizeDraft(row, draft as unknown as RawDraft);
      }

      // action === "create"
      if (args.id !== undefined) throw new Error("创建新草稿不能指定 id");
      if (!args.accountId) throw new Error("请指定 accountId");
      const parsed = authorizeAccount(args.accountId);
      const mode = args.mode ?? "new";

      if (args.attachments?.length) {
        requirePermission("attachment");
        if (args.attachments.reduce((sum, a) => sum + a.base64.length, 0) > 7_000_000) {
          throw new Error("附件总大小超限");
        }
      }

      if (mode === "new") {
        if (args.sourceMessageId !== undefined) throw new Error("新建草稿不能指定 sourceMessageId");
        if (!args.to?.length) throw new Error("新建草稿请提供收件人 to");
        if (!args.subject) throw new Error("新建草稿请提供主题 subject");
      } else {
        requirePermission("read");
        if (!args.sourceMessageId) throw new Error("回复或转发必须提供 sourceMessageId");
        if (mode === "forward" && !args.to?.length) throw new Error("转发草稿请提供收件人 to");
        const src = await loadOwnedMessage(env, parsed.instance, parsed.accountId, args.sourceMessageId);
        // DaMail automatically copies original non-inline attachments on forward.
        if (mode === "forward" && nonInlineAttachments(src.attachments).length > 0) {
          requirePermission("attachment");
        }
      }

      const rendered = await renderExternal(args.accountId,{...args,text:args.body});
      if (mode === "new" && !args.html && !args.body?.trim() && !args.attachments?.length) {
        throw new Error("请提供正文或附件");
      }

      const attachmentDigests = args.attachments?.length
        ? await Promise.all(args.attachments.map(async a => ({
            name: a.name,
            contentType: a.contentType ?? "",
            hash: await digest(a.base64),
          })))
        : [];
      const dedupeMaterial = JSON.stringify({
        account: args.accountId,
        mode,
        sourceMessageId: args.sourceMessageId ?? null,
        to: args.to ?? null,
        cc: args.cc ?? null,
        bcc: args.bcc ?? null,
        subject: args.subject ?? null,
        ...rendered,
        includeQuote: args.includeQuote ?? null,
        note: args.note ?? null,
        attachments: attachmentDigests,
      });
      const dedupeKey = `${client.id}:${Math.floor(Date.now() / 300000)}:${await digest(dedupeMaterial)}`;
      const localId = crypto.randomUUID();
      const now = Date.now();

      const reserve = await env.DB.prepare(
        "INSERT OR IGNORE INTO external_drafts (id, client, account, remote, created, dedupe) VALUES (?, ?, ?, NULL, ?, ?)",
      ).bind(localId, client.id, args.accountId, now, dedupeKey).run();

      if (!reserve.meta?.changes) {
        const existing = await env.DB.prepare(
          "SELECT id, client, account, remote, created FROM external_drafts WHERE dedupe = ? AND client = ?",
        ).bind(dedupeKey, client.id).first<LocalDraftRow>();
        if (!existing || existing.client !== client.id) {
          throw new Error("草稿去重记录异常");
        }
        if (!existing.remote) {
          throw new Error("相同草稿正在创建中，请稍后重试");
        }
        const existingParsed = authorizeAccount(existing.account);
        const remote = await fetchVerifiedRemoteDraft(existingParsed.instance, existingParsed.accountId, existing.remote);
        return minimizeDraft(existing, remote, true);
      }

      let remoteId: string | null = null;
      try {
        const payload: Record<string, unknown> = {
          accountId: parsed.accountId,
          mode,
          ...rendered,
        };
        if (args.sourceMessageId !== undefined) payload.sourceMessageId = args.sourceMessageId;
        if (args.to !== undefined) payload.to = args.to;
        if (args.cc !== undefined) payload.cc = args.cc;
        if (args.bcc !== undefined) payload.bcc = args.bcc;
        if (args.subject !== undefined) payload.subject = args.subject;
        if (args.includeQuote !== undefined) payload.includeQuote = args.includeQuote;
        if (args.note !== undefined) payload.note = args.note;

        const created = await fetchDaMailJson<unknown>(env, parsed.instance, "/api/v1/drafts", {
          method: "POST",
          jsonBody: payload,
        });
        if (!created || typeof created !== "object") throw new Error("创建草稿响应格式异常");
        let remoteDraft = created as Record<string, unknown>;
        const rid = Number(remoteDraft.id);
        if (!Number.isSafeInteger(rid) || rid <= 0 || Number(remoteDraft.accountId) !== parsed.accountId) {
          throw new Error("创建草稿结果与目标账号不匹配");
        }
        remoteId = String(rid);
        if (args.attachments?.length) {
          for (const att of args.attachments) {
            const form = new FormData();
            const bytes = base64ToBytes(att.base64);
            const file = new File([bytes], att.name, { type: att.contentType ?? "application/octet-stream" });
            form.append("file", file);
            const updated = await fetchDaMailJson<unknown>(
              env,
              parsed.instance,
              `/api/v1/drafts/${remoteId}/attachments`,
              { method: "POST", formData: form, timeoutMs: ATTACHMENT_TIMEOUT_MS },
            );
            const result = updated as RawDraft | null;
            if (Number(result?.id) !== rid || Number(result?.accountId) !== parsed.accountId) {
              throw new Error("附件上传响应与目标草稿不匹配");
            }
            remoteDraft = updated as Record<string, unknown>;
          }
        }

        // Only completed drafts can be listed, deduplicated or submitted for approval.
        await env.DB.prepare(
          "UPDATE external_drafts SET remote = ? WHERE id = ? AND client = ?",
        ).bind(remoteId, localId, client.id).run();
        const localRow: LocalDraftRow = {
          id: localId,
          client: client.id,
          account: args.accountId,
          remote: remoteId,
          created: now,
        };
        return minimizeDraft(localRow, remoteDraft as unknown as RawDraft, false);
      } catch (err) {
        if (remoteId) {
          throw new Error("草稿已在 DaMail 创建，但未完成。请在网页检查草稿和附件，暂勿重复创建");
        } else {
          try {
            await env.DB.prepare(
              "DELETE FROM external_drafts WHERE id = ? AND client = ? AND remote IS NULL",
            ).bind(localId, client.id).run();
          } catch {
            // ignore cleanup failure
          }
        }
        throw err;
      }
    },
  );

  // 7. Draft status shortcut (draft)
  register(
    "external_email_status",
    "按草稿 ID 查询外部草稿审批与发送状态（仅限本客户端创建的草稿）",
    ["draft"],
    { id: draftIdSchema },
    async ({ id }) => {
      const { row, parsed } = await loadLocalDraft(id);
      const remote = await fetchVerifiedRemoteDraft(parsed.instance, parsed.accountId, row.remote!);
      return minimizeDraft(row, remote);
    },
  );
}
