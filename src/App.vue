<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type * as Cesium from 'cesium'
import {
  deleteModel,
  deleteSessionApi,
  fetchAiHealth,
  fetchModels,
  fetchSessionDetail,
  fetchSessions,
  rollbackSession,
  setDefaultModel,
  streamGeoAgent,
  testModel,
  upsertModel,
} from './api/geoApi'
import {
  clearMarkers,
  createMapViewer,
  executeMapActions,
  resetView,
} from './map/cesiumViewer'
import type {
  AiHealthInfo,
  ChatItem,
  HistoryEventView,
  ModelEndpointUpsertRequest,
  ModelEndpointView,
  ModelProbeResult,
  ModelRole,
  SessionDetailView,
  SessionView,
} from './types/geo'

/**
 * 主流 AI 工作台三栏布局：
 * - 最左栏（220px 可收起）：会话列表 + 新建对话 + 底部模型管理入口（像 ChatGPT / DeepSeek）
 * - 中间栏（420px）：清爽对话流（或点击底部「模型配置」切换为模型管理视图）
 * - 最右栏（flex: 1）：无遮挡 Cesium 三维地球（Viewer 绝不放进 Vue ref()）
 */

const ROLE_ORDER: ModelRole[] = ['SMART', 'FAST', 'VISION', 'LOCAL']
const ROLE_LABELS: Record<ModelRole, string> = {
  SMART: 'SMART · 主思考/Agent',
  FAST: 'FAST · 快速/摘要',
  VISION: 'VISION · 视觉自检',
  LOCAL: 'LOCAL · 本地离线',
}

const QUICK_PROMPTS = [
  {
    label: '蓝图黄昏 + 北京圈区',
    text: '切成 blueprint 蓝图风，调成黄昏并开启光照阴影，在北京城区圈一个青色多边形',
  },
  {
    label: '京沪连线测距',
    text: '标出北京故宫和上海东方明珠，连一条青色线，算一下直线距离，拉远看清全貌',
  },
  {
    label: '把刚才的线改红',
    text: '把刚才那条线改成红色',
  },
]

const WELCOME_MSG: ChatItem = {
  role: 'ai',
  text: '你好！直接提问或下达三维地图指令，我会自主调用工具并在右侧地球实时呈现。',
}

const mapContainerRef = ref<HTMLDivElement | null>(null)
let viewer: Cesium.Viewer | null = null

const sidebarCollapsed = ref(false)
const centerView = ref<'chat' | 'models'>('chat')

const health = ref<AiHealthInfo | null>(null)
const healthError = ref<string | null>(null)

const sessions = ref<SessionView[]>([])
const currentSessionId = ref<string>('')

const inputText = ref('')
const isLoading = ref(false)
const messages = ref<ChatItem[]>([WELCOME_MSG])

const models = ref<ModelEndpointView[]>([])
const modelsError = ref<string | null>(null)
const probeResults = ref<Record<string, ModelProbeResult>>({})
const probingId = ref<string | null>(null)

const editingModel = ref<ModelEndpointUpsertRequest | null>(null)
const isNewModel = ref(false)
const savingModel = ref(false)

const currentSessionTitle = computed(() => {
  const found = sessions.value.find((s) => s.sessionId === currentSessionId.value)
  return found ? found.title : '新对话'
})

const activeSmartModel = computed(() => {
  const smart = models.value.find((m) => m.role === 'SMART' && m.isDefault && m.enabled)
  return smart ? smart.modelName : health.value?.model ?? '未连接'
})

const groupedModels = computed(() =>
  ROLE_ORDER.map((role) => ({
    role,
    label: ROLE_LABELS[role],
    items: models.value.filter((m) => m.role === role),
  })),
)

onMounted(async () => {
  if (mapContainerRef.value) {
    viewer = createMapViewer(mapContainerRef.value)
  }
  await Promise.all([refreshHealth(), refreshModels(), initSessions()])
})

onBeforeUnmount(() => {
  viewer?.destroy()
  viewer = null
})

