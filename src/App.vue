<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type * as Cesium from 'cesium'
import { fetchAiHealth, streamAiChat, streamGeoAgent } from './api/geoApi'
import {
  clearMarkers,
  createMapViewer,
  executeMapActions,
  resetView,
} from './map/cesiumViewer'
import type { AiHealthInfo, ChatItem } from './types/geo'

/**
 * 页面主数据流：
 * 模式 A（geo 地图指挥）：输入 → POST /api/geo/command → 拿到 MapAction JSON → Cesium 执行动作
 * 模式 B（chat 流式问答）：输入 → POST /api/ai/chat/stream → SSE 逐字回调 → 左侧打字机显示
 */

const mapContainerRef = ref<HTMLDivElement | null>(null)
// Cesium Viewer 必须用普通变量，绝不放进 Vue 的 ref() 里
let viewer: Cesium.Viewer | null = null

const mode = ref<'geo' | 'chat'>('geo')
const health = ref<AiHealthInfo | null>(null)
const healthError = ref<string | null>(null)

const inputText = ref('标出北京故宫和上海东方明珠，连一条青色线，算一下直线距离，把视角拉到能看清整条线')
const isLoading = ref(false)
const messages = ref<ChatItem[]>([
  {
    role: 'ai',
    text: '你好！现在【地图指挥】已升级为 W2 多工具 Agent：一句话可自主连续调用标点、画线、测距、飞行等多个工具。',
  },
])

onMounted(async () => {
  if (mapContainerRef.value) {
    viewer = createMapViewer(mapContainerRef.value)
  }
  await refreshHealth()
})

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

function switchMode(nextMode: 'geo' | 'chat') {
  mode.value = nextMode
  inputText.value =
    nextMode === 'geo'
      ? '标出北京故宫和上海东方明珠，连一条青色线，算一下直线距离，把视角拉到能看清整条线'
      : '用 3 句话解释 Spring AI 的 ChatClient 和 Advisor 是怎么配合的'
}

