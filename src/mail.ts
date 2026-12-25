import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import { generatePrefix, modes, type PrefixMode } from "./prefix";
import { recognize } from "./codes";
import { bodyFields, bodySchema, mailBody, type Editor } from "./mail-body";

type Args = Record<string, unknown>;
type Account = { id: number; email: string; name: string };
type Letter = {
  accountId: number; to: string[]; subject: string; text: string; html?: string;
  replyToId?: number; attachments?: { name: string; base64: string }[];
};
export type MailContext = {
  permissions: string[];
  settings: { defaultDomain: string; randomLength: number; pattern?: PrefixMode; startsWith?: string; allowDelete: boolean; enabled: boolean };
  call: (action: string, args: Args) => Promise<any>;
  allowed: (accountId: number) => Promise<boolean>;
  created: (account: Account, group: string) => Promise<void>;
  group: (accountId: number, group?: string, primary?:boolean) => Promise<string>;
  source?: (accountId:number,primary:boolean) => string;
  quota: (kind: "create" | "send") => Promise<void>;
  signature?: (accountId:number) => Promise<string>;
  updateDraft?: (id:string, patch:DraftPatch, revision?:number) => Promise<unknown>;
  draft: (input: Letter, submit: boolean, editor?: Editor) => Promise<unknown>;
  drafts: (action: "list" | "status" | "submit" | "cancel", id?: string, revision?:number) => Promise<unknown>;
  audit: (tool: string, ok: boolean, accountId?: number) => Promise<void>;
};