function buildMessagesFromHistory(events: HistoryEventView[]): ChatItem[] {
  if (!events.length) return [WELCOME_MSG]
  const list: ChatItem[] = []
  let pendingSteps: ChatItem['agentSteps'] = []
  for (const ev of events) {
    if (ev.eventType === 'USER_MESSAGE') {
      pendingSteps = []
      list.push({ role: 'user', text: ev.content ?? '', seq: ev.seq })
    } else if (ev.eventType === 'THINKING') {
      pendingSteps.push({
        type: 'thinking',
        seq: ev.seq,
        step: typeof ev.payload?.step === 'number' ? ev.payload.step : null,
        maxSteps: null,
        tool: null,
        args: null,
        result: ev.content ?? '',
        durationMs: typeof ev.payload?.durationMs === 'number' ? ev.payload.durationMs : null,
        reply: null,
        actions: null,
      })
    } else if (ev.eventType === 'TOOL_CALL') {
      pendingSteps.push({
        type: 'tool_call',
        seq: ev.seq,
        step: typeof ev.payload?.step === 'number' ? ev.payload.step : null,
        maxSteps: null,
        tool: typeof ev.payload?.tool === 'string' ? ev.payload.tool : ev.content,
        args: typeof ev.payload?.args === 'string' ? ev.payload.args : '',
        result: null,
        durationMs: null,
        reply: null,
        actions: null,
      })
    } else if (ev.eventType === 'TOOL_RESULT') {
      pendingSteps.push({
        type: 'tool_result',
        seq: ev.seq,
        step: typeof ev.payload?.step === 'number' ? ev.payload.step : null,
        maxSteps: null,
        tool: typeof ev.payload?.tool === 'string' ? ev.payload.tool : 'tool',
        args: null,
        result: ev.content ?? '',
        durationMs: typeof ev.payload?.durationMs === 'number' ? ev.payload.durationMs : null,
        reply: null,
        actions: null,
      })
    } else if (ev.eventType === 'FINAL') {
      list.push({
        role: 'ai',
        text: ev.content ?? '',
        seq: ev.seq,
        agentSteps: pendingSteps.length ? [...pendingSteps] : undefined,
      })
      pendingSteps = []
    }
  }
  return list.length ? list : [WELCOME_MSG]
}

function applySessionDetail(detail: SessionDetailView) {
  currentSessionId.value = detail.session.sessionId
  messages.value = buildMessagesFromHistory(detail.events)
  if (viewer) {
    executeMapActions(viewer, detail.replayActions)
  }
}

function generateSessionId(): string {
  const raw =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2, 10)
  return `s-${raw.slice(0, 8)}`
}

/**
 * 切入“草稿态新对话”：纯前端重置，不发 HTTP 请求、不往数据库插空会话；
 * 等用户真正发出第一句话时再由后端 ensureSession 懒创建落库。
 */
function enterDraftSession() {
  currentSessionId.value = ''
  messages.value = [WELCOME_MSG]
  if (viewer) {
    clearMarkers(viewer)
    resetView(viewer)
  }
}

async function initSessions() {
  try {
    const list = await fetchSessions()
    sessions.value = list
    if (list.length > 0) {
      const detail = await fetchSessionDetail(list[0].sessionId)
      applySessionDetail(detail)
    } else {
      enterDraftSession()
    }
  } catch (err) {
    console.warn('[GeoAI] 初始化会话失败:', err)
  }
}

async function handleSelectSession(sessionId: string) {
  if (!sessionId || isLoading.value) return
  centerView.value = 'chat'
  try {
    const detail = await fetchSessionDetail(sessionId)
    applySessionDetail(detail)
  } catch (err) {
    console.error('[GeoAI] 切换会话失败:', err)
  }
}

function handleCreateSession() {
  if (isLoading.value) return
  centerView.value = 'chat'
  enterDraftSession()
}

async function handleDeleteSession(sessionId: string) {
  if (isLoading.value) return
  try {
    await deleteSessionApi(sessionId)
    if (sessionId === currentSessionId.value) {
      await initSessions()
    } else {
      sessions.value = sessions.value.filter((s) => s.sessionId !== sessionId)
    }
  } catch (err) {
    console.error('[GeoAI] 删除会话失败:', err)
  }
}

