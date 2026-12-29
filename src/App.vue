<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { theme } from 'ant-design-vue'
import type * as Cesium from 'cesium'
import {
  deleteSessionApi,
  fetchAiHealth,
  fetchKbCollections,
  fetchModels,
  fetchSessionDetail,
  fetchSessions,
  rollbackSession,
  streamGeoAgent,
  submitClientToolResult,
  submitUiScenePatch,
} from './api/geoApi'
import {
  applyScenePatch,
  applyScenePatches,
  captureMapScreenshot,
  createMapViewer,
  destroyMapViewer,
  getLiveCameraInfo,
  resetScene,
  resetView,
  subscribeSceneNodes,
  syncSceneNodes,
} from './map/cesiumViewer'
import ChatPane from './components/ChatPane.vue'
import KnowledgeBasePane from './components/KnowledgeBasePane.vue'
import LayerPanel from './components/LayerPanel.vue'
import ModelConfigPane from './components/ModelConfigPane.vue'
import type {
  AiHealthInfo,
  ChatItem,
  HistoryEventView,
  KbCollectionView,
  ModelEndpointView,
  SceneNode,
  ScenePatch,
  SessionDetailView,
  SessionView,
  ThinkingLevel,
} from './types/geo'

/**
 * 铁律：Cesium.Viewer 绝不放进 Vue 的 ref()/reactive()，仅作普通模块变量保存！
 */
let viewer: Cesium.Viewer | null = null
let activeAbortController: AbortController | null = null
let unsubscribeSceneNodes: (() => void) | null = null

const WELCOME_MSG: ChatItem = {
  role: 'ai',
  isWelcome: true,
  text: '你好！我是 **GeoAI 空间智能体**。\n\n你可以直接让我：\n- 查询任意地点精确坐标并飞过去打点\n- 按图层（如红方/蓝方/地标层）分组标绘点线面、军事态势军标，并随时显隐或调透明度\n- 切换内置底图（高德/OSM/Carto暗黑/天地图）或自定义 XYZ 瓦片 URL',
}

const mapContainerRef = ref<HTMLElement | null>(null)
const sceneNodes = ref<SceneNode[]>([])
const sidebarCollapsed = ref(false)
const centerView = ref<'chat' | 'models' | 'kb'>('chat')

const health = ref<AiHealthInfo | null>(null)
const healthError = ref<string | null>(null)
const sessions = ref<SessionView[]>([])
const currentSessionId = ref<string>('')
const isLoading = ref(false)
const messages = ref<ChatItem[]>([{ ...WELCOME_MSG }])
const models = ref<ModelEndpointView[]>([])
const knowledgeBases = ref<KbCollectionView[]>([])
const selectedKbIds = ref<string[]>([])
// 当前任务选用的模型端点 ID 与思考深度档位（高中低）
const selectedModelId = ref<string>('')
const thinkingLevel = ref<ThinkingLevel>('medium')

const currentSessionTitle = computed(() => {
  const found = sessions.value.find((s) => s.sessionId === currentSessionId.value)
  return found ? found.title : '新对话'
})

const activeSmartModel = computed(() => {
  const chosen = models.value.find((m) => m.id === selectedModelId.value && m.enabled)
  if (chosen) return chosen.modelName
  const smart = models.value.find(
    (m) => m.role === 'SMART' && m.isDefault && m.enabled && m.apiKeyConfigured,
  )
  return smart ? smart.modelName : health.value?.model ?? '未连接'
})

/**
 * 主对话自动选型：严格按 SMART(默认) → SMART(任意已就绪) → FAST(默认) → FAST(任意已就绪) 兜底。
 * 绝不自动落到 LOCAL（本地 Ollama 仅允许用户主动从下拉菜单勾选），避免接口按 role 字母序返回时
 * LOCAL 排在 SMART 前面导致误连不可用的本地服务。
 */
function pickAutoChatModel(list: ModelEndpointView[]): ModelEndpointView | undefined {
  return (
    list.find((m) => m.role === 'SMART' && m.isDefault && m.enabled && m.apiKeyConfigured) ??
    list.find((m) => m.role === 'SMART' && m.enabled && m.apiKeyConfigured) ??
    list.find((m) => m.role === 'FAST' && m.isDefault && m.enabled && m.apiKeyConfigured) ??
    list.find((m) => m.role === 'FAST' && m.enabled && m.apiKeyConfigured)
  )
}

