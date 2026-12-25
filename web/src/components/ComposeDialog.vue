<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { Bold, Italic, Underline, Eye, Monitor, Smartphone } from 'lucide-vue-next'
import { templates } from '../../../src/typography'
import type { AppState, Draft, DraftInput, ExternalAccount } from '../types'
import { ApiError, requestJson, postExternalList } from '../api'
import { useToast } from '../composables/useToast'
import BaseModal from './BaseModal.vue'

const props=defineProps<{state:AppState; draft?:Draft; mode:'write'|'sign'}>()
const emit=defineEmits<{close:[];saved:[id?:string];unauthorized:[]}>()
const toast=useToast()
const draft=props.draft
const initial=draft?.editor?.input
const signMode=props.mode==='sign'
const external=ref<ExternalAccount[]>([])
const accounts=computed(()=>[...props.state.accounts,...external.value])
const account=ref(String(draft?.accountId ?? props.state.accounts[0]?.id ?? ''))
const to=ref(draft?.to.join(', ') ?? '')
const subject=ref(draft?.subject ?? '')
const heading=ref(initial?.heading ?? '')
const preset=ref<keyof typeof templates | ''>(initial?.template ?? (draft?'':'business'))
const names={daily:'日常',business:'商务',academic:'学术',notice:'通知'}
const defaults={fontFamily:'arial' as const,bodyFontSize:18,headingFontSize:24,lineHeight:1.65}
const style=preset.value ? templates[preset.value] : defaults
const typography=ref({
  fontFamily:initial?.fontFamily ?? style.fontFamily,
  bodyFontSize:initial?.bodyFontSize ?? style.bodyFontSize,
  headingFontSize:initial?.headingFontSize ?? style.headingFontSize,
  lineHeight:initial?.lineHeight ?? style.lineHeight
})
function setPreset() { Object.assign(typography.value,preset.value ? templates[preset.value] : defaults) }
const content=ref(initial?.html ?? initial?.text ?? draft?.text ?? '')
const html=ref(!!initial?.html)
const signature=ref('')
const savedSignature=ref('')
const include=ref(initial?.includeSignature ?? true)
const loading=ref(false)
const saving=ref(false)
const preview=ref('')
const mobile=ref(false)
const textarea=ref<HTMLTextAreaElement>()
const identity={id:draft?.id,revision:draft?.revision}
const post=<T,>(route:string,body:unknown)=>requestJson<T>('/api/'+route,{method:'POST',body:JSON.stringify(body)})
function fail(e:unknown) {
  if(e instanceof ApiError && e.status===401)emit('unauthorized')
  else toast.error(e instanceof Error?e.message:'请求失败')
}
onMounted(async()=>{
  if(!signMode)return
  try {
    const result=await postExternalList()
    external.value=result.accounts
    if(!account.value)account.value=external.value[0]?.id ?? ''
    if(result.errors.length)toast.error('部分第三方邮箱暂时不可用')
  }catch(e){fail(e)}
})
function changeAccount(event:Event) {
  const select=event.target as HTMLSelectElement
  if(signature.value!==savedSignature.value && !window.confirm('切换邮箱将放弃未保存的签名，继续吗？')){
    select.value=account.value
    return
  }
  account.value=select.value
}
let generation=0
watch(account,async value=>{
  if(!signMode || !value)return
  const counter=++generation
  signature.value=savedSignature.value=''
  loading.value=true
  try {
    const res=await post<{signature:string}>('signatures',{account:value})
    if(counter===generation){signature.value=savedSignature.value=res.signature;loading.value=false}
  }catch(e){fail(e)}
},{immediate:true})
function wrap(tag:string) {
  const el=textarea.value
  if(!el)return
  const a=el.selectionStart,b=el.selectionEnd
  if(a===b){toast.error('请先选中要排版的文字');return}
  const encode=(s:string)=>html.value?s:s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replace(/\n/g,'<br>')
  const before=encode(content.value.slice(0,a))
  const selected=encode(content.value.slice(a,b))
  const after=encode(content.value.slice(b))
  content.value=before+'<'+tag+'>'+selected+'</'+tag+'>'+after
  html.value=true
  nextTick(()=>{el.focus();el.setSelectionRange(before.length+tag.length+2,before.length+tag.length+2+selected.length)})
}
function input():DraftInput {
  const alternate=content.value===initial?.html ? initial?.text : undefined
  return {...typography.value, template:preset.value||undefined, includeSignature:include.value,
    heading:heading.value.trim()||undefined,...(html.value?{html:content.value,text:alternate}:{text:content.value})}
}
async function showPreview(){
  saving.value=true
  try {
    const res=await post<{html:string}>('drafts',{...identity,action:'preview',accountId:Number(account.value),input:input()})
    preview.value=res.html
  }catch(e){fail(e)}finally{saving.value=false}
}
async function save(){
  if(saving.value)return
  if(!signMode && !content.value.trim() && !draft?.attachments?.length){
    toast.error('请填写正文')
    return
  }
  saving.value=true
  try{
    if(signMode){
      await post('signatures',{account:account.value,signature:signature.value})
      toast.success(signature.value.trim()?'签名已保存':'已清除签名')
      emit('close')
    }else{
      const recipients=to.value.trim().split(/[,，;；\s]+/).filter(Boolean)
      const fields={...input(),...(!draft?{accountId:Number(account.value)}:{}),
        ...(draft && !heading.value.trim()?{heading:''}:{}),subject:subject.value,to:recipients}
      const result=await post<{id:string}>('drafts',{...identity,action:draft?'update':'create',fields})
      toast.success('已保存草稿')
      emit('saved',result.id)
    }
  }catch(e){fail(e)}finally{saving.value=false}
}
</script>