async function handleRollback(seq: number) {
  if (!currentSessionId.value || isLoading.value) return
  try {
    const detail = await rollbackSession(currentSessionId.value, seq)
    applySessionDetail(detail)
  } catch (err) {
    console.error('[GeoAI] 撤回失败:', err)
  }
}

async function refreshHealth() {
  try {
    health.value = await fetchAiHealth()
    healthError.value = null
  } catch (err) {
    health.value = null
    healthError.value = err instanceof Error ? err.message : '未连接后端'
  }
}

async function refreshModels() {
  try {
    models.value = await fetchModels()
    modelsError.value = null
  } catch (err) {
    modelsError.value = err instanceof Error ? err.message : '加载模型失败'
  }
}

async function openModelsView() {
  centerView.value = centerView.value === 'models' ? 'chat' : 'models'
  if (centerView.value === 'models') {
    await refreshModels()
  }
}

async function handleSetDefault(id: string) {
  try {
    models.value = await setDefaultModel(id)
    modelsError.value = null
  } catch (err) {
    modelsError.value = err instanceof Error ? err.message : '切换失败'
  }
}

async function handleProbe(id: string) {
  probingId.value = id
  try {
    probeResults.value[id] = await testModel(id)
  } catch (err) {
    probeResults.value[id] = {
      id,
      modelName: '',
      ok: false,
      latencyMs: 0,
      message: err instanceof Error ? err.message : '测速失败',
    }
  } finally {
    probingId.value = null
  }
}

function openCreateModel() {
  isNewModel.value = true
  editingModel.value = {
    id: '',
    role: 'SMART',
    provider: 'openai-compatible',
    displayName: '',
    baseUrl: 'https://api.siliconflow.cn',
    completionsPath: '/v1/chat/completions',
    modelName: '',
    apiKeyEnv: '',
    apiKey: '',
    supportsThinking: false,
    supportsVision: false,
    enabled: true,
    isDefault: false,
    priority: 50,
  }
  modelsError.value = null
}

function openEditModel(m: ModelEndpointView) {
  isNewModel.value = false
  editingModel.value = {
    id: m.id,
    role: m.role,
    provider: m.provider,
    displayName: m.displayName,
    baseUrl: m.baseUrl,
    completionsPath: m.completionsPath,
    modelName: m.modelName,
    apiKeyEnv: m.apiKeyEnv ?? '',
    apiKey: '',
    supportsThinking: m.supportsThinking,
    supportsVision: m.supportsVision,
    enabled: m.enabled,
    isDefault: m.isDefault,
    priority: m.priority,
  }
  modelsError.value = null
}

async function handleSaveModel() {
  if (!editingModel.value) return
  savingModel.value = true
  try {
    models.value = await upsertModel(editingModel.value)
    editingModel.value = null
    modelsError.value = null
  } catch (err) {
    modelsError.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    savingModel.value = false
  }
}

async function handleDeleteModel(m: ModelEndpointView) {
  try {
    models.value = await deleteModel(m.id)
    modelsError.value = null
  } catch (err) {
    modelsError.value = err instanceof Error ? err.message : '删除失败'
  }
}

function sendQuickPrompt(prompt: string) {
  inputText.value = prompt
  void handleSend()
}