function syncSelectedModel(list: ModelEndpointView[], preferredId?: string) {
  // 1. 用户在模型配置页刚把某个可用的 SMART/FAST 模型设为默认（或保存为默认）时，立即联动切换过去
  if (preferredId) {
    const preferred = list.find(
      (m) =>
        m.id === preferredId &&
        m.enabled &&
        m.apiKeyConfigured &&
        (m.role === 'SMART' || m.role === 'FAST'),
    )
    if (preferred) {
      selectedModelId.value = preferred.id
      return
    }
  }
  // 2. 当前选中的模型依然启用且 Key 就绪时，保留用户当前会话选择
  const stillValid = list.some(
    (m) =>
      m.id === selectedModelId.value &&
      m.enabled &&
      m.apiKeyConfigured &&
      m.role !== 'VISION' &&
      m.role !== 'EMBEDDING',
  )
  if (stillValid) return
  // 3. 重新按云端优先级自动选型（绝不自动落到 LOCAL）
  const auto = pickAutoChatModel(list)
  selectedModelId.value = auto ? auto.id : ''
}

onMounted(async () => {
  unsubscribeSceneNodes = subscribeSceneNodes((nodes) => {
    sceneNodes.value = nodes
  })
  if (mapContainerRef.value) {
    viewer = createMapViewer(mapContainerRef.value)
  }
  await Promise.all([refreshHealth(), refreshModels(), refreshKnowledgeBases(), initSessions()])
})

onBeforeUnmount(() => {
  activeAbortController?.abort()
  activeAbortController = null
  unsubscribeSceneNodes?.()
  unsubscribeSceneNodes = null
  destroyMapViewer(viewer)
  viewer = null
})

function buildMessagesFromHistory(events: HistoryEventView[]): ChatItem[] {
  if (!events.length) return [{ ...WELCOME_MSG }]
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
        patches: null,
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
        patches: null,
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
        patches: null,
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
  return list.length ? list : [{ ...WELCOME_MSG }]
}

function applySessionDetail(detail: SessionDetailView) {
  currentSessionId.value = detail.session.sessionId
  messages.value = buildMessagesFromHistory(detail.events)
  if (viewer) {
    syncSceneNodes(viewer, detail.sceneNodes ?? [], false)
  }
}

function generateSessionId(): string {
  const raw =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2, 10)
  return `s-${raw.slice(0, 8)}`
}

function enterDraftSession() {
  currentSessionId.value = ''
  messages.value = [{ ...WELCOME_MSG }]
  if (viewer) {
    resetScene(viewer)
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
    syncSelectedModel(models.value)
  } catch (err) {
    console.warn('[GeoAI] 加载模型列表失败:', err)
  }
}

async function refreshKnowledgeBases() {
  try {
    knowledgeBases.value = await fetchKbCollections()
    selectedKbIds.value = selectedKbIds.value.filter((id) =>
      knowledgeBases.value.some((kb) => kb.id === id),
    )
  } catch (err) {
    console.warn('[GeoAI] 获取知识库列表失败:', err)
  }
}

async function toggleModelsView() {
  centerView.value = centerView.value === 'models' ? 'chat' : 'models'
  if (centerView.value === 'models') {
    await refreshModels()
  }
}

async function toggleKbView() {
  centerView.value = centerView.value === 'kb' ? 'chat' : 'kb'
  if (centerView.value === 'kb') {
    await refreshKnowledgeBases()
  }
}

function handleCancelStream() {
  if (activeAbortController) {
    activeAbortController.abort()
    activeAbortController = null
  }
}

