import assert from "node:assert/strict";
import test from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerMailTools, runMail, type MailContext } from "../src/mail";

const msg = {accountId: 1, emailId: 42};
const letter = {accountId: 1, to: ["a@example.org"], subject: "Hello", text: "Hi"};
const del = {accountId: 1, action: "delete", confirmEmail: "one@example.org"};
function fixture() {
  const events: unknown[][] = [];
  const accounts = [
    {id: 1, email: del.confirmEmail, name: "One", primary: false, unread: 1, secret: "private"},
    {id: 2, email: "two@example.org", primary: true},
  ];
  const row = {id: 42, subject: "验证码 123456", text: "Your code is A4B7DE. 876543",
    secret: "private", attachments: [{id: 3, name: "a.txt", size: 1, base64: "private"}]};
  const draft = {id: "d1", accountId: 1, status: "draft", text: "private", subject: "OTP 123456"};
  const ctx: MailContext = {
    permissions: ["read", "create", "manage", "send", "attachment", "delete"],
    settings: {defaultDomain: "example.org", randomLength: 10, allowDelete: true, enabled: true},
    async call(action, args) {
      events.push([action, args]);
      switch (action) {
        case "domains": return ["example.org"];
        case "accounts": return accounts;
        case "create": return {id: 3, email: args.email, name: ""};
        case "read": return row;
        case "list": return [row];
        case "attachment": return {name: "a.txt", base64: "YQ==", secret: "private"};
        case "rename": case "delete": case "organize": return {};
        default: throw new Error("Unexpected RPC " + action);
      }
    },
    async allowed(id) { return id !== 2; },
    async group(_, group) { return group ?? "work"; },
    async created(a, group) { events.push(["created", a, group]); },
    async quota(kind) { events.push(["quota", kind]); },
    async draft(input, submit) { events.push(["draft", input, submit]); return {id: "d1"}; },
    async drafts(action, id) {
      events.push(["drafts", action, id]);
      if (action === "list") return [draft, {...draft, id: "d2", accountId: 2}];
      return {...draft, id, accountId: id === "d2" ? 2 : 1};
    },
    async audit(...args) { events.push(["audit", ...args]); },
  };
  return {ctx, events, run: (tool: string, args = {}) => runMail(ctx, tool, args)};
}

test("disabled, missing permissions, invalid input and unknown tools are audited", async () => {
  const {ctx, events, run} = fixture();
  ctx.settings.enabled = false;
  await assert.rejects(run("domain_list"), /禁用/);
  ctx.settings.enabled = true;
  await assert.rejects(run("constructor"), /未知/);
  await assert.rejects(run("email_read", {...msg, emailId: 1.1}), /emailId/);
  await assert.rejects(run("email_search", {accountId: 1, limit: 1000}));
  await assert.rejects(run("email_compose", {...letter, scheduleAt: "later"}));
  ctx.permissions = [];
  for (const name of ["domain_list","inbox_list","inbox_create","inbox_manage","email_read","email_search",
    "email_attachment","email_organize","email_compose","email_draft","email_status"])
    await assert.rejects(run(name), /权限/);
  assert.equal(events.length, 16);
  assert(events.every(e => e[0] === "audit" && e[2] === false));
});

test("address checks are repeated and list output is minimized", async () => {
  const {ctx, events, run} = fixture();
  assert.deepEqual(await run("inbox_list"), [{id: 1, email: del.confirmEmail, name: "One", primary: false, unread: 1, group: "work"}]);
  for (const result of [await run("email_search", {accountId: 1}), await run("email_read", msg)])
    assert.doesNotMatch(JSON.stringify(result), /private|123456|876543|A4B7DE/);
  ctx.allowed = async () => false;
  events.length = 0;
  for (const [name, args] of Object.entries({email_read: msg, email_search: {accountId: 1},
    email_attachment: {...msg, attachmentId: 3}, email_compose: letter, email_draft: letter,
    email_organize: {...msg, action: "star"}, inbox_manage: del}))
    await assert.rejects(run(name, args), /未授权/);
  assert(events.every(e => e[0] === "audit" && e[3] === 1));
});

test("creation validates domain, generates prefix, binds account and never requests restore", async () => {
  const {events, run} = fixture();
  await assert.rejects(run("inbox_create", {domain: "wrong.org"}));
  await assert.rejects(run("inbox_create", {restore: true}));
  await run("inbox_create", {prefix: "abc", group: "g", name: "Alias", token: "t"});
  assert.deepEqual(events.find(e => e[0] === "create"), ["create", {email: "abc@example.org", token: "t"}]);
  assert.deepEqual(events.find(e => e[0] === "created"), ["created", {id: 3, email: "abc@example.org", name: ""}, "g"]);
  assert.deepEqual(events.find(e => e[0] === "rename"), ["rename", {accountId: 3, name: "Alias"}]);
  assert.match(JSON.stringify(await run("inbox_create")), /[a-z0-9]{10}@example\.org/);
  assert.equal(events.filter(e => e[0] === "quota").length, 2);
});

