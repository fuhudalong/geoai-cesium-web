<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type * as Cesium from 'cesium'
import {
  createSession,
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
 * 一体化 GeoAI 指挥台：
 * - 右侧：100% 全屏 Cesium 地球（Viewer 保持在普通变量中，绝不放进 Vue ref()）
 * - 左侧：悬浮毛玻璃面板，精简为 2 个 Tab：
 *   1. 「对话」：问答与地图指挥合一，同一会话、同一记忆，步骤时间线可折叠
 *   2. 「模型」：按 SMART / FAST / VISION / LOCAL 管理端点、切换默认模型与一键测速
 */

const ROLE_ORDER: ModelRole[] = ['SMART', 'FAST', 'VISION', 'LOCAL']
const ROLE_LABELS: Record<ModelRole, string> = {
  SMART: 'SMART · 主思考/Agent',
  FAST: 'FAST · 快速/摘要',
  VISION: 'VISION · 视觉自检',
  LOCAL: 'LOCAL · 本地离线',
}

const QUICK_PROMPTS = [
  '切成 blueprint 蓝图风，调成黄昏并开启光照阴影，在北京城区圈一个青色多边形',
  '标出北京故宫和上海东方明珠，连一条青色线，算一下直线距离，拉远看清全貌',
  '切成 dark 暗黑指挥风，环境调成午夜',
]

const WELCOME_MSG: ChatItem = {
  role: 'ai',
  text: '你好！这里已接通多会话与后端场景重放：刷新不丢对话和地球，点任意回复下方的「撤回到此步」即可让对话和地球一起时间倒流。',
}

const mapContainerRef = ref<HTMLDivElement | null>(null)
let viewer: Cesium.Viewer | null = null

const activeTab = ref<'chat' | 'models'>('chat')
const panelCollapsed = ref(false)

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

function buildMessagesFromHistory(events: HistoryEventView[]): ChatItem[] {
  if (!events.length) return [WELCOME_MSG]
  const list: ChatItem[] = []
  let pendingSteps: ChatItem['agentSteps'] = []
  for (const ev of events) {
    if (ev.eventType === 'USER_MESSAGE') {
      pendingSteps = []
      list.push({ role: 'user', text: ev.content ?? '', seq: ev.seq })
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

async function initSessions() {
  try {
    const list = await fetchSessions()
    sessions.value = list
    if (list.length > 0) {
      const detail = await fetchSessionDetail(list[0].sessionId)
      applySessionDetail(detail)
    } else {
      const created = await createSession()
      sessions.value = [created]
      currentSessionId.value = created.sessionId
      messages.value = [WELCOME_MSG]
    }
  } catch (err) {
    console.warn('[GeoAI] 初始化会话失败:', err)
  }
}

async function handleSelectSession(sessionId: string) {
  if (!sessionId || isLoading.value) return
  try {
    const detail = await fetchSessionDetail(sessionId)
    applySessionDetail(detail)
  } catch (err) {
    console.error('[GeoAI] 切换会话失败:', err)
  }
}

async function handleCreateSession() {
  if (isLoading.value) return
  try {
    const created = await createSession()
    sessions.value = [created, ...sessions.value]
    currentSessionId.value = created.sessionId
    messages.value = [WELCOME_MSG]
    if (viewer) {
      clearMarkers(viewer)
      resetView(viewer)
    }
  } catch (err) {
    console.error('[GeoAI] 新建会话失败:', err)
  }
}

async function handleDeleteCurrentSession() {
  if (!currentSessionId.value || isLoading.value) return
  try {
    await deleteSessionApi(currentSessionId.value)
    await initSessions()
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

onBeforeUnmount(() => {
  viewer?.destroy()
  viewer = null
})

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

async function openModelsTab() {
  activeTab.value = 'models'
  await refreshModels()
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
    const res = await testModel(id)
    probeResults.value[id] = res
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
    apiKey: '', // 只写不读：编辑时留空保留库内原密文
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

  messages.value.push({ role: 'user', text })
  inputText.value = ''
  isLoading.value = true

  const aiMsg: ChatItem = { role: 'ai', text: '', agentSteps: [], rawActions: [] }
  messages.value.push(aiMsg)
  const reactiveMsg = messages.value[messages.value.length - 1]

  try {
    if (!currentSessionId.value) {
      const created = await createSession()
      sessions.value = [created, ...sessions.value]
      currentSessionId.value = created.sessionId
    }
    await streamGeoAgent(currentSessionId.value, text, (ev) => {
      reactiveMsg.agentSteps!.push(ev)
      if (ev.type === 'tool_result' && ev.actions && ev.actions.length > 0) {
        reactiveMsg.rawActions!.push(...ev.actions)
        if (viewer) {
          executeMapActions(viewer, ev.actions)
        }
      } else if (ev.type === 'final') {
        reactiveMsg.text = ev.reply ?? ''
        reactiveMsg.seq = ev.seq
      } else if (ev.type === 'error') {
        reactiveMsg.text = `执行异常：${ev.result ?? '未知错误'}`
      }
    })
    sessions.value = await fetchSessions()
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    reactiveMsg.text = `请求失败：${errMsg}（请按 F12 检查 Network 并确认后端 8080 已启动）`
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
  <div class="stage">
    <main ref="mapContainerRef" class="map-canvas"></main>

    <button
      v-if="panelCollapsed"
      class="fab-expand"
      @click="panelCollapsed = false"
      title="展开控制面板"
    >
      展开 GeoAI
    </button>

    <aside v-else class="glass-panel">
      <header class="panel-header">
        <div class="header-top">
          <div>
            <h1>GeoAI 指挥台</h1>
            <div class="status-line" @click="refreshHealth" title="点击刷新后端状态">
              <span class="dot" :class="health ? 'ok' : 'err'"></span>
              <span v-if="health">{{ activeSmartModel }}</span>
              <span v-else>{{ healthError ?? '后端未连接' }}</span>
            </div>
          </div>
          <button class="icon-btn" @click="panelCollapsed = true" title="收起面板">收起</button>
        </div>

        <nav class="tabs">
          <button :class="{ active: activeTab === 'chat' }" @click="activeTab = 'chat'">
            对话
          </button>
          <button :class="{ active: activeTab === 'models' }" @click="openModelsTab">
            模型
          </button>
        </nav>
      </header>

      <!-- Tab 1：一体化对话 + 地图指挥 -->
      <section v-if="activeTab === 'chat'" class="tab-body">
        <div class="session-bar">
          <select
            class="session-select"
            :value="currentSessionId"
            :disabled="isLoading"
            @change="handleSelectSession(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="s in sessions" :key="s.sessionId" :value="s.sessionId">
              {{ s.title }}
            </option>
          </select>
          <button class="mini-btn accent" :disabled="isLoading" @click="handleCreateSession">+ 新会话</button>
          <button
            v-if="sessions.length > 1"
            class="mini-btn danger"
            :disabled="isLoading"
            @click="handleDeleteCurrentSession"
          >
            删
          </button>
        </div>

        <div class="toolbar">
          <button class="mini-btn" @click="handleReset">复位视角</button>
          <button class="mini-btn" @click="handleClear">清空图层</button>
        </div>

        <div class="quick-chips">
          <button
            v-for="(p, idx) in QUICK_PROMPTS"
            :key="idx"
            class="chip"
            :disabled="isLoading"
            @click="sendQuickPrompt(p)"
          >
            {{ idx === 0 ? '蓝图黄昏' : idx === 1 ? '京沪连线测距' : '暗黑午夜' }}
          </button>
        </div>

        <div class="messages">
          <div v-for="(item, idx) in messages" :key="idx" class="msg" :class="item.role">
            <details
              v-if="item.agentSteps && item.agentSteps.length > 0"
              class="steps-box"
              :open="isLoading && idx === messages.length - 1"
            >
              <summary>
                执行轨迹（{{
                  item.agentSteps.filter((s) => s.type === 'tool_result').length
                }}
                次工具调用）
              </summary>
              <div class="steps-list">
                <div
                  v-for="(ev, sIdx) in item.agentSteps"
                  :key="sIdx"
                  class="step-item"
                  :class="ev.type"
                >
                  <span v-if="ev.type === 'step_start'">⏳ 第 {{ ev.step }}/{{ ev.maxSteps }} 步</span>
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
            <div class="msg-text">{{ item.text || (isLoading && idx === messages.length - 1 ? '思考中…' : '') }}</div>
            <div v-if="item.role === 'ai' && item.seq != null" class="msg-footer">
              <button
                class="rollback-btn"
                :disabled="isLoading"
                @click="handleRollback(item.seq)"
              >
                ↺ 撤回到此步 (seq {{ item.seq }})
              </button>
            </div>
          </div>
        </div>

        <form class="input-bar" @submit.prevent="handleSend">
          <input
            v-model="inputText"
            type="text"
            placeholder="提问或下指令，例如：飞到杭州西湖 / 故宫哪年建的"
          />
          <button type="submit" :disabled="isLoading">
            {{ isLoading ? '执行中' : '发送' }}
          </button>
        </form>
      </section>

      <!-- Tab 2：模型路由与连通性测速 -->
      <section v-else class="tab-body models-body">
        <div class="models-toolbar">
          <button class="mini-btn accent" @click="openCreateModel">+ 新增模型</button>
          <button class="mini-btn" @click="refreshModels">刷新</button>
        </div>

        <div v-if="modelsError" class="error-banner">{{ modelsError }}</div>

        <form v-if="editingModel" class="model-form" @submit.prevent="handleSaveModel">
          <div class="form-title">{{ isNewModel ? '新增模型端点' : `编辑：${editingModel.id}` }}</div>
          <input v-model="editingModel.id" :disabled="!isNewModel" placeholder="唯一 ID（如 my-ds-r1）" required />
          <div class="form-row">
            <select v-model="editingModel.role">
              <option value="SMART">SMART</option>
              <option value="FAST">FAST</option>
              <option value="VISION">VISION</option>
              <option value="LOCAL">LOCAL</option>
            </select>
            <input v-model="editingModel.provider" placeholder="供应商（如 siliconflow）" required />
          </div>
          <input v-model="editingModel.displayName" placeholder="显示名称" required />
          <input v-model="editingModel.baseUrl" placeholder="Base URL（如 https://api.siliconflow.cn）" required />
          <input v-model="editingModel.completionsPath" placeholder="路径（默认 /v1/chat/completions）" />
          <input v-model="editingModel.modelName" placeholder="模型名（如 deepseek-ai/DeepSeek-V3）" required />
          <input
            v-model="editingModel.apiKey"
            type="password"
            autocomplete="off"
            :placeholder="isNewModel ? 'API Key（AES-256-GCM 加密入库）' : '新 API Key（留空保持现有密钥）'"
          />
          <div class="form-checks">
            <label><input type="checkbox" v-model="editingModel.supportsVision" /> 视觉</label>
            <label><input type="checkbox" v-model="editingModel.supportsThinking" /> 思考</label>
            <label><input type="checkbox" v-model="editingModel.isDefault" /> 设为默认</label>
          </div>
          <div class="model-actions">
            <button type="submit" class="mini-btn accent" :disabled="savingModel">
              {{ savingModel ? '保存中…' : '保存' }}
            </button>
            <button type="button" class="mini-btn" @click="editingModel = null">取消</button>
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
              <div class="model-name">{{ m.displayName }}</div>
              <span v-if="m.isDefault" class="badge primary">默认</span>
            </div>
            <div class="model-meta">
              <code>{{ m.modelName }}</code>
            </div>
            <div class="model-tags">
              <span class="badge" :class="m.apiKeyConfigured ? 'ok' : 'warn'">
                {{ m.apiKeyConfigured ? (m.apiKeyMasked ? `就绪 ${m.apiKeyMasked}` : '就绪') : '未配 Key' }}
              </span>
              <span v-if="m.supportsVision" class="badge">视觉</span>
              <span v-if="m.supportsThinking" class="badge">思考</span>
            </div>
            <div class="model-actions">
              <button
                class="mini-btn"
                :disabled="m.isDefault"
                @click="handleSetDefault(m.id)"
              >
                {{ m.isDefault ? '当前默认' : '设为默认' }}
              </button>
              <button
                class="mini-btn accent"
                :disabled="probingId === m.id"
                @click="handleProbe(m.id)"
              >
                {{ probingId === m.id ? '测速中…' : '测速' }}
              </button>
              <button class="mini-btn" @click="openEditModel(m)">编辑</button>
              <button
                v-if="!m.isDefault"
                class="mini-btn danger"
                @click="handleDeleteModel(m)"
              >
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
      </section>
    </aside>
  </div>
</template>

<style scoped>
.stage {
  position: relative;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  background: #020617;
  font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
}

.map-canvas {
  width: 100%;
  height: 100%;
}

.fab-expand {
  position: absolute;
  top: 16px;
  left: 16px;
  z-index: 20;
  padding: 9px 14px;
  border-radius: 999px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(15, 23, 42, 0.78);
  backdrop-filter: blur(14px);
  color: #f1f5f9;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.glass-panel {
  position: absolute;
  top: 14px;
  left: 14px;
  bottom: 14px;
  width: 390px;
  z-index: 20;
  display: flex;
  flex-direction: column;
  border-radius: 16px;
  border: 1px solid rgba(148, 163, 184, 0.22);
  background: rgba(15, 23, 42, 0.78);
  backdrop-filter: blur(14px);
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
  color: #e2e8f0;
  overflow: hidden;
}

.panel-header {
  padding: 14px 16px 10px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.16);
}

.header-top {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 8px;
}

.panel-header h1 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  letter-spacing: 0.2px;
}

.status-line {
  margin-top: 4px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: #cbd5e1;
  cursor: pointer;
}

.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
}

.dot.ok {
  background: #22c55e;
  box-shadow: 0 0 8px rgba(34, 197, 94, 0.7);
}

.dot.err {
  background: #ef4444;
}

.icon-btn {
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  background: rgba(30, 41, 59, 0.65);
  color: #cbd5e1;
  font-size: 12px;
  cursor: pointer;
}

.tabs {
  margin-top: 10px;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  padding: 3px;
  background: rgba(2, 6, 23, 0.55);
  border-radius: 10px;
}

.tabs button {
  padding: 6px 0;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: #94a3b8;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.tabs button.active {
  background: rgba(14, 165, 233, 0.25);
  color: #f8fafc;
  box-shadow: inset 0 0 0 1px rgba(56, 189, 248, 0.5);
}

.tab-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.toolbar {
  display: flex;
  gap: 6px;
  padding: 6px 14px 4px;
}

.session-bar {
  display: flex;
  gap: 6px;
  padding: 10px 14px 4px;
  align-items: center;
}

.session-select {
  flex: 1;
  min-width: 0;
  padding: 5px 8px;
  border-radius: 7px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  background: rgba(2, 6, 23, 0.72);
  color: #f1f5f9;
  font-size: 12px;
  outline: none;
}

.msg-footer {
  margin-top: 6px;
  display: flex;
  justify-content: flex-end;
}

.rollback-btn {
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid rgba(148, 163, 184, 0.24);
  background: rgba(15, 23, 42, 0.65);
  color: #94a3b8;
  font-size: 10px;
  cursor: pointer;
}

.rollback-btn:hover:not(:disabled) {
  color: #bae6fd;
  border-color: rgba(56, 189, 248, 0.45);
}

.quick-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 6px 14px 10px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.14);
}

.chip {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid rgba(56, 189, 248, 0.35);
  background: rgba(14, 165, 233, 0.12);
  color: #bae6fd;
  font-size: 11px;
  cursor: pointer;
}

.chip:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.mini-btn {
  padding: 4px 10px;
  border-radius: 7px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  background: rgba(30, 41, 59, 0.7);
  color: #e2e8f0;
  font-size: 11px;
  cursor: pointer;
}

.mini-btn.accent {
  border-color: rgba(56, 189, 248, 0.45);
  background: rgba(2, 132, 199, 0.3);
  color: #e0f2fe;
}

.mini-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.messages {
  flex: 1;
  overflow-y: auto;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.msg {
  padding: 10px 12px;
  border-radius: 12px;
  font-size: 13px;
  line-height: 1.55;
  white-space: pre-wrap;
}

.msg.user {
  align-self: flex-end;
  max-width: 85%;
  background: linear-gradient(135deg, #2563eb, #0284c7);
  color: #fff;
}

.msg.ai {
  align-self: flex-start;
  max-width: 96%;
  background: rgba(30, 41, 59, 0.78);
  border: 1px solid rgba(148, 163, 184, 0.16);
}

.steps-box {
  margin-bottom: 8px;
  padding: 6px 8px;
  border-radius: 8px;
  background: rgba(2, 6, 23, 0.55);
  border: 1px solid rgba(148, 163, 184, 0.18);
  font-size: 11px;
}

.steps-box summary {
  cursor: pointer;
  color: #94a3b8;
  user-select: none;
}

.steps-list {
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.step-item {
  color: #94a3b8;
  word-break: break-word;
}

.step-item.tool_call {
  color: #facc15;
}

.step-item.tool_result {
  color: #4ade80;
}

.step-item.final {
  color: #38bdf8;
}

.step-item.error {
  color: #f87171;
}

.msg-json {
  margin: 6px 0 0;
  padding: 6px 8px;
  border-radius: 6px;
  background: #020617;
  color: #38bdf8;
  font-size: 10px;
  overflow-x: auto;
  white-space: pre;
}

.input-bar {
  display: flex;
  gap: 8px;
  padding: 10px 12px 12px;
  border-top: 1px solid rgba(148, 163, 184, 0.16);
  background: rgba(2, 6, 23, 0.45);
}

.input-bar input {
  flex: 1;
  min-width: 0;
  padding: 9px 11px;
  border-radius: 9px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  background: rgba(15, 23, 42, 0.85);
  color: #f8fafc;
  font-size: 13px;
  outline: none;
}

.input-bar input:focus {
  border-color: #38bdf8;
}

.input-bar button {
  padding: 0 14px;
  border: none;
  border-radius: 9px;
  background: #0ea5e9;
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.input-bar button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.models-body {
  overflow-y: auto;
  padding: 12px 14px 16px;
  gap: 12px;
}

.models-toolbar {
  display: flex;
  gap: 6px;
}

.mini-btn.danger {
  border-color: rgba(248, 113, 113, 0.45);
  background: rgba(239, 68, 68, 0.14);
  color: #fecaca;
}

.model-form {
  padding: 10px 12px;
  border-radius: 11px;
  background: rgba(2, 6, 23, 0.72);
  border: 1px solid rgba(56, 189, 248, 0.4);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.form-title {
  font-size: 12px;
  font-weight: 700;
  color: #bae6fd;
}

.model-form input,
.model-form select {
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  background: rgba(15, 23, 42, 0.9);
  color: #f8fafc;
  font-size: 12px;
  outline: none;
}

.model-form input:disabled {
  opacity: 0.6;
}

.form-row {
  display: grid;
  grid-template-columns: 92px 1fr;
  gap: 6px;
}

.form-checks {
  display: flex;
  gap: 12px;
  font-size: 11px;
  color: #cbd5e1;
}

.form-checks label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}

.error-banner {
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(239, 68, 68, 0.16);
  border: 1px solid rgba(248, 113, 113, 0.45);
  color: #fecaca;
  font-size: 12px;
}

.role-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.role-title {
  font-size: 11px;
  font-weight: 700;
  color: #7dd3fc;
  letter-spacing: 0.4px;
}

.empty-hint {
  font-size: 11px;
  color: #64748b;
}

.model-card {
  padding: 10px 12px;
  border-radius: 11px;
  background: rgba(30, 41, 59, 0.65);
  border: 1px solid rgba(148, 163, 184, 0.18);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.model-card.default {
  border-color: rgba(56, 189, 248, 0.55);
  background: rgba(14, 165, 233, 0.1);
}

.model-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
}

.model-name {
  font-size: 13px;
  font-weight: 600;
}

.model-meta code {
  font-size: 11px;
  color: #94a3b8;
}

.model-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.badge {
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10px;
  background: rgba(148, 163, 184, 0.16);
  color: #cbd5e1;
}

.badge.primary {
  background: rgba(14, 165, 233, 0.35);
  color: #e0f2fe;
}

.badge.ok {
  background: rgba(34, 197, 94, 0.2);
  color: #86efac;
}

.badge.warn {
  background: rgba(250, 204, 21, 0.2);
  color: #fde047;
}

.model-actions {
  display: flex;
  gap: 6px;
  margin-top: 2px;
}

.probe-result {
  font-size: 11px;
  line-height: 1.4;
  word-break: break-word;
}

.probe-result.ok {
  color: #4ade80;
}

.probe-result.err {
  color: #f87171;
}
</style>