async function handleSend() {
  const text = inputText.value.trim()
  if (!text || isLoading.value) return

  messages.value.push({ role: 'user', text })
  inputText.value = ''
  isLoading.value = true

  try {
    if (mode.value === 'geo') {
      // 显式 Agent 循环：先插入空气泡，边收 SSE 步骤事件边实时在地球上执行动作
      const aiMsg: ChatItem = { role: 'ai', text: '', agentSteps: [], rawActions: [] }
      messages.value.push(aiMsg)
      const reactiveMsg = messages.value[messages.value.length - 1]

      await streamGeoAgent('geo-agent-session', text, (ev) => {
        reactiveMsg.agentSteps!.push(ev)
        if (ev.type === 'tool_result' && ev.actions && ev.actions.length > 0) {
          reactiveMsg.rawActions!.push(...ev.actions)
          if (viewer) {
            executeMapActions(viewer, ev.actions)
          }
        } else if (ev.type === 'final') {
          reactiveMsg.text = ev.reply ?? ''
        } else if (ev.type === 'error') {
          reactiveMsg.text = `Agent 执行异常：${ev.result ?? '未知错误'}`
        }
      })
    } else {
      // 流式问答：先插入一条空消息，再在 onChunk 回调里不断往 .text 上追加字符
      const aiMsg: ChatItem = { role: 'ai', text: '' }
      messages.value.push(aiMsg)
      const reactiveMsg = messages.value[messages.value.length - 1]
      await streamAiChat('w1-stream-session', text, (chunk) => {
        reactiveMsg.text += chunk
      })
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    messages.value.push({
      role: 'ai',
      text: `请求失败：${errMsg}（请按 F12 查看 Network 面板并确认后端 8080 端口已启动）`,
    })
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
  <div class="layout">
    <aside class="panel">
      <header class="panel-header">
        <h1>GeoAI Cesium 学习台</h1>
        <div class="health-badge" @click="refreshHealth" title="点击刷新后端状态">
          <template v-if="health">
            <span class="dot ok"></span>
            <span>{{ health.profile }} · {{ health.model }}</span>
            <span v-if="!health.apiKeyConfigured" class="warn">（未配Key）</span>
          </template>
          <template v-else>
            <span class="dot err"></span>
            <span>后端未连接（{{ healthError ?? '检查8080端口' }}）</span>
          </template>
        </div>
      </header>

      <div class="mode-tabs">
        <button
          :class="{ active: mode === 'geo' }"
          @click="switchMode('geo')"
        >
          地图指挥（JSON）
        </button>
        <button
          :class="{ active: mode === 'chat' }"
          @click="switchMode('chat')"
        >
          流式问答（SSE）
        </button>
      </div>

      <div class="quick-actions">
        <button @click="handleReset">回到中国视角</button>
        <button @click="handleClear">清空标注</button>
      </div>

      <div class="messages">
        <div
          v-for="(item, idx) in messages"
          :key="idx"
          class="msg"
          :class="item.role"
        >
          <div v-if="item.agentSteps && item.agentSteps.length > 0" class="agent-steps">
            <div v-for="(ev, sIdx) in item.agentSteps" :key="sIdx" class="step-item" :class="ev.type">
              <span v-if="ev.type === 'step_start'">⏳ 第 {{ ev.step }}/{{ ev.maxSteps }} 步思考中…</span>
              <span v-else-if="ev.type === 'tool_call'">🔧 调用 <b>{{ ev.tool }}</b> {{ ev.args }}</span>
              <span v-else-if="ev.type === 'tool_result'">
                ✅ {{ ev.tool }}（{{ ev.durationMs }}ms）{{ ev.result }}
              </span>
              <span v-else-if="ev.type === 'final'">🏁 完成（共 {{ ev.step }} 步）</span>
              <span v-else-if="ev.type === 'error'">❌ {{ ev.result }}</span>
            </div>
          </div>
          <div class="msg-text">{{ item.text }}</div>
          <pre v-if="item.rawActions && item.rawActions.length > 0" class="msg-json">{{
            JSON.stringify(item.rawActions, null, 2)
          }}</pre>
          <pre v-else-if="item.rawAction" class="msg-json">{{
            JSON.stringify(item.rawAction, null, 2)
          }}</pre>
        </div>
      </div>

      <form class="input-bar" @submit.prevent="handleSend">
        <input
          v-model="inputText"
          type="text"
          :placeholder="
            mode === 'geo'
              ? '输入地理指令，例如：飞到成都宽窄巷子'
              : '输入任意技术问题，体验 SSE 打字机效果'
          "
        />
        <button type="submit" :disabled="isLoading">
          {{ isLoading ? '执行中...' : '发送' }}
        </button>
      </form>
    </aside>

    <main ref="mapContainerRef" class="map-container"></main>
  </div>
</template>

<style scoped>
.layout {
  display: flex;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  font-family: 'Segoe UI', system-ui, sans-serif;
}

.panel {
  width: 380px;
  display: flex;
  flex-direction: column;
  background: #0f172a;
  color: #e2e8f0;
  border-right: 1px solid #334155;
}

.panel-header {
  padding: 14px 16px;
  border-bottom: 1px solid #334155;
}

.panel-header h1 {
  margin: 0;
  font-size: 17px;
}

.health-badge {
  margin-top: 6px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #cbd5e1;
  cursor: pointer;
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.dot.ok {
  background: #22c55e;
}

.dot.err {
  background: #ef4444;
}

.warn {
  color: #facc15;
}

.mode-tabs {
  display: flex;
  gap: 6px;
  padding: 10px 16px 0;
}

.mode-tabs button {
  flex: 1;
  padding: 7px 10px;
  font-size: 12px;
  border: 1px solid #334155;
  border-radius: 6px;
  background: #1e293b;
  color: #94a3b8;
  cursor: pointer;
}

.mode-tabs button.active {
  background: #0284c7;
  border-color: #38bdf8;
  color: #fff;
  font-weight: 600;
}

.quick-actions {
  display: flex;
  gap: 8px;
  padding: 10px 16px;
  border-bottom: 1px solid #1e293b;
}

.quick-actions button {
  padding: 5px 10px;
  font-size: 12px;
  border: 1px solid #475569;
  border-radius: 6px;
  background: #1e293b;
  color: #e2e8f0;
  cursor: pointer;
}

.messages {
  flex: 1;
  overflow-y: auto;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.msg {
  padding: 10px 12px;
  border-radius: 8px;
  font-size: 13px;
  line-height: 1.55;
  white-space: pre-wrap;
}

.msg.user {
  align-self: flex-end;
  background: #2563eb;
  color: #fff;
  max-width: 85%;
}

.msg.ai {
  align-self: flex-start;
  background: #1e293b;
  color: #e2e8f0;
  max-width: 95%;
}

.msg-json {
  margin: 8px 0 0;
  padding: 8px;
  background: #020617;
  border-radius: 6px;
  font-size: 11px;
  color: #38bdf8;
  overflow-x: auto;
  white-space: pre;
}

.agent-steps {
  margin-bottom: 8px;
  padding: 6px 8px;
  background: #0b1220;
  border: 1px solid #334155;
  border-radius: 6px;
  font-size: 11px;
  line-height: 1.5;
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

.input-bar {
  display: flex;
  gap: 8px;
  padding: 12px;
  border-top: 1px solid #334155;
}

.input-bar input {
  flex: 1;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid #475569;
  background: #020617;
  color: #fff;
  font-size: 13px;
}

.input-bar button {
  padding: 8px 14px;
  border: none;
  border-radius: 6px;
  background: #0ea5e9;
  color: #fff;
  font-weight: 600;
  cursor: pointer;
}

.input-bar button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.map-container {
  flex: 1;
  height: 100%;
  min-width: 0;
}
</style>