async function handleSend() {
  const text = inputText.value.trim()
  if (!text || isLoading.value) return

  if (messages.value.length === 1 && messages.value[0] === WELCOME_MSG) {
    messages.value = []
  }

  messages.value.push({ role: 'user', text })
  inputText.value = ''
  isLoading.value = true

  const aiMsg: ChatItem = { role: 'ai', text: '', agentSteps: [], rawActions: [] }
  messages.value.push(aiMsg)
  const reactiveMsg = messages.value[messages.value.length - 1]

  try {
    // 懒创建：如果当前处于草稿态（空 sessionId），在真正发消息这一刻分配 ID，
    // 后端 AgentRunService -> ensureSession 会自动用第一句话作为标题落库
    if (!currentSessionId.value) {
      currentSessionId.value = generateSessionId()
    }
    await streamGeoAgent(currentSessionId.value, text, (ev) => {
      if (ev.type === 'thinking_delta') {
        const chunk = ev.result ?? ''
        if (!chunk) return
        const existing = [...reactiveMsg.agentSteps!]
          .reverse()
          .find((s) => s.type === 'thinking' && s.step === ev.step)
        if (existing) {
          existing.result = (existing.result ?? '') + chunk
        } else {
          reactiveMsg.agentSteps!.push({
            ...ev,
            type: 'thinking',
            result: chunk,
          })
        }
        return
      }

      if (ev.type === 'thinking') {
        const existing = [...reactiveMsg.agentSteps!]
          .reverse()
          .find((s) => s.type === 'thinking' && s.step === ev.step)
        if (existing) {
          existing.result = ev.result ?? existing.result
          existing.durationMs = ev.durationMs
        } else {
          reactiveMsg.agentSteps!.push(ev)
        }
        // 若该步紧接着要调用工具，刚才流式写进正文草稿区的其实是调工具前的判断依据，已收拢入思考卡片，清空正文区等下一步正式输出
        if (ev.tool === 'pre_tool') {
          reactiveMsg.text = ''
        }
        return
      }

      if (ev.type === 'text_delta') {
        reactiveMsg.text += ev.reply ?? ''
        return
      }

      reactiveMsg.agentSteps!.push(ev)
      if (ev.type === 'tool_result' && ev.actions && ev.actions.length > 0) {
        reactiveMsg.rawActions!.push(...ev.actions)
        if (viewer) {
          executeMapActions(viewer, ev.actions)
        }
      } else if (ev.type === 'final') {
        reactiveMsg.text = ev.reply ?? reactiveMsg.text
        reactiveMsg.seq = ev.seq
      } else if (ev.type === 'error') {
        reactiveMsg.text = `执行异常：${ev.result ?? '未知错误'}`
      }
    })
    sessions.value = await fetchSessions()
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    reactiveMsg.text = `请求失败：${errMsg}`
  } finally {
    isLoading.value = false
  }
}

function handleClear() {
  if (viewer) clearMarkers(viewer)
}

function handleReset() {
  if (viewer) resetView(viewer)
}
</script>