test("delete requires permission, global switch, non-primary and exact confirmation", async () => {
  const {ctx, events, run} = fixture();
  ctx.permissions = ["manage"];
  await assert.rejects(run("inbox_manage", del), /delete/);
  ctx.permissions.push("delete");
  ctx.settings.allowDelete = false;
  await assert.rejects(run("inbox_manage", del), /禁用/);
  ctx.settings.allowDelete = true;
  ctx.allowed = async () => true;
  await assert.rejects(run("inbox_manage", {...del, accountId: 2, confirmEmail: "two@example.org"}), /主地址/);
  await assert.rejects(run("inbox_manage", {...del, confirmEmail: "x@example.org"}), /不匹配/);
  await assert.rejects(run("inbox_manage", {...del, confirmEmail: undefined}));
  await run("inbox_manage", del);
  assert.deepEqual(events.filter(e => e[0] === "delete"), [["delete", {accountId: 1, email: del.confirmEmail}]]);
});

test("compose requests immediate delivery, drafts save and forward quoted text safely", async () => {
  const {ctx, run, events} = fixture();
  await run("email_draft", letter);
  await run("email_compose", {...letter, replyToId: 42});
  await run("email_compose", {...letter, forwardId: 42});
  const drafts = events.filter(e => e[0] === "draft");
  assert.deepEqual(drafts[0], ["draft", letter, false]);
  assert.deepEqual(drafts[1], ["draft", {...letter, replyToId: 42}, true]);
  assert.match(JSON.stringify(drafts[2]), /转发邮件/);
  assert.doesNotMatch(JSON.stringify(drafts[2]), /forwardId|876543|123456|A4B7DE/);
  assert.equal(events.filter(e => e[0] === "quota").length, 2);
  ctx.permissions = ["send"];
  await assert.rejects(run("email_compose", {...letter, forwardId: 42}), /read/);
  await assert.rejects(run("email_compose", {...letter, attachments: [{name: "a", base64: "YQ=="}]}), /attachment/);
});

test("draft actions verify actual ownership before submission or cancellation", async () => {
  const {run, events} = fixture();
  assert.doesNotMatch(JSON.stringify(await run("email_draft", {action: "list"})), /private|d2|123456/);
  await assert.rejects(run("email_status", {id: "d2"}), /未授权/);
  for (const action of ["submit", "cancel"]) {
    await assert.rejects(run("email_draft", {action, id: "d2"}));
    await run("email_draft", {action, id: "d1"});
    assert.deepEqual(events.filter(e => e[1] === action), [["drafts", action, "d1"]]);
  }
  assert.deepEqual(events.filter(e => e[0] === "quota"), [["quota", "send"]]);
});

test("attachment and organization use scoped RPCs", async () => {
  const {run, events} = fixture();
  assert.deepEqual(await run("email_attachment", {...msg, attachmentId: 3}), {name: "a.txt", base64: "YQ=="});
  const args = {...msg, action: "unstar"};
  await run("email_organize", args);
  assert.deepEqual(events.at(-2), ["organize", args]);
});

