<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import {
  Check,
  CheckCircle2,
  Copy,
  FlaskConical,
  KeyRound,
  Link2,
  Loader2,
  ShieldCheck,
  Terminal,
  XCircle
} from 'lucide-vue-next'
import { PERMISSION_LIST, type AppState, type NavTab } from '../types'
import { ApiError, postTestEndpoint } from '../api'
import { copyToClipboard } from '../utils/format'
import { useToast } from '../composables/useToast'

const props = defineProps<{
  state: AppState
}>()

const emit = defineEmits<{
  (e: 'navigate', tab: NavTab): void
  (e: 'unauthorized'): void
}>()

const toast = useToast()

const endpointUrl = computed(
  () => props.state.endpoint || 'https://mails.uov.me/mcp'
)

const authModeTab = ref<'bearer' | 'oauth'>('bearer')
const copiedKey = ref<string | null>(null)

const bearerConfigJson = computed(() =>
  JSON.stringify(
    {
      mcpServers: {
        'mail-hub': {
          url: endpointUrl.value,
          headers: {
            Authorization: 'Bearer <在此替换为客户端令牌>'
          }
        }
      }
    },
    null,
    2
  )
)

const bearerCurlSnippet = computed(
  () =>
    `curl -X POST "${endpointUrl.value}" \\\n` +
    `  -H "Accept: application/json, text/event-stream" -H "Content-Type: application/json" \\\n` +
    `  -H "Authorization: Bearer <在此替换为客户端令牌>" \\\n` +
    `  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`
)

const oauthConfigJson = computed(() =>
  JSON.stringify(
    {
      mcpServers: {
        'mail-hub': {
          url: endpointUrl.value
        }
      }
    },
    null,
    2
  )
)

async function copyText(key: string, text: string, label: string) {
  const ok = await copyToClipboard(text)
  if (ok) {
    copiedKey.value = key
    toast.success(`已复制${label}`)
    window.setTimeout(() => {
      if (copiedKey.value === key) copiedKey.value = null
    }, 1800)
  } else {
    toast.error('复制失败，请手动选择复制')
  }
}

// Live POST /api/test {} tester
const testState = reactive<{
  running: boolean
  done: boolean
  ok: boolean
  durationMs: number
  output: string
}>({
  running: false,
  done: false,
  ok: false,
  durationMs: 0,
  output: ''
})

async function runConnectionTest() {
  testState.running = true
  const start = performance.now()
  try {
    const res = await postTestEndpoint()
    testState.durationMs = Math.max(1, Math.round(performance.now() - start))
    testState.ok = res.ok !== false
    testState.output = JSON.stringify(res, null, 2)
    testState.done = true
    if (testState.ok) {
      toast.success('服务连通性测试通过')
    } else {
      toast.warning('测试已返回异常状态，请查看详情')
    }
  } catch (err) {
    testState.durationMs = Math.max(1, Math.round(performance.now() - start))
    testState.ok = false
    testState.done = true
    if (err instanceof ApiError) {
      if (err.status === 401) {
        emit('unauthorized')
        return
      }
      testState.output = JSON.stringify(
        err.payload ?? { error: err.message, status: err.status },
        null,
        2
      )
      toast.error(err.message)
    } else {
      testState.output = JSON.stringify(
        { error: '测试请求失败，请检查网络连接' },
        null,
        2
      )
      toast.error('测试请求失败')
    }
  } finally {
    testState.running = false
  }
}
</script>