<template>
  <BaseModal :open="true" :title="signMode?'邮箱签名':preview?'排版预览':draft?'编辑草稿':'写邮件'"
    :width="signMode?'md':'lg'" :closable="!saving" @close="emit('close')">
    <template v-if="preview">
      <div class="toolbar">
        <strong>{{ subject || '无主题' }}</strong>
        <div class="segmented">
          <button class="segmented-btn" :class="{active:!mobile}" @click="mobile=false"><Monitor :size="15"/>电脑</button>
          <button class="segmented-btn" :class="{active:mobile}" @click="mobile=true"><Smartphone :size="15"/>手机</button>
        </div>
      </div>
      <iframe class="preview" :class="{mobile}" sandbox="" referrerpolicy="no-referrer" title="草稿预览"
        :srcdoc="`<!doctype html><meta charset=utf-8><meta http-equiv='Content-Security-Policy' content=&quot;default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'&quot;><style>body{margin:20px;color:#1f2937}a{pointer-events:none}</style>${preview}`" />
    </template>
    <template v-else>
      <label class="pair"><span>发件邮箱</span>
        <select class="select" :value="account" @change="changeAccount" :disabled="!!draft || saving">
          <option v-for="a in accounts" :key="a.id" :value="String(a.id)">{{ a.email }}</option>
        </select>
      </label>
      <template v-if="signMode">
        <textarea class="textarea" aria-label="签名内容" :disabled="loading" rows="6" v-model="signature" maxlength="2000" placeholder="姓名、单位、联系方式"></textarea>
        <span class="field-hint">新邮件自动附加，留空保存可清除。第三方邮箱留空时沿用 DaMail 签名。</span>
      </template>
      <template v-else>
        <label class="pair"><span>收件人</span><input class="input" v-model="to" placeholder="多个地址用逗号分隔"></label>
        <label class="pair"><span>邮件主题</span><input class="input" v-model="subject" maxlength="500"></label>
        <label class="pair"><span>正文标题</span><input class="input" v-model="heading" maxlength="500" placeholder="可选"></label>
        <div class="formats">
          <label>模板<select class="select" v-model="preset" @change="setPreset">
            <option value="">默认</option><option v-for="(label,key) in names" :key="key" :value="key">{{label}}</option>
          </select></label>
          <label>字体<select class="select" v-model="typography.fontFamily">
            <option value="arial">Arial</option><option value="yahei">微软雅黑</option><option value="simsun">宋体</option><option value="times">Times New Roman</option>
          </select></label>
          <label>正文 px<input class="input" type="number" min="12" max="32" v-model.number="typography.bodyFontSize"></label>
          <label>标题 px<input class="input" type="number" min="14" max="48" v-model.number="typography.headingFontSize"></label>
          <label>行距<input class="input" type="number" min="1" max="2.5" step="0.05" v-model.number="typography.lineHeight"></label>
        </div>
        <div class="toolbar">
          <div class="tools">
            <button class="btn btn-sm" aria-label="加粗" @click="wrap('strong')"><Bold :size="14"/></button>
            <button class="btn btn-sm" aria-label="斜体" @click="wrap('em')"><Italic :size="14"/></button>
            <button class="btn btn-sm" aria-label="下划线" @click="wrap('u')"><Underline :size="14"/></button>
            <label><input type="checkbox" v-model="html"> HTML</label>
          </div>
          <label><input type="checkbox" v-model="include"> 附加签名</label>
        </div>
        <span class="field-hint" v-if="draft?.html && !draft.editor">旧版草稿以纯文本导入，保存将重新排版。</span>
        <textarea ref="textarea" class="textarea" aria-label="正文内容" v-model="content" rows="8" maxlength="200000" :placeholder="html?'输入 HTML 片段':'输入正文'"></textarea>
        <small v-if="draft?.attachments?.length">保留 {{draft.attachments.length}} 个附件</small>
      </template>
    </template>
    <template #footer>
      <button v-if="!signMode" class="btn" :disabled="saving" @click="preview ? preview='' : showPreview()">
        <Eye :size="14"/>{{ preview?'继续编辑':'预览' }}
      </button>
      <button class="btn btn-primary" :disabled="saving || loading || !account || (!signMode && (!subject.trim() || !to.trim()))" @click="save">
        {{signMode?'保存签名':'保存草稿'}}
      </button>
    </template>
  </BaseModal>
</template>

<style scoped>
.pair{display:grid;grid-template-columns:72px minmax(0,1fr);align-items:center}
.formats{display:grid;grid-template-columns:1.2fr 1.8fr 1fr 1fr 1fr;gap:8px}
.formats label,.pair span{font-size:13px;color:var(--text-secondary);min-width:0}
.formats :is(input,select){margin-top:5px;min-width:0}
.tools{display:flex;align-items:center;gap:6px}
.preview{width:100%;height:440px;min-height:240px;border:1px solid var(--border-default);background:white;border-radius:10px;margin:auto}
.mobile{max-width:375px}
textarea{min-height:130px;line-height:1.65}
@media(max-width:650px){
  .formats{grid-template-columns:repeat(3,minmax(0,1fr))}
  .formats label:nth-child(2){grid-column:span 2}
  .formats :is(input,select){padding:4px}
  .pair{grid-template-columns:62px minmax(0,1fr)}
}
</style>