async function handleSend(text: string) {
  if (!text || isLoading.value) return

  if (messages.value.length === 1 && messages.value[0].isWelcome) {
    messages.value = []
  }

  messages.value.push({ role: 'user', text })
  isLoading.value = true

  const aiMsg: ChatItem = { role: 'ai', text: '', agentSteps: [], rawPatches: [] }
  messages.value.push(aiMsg)
  const reactiveMsg = messages.value[messages.value.length - 1]

  const controller = new AbortController()
  activeAbortController = controller

  try {
    if (!currentSessionId.value) {
      currentSessionId.value = generateSessionId()
    }
    await streamGeoAgent(
      currentSessionId.value,
      text,
      (ev) => {
        const evAgent = ev.agent ?? 'main'
        if (ev.type === 'thinking_delta') {
          const chunk = ev.result ?? ''
          if (!chunk) return
          const existing = [...reactiveMsg.agentSteps!]
            .reverse()
            .find((s) => s.type === 'thinking' && s.step === ev.step && (s.agent ?? 'main') === evAgent)
          if (existing) {
            existing.result = (existing.result ?? '') + chunk
          } else {
            reactiveMsg.agentSteps!.push({ ...ev, type: 'thinking', result: chunk, agent: evAgent })
          }
          return
        }

        if (ev.type === 'thinking') {
          const existing = [...reactiveMsg.agentSteps!]
            .reverse()
            .find((s) => s.type === 'thinking' && s.step === ev.step && (s.agent ?? 'main') === evAgent)
          if (existing) {
            existing.result = ev.result ?? existing.result
            existing.durationMs = ev.durationMs
          } else {
            reactiveMsg.agentSteps!.push({ ...ev, agent: evAgent })
          }
          if (ev.tool === 'pre_tool' && evAgent === 'main') {
            reactiveMsg.text = ''
          }
          return
        }

        if (ev.type === 'text_delta') {
          // 子智能体的内部收尾文本不直接覆盖主气泡正文（它的验收结论会作为父工具 tool_result 返回）
          if (evAgent !== 'main') return
          reactiveMsg.text += ev.reply ?? ''
          return
        }

        // 初代客户端双向工具请求：执行本地 Cesium 操作并立即 POST 回传唤醒后端挂起线程
        if (ev.type === 'client_tool_request') {
          void handleClientToolRequest(currentSessionId.value, ev.tool, ev.args)
          return
        }

        // 动态任务进度清单（每次全量覆盖 steps，无需增量 diff）
        if (ev.type === 'plan_update' && ev.result) {
          try {
            reactiveMsg.planSteps = JSON.parse(ev.result)
          } catch (err) {
            console.warn('[GeoAI] 解析 plan_update 失败:', ev.result, err)
          }
          return
        }

        reactiveMsg.agentSteps!.push(ev)
        if (ev.type === 'tool_result' && ev.patches && ev.patches.length > 0) {
          reactiveMsg.rawPatches!.push(...ev.patches)
          if (viewer) {
            applyScenePatches(viewer, ev.patches)
          }
        } else if (ev.type === 'final') {
          reactiveMsg.text = ev.reply ?? reactiveMsg.text
          reactiveMsg.seq = ev.seq
          // 收口任务进度清单：若模型在最后一步直接输出最终结论而未多耗一轮调 updatePlan，自动将进行中/待办步骤标为已完成
          if (reactiveMsg.planSteps?.length) {
            reactiveMsg.planSteps = reactiveMsg.planSteps.map((s) =>
              s.status === 'in_progress' || s.status === 'pending' ? { ...s, status: 'done' } : s,
            )
          }
        } else if (ev.type === 'error') {
          reactiveMsg.text = `执行异常：${ev.result ?? '未知错误'}`
          if (reactiveMsg.planSteps?.length) {
            reactiveMsg.planSteps = reactiveMsg.planSteps.map((s) =>
              s.status === 'in_progress' ? { ...s, status: 'failed' } : s,
            )
          }
        }
      },
      controller.signal,
      {
        modelEndpointId: selectedModelId.value || undefined,
        thinkingLevel: thinkingLevel.value,
        kbIds: selectedKbIds.value,
      },
    )
    sessions.value = await fetchSessions()
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      reactiveMsg.text = reactiveMsg.text
        ? `${reactiveMsg.text}\n\n*(已手动停止生成)*`
        : '已手动停止生成。'
      if (reactiveMsg.planSteps?.length) {
        reactiveMsg.planSteps = reactiveMsg.planSteps.map((s) =>
          s.status === 'in_progress' ? { ...s, status: 'failed' } : s,
        )
      }
      sessions.value = await fetchSessions().catch(() => sessions.value)
    } else {
      const errMsg = err instanceof Error ? err.message : String(err)
      reactiveMsg.text = `请求失败：${errMsg}`
      if (reactiveMsg.planSteps?.length) {
        reactiveMsg.planSteps = reactiveMsg.planSteps.map((s) =>
          s.status === 'in_progress' ? { ...s, status: 'failed' } : s,
        )
      }
    }
  } finally {
    if (activeAbortController === controller) {
      activeAbortController = null
    }
    isLoading.value = false
  }
}

