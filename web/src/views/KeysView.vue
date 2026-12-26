<script setup lang="ts">
const apiBase = location.origin + '/api/v1'
import { ref } from 'vue'
import { BookOpen, Copy, KeyRound, Plus } from 'lucide-vue-next'
import { ApiError, requestJson } from '../api'
import BaseModal from '../components/BaseModal.vue'
import { useToast } from '../composables/useToast'
import type { ApiKey, AppState, KeyPolicy } from '../types'

defineProps<{state:AppState}>()
const emit=defineEmits<{refresh:[],unauthorized:[]}>()
const toast=useToast()
const labels:Record<string,string>={create:'创建邮箱',read:'读取邮件',code:'读取验证码',send:'直接发信',delete:'删除邮箱'}
const defaults=():KeyPolicy=>({name:'',permissions:['create'],createLimit:10,perMinute:30,ai:false})
const form=ref(defaults()),editing=ref(''),secret=ref(''),opened=ref(false),busy=ref(false)
const removing=ref<ApiKey>()
function open(key?:ApiKey){
  editing.value=key?.id??''
  form.value=key?{name:key.name,permissions:[...key.permissions],ai:key.ai,createLimit:key.createLimit,perMinute:key.perMinute}:defaults()
  opened.value=true
}
async function submit(path:string,data:object){
  if(busy.value)return
  busy.value=true
  try{
    const result=await requestJson<{token?:string}>('/api/keys'+path,{method:'POST',body:JSON.stringify(data)})
    opened.value=false
    removing.value=undefined
    secret.value=result.token??''
    if(!secret.value)toast.success('密钥设置已更新')
    emit('refresh')
  }catch(err){
    if(err instanceof ApiError&&err.status===401)emit('unauthorized')
    else toast.error(err instanceof Error?err.message:'请求失败')
  }finally{busy.value=false}
}
function save(){
  const f=form.value
  return submit(editing.value?'/update':'',{...f,ai:f.permissions.includes('code')&&f.ai,id:editing.value||undefined})
}
async function copy(){
  try{await navigator.clipboard.writeText(secret.value);toast.success('密钥已复制')}
  catch{toast.warning('请手动复制密钥')}
}
</script>
<template>
  <div class="keys">
    <div class="toolbar">
      <div><h2 class="card-title">REST API 密钥</h2>
        <p class="field-hint mono">{{ apiBase }}</p></div>
      <div class="line">
        <a class="btn" href="/docs" target="_blank" rel="noopener"><BookOpen :size="15"/>接口文档</a>
        <button class="btn btn-primary" @click="open()"><Plus :size="16"/>新建密钥</button>
      </div>
    </div>
    <div v-if="!state.keys.length" class="card empty-state">
      <KeyRound :size="28"/>
      <h3>为第一个应用创建密钥</h3>
      <p>每个密钥只能访问自己创建的邮箱。主账号和其他应用的邮件保持隔离。</p>
    </div>
    <section v-for="key in state.keys" :key="key.id" class="card card-body entry">
      <div class="line">
        <strong>{{ key.name }}</strong>
        <span class="badge" :class="key.enabled?'badge-success':'badge-warning'">{{ key.enabled?'启用中':'已停用' }}</span>
        <span class="field-hint mono">{{key.id.slice(4,12)}}</span>
      </div>
      <div class="line"><span v-for="p in key.permissions" :key="p" class="badge">{{labels[p]}}</span><span v-if="key.ai" class="badge badge-accent">Workers AI</span></div>
      <div class="toolbar">
        <span class="field-hint">今日创建请求 {{key.used}} / {{key.createLimit}} · 每分钟 {{key.perMinute}} 次 · {{state.accounts.filter(a=>a.source===key.id).length}} 个邮箱</span>
        <div class="line">
          <button class="btn btn-sm" :disabled="busy" @click="open(key)">编辑</button>
          <button class="btn btn-sm" :disabled="busy" @click="submit('/enable',{id:key.id,enabled:!key.enabled})">{{key.enabled?'停用':'启用'}}</button>
          <button class="btn btn-sm btn-danger-ghost" :disabled="busy" @click="removing=key">撤销</button>
        </div>
      </div>
    </section>
    <p class="field-hint">按 UTC 日期重置。所有密钥仍受全局服务开关、每日创建 {{state.settings.createLimit}} 次和发信 {{state.settings.sendLimit}} 次的共享额度限制。调整权限无需更换密钥。</p>
    <BaseModal :open="opened" :title="editing?'编辑密钥':'新建 API 密钥'" :closable="!busy" @close="opened=false">
      <form id="key-form" class="entry" @submit.prevent="save">
        <label class="field">应用名称<input class="input" v-model.trim="form.name" maxlength="64" required placeholder="例如 小米手机"/></label>
        <div class="line"><label v-for="(label,p) in labels" :key="p" class="line"><input type="checkbox" v-model="form.permissions" :value="p"/>{{label}}</label></div>
        <p class="field-hint">仅需提取验证码时，勾选创建邮箱和读取验证码即可。读取邮件可访问正文，常见验证码会被遮盖，但无法保证识别所有格式。</p>
        <label v-if="form.permissions.includes('code')" class="field-hint"><input type="checkbox" v-model="form.ai"/> 允许请求按需使用 Workers AI，规则未命中时可向模型提供最多 4000 字符的邮件内容，可能产生费用。</label>
        <p v-if="form.permissions.includes('delete')&&!state.settings.allowDelete" class="field-hint">删除操作仍受全局开关限制，当前已禁用。</p>
        <div class="line">
          <label class="field">每分钟请求上限<input class="input" v-model.number="form.perMinute" type="number" required min="1" max="600"/></label>
          <label class="field">每日创建上限<input class="input" v-model.number="form.createLimit" type="number" required min="0" max="10000"/></label>
        </div>
      </form>
      <template #footer><button class="btn btn-primary" form="key-form" :disabled="busy||!form.name||!form.permissions.length">{{editing?'保存设置':'生成密钥'}}</button></template>
    </BaseModal>
    <BaseModal :open="!!secret" title="请保存 API 密钥" subtitle="只显示一次。请存入密码管理器或系统密钥库。" :closable="false">
      <code class="secret">{{secret}}</code>
      <template #footer><button class="btn" @click="copy"><Copy :size="14"/>复制密钥</button><button class="btn btn-primary" @click="secret=''">已保存</button></template>
    </BaseModal>
    <BaseModal :open="!!removing" title="撤销密钥" :closable="!busy" @close="removing=undefined">
      撤销后，{{removing?.name}} 将永久失去访问权限。已有邮箱仍由主账号管理。暂停使用可选择停用。
      <template #footer><button class="btn btn-danger" :disabled="busy" @click="submit('/revoke',{id:removing?.id})">确认撤销</button></template>
    </BaseModal>
  </div>
</template>
<style scoped>
.keys,.entry{display:grid;gap:16px;min-width:0;grid-template-columns:minmax(0,1fr)}
.line{display:flex;align-items:center;gap:9px;flex-wrap:wrap;overflow-wrap:anywhere}
.field{flex:1;min-width:min(150px,100%)}
.secret{display:block;word-break:break-all;user-select:all;background:var(--code-bg);padding:16px;border-radius:10px}
p{margin:0;line-height:1.7}
a{text-decoration:none}
</style>
