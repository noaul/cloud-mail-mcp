import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
import { z } from "zod/v3";

import { fonts, templates } from "./typography";
export const formatFields = {
  template: z.enum(["daily","business","academic","notice"]).optional().describe("日常、商务、学术、通知。单独指定的排版参数优先"),
  fontFamily: z.enum(["arial","yahei","simsun","times"]).optional().describe("Arial、微软雅黑、宋体、Times New Roman"),
  lineHeight: z.number().min(1).max(2.5).optional().describe("正文行距倍数，1 至 2.5"),
  includeSignature: z.boolean().optional().describe("自动附加此邮箱的签名，默认开启。正文已含署名时可关闭"),

  html: z.string().trim().min(1).max(200000).optional().describe("HTML 片段，支持标题、段落、列表、表格、HTTPS 链接和基本行内样式。不接受脚本、图片或远程样式"),
  heading: z.string().trim().min(1).max(500).optional().describe("正文上方的标题，独立于邮件主题"),
  bodyFontSize: z.number().int().min(12).max(32).optional().describe("富文本正文字号，单位 px，默认 18"),
  headingFontSize: z.number().int().min(14).max(48).optional().describe("富文本标题字号，单位 px，默认 24"),
};

export const bodyFields = {
  ...formatFields,
  text: z.string().max(200000).optional().describe("纯文本正文。提供 html 时可省略，自动生成纯文本备用版本"),
};
export const bodySchema = z.object(bodyFields);
export type BodyInput = z.infer<typeof bodySchema>;
export type Editor = { input: BodyInput; quote: string; signature: string };

export async function loadSignature(db: D1Database, account: string) {
  return (await db.prepare("SELECT signature FROM mail_signatures WHERE account=?")
    .bind(account).first<string>("signature")) ?? "";
}

export function editBody(previous: BodyInput, change: BodyInput) {
  const next = {...previous,...change};
  if (change.text !== undefined && change.html === undefined) delete next.html;
  if (change.html !== undefined && change.text === undefined) delete next.text;
  if (change.template) {
    for (const key of ["fontFamily","bodyFontSize","headingFontSize","lineHeight"] as const)
      if (change[key] === undefined) delete next[key];
  }
  return next;
}
const blocks = new Set(["h1","h2","h3","h4","h5","h6","p","div","blockquote","pre","ul","ol","li","table","thead","tbody","tfoot","tr"]);
const tags = new Set([...blocks,"th","td","strong","b","em","i","u","s","span","code","a","br","hr","sub","sup"]);
const styles: Record<string, RegExp> = {
  "font-size": /^(1[2-9]|[23]\d|4[0-8])px$/,
  "font-weight": /^(bold|normal|[1-9]00)$/,
  "font-style": /^(italic|normal)$/,
  "text-align": /^(left|center|right|justify)$/,
  "text-decoration": /^(underline|line-through|none)$/,
  "line-height": /^(1(?:\.\d{1,2})?|2(?:\.[0-5])?)$/,
  color: /^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/,
  "background-color": /^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/,
};

function escape(value: string) {
  return value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
}
function lines(value: string) { return escape(value).replace(/\r\n?|\n/g, "<br>"); }

// Rebuild markup only from supported nodes and validated attributes. Never interpolate source HTML.
function fragment(source: string, headingSize: number) {
  if ((source.match(/</g)?.length ?? 0) > 5000) throw new Error("HTML 标签过多");
  let count = 0;
  const plain: string[] = [];
  function render(node: DefaultTreeAdapterMap["childNode"], depth: number): string {
    if (++count > 8000 || depth > 32) throw new Error("HTML 过于复杂");
    if ("value" in node) {
      plain.push(node.value);
      return escape(node.value);
    }
    if (!("tagName" in node)) return "";
    const tag = node.tagName;
    if (!tags.has(tag) || node.namespaceURI !== "http://www.w3.org/1999/xhtml")
      throw new Error("HTML 包含不支持的标签");
    const css = new Map<string,string>();
    if (/^h[1-6]$/.test(tag)) css.set("font-size",headingSize+"px");
    if (tag === "td" || tag === "th") css.set("padding","6px 10px");
    let link = "";
    for (const {name,value} of node.attrs) {
      if (name === "style") {
        for (const declaration of value.toLowerCase().split(";")) {
          if (!declaration.trim()) continue;
          const [key,val,extra] = declaration.split(":").map(s=>s.trim());
          if (!key || !val || extra !== undefined || !Object.hasOwn(styles,key) || !styles[key]!.test(val))
            throw new Error("不支持此 HTML 样式，请检查字号、颜色或对齐方式");
          css.set(key,val);
        }
      } else if (tag === "a" && name === "href") {
        if (!/^https:\/\/[^\s\\]+$/i.test(value) || !URL.canParse(value))
          throw new Error("邮件链接必须使用完整的 HTTPS 地址");
        const url = new URL(value);
        if (url.username || url.password) throw new Error("链接不能包含凭据");
        link = url.href;
      } else throw new Error("HTML 包含不支持的属性");
    }
    const style = [...css].map(([k,v])=>k+":"+v).join(";");
    const start = "<"+tag+(style?' style="'+style+'"':"")+(link?' href="'+escape(link)+'"':"")+">";
    if (tag === "br" || tag === "hr") { plain.push("\n"); return start; }
    if (blocks.has(tag)) plain.push("\n");
    if (tag === "li") plain.push("• ");
    const content = node.childNodes.map(c=>render(c,depth+1)).join("");
    if (link) plain.push(" ("+link+")");
    if (blocks.has(tag)) plain.push("\n");
    if (tag === "td" || tag === "th") plain.push("\t");
    return start+content+"</"+tag+">";
  }
  const html = parseFragment(source).childNodes.map(n=>render(n,0)).join("");
  const text = plain.join("").replace(/\n{3,}/g,"\n\n").trim();
  if (!text) throw new Error("HTML 正文不能为空");
  return {html,text};
}

export function mailBody(input: BodyInput, quote = "", signature = ""): {text:string;html?:string} {
  const {html,heading,bodyFontSize,headingFontSize,fontFamily,lineHeight,template} = input;
  const sign = input.includeSignature !== false && signature ? "\n\n-- \n"+signature : "";
  const preset = template && templates[template];
  if (!html && !heading && !bodyFontSize && !headingFontSize && !fontFamily && !lineHeight && !template) return {text:(input.text ?? "")+sign+quote};
  const size = headingFontSize ?? preset?.headingFontSize ?? 24;
  const rich = html ? fragment(html,size) : undefined;
  const title = heading ? '<h1 style="font-size:'+size+'px;line-height:1.35;margin:0 0 16px">'+escape(heading)+'</h1>' : "";
  const text = (heading ? heading+"\n\n" : "")+(input.text?.trim() ? input.text : rich?.text ?? "")+sign+quote;
  const content = rich?.html ?? lines(input.text ?? "");
  const result = '<div style="font-family:'+fonts[fontFamily ?? preset?.fontFamily ?? "arial"]+';font-size:'+(bodyFontSize ?? preset?.bodyFontSize ?? 18)+'px;line-height:'+(lineHeight ?? preset?.lineHeight ?? 1.65)+';overflow-wrap:anywhere">'+title+content+lines(sign)+lines(quote)+'</div>';
  if (result.length > 400000) throw new Error("排版后的正文过长");
  return {text,html:result};
}