const id = z.number().int().positive().safe();
const line = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\x00-\x1f\x7f]+$/);
const address = z.string().max(254).email();
const message = { accountId: id, emailId: id };
const length = z.number().int().min(2).max(64);
const draftId = line(128);
const maxFileBytes = 1024 * 1024;
function validBase64(s: string) {
  if (!s.length || s.length > Math.ceil(maxFileBytes / 3) * 4) return false;
  try {
    const bytes = atob(s);
    return bytes.length <= maxFileBytes && btoa(bytes) === s;
  } catch {
    return false;
  }
}
const compose = z.object({
  accountId: id, to: z.array(address).min(1).max(50),
  subject: line(500), ...bodyFields,
  replyToId: id.optional(), forwardId: id.optional(),
  attachments: z.array(z.object({
    name: line(255).regex(/^(?!\.+$)[^/\\:;"<>|?*\u202a-\u202e\u2066-\u2069]+$/),
    base64: z.string().refine(validBase64, "请提供有效 Base64，单个附件最多 1 MiB"),
  }).strict()).max(10).optional(),
}).strict();

export const draftPatch = compose.omit({accountId:true,replyToId:true,forwardId:true,attachments:true})
  .partial().extend({heading: z.string().trim().max(500).optional()}).strict()
  .refine(value => Object.keys(value).length>0, "请提供修改内容");
export type DraftPatch = z.infer<typeof draftPatch>;

function requirePermission(ctx: MailContext, permission: string) {
  if (!ctx.permissions.includes(permission)) throw new Error("缺少权限 " + permission);
}
async function authorize(ctx: MailContext, accountId: number) {
  if (!await ctx.allowed(accountId)) throw new Error("邮箱地址未授权");
}

function mask(value: unknown): string {
  let text = String(value ?? "");
  const codes = new Set(recognize("", text));
  if (codes.size) {
    text = text.replace(/[a-zA-Z0-9０-９Ａ-Ｚａ-ｚ]{4,8}|[０-９]{3}[ -][０-９]{3}/g,
      word => codes.has(word.normalize("NFKC").replace(/[ -]/g,"")) ? "******" : word);
  }
  return text
    .replace(/(?:验证码|驗證碼|校验码|动态码|安全码|口令|\b(?:otp|passcode|code|one.time password)\b)(?:\s*(?:is|为|是))?[\s:：=-]*([a-z0-9]{4,12})\b/gi,
      (all, code) => all.slice(0, -code.length) + "******")
    .replace(/\b\d{3}[- ]\d{3}\b|\b\d{4,8}\b/g, "******");
}

function summary(row: Args) {
  const { id, from, to, time, read } = row;
  return { id, subject: mask(row.subject), from, to, time, read };
}

async function save(ctx: MailContext, input: z.infer<typeof compose>, submit: boolean) {
  const { forwardId, accountId, to, subject, replyToId, attachments } = input;
  let quote = "";
  if (forwardId && replyToId) throw new Error("回复和转发不能同时指定");
  if (attachments?.length) {
    requirePermission(ctx, "attachment");
    if (attachments.reduce((n, a) => n + a.base64.length, 0) > 7000000)
      throw new Error("附件总大小超限");
  }
  const emailId = forwardId ?? replyToId;
  if (emailId) {
    requirePermission(ctx, "read");
    const original = await ctx.call("read", { accountId, emailId });
    if (original?.id !== emailId) throw new Error("找不到原邮件");
    if (forwardId) {
      quote = "\n\n----- 转发邮件 -----\n" + mask(original.subject) + "\n" + mask(original.text);
    }
  }
  if (!input.html && !input.text?.trim() && !quote && !attachments?.length)
    throw new Error("请提供正文或附件，正文最多 200000 字符");
  const signature = input.includeSignature === false ? "" : await ctx.signature?.(accountId) ?? "";
  const body = mailBody(input, quote, signature);
  const editor = submit ? undefined : {input:bodySchema.parse(input), quote, signature};
  if (body.text.length > 200000 || (!body.text.trim() && (body.html || !attachments?.length)))
    throw new Error("请提供正文或附件，正文最多 200000 字符");
  if (submit) await ctx.quota("send");
  return receipt(await ctx.draft({accountId, to, subject, ...body, ...(replyToId ? {replyToId} : {}), ...(attachments ? {attachments} : {})}, submit, editor));
}

// A storage adapter may return the full saved record, including file contents.
function receipt(value: unknown) {
  if (!value || typeof value !== "object") return value;
  return z.object({
    id: draftId.optional(), draftId: draftId.optional(),
    revision: z.number().optional(), status: z.string().optional(), ok: z.boolean().optional(),
  }).parse(value);
}

type Track = (accountId: number) => void;
function define<S extends z.ZodRawShape>(
  description: string, permission: string, shape: S,
  handle: (ctx: MailContext, args: z.output<z.ZodObject<S>>, track: Track) => Promise<unknown>,
) {
  const inputSchema = z.object(shape).strict();
  return {
    description, inputSchema,
    async run(ctx: MailContext, raw: Args, track: Track) {
      if (!(permission==='manage' && raw.action==='delete')) requirePermission(ctx, permission);
      const parsed = inputSchema.safeParse(raw);
      if (!parsed.success) {
        const issue = parsed.error.issues[0]!;
        throw new Error("参数无效 " + issue.path.join(".") + " " +
          (issue.code === "unrecognized_keys" ? "包含不支持的字段" : issue.message));
      }
      const args = parsed.data;
      if (typeof args.accountId === "number") {
        track(args.accountId);
        await authorize(ctx, args.accountId);
      }
      return handle(ctx, args, track);
    },
  };
}

const draftMeta = z.object({
  id: draftId, accountId: id, revision:z.number().optional(), status: z.string(), subject: z.string().optional(),
  created: z.number().optional(), createdAt: z.union([z.string(), z.number()]).optional(),
});
function draftSummary(value: unknown) {
  const row = draftMeta.parse(value);
  return { ...row, subject: mask(row.subject) };
}
async function getDraft(ctx: MailContext, key: string, track: Track, submitting = false) {
  const raw = await ctx.drafts("status", key);
  const row = draftSummary(raw);
  if (row.id !== key) throw new Error("草稿不存在");
  track(row.accountId);
  await authorize(ctx, row.accountId);
  if (submitting) {
    const {attachments, attachmentCount, hasAttachments} = raw as Args;
    if (hasAttachments || Number(attachmentCount) > 0 || (Array.isArray(attachments) && attachments.length))
      requirePermission(ctx, "attachment");
  }
  return row;
}

const tools = {
  domain_list: define("列出可用域名", "read", {}, async ctx => ctx.call("domains", {})),
  inbox_list: define("列出已授权邮箱和未读数，按分组、后缀或创建来源 ID 筛选", "read", { group: line(64).optional(), domain: line(254).optional(), source: line(180).optional() }, async (ctx, args) => {
    const rows = [];
    for (const {id, email, name, unread, primary} of await ctx.call("accounts", {})) {
      if (!await ctx.allowed(id)) continue;
      if (args.domain && email.split('@').pop()?.toLowerCase() !== args.domain.toLowerCase().replace(/^@/,'')) continue;
      const group = await ctx.group(id, undefined, primary);
      const source = ctx.source?.(id,primary);
      if (args.source && args.source !== source) continue;
      if (!args.group || args.group === group) rows.push({id, email, name, unread, primary, group, ...(source?{source}:{})});
    }
    return rows;
  }),
  inbox_create: define("创建新地址。指定 prefix 或按偏好生成。length 含 startsWith，共 2–64 位。repeat 为重复，sequence 为升序，reverse 为降序。", "create", {
    domain: line(253).optional(), prefix: z.string().trim().min(2,"前缀至少两位").max(64).regex(/^[a-z0-9_][a-z0-9_.-]*$/i).optional(),
    pattern: z.enum(modes).optional(), startsWith: z.string().trim().max(63).regex(/^[a-z0-9]*$/i).optional(),
    length: length.optional(), name: line(30).optional(), group: line(64).optional(), token: line(4096).optional(),
  }, async (ctx, args, track) => {
    if (args.prefix && (args.length || args.pattern || args.startsWith!==undefined)) throw new Error("指定完整前缀时请勿同时指定生成规则");
    const domains: string[] = await ctx.call("domains", {});
    const domain = (args.domain ?? (ctx.settings.defaultDomain || domains[0]))?.toLowerCase();
    if (!domain || !domains.includes(domain)) throw new Error("域名不可用");
    const prefix = args.prefix?.toLowerCase() ?? generatePrefix({
      randomLength: length.parse(args.length ?? ctx.settings.randomLength),
      pattern: args.pattern ?? ctx.settings.pattern ?? 'mixed',
      startsWith: args.startsWith ?? ctx.settings.startsWith ?? ''
    });
    const email = address.parse(prefix + "@" + domain);
    await ctx.quota("create");
    // The create RPC must atomically reject previously deleted addresses.
    const account = await ctx.call("create", args.token ? {email, token: args.token} : {email});
    if (!id.safeParse(account?.id).success || account.email !== email || account.restored)
      throw new Error("创建结果异常，禁止恢复旧址");
    const created = {id: account.id, email, name: account.name};
    track(created.id);
    const group = args.group ?? "";
    await ctx.created(created, group);
    if (args.name) {
      await authorize(ctx, created.id);
      await ctx.call("rename", {accountId: created.id, name: args.name});
    }
    return {...created, name: args.name ?? created.name, group};
  }),
  inbox_manage: define("改名、分组或删除。删除须用 confirmEmail 完整确认非主地址", "manage", {
    accountId: id, action: z.enum(["rename", "group", "delete"]),
    name: line(30).optional(), group: z.union([line(64),z.literal('')]).optional(), confirmEmail: address.optional(),
  }, async (ctx, {accountId, action, name, group, confirmEmail}) => {
    if (action === "group") {
      if (group === undefined) throw new Error("缺少 group");
      return {accountId, group: await ctx.group(accountId, group)};
    }
    if (action === "rename") {
      if (!name) throw new Error("缺少 name");
      await ctx.call("rename", {accountId, name});
      return {accountId, name};
    }
    requirePermission(ctx, "delete");
    if (ctx.settings.allowDelete !== true) throw new Error("已禁用删除地址");
    if (!confirmEmail) throw new Error("请提供 confirmEmail 确认地址");
    const account = (await ctx.call("accounts", {})).find((a: Account) => a.id === accountId);
    if (!account || account.primary !== false) throw new Error("地址不存在或为主地址，禁止删除");
    if (account.email !== confirmEmail) throw new Error("确认地址不匹配");
    await ctx.call("delete", {accountId, email: confirmEmail});
    return {accountId, deleted: true};
  }),
  email_search: define("搜索收件箱或已发送，返回摘要，before 为邮件 ID", "read", {
    accountId: id, query: line(256).optional(), limit: z.number().int().min(1).max(50).default(20),
    before: id.optional(), unread: z.boolean().optional(), folder: z.enum(["inbox", "sent"]).optional(),
  }, async (ctx, args) => (await ctx.call("list", args)).slice(0, args.limit).map(summary)),
  email_read: define("读取邮件正文，遮盖验证码，附件仅显示元数据", "read", message, async (ctx, args) => {
    const row = await ctx.call("read", args);
    if (row?.id !== args.emailId) throw new Error("未找到邮件");
    return {...summary(row), text: mask(row.text), attachments: (row.attachments ?? []).map(
      ({id, name, size}: Args) => ({id, name: mask(name), size}))};
  }),
  email_attachment: define("下载指定邮件的附件", "attachment", {
    ...message, attachmentId: id,
  }, async (ctx, args) => {
    requirePermission(ctx, "read");
    const {name, base64} = await ctx.call("attachment", args);
    return {name, base64};
  }),
  email_organize: define("更改邮件已读或星标状态", "manage", {
    ...message, action: z.enum(["read", "unread", "star", "unstar"]),
  }, async (ctx, args) => {
    await ctx.call("organize", args);
    return {...args, ok: true};
  }),
  email_compose: define("立即发送、回复或转发邮件，仅在用户明确要求发送时调用。支持 text、html、标题、模板、字体、行距和邮箱签名。结果为 unknown 时请核对已发送记录，勿自动重试。", "send",
    compose.shape, (ctx, args) => save(ctx, args, true)),
  email_draft: define("create 保存，update 按 id 修改收件人、主题、正文或样式，保留附件，heading 传空字符串清除标题。list 列出，status 查询，submit 立即发送，cancel 取消。修改及发送时建议传最新 revision。仅明确要求时发送", "send", {
    ...compose.partial().shape, id: draftId.optional(), revision:id.optional(),
    heading:z.string().trim().max(500).optional(),
    action: z.enum(["create", "update", "list", "status", "submit", "cancel"]).default("create"),
  }, async (ctx, {action, id, revision, ...fields}, track) => {
    if (revision !== undefined && !["update","submit","cancel"].includes(action)) throw new Error("此操作不需要版本号");
    if (action === "update") {
      if (!id || !ctx.updateDraft) throw new Error("请提供有效草稿 id");
      const row = await getDraft(ctx, id, track, true);
      return receipt(await ctx.updateDraft(id,draftPatch.parse(fields),revision ?? row.revision));
    }
    if (action === "create") {
      if (id) throw new Error("新草稿不能指定 id");
      return save(ctx, compose.parse(fields), false);
    }
    if (Object.keys(fields).length) throw new Error("仅创建或修改草稿时可提供邮件字段");
    if (action === "list") {
      if (id) throw new Error("列出草稿无需 id");
      const rows = await ctx.drafts("list");
      if (!Array.isArray(rows)) throw new Error("草稿列表格式异常");
      const result = [];
      for (const raw of rows) {
        const row = draftSummary(raw);
        if (await ctx.allowed(row.accountId)) result.push(row);
      }
      return result;
    }
    if (!id) throw new Error("请提供草稿 id");
    const row = await getDraft(ctx, id, track, action === "submit");
    if (action === "status") return row;
    if (revision!==undefined && row.revision!==revision) throw new Error("草稿已变更，请重新确认");
    if (action === "submit") await ctx.quota("send");
    return receipt(await ctx.drafts(action, id, revision ?? row.revision));
  }),
  email_status: define("按草稿 id 查询发送状态", "send", { id: draftId },
    (ctx, {id}, track) => getDraft(ctx, id, track)),
};

export async function runMail(ctx: MailContext, tool: string, args: Args): Promise<unknown> {
  let accountId: number | undefined;
  let ok = false;
  const known = Object.prototype.hasOwnProperty.call(tools, tool);
  try {
    if (ctx.settings.enabled !== true) throw new Error("邮件服务已禁用");
    if (!known) throw new Error("未知邮件工具");
    const result = await tools[tool as keyof typeof tools].run(ctx, args, value => { accountId = value; });
    ok = true;
    return result;
  } catch (error) {
    if (error instanceof z.ZodError) throw new Error("字段格式无效 " + error.issues[0]?.path.join("."));
    throw error;
  } finally {
    await ctx.audit(known ? tool : "unknown", ok, accountId);
  }
}

export function registerMailTools(server: McpServer, ctx: MailContext) {
  for (const [name, {description, inputSchema}] of Object.entries(tools)) {
    server.registerTool(name, {description, inputSchema: inputSchema as z.AnyZodObject}, async args => {
      try {
        const data = await runMail(ctx, name, args);
        return {content: [{type: "text", text: JSON.stringify(data ?? null)}]};
      } catch (error) {
        const text = error instanceof Error ? error.message : "邮件操作失败";
        return {isError: true, content: [{type: "text", text}]};
      }
    });
  }
}