async function handleClientToolRequest(
  sessionId: string,
  toolName: string | null,
  argsJson: string | null,
) {
  if (!argsJson || !toolName) return
  let envelope: { runId?: string; callId?: string; params?: Record<string, unknown> }
  try {
    envelope = JSON.parse(argsJson)
  } catch (err) {
    console.warn('[GeoAI] 无法解析 client_tool_request 参数:', argsJson, err)
    return
  }
  const runId = envelope.runId
  const callId = envelope.callId
  if (!runId || !callId) return

  let payload: Record<string, unknown>
  if (!viewer || viewer.isDestroyed()) {
    payload = { ok: false, error: 'Cesium 地球尚未就绪' }
  } else if (toolName === 'inspectLiveCamera') {
    payload = getLiveCameraInfo(viewer)
  } else if (toolName === 'inspectMapScreenshot') {
    payload = captureMapScreenshot(viewer)
  } else {
    payload = { ok: false, error: `前端未实现的客户端工具: ${toolName}` }
  }
  await submitClientToolResult(sessionId, runId, callId, JSON.stringify(payload))
}

function handleLayerPreview(patch: ScenePatch) {
  if (viewer) applyScenePatch(viewer, patch)
}

function handleLayerCommit(patch: ScenePatch) {
  if (viewer) applyScenePatch(viewer, patch)
  if (currentSessionId.value) {
    void submitUiScenePatch(currentSessionId.value, patch)
  }
}

function handleClear() {
  handleLayerCommit({ op: 'CLEAR' })
}

function handleReset() {
  if (viewer) resetView(viewer)
}
</script>

<template>
  <a-config-provider :theme="{ algorithm: theme.darkAlgorithm }">
    <div class="workspace">
      <!-- 1. 左侧会话边栏 -->
      <aside class="sidebar" :class="{ collapsed: sidebarCollapsed }">
        <div class="sidebar-top">
          <span v-if="!sidebarCollapsed" class="brand">🌍 GeoAI</span>
          <a-button size="small" type="text" @click="sidebarCollapsed = !sidebarCollapsed">
            {{ sidebarCollapsed ? '»' : '«' }}
          </a-button>
        </div>

        <template v-if="!sidebarCollapsed">
          <div class="new-btn-wrap">
            <a-button
              type="primary"
              block
              :disabled="isLoading"
              @click="handleCreateSession"
            >
              ＋ 新建对话
            </a-button>
          </div>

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
              <a-popconfirm
                title="确定删除该历史对话？"
                ok-text="删除"
                cancel-text="取消"
                placement="right"
                @confirm="handleDeleteSession(s.sessionId)"
              >
                <button
                  class="session-del"
                  title="删除会话"
                  :disabled="isLoading"
                  @click.stop
                >
                  ×
                </button>
              </a-popconfirm>
            </div>
          </div>

          <div class="sidebar-footer">
            <div class="footer-btn-row">
              <a-button
                size="small"
                :type="centerView === 'models' ? 'primary' : 'default'"
                style="flex: 1"
                @click="toggleModelsView"
              >
                ⚙ 模型
              </a-button>
              <a-button
                size="small"
                :type="centerView === 'kb' ? 'primary' : 'default'"
                style="flex: 1"
                @click="toggleKbView"
              >
                📚 知识库
              </a-button>
            </div>
            <div class="footer-status" @click="refreshHealth" title="点击刷新后端状态">
              <span class="dot" :class="health ? 'ok' : 'err'"></span>
              <span class="status-text">{{ health ? activeSmartModel : (healthError ?? '未连接') }}</span>
            </div>
          </div>
        </template>

        <div v-else class="sidebar-mini">
          <a-button
            size="small"
            type="text"
            title="新建对话"
            :disabled="isLoading"
            @click="handleCreateSession"
          >
            ＋
          </a-button>
          <div class="sidebar-mini-bottom">
            <a-button
              size="small"
              :type="centerView === 'kb' ? 'primary' : 'text'"
              title="知识库配置"
              @click="toggleKbView"
            >
              📚
            </a-button>
            <a-button
              size="small"
              :type="centerView === 'models' ? 'primary' : 'text'"
              title="模型配置"
              @click="toggleModelsView"
            >
              ⚙
            </a-button>
            <div
              class="mini-status"
              :title="health ? `已连接：${activeSmartModel}（点击刷新）` : `${healthError ?? '未连接'}（点击刷新）`"
              @click="refreshHealth"
            >
              <span class="dot" :class="health ? 'ok' : 'err'"></span>
            </div>
          </div>
        </div>
      </aside>

      <!-- 2. 中间栏：Ant Design X Vue 对话面板 / 模型路由配置面板 -->
      <section class="center-pane">
        <ChatPane
          v-if="centerView === 'chat'"
          :session-title="currentSessionTitle"
          :messages="messages"
          :is-loading="isLoading"
          :models="models"
          :selected-model-id="selectedModelId"
          :thinking-level="thinkingLevel"
          :knowledge-bases="knowledgeBases"
          :selected-kb-ids="selectedKbIds"
          @update:selected-model-id="selectedModelId = $event"
          @update:thinking-level="thinkingLevel = $event"
          @update:selected-kb-ids="selectedKbIds = $event"
          @send="handleSend"
          @cancel="handleCancelStream"
          @rollback="handleRollback"
          @reset-view="handleReset"
          @clear-markers="handleClear"
        />
        <KnowledgeBasePane
          v-else-if="centerView === 'kb'"
          :collections="knowledgeBases"
          @update:collections="knowledgeBases = $event"
          @back="centerView = 'chat'"
        />
        <ModelConfigPane
          v-else
          :models="models"
          @update:models="(next, preferredId) => { models = next; syncSelectedModel(next, preferredId) }"
          @back="centerView = 'chat'"
          @health-refresh="refreshHealth"
        />
      </section>

      <!-- 3. 右侧：干净无遮挡的 Cesium 三维地球 + 浮动 GIS 图层管理面板 -->
      <main class="map-pane">
        <div ref="mapContainerRef" class="cesium-host"></div>
        <LayerPanel
          :nodes="sceneNodes"
          @preview="handleLayerPreview"
          @commit="handleLayerCommit"
        />
      </main>
    </div>
  </a-config-provider>
