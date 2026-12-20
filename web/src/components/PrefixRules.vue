<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RefreshCw } from 'lucide-vue-next'
import { modes, generatePrefix, problem, type PrefixMode } from '../../../src/prefix'
const pattern = defineModel<PrefixMode>('pattern', {required:true})
const startsWith = defineModel<string>('startsWith', {required:true})
const length = defineModel<number>('length', {required:true})
const emit = defineEmits<{ preview: [value:string] }>()
const labels:Record<PrefixMode,string> = {
  mixed:'字母数字混合 · a7b2', letters:'纯字母 · amtk', digits:'纯数字 · 5831',
  repeatLetters:'相同字母 · aaaa',repeatDigits:'相同数字 · 8888',
  sequenceLetters:'连续字母 · abcd',sequenceDigits:'连续数字 · 1234',
  reverseLetters:'倒序字母 · dcba', reverseDigits:'倒序数字 · 4321'
}
const prefs=computed(()=>({pattern:pattern.value,startsWith:startsWith.value.trim(),randomLength:length.value}))
const error=computed(()=>problem(prefs.value))
const preview=ref('')
function change() {
  let next=''
  if(!error.value) {
    for(let i=0;i<8;i++) {
      next=generatePrefix(prefs.value)
      if(next!==preview.value)break
    }
  }
  preview.value=next
  emit('preview',next)
}
watch(prefs,change,{immediate:true})
</script>
<template>
  <div class="prefix-fields">
    <label class="field">
      <span class="field-label">生成规则</span>
      <select aria-label="生成规则" v-model="pattern" class="select">
        <option v-for="key in modes" :key="key" :value="key">{{ labels[key] }}</option>
      </select>
    </label>
    <label class="field">
      <span class="field-label">总长度</span>
      <input aria-label="前缀总长度" v-model.number="length" type="number" min="2" max="64" step="1" required class="input num" />
    </label>
    <label class="field">
      <span class="field-label">固定开头</span>
      <input aria-label="固定开头" v-model.trim="startsWith" maxlength="63" class="input mono" placeholder="可选，如 vip" autocomplete="off" />
    </label>
    <div class="hint field-hint">总长 2–64 位，含开头。规则用于剩余部分，字母自动转为小写。</div>
    <div v-if="error" class="hint" role="alert">{{ error }}</div>
    <div v-else class="sample">
      <span class="field-hint">前缀预览</span><strong class="mono">{{ preview }}</strong>
      <button type="button" class="btn btn-sm" @click="change"><RefreshCw :size="13" />换一个</button>
    </div>
  </div>
</template>
<style scoped>
.prefix-fields{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(76px,.7fr) minmax(0,1fr);gap:10px}
.field{min-width:0}
.hint,.sample{grid-column:1/-1}
.hint[role=alert]{color:var(--danger);font-size:13px}
.sample{display:flex;gap:10px;align-items:center}
.sample strong{flex:1;overflow-wrap:anywhere;color:var(--accent)}
@media(max-width:620px){.prefix-fields{grid-template-columns:1fr 1fr}.field:first-child{grid-column:1/-1}}
</style>