<template>
  <div class="workspace">
    <!-- 1. 最左侧：主流 AI 风格会话边栏 -->
    <aside class="sidebar" :class="{ collapsed: sidebarCollapsed }">
      <div class="sidebar-top">
        <span v-if="!sidebarCollapsed" class="brand">GeoAI</span>
        <button
          class="collapse-btn"
          @click="sidebarCollapsed = !sidebarCollapsed"
          :title="sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'"
        >
          {{ sidebarCollapsed ? '»' : '«' }}
        </button>
      </div>

      <template v-if="!sidebarCollapsed">
        <button class="new-chat-btn" :disabled="isLoading" @click="handleCreateSession">
          ＋ 新建对话
        </button>

        <div class="session-list">
          <div class="section-label">历史对话</div>
          <div
            v-for="s in sessions"
            :key="s.sessionId"
            class="session-item"
            :class="{ active: s.sessionId === currentSessionId && centerView === 'chat' }"
            @click="handleSelectSession(s.sessionId)"
          >
            <span class="session-title" :title="s.title">{{ s.title }}</span>
            <button
              v-if="sessions.length > 1"
              class="session-del"
              title="删除会话"
              @click.stop="handleDeleteSession(s.sessionId)"
            >
              ×
            </button>
          </div>
        </div>

        <div class="sidebar-footer">
          <button
            class="footer-btn"
            :class="{ active: centerView === 'models' }"
            @click="openModelsView"
          >
            ⚙ 模型配置
          </button>
          <div class="footer-status" @click="refreshHealth" title="点击刷新后端状态">
            <span class="dot" :class="health ? 'ok' : 'err'"></span>
            <span class="status-text">{{ health ? activeSmartModel : (healthError ?? '未连接') }}</span>
          </div>
        </div>
      </template>
    </aside>

    <!-- 2. 中间栏：对话主区 / 模型配置区 -->
    <section class="chat-pane">
      <!-- 对话视图 -->
      <template v-if="centerView === 'chat'">
        <header class="pane-header">
          <h2 class="pane-title" :title="currentSessionTitle">{{ currentSessionTitle }}</h2>
          <div class="pane-actions">
            <button class="ghost-btn" @click="handleReset">复位</button>
            <button class="ghost-btn" @click="handleClear">清空</button>
          </div>
        </header>

        <div class="messages">
          <div
            v-for="(item, idx) in messages"
            :key="idx"
            class="msg-row"
            :class="item.role"
          >
            <div class="msg-bubble" :class="item.role">
              <details
                v-if="item.agentSteps && item.agentSteps.length > 0"
                class="trace-pill"
                :open="isLoading && idx === messages.length - 1"
              >
                <summary>
                  💭 思考与执行轨迹 ·
                  {{ item.agentSteps.filter((s) => s.type === 'thinking').length }} 段思考 ·
                  {{ item.agentSteps.filter((s) => s.type === 'tool_result').length }} 次工具调用
                </summary>
                <div class="trace-list">
                  <div
                    v-for="(ev, sIdx) in item.agentSteps"
                    :key="sIdx"
                    class="trace-item"
                    :class="ev.type"
                  >
                    <span v-if="ev.type === 'step_start'">⏳ 第 {{ ev.step }}/{{ ev.maxSteps }} 步</span>
                    <div v-else-if="ev.type === 'thinking'" class="thinking-block">
                      <div class="thinking-header">
                        💭 思考过程<span v-if="ev.step">（第 {{ ev.step }} 步<template v-if="ev.durationMs"> · {{ ev.durationMs }}ms</template>）</span>
                      </div>
                      <div class="thinking-body">{{ ev.result }}</div>
                    </div>
                    <span v-else-if="ev.type === 'tool_call'">🔧 {{ ev.tool }} {{ ev.args }}</span>
                    <span v-else-if="ev.type === 'tool_result'">
                      ✅ {{ ev.tool }}（{{ ev.durationMs }}ms）{{ ev.result }}
                    </span>
                    <span v-else-if="ev.type === 'final'">🏁 完成（{{ ev.step }} 步）</span>
                    <span v-else-if="ev.type === 'error'">❌ {{ ev.result }}</span>
                  </div>
                </div>
                <pre v-if="item.rawActions && item.rawActions.length > 0" class="msg-json">{{
                  JSON.stringify(item.rawActions, null, 2)
                }}</pre>
              </details>

              <div class="msg-text">
                {{ item.text || (isLoading && idx === messages.length - 1 ? '思考中…' : '') }}
              </div>

              <div v-if="item.role === 'ai' && item.seq != null" class="msg-meta">
                <button
                  class="rollback-link"
                  :disabled="isLoading"
                  @click="handleRollback(item.seq)"
                >
                  ↺ 撤回到此步
                </button>
              </div>
            </div>
          </div>
        </div>

        <div class="composer-wrap">
          <div class="quick-chips">
            <button
              v-for="(q, idx) in QUICK_PROMPTS"
              :key="idx"
              class="chip"
              :disabled="isLoading"
              @click="sendQuickPrompt(q.text)"
            >
              {{ q.label }}
            </button>
          </div>
          <form class="composer" @submit.prevent="handleSend">
            <input
              v-model="inputText"
              type="text"
              placeholder="给 GeoAI 发消息，例如：飞到杭州西湖 / 把线改红…"
            />
            <button type="submit" class="send-btn" :disabled="isLoading || !inputText.trim()">
              {{ isLoading ? '…' : '↑' }}
            </button>
          </form>
        </div>
      </template>

      <!-- 模型配置视图 -->
      <template v-else>
        <header class="pane-header">
          <h2 class="pane-title">模型路由与测速</h2>
          <div class="pane-actions">
            <button class="ghost-btn accent" @click="openCreateModel">+ 新增</button>
            <button class="ghost-btn" @click="centerView = 'chat'">返回对话</button>
          </div>
        </header>

        <div class="models-scroll">
          <div v-if="modelsError" class="error-banner">{{ modelsError }}</div>

          <form v-if="editingModel" class="model-form" @submit.prevent="handleSaveModel">
            <div class="form-title">{{ isNewModel ? '新增模型端点' : `编辑：${editingModel.id}` }}</div>
            <input v-model="editingModel.id" :disabled="!isNewModel" placeholder="唯一 ID（如 my-ds）" required />
            <div class="form-row">
              <select v-model="editingModel.role">
                <option value="SMART">SMART</option>
                <option value="FAST">FAST</option>
                <option value="VISION">VISION</option>
                <option value="LOCAL">LOCAL</option>
              </select>
              <input v-model="editingModel.provider" placeholder="供应商" required />
            </div>
            <input v-model="editingModel.displayName" placeholder="显示名称" required />
            <input v-model="editingModel.baseUrl" placeholder="Base URL" required />
            <input v-model="editingModel.completionsPath" placeholder="路径（默认 /v1/chat/completions）" />
            <input v-model="editingModel.modelName" placeholder="模型名" required />
            <input
              v-model="editingModel.apiKey"
              type="password"
              autocomplete="off"
              :placeholder="isNewModel ? 'API Key（AES-256-GCM 加密入库）' : '新 API Key（留空保持原密钥）'"
            />
            <div class="form-checks">
              <label><input type="checkbox" v-model="editingModel.supportsVision" /> 视觉</label>
              <label><input type="checkbox" v-model="editingModel.supportsThinking" /> 思考</label>
              <label><input type="checkbox" v-model="editingModel.isDefault" /> 设为默认</label>
            </div>
            <div class="card-actions">
              <button type="submit" class="ghost-btn accent" :disabled="savingModel">
                {{ savingModel ? '保存中…' : '保存' }}
              </button>
              <button type="button" class="ghost-btn" @click="editingModel = null">取消</button>
            </div>
          </form>

          <div v-for="group in groupedModels" :key="group.role" class="role-group">
            <div class="role-title">{{ group.label }}</div>
            <div v-if="group.items.length === 0" class="empty-hint">暂无端点</div>
            <div
              v-for="m in group.items"
              :key="m.id"
              class="model-card"
              :class="{ default: m.isDefault }"
            >
              <div class="model-head">
                <span class="model-name">{{ m.displayName }}</span>
                <span v-if="m.isDefault" class="badge primary">默认</span>
              </div>
              <div class="model-code"><code>{{ m.modelName }}</code></div>
              <div class="model-tags">
                <span class="badge" :class="m.apiKeyConfigured ? 'ok' : 'warn'">
                  {{ m.apiKeyConfigured ? (m.apiKeyMasked ? `就绪 ${m.apiKeyMasked}` : '就绪') : '未配 Key' }}
                </span>
                <span v-if="m.supportsVision" class="badge">视觉</span>
                <span v-if="m.supportsThinking" class="badge">思考</span>
              </div>
              <div class="card-actions">
                <button class="ghost-btn" :disabled="m.isDefault" @click="handleSetDefault(m.id)">
                  {{ m.isDefault ? '当前默认' : '设为默认' }}
                </button>
                <button
                  class="ghost-btn accent"
                  :disabled="probingId === m.id"
                  @click="handleProbe(m.id)"
                >
                  {{ probingId === m.id ? '测速中…' : '测速' }}
                </button>
                <button class="ghost-btn" @click="openEditModel(m)">编辑</button>
                <button v-if="!m.isDefault" class="ghost-btn danger" @click="handleDeleteModel(m)">
                  删除
                </button>
              </div>
              <div
                v-if="probeResults[m.id]"
                class="probe-result"
                :class="probeResults[m.id].ok ? 'ok' : 'err'"
              >
                {{
                  probeResults[m.id].ok
                    ? `✅ ${probeResults[m.id].latencyMs} ms · ${probeResults[m.id].message}`
                    : `❌ ${probeResults[m.id].message}`
                }}
              </div>
            </div>
          </div>
        </div>
      </template>
    </section>

    <!-- 3. 最右侧：干净无遮挡的 Cesium 地球 -->
    <main ref="mapContainerRef" class="map-pane"></main>
  </div>