</template>

<style scoped>
.workspace {
  display: flex;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  background: #141417;
  color: #e4e4e7;
}

.sidebar {
  width: 224px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: #141417;
  border-right: 1px solid #2a2a2e;
  transition: width 0.18s ease;
}

.sidebar.collapsed {
  width: 46px;
}

.sidebar-top {
  height: 48px;
  padding: 0 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid #2a2a2e;
}

.brand {
  font-size: 14px;
  font-weight: 700;
  color: #fafafa;
}

.new-btn-wrap {
  padding: 10px 10px 6px;
}

.session-list {
  flex: 1;
  overflow-y: auto;
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.section-label {
  padding: 4px 6px;
  font-size: 11px;
  color: #71717a;
}

.session-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 8px 9px;
  border-radius: 7px;
  font-size: 12.5px;
  color: #d4d4d8;
  cursor: pointer;
}

.session-item:hover {
  background: #232329;
}

.session-item.active {
  background: #2b2b34;
  color: #ffffff;
}

.session-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-del {
  opacity: 0;
  border: none;
  background: transparent;
  color: #a1a1aa;
  cursor: pointer;
  font-size: 14px;
  padding: 0 3px;
}

.session-item:hover .session-del {
  opacity: 1;
}

.session-del:hover {
  color: #f87171;
}

.sidebar-footer {
  padding: 10px;
  border-top: 1px solid #2a2a2e;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sidebar-mini {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0 12px;
}

.sidebar-mini-bottom {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.mini-status {
  padding: 4px;
  cursor: pointer;
}

.footer-status {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: #a1a1aa;
  cursor: pointer;
  overflow: hidden;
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

.center-pane {
  width: 440px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: #18181c;
  border-right: 1px solid #2a2a2e;
  min-height: 0;
}

.footer-btn-row {
  display: flex;
  gap: 6px;
}

.map-pane {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 100%;
}

.cesium-host {
  width: 100%;
  height: 100%;
}
</style>