test("MCP client discovers eleven tools and receives results and errors", async () => {
  const {ctx} = fixture();
  const info = {name: "test", version: "1"};
  const server = new McpServer(info);
  registerMailTools(server, ctx);
  const client = new Client(info);
  const [a,b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  try {
    assert.equal((await client.listTools()).tools.length, 11);
    assert.deepEqual((await client.callTool({name: "domain_list", arguments: {}})).content,
      [{type: "text", text: '["example.org"]'}]);
    assert.equal((await client.callTool({name: "email_read", arguments: {...msg, accountId: 2}})).isError, true);
  } finally {
    await client.close();
    await server.close();
  }
});

test("malformed attachments and overlong aliases fail before writes", async () => {
  const {run, events} = fixture();
  for (const file of [{name: "../x", base64: "YQ=="}, {name: "a", base64: "YR=="},
    {name: "b", base64: "YQ="}, {name: "c", base64: "YQ==".repeat(350000)}])
    await assert.rejects(run("email_compose", {...letter, attachments: [file]}));
  await assert.rejects(run("inbox_create", {name: "a".repeat(31)}));
  assert(events.every(e => e[0] === "audit"));
});

test("quota failure blocks sending and draft receipts omit private fields", async () => {
  const {ctx, run, events} = fixture();
  const receipt = await run("email_draft", {id: "d1", action: "cancel"});
  assert.doesNotMatch(JSON.stringify(receipt), /private|123456/);
  ctx.quota = async () => {throw new Error("quota");};
  await assert.rejects(run("email_compose", letter), /quota/);
  await assert.rejects(run("email_draft", {id: "d1", action: "submit"}), /quota/);
  assert(!events.some(e => e[0] === "draft" || e[1] === "submit"));
});

test("submitting a stored attachment rechecks permission", async () => {
  const {ctx, run} = fixture();
  ctx.permissions = ["send"];
  ctx.drafts = async action => {
    assert.equal(action, "status");
    return {id: "d1", accountId: 1, status: "draft", attachments: [{name: "file"}]};
  };
  await assert.rejects(run("email_draft", {action: "submit", id: "d1"}), /attachment/);
});

test("manual two-character names, saved prefix rules and single-use overrides", async()=>{
  const {ctx,run,events}=fixture();
  Object.assign(ctx.settings,{randomLength:5,pattern:"repeatDigits",startsWith:"vip"});
  assert.match(JSON.stringify(await run("inbox_create")),/vip(\d)\1@example\.org/);
  assert.match(JSON.stringify(await run("inbox_create",{prefix:"AB"})),/ab@example\.org/);
  assert.match(JSON.stringify(await run("inbox_create",{startsWith:"",length:2,pattern:"repeatLetters"})),/([a-z])\1@example\.org/);
  for(const args of [{prefix:"1"},{length:1},{prefix:"aa",pattern:"digits"},{prefix:"aa",startsWith:""},{startsWith:"abcde"},{pattern:"sequenceDigits",length:20}])
    await assert.rejects(run("inbox_create",args));
  assert.equal(events.filter(e=>e[0]==="quota").length,3);
});
test("inbox filters never include unauthorized accounts or partial suffixes",async()=>{
  const {ctx,run}=fixture();
  ctx.source=id=>id===1?"a":"b";
  assert.deepEqual(await run("inbox_list",{source:"b"}),[]);
  assert.deepEqual(await run("inbox_list",{domain:"org"}),[]);
  assert.deepEqual(await run("inbox_list",{domain:"@EXAMPLE.ORG",source:"a",group:"work"}),[
    {id:1,email:del.confirmEmail,name:"One",primary:false,unread:1,group:"work",source:"a"}
  ]);
});

test("rich text renders safe sizes, plain alternatives and quoted forwards", async () => {
  const {run,events} = fixture();
  await run("email_draft", {...letter, heading:"A < B", text:"Hi & Team\n<raw>", bodyFontSize:18, headingFontSize:24});
  await run("email_compose", {...letter, text:undefined, html:'<h1>Agenda</h1><p style="font-size:18px">Hi <strong>team</strong></p><ul><li>One</li></ul><a href="https://example.org/">Open</a>', forwardId:42});
  const [first,second] = events.filter(e=>e[0]==="draft").map(e=>e[1] as {text:string;html:string});
  assert.match(first.html,/font-size:24px.*A &lt; B/);
  assert.match(first.html,/font-size:18px.*Hi &amp; Team<br>&lt;raw&gt;/);
  assert.equal(first.text,"A < B\n\nHi & Team\n<raw>");
  assert.match(second.text,/Agenda[\s\S]*Hi team[\s\S]*https:\/\/example.org\//);
  assert.match(second.html,/<strong>team<\/strong>/);
  assert.match(second.html,/转发邮件/);
  assert.doesNotMatch(second.html,/123456|A4B7DE/);
});

test("unsafe, empty and oversized formatting is rejected before quota or writes", async () => {
  const {run,events}=fixture();
  for(const html of ['<script>alert(1)</script>', '<p onclick="x">x</p>', '<img src="x">', '<a href="jav&#97;script:x">x</a>', '<svg onload="x"></svg>', '<p style="color:red;background:url(a)">x</p>', '<p> </p>', '<div>'.repeat(50)+'x']) {
    await assert.rejects(run("email_compose",{...letter,html}));
  }
  for (const extra of [{template:"unlisted"},{fontFamily:"url(x)"},{lineHeight:2.6},{lineHeight:0},{bodyFontSize:4},{headingFontSize:99},{bodyFontSize:18.5},{text:undefined}])
    await assert.rejects(run("email_compose",{...letter,...extra}));
  assert(!events.some(e=>e[0]==="draft"||e[0]==="quota"));
});