</template>

<style scoped>
.workspace {
  display: flex;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  background: #171717;
  color: #ececec;
  font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
}

/* 1. 左侧会话边栏（ChatGPT / DeepSeek 风格） */
.sidebar {
  width: 224px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: #171717;
  border-right: 1px solid #2a2a2a;
  transition: width 0.18s ease;
}

.sidebar.collapsed {
  width: 46px;
}

.sidebar-top {
  height: 48px;
  padding: 0 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.brand {
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.3px;
  color: #f5f5f5;
}

.collapse-btn {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: #9ca3af;
  cursor: pointer;
  font-size: 14px;
}

.collapse-btn:hover {
  background: #262626;
  color: #f5f5f5;
}

.new-chat-btn {
  margin: 4px 10px 10px;
  padding: 8px 12px;
  border-radius: 9px;
  border: 1px solid #333;
  background: #212121;
  color: #f3f4f6;
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
}

.new-chat-btn:hover:not(:disabled) {
  background: #2c2c2c;
}

.session-list {
  flex: 1;
  overflow-y: auto;
  padding: 4px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.section-label {
  padding: 4px 8px 6px;
  font-size: 11px;
  color: #737373;
  font-weight: 600;
}

.session-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 13px;
  color: #d4d4d4;
  cursor: pointer;
}

.session-item:hover {
  background: #242424;
}

.session-item.active {
  background: #2b2b2b;
  color: #ffffff;
  font-weight: 500;
}

.session-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-del {
  opacity: 0;
  border: none;
  background: transparent;
  color: #a3a3a3;
  font-size: 15px;
  line-height: 1;
  padding: 0 3px;
  cursor: pointer;
}

.session-item:hover .session-del {
  opacity: 1;
}

.session-del:hover {
  color: #f87171;
}

.sidebar-footer {
  padding: 10px;
  border-top: 1px solid #262626;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.footer-btn {
  padding: 7px 10px;
  border-radius: 8px;
  border: none;
  background: transparent;
  color: #d4d4d4;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.footer-btn:hover,
.footer-btn.active {
  background: #262626;
  color: #ffffff;
}

.footer-status {
  padding: 0 10px;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: #8e8e8e;
  cursor: pointer;
}

.status-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.dot.ok {
  background: #22c55e;
}

.dot.err {
  background: #ef4444;
}

/* 2. 中间对话区 */
.chat-pane {
  width: 420px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: #212121;
  border-right: 1px solid #2e2e2e;
}

.pane-header {
  height: 48px;
  padding: 0 16px;
  border-bottom: 1px solid #2c2c2c;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.pane-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: #f5f5f5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pane-actions {
  display: flex;
  gap: 6px;
  flex-shrink: 0;
}

.ghost-btn {
  padding: 4px 10px;
  border-radius: 7px;
  border: 1px solid #383838;
  background: #2a2a2a;
  color: #e5e5e5;
  font-size: 12px;
  cursor: pointer;
}

.ghost-btn:hover:not(:disabled) {
  background: #333333;
}

.ghost-btn.accent {
  border-color: #2563eb;
  background: rgba(37, 99, 235, 0.22);
  color: #bfdbfe;
}

.ghost-btn.danger {
  border-color: rgba(239, 68, 68, 0.45);
  color: #fca5a5;
}

.ghost-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.messages {
  flex: 1;
  overflow-y: auto;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.msg-row {
  display: flex;
}

.msg-row.user {
  justify-content: flex-end;
}

.msg-row.ai {
  justify-content: flex-start;
}

.msg-bubble {
  font-size: 13.5px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}

.msg-bubble.user {
  max-width: 84%;
  padding: 9px 14px;
  border-radius: 16px;
  background: #2f2f2f;
  color: #ffffff;
}

.msg-bubble.ai {
  width: 100%;
  padding: 2px 4px;
  color: #e5e5e5;
}

.trace-pill {
  margin-bottom: 8px;
  padding: 6px 10px;
  border-radius: 9px;
  background: #1a1a1a;
  border: 1px solid #2e2e2e;
  font-size: 11.5px;
}

.trace-pill summary {
  cursor: pointer;
  color: #a3a3a3;
  user-select: none;
}

.trace-list {
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.trace-item {
  color: #a3a3a3;
}

.trace-item.tool_call {
  color: #fbbf24;
}

.thinking-block {
  margin: 4px 0 6px;
  padding: 6px 9px;
  border-left: 2px solid #818cf8;
  background: rgba(99, 102, 241, 0.08);
  border-radius: 0 6px 6px 0;
}

.thinking-header {
  font-size: 11px;
  font-weight: 600;
  color: #a5b4fc;
  margin-bottom: 3px;
}

.thinking-body {
  color: #d4d4d8;
  font-size: 11.5px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.trace-item.tool_result {
  color: #4ade80;
}

.trace-item.final {
  color: #60a5fa;
}

.trace-item.error {
  color: #f87171;
}

.msg-json {
  margin: 6px 0 0;
  padding: 6px 8px;
  border-radius: 6px;
  background: #121212;
  color: #7dd3fc;
  font-size: 10.5px;
  overflow-x: auto;
  white-space: pre;
}

.msg-meta {
  margin-top: 6px;
}

.rollback-link {
  border: none;
  background: transparent;
  padding: 0;
  color: #737373;
  font-size: 11px;
  cursor: pointer;
}

.rollback-link:hover:not(:disabled) {
  color: #d4d4d4;
}

/* 底部现代输入框 */
.composer-wrap {
  padding: 8px 14px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.quick-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.chip {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid #333;
  background: #282828;
  color: #cbd5e1;
  font-size: 11px;
  cursor: pointer;
}

.chip:hover:not(:disabled) {
  background: #323232;
}

.composer {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 6px 6px 14px;
  border-radius: 14px;
  background: #2f2f2f;
  border: 1px solid #3d3d3d;
}

.composer:focus-within {
  border-color: #525252;
}

.composer input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  color: #ffffff;
  font-size: 13.5px;
  outline: none;
}

.send-btn {
  width: 32px;
  height: 32px;
  border-radius: 999px;
  border: none;
  background: #ffffff;
  color: #171717;
  font-size: 16px;
  font-weight: 700;
  cursor: pointer;
  flex-shrink: 0;
}

.send-btn:disabled {
  background: #404040;
  color: #737373;
  cursor: not-allowed;
}

/* 模型配置视图 */
.models-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.error-banner {
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(239, 68, 68, 0.14);
  border: 1px solid rgba(248, 113, 113, 0.4);
  color: #fecaca;
  font-size: 12px;
}

.model-form {
  padding: 12px;
  border-radius: 10px;
  background: #1a1a1a;
  border: 1px solid #333;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.form-title {
  font-size: 12.5px;
  font-weight: 600;
  color: #f5f5f5;
}

.model-form input,
.model-form select {
  padding: 7px 9px;
  border-radius: 7px;
  border: 1px solid #383838;
  background: #262626;
  color: #f5f5f5;
  font-size: 12px;
  outline: none;
}

.form-row {
  display: grid;
  grid-template-columns: 92px 1fr;
  gap: 6px;
}

.form-checks {
  display: flex;
  gap: 12px;
  font-size: 11.5px;
  color: #d4d4d4;
}

.form-checks label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}

.role-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.role-title {
  font-size: 11px;
  font-weight: 700;
  color: #9ca3af;
  letter-spacing: 0.4px;
}

.empty-hint {
  font-size: 11.5px;
  color: #737373;
}

.model-card {
  padding: 10px 12px;
  border-radius: 10px;
  background: #282828;
  border: 1px solid #343434;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.model-card.default {
  border-color: #3b82f6;
}

.model-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.model-name {
  font-size: 13px;
  font-weight: 600;
}

.model-code code {
  font-size: 11px;
  color: #9ca3af;
}

.model-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.badge {
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  background: #363636;
  color: #d4d4d4;
}

.badge.primary {
  background: rgba(59, 130, 246, 0.25);
  color: #93c5fd;
}

.badge.ok {
  background: rgba(34, 197, 94, 0.2);
  color: #86efac;
}

.badge.warn {
  background: rgba(250, 204, 21, 0.18);
  color: #fde047;
}

.card-actions {
  display: flex;
  gap: 6px;
  margin-top: 2px;
}

.probe-result {
  font-size: 11.5px;
  word-break: break-word;
}

.probe-result.ok {
  color: #4ade80;
}

.probe-result.err {
  color: #f87171;
}

/* 3. 最右侧地球 */
.map-pane {
  flex: 1;
  height: 100%;
  min-width: 0;
}
</style>