<template>
  <div class="guide-view">
    <!-- Endpoint + Live Test Card -->
    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">
            <Link2 :size="16" />
            <span>MCP 服务端点与连通性测试</span>
          </h2>
          <p class="card-subtitle">
            支持 Streamable HTTP MCP 客户端，提供 Bearer Token 与 OAuth 2.1 两种接入方式
          </p>
        </div>
        <button
          type="button"
          class="btn btn-primary"
          :disabled="testState.running"
          @click="runConnectionTest"
        >
          <Loader2 v-if="testState.running" :size="14" class="spin" />
          <FlaskConical v-else :size="14" />
          <span>{{ testState.running ? '正在测试...' : '测试接口连通性' }}</span>
        </button>
      </div>

      <div class="card-body guide-endpoint-body">
        <div class="endpoint-box">
          <span class="endpoint-tag">MCP Endpoint</span>
          <code class="mono endpoint-url">{{ endpointUrl }}</code>
          <button
            type="button"
            class="btn btn-sm"
            @click="copyText('endpoint', endpointUrl, ' MCP 端点地址')"
          >
            <Check v-if="copiedKey === 'endpoint'" :size="13" />
            <Copy v-else :size="13" />
            <span>{{ copiedKey === 'endpoint' ? '已复制' : '复制地址' }}</span>
          </button>
        </div>

        <div v-if="testState.done" class="test-result">
          <div class="test-result-head">
            <span
              class="badge"
              :class="testState.ok ? 'badge-success' : 'badge-danger'"
            >
              <CheckCircle2 v-if="testState.ok" :size="12" />
              <XCircle v-else :size="12" />
              <span>{{ testState.ok ? '测试成功' : '测试失败' }}</span>
            </span>
            <span class="test-meta mono">
              POST /api/test · {{ testState.durationMs }} ms
            </span>
          </div>
          <div class="code-block">
            <pre>{{ testState.output }}</pre>
          </div>
        </div>
      </div>
    </section>

    <!-- Auth Modes -->
    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">
            <Terminal :size="16" />
            <span>客户端接入配置</span>
          </h2>
          <p class="card-subtitle">按你的客户端能力选择 Bearer Token 或 OAuth 接入方式</p>
        </div>
        <div class="segmented" role="tablist" aria-label="认证方式切换">
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: authModeTab === 'bearer' }"
            @click="authModeTab = 'bearer'"
          >
            <KeyRound :size="13" />
            <span>Bearer Token</span>
          </button>
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: authModeTab === 'oauth' }"
            @click="authModeTab = 'oauth'"
          >
            <ShieldCheck :size="13" />
            <span>OAuth 2.1</span>
          </button>
        </div>
      </div>

      <div v-if="authModeTab === 'bearer'" class="card-body auth-tab-body">
        <ol class="steps-list">
          <li>
            前往
            <button
              type="button"
              class="inline-link"
              @click="emit('navigate', 'clients')"
            >
              「客户端授权」
            </button>
            新建客户端，按需勾选权限与邮箱访问范围（建议选择「托管邮箱与额外授权」，不额外勾选旧邮箱）。
          </li>
          <li>
            复制系统生成的访问令牌（仅展示一次），填入客户端的
            <code class="mono">Authorization: Bearer &lt;TOKEN&gt;</code> 请求头。
          </li>
          <li>
            授予客户端 <code class="mono">send</code> 权限后，客户端可以直接发送邮件。如只需保存，请明确要求保存草稿。在「草稿与发件」中可编辑、预览和设置邮箱签名。
          </li>
        </ol>

        <div class="code-block">
          <div class="code-block-header">
            <span>MCP 客户端 JSON 配置示例</span>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              @click="copyText('bearer-json', bearerConfigJson, '配置 JSON')"
            >
              <Check v-if="copiedKey === 'bearer-json'" :size="13" />
              <Copy v-else :size="13" />
              <span>{{ copiedKey === 'bearer-json' ? '已复制' : '复制' }}</span>
            </button>
          </div>
          <pre>{{ bearerConfigJson }}</pre>
        </div>

        <div class="code-block">
          <div class="code-block-header">
            <span>cURL 验证示例</span>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              @click="copyText('bearer-curl', bearerCurlSnippet, ' cURL 命令')"
            >
              <Check v-if="copiedKey === 'bearer-curl'" :size="13" />
              <Copy v-else :size="13" />
              <span>{{ copiedKey === 'bearer-curl' ? '已复制' : '复制' }}</span>
            </button>
          </div>
          <pre>{{ bearerCurlSnippet }}</pre>
        </div>
      </div>

      <div v-else class="card-body auth-tab-body">
        <ol class="steps-list">
          <li>
            在支持 MCP OAuth 自动发现的客户端中，直接添加远程服务地址
            <code class="mono">{{ endpointUrl }}</code>。
          </li>
          <li>
            客户端自动发现 OAuth 端点后，将在浏览器打开本服务的授权确认页，由主账号确认权限与邮箱范围。
          </li>
          <li>
            授权完成后，该客户端会自动出现在
            <button
              type="button"
              class="inline-link"
              @click="emit('navigate', 'clients')"
            >
              「客户端授权」
            </button>
            列表中，你可随时调整其权限或一键吊销。
          </li>
        </ol>

        <div class="code-block">
          <div class="code-block-header">
            <span>支持 OAuth 的 MCP 客户端配置示例</span>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              @click="copyText('oauth-json', oauthConfigJson, ' OAuth 配置')"
            >
              <Check v-if="copiedKey === 'oauth-json'" :size="13" />
              <Copy v-else :size="13" />
              <span>{{ copiedKey === 'oauth-json' ? '已复制' : '复制' }}</span>
            </button>
          </div>
          <pre>{{ oauthConfigJson }}</pre>
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-header"><h2 class="card-title">在常用客户端中连接</h2></div>
      <div class="card-body">
        <ol class="steps-list">
          <li><strong>Gemini 网页版</strong> 进入 Settings → Connected Apps → Custom apps，填写上方服务地址并完成登录。在已开放自定义应用的账号上，可在手机端复用。</li>
          <li><strong>Codex CLI</strong> 运行 <code>codex mcp add mail-hub --url https://mails.uov.me/mcp</code>，再运行 <code>codex mcp login mail-hub</code> 完成授权。网页云任务的工具列表可能不同。</li>
          <li><strong>ChatGPT 网页版</strong> 如果当前工作区允许添加自定义 MCP 服务器，在插件管理中添加此地址，使用 OAuth 登录。</li>
          <li><strong>小米手机</strong> 在支持自定义请求头的 RikkaHub 等客户端选择 Streamable HTTP，填写服务地址和上面的 Authorization 请求头。请为每台设备单独创建令牌。</li>
          <li>先尝试“列出已授权的邮箱”。如需创建新地址，另行授予 create 权限。需要阅读的邮件会进入客户端上下文，验证码遮盖不能识别所有敏感内容。</li>
        </ol>
      </div>
    </section>

    <!-- Permission & Security Reference -->
    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">权限模型与安全约束</h2>
          <p class="card-subtitle">所有外部调用均受细粒度权限、邮箱隔离范围与每日限额约束</p>
        </div>
      </div>

      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>权限标识</th>
              <th>名称</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="perm in PERMISSION_LIST" :key="perm.key">
              <td>
                <span
                  class="badge mono"
                  :class="perm.danger ? 'badge-danger' : 'badge-accent'"
                >
                  {{ perm.key }}
                </span>
              </td>
              <td style="font-weight: 500">{{ perm.label }}</td>
              <td class="desc-cell">{{ perm.desc }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>

<style scoped>
.guide-view {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.guide-endpoint-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.endpoint-box {
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.endpoint-tag {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.endpoint-url {
  flex: 1;
  min-width: 180px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
  word-break: break-all;
}

.test-result {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.test-result-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.test-meta {
  font-size: 12px;
  color: var(--text-muted);
}

.auth-tab-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.steps-list {
  margin: 0;
  padding-left: 19px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  color: var(--text-secondary);
  font-size: 13.5px;
  line-height: 1.6;
}

.inline-link {
  border: none;
  background: transparent;
  padding: 0;
  color: var(--accent);
  font-weight: 500;
  cursor: pointer;
}

.inline-link:hover {
  text-decoration: underline;
}

.desc-cell {
  color: var(--text-secondary);
}
</style>
