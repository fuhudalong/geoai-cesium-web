<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'
import { Bubble, Thinking, XSender } from 'vue-element-plus-x'
import type { AgentEvent, ChatItem } from '../types/geo'

const props = defineProps<{
  sessionTitle: string
  messages: ChatItem[]
  isLoading: boolean
}>()

const emit = defineEmits<{
  (e: 'send', text: string): void
  (e: 'rollback', seq: number): void
  (e: 'resetView'): void
  (e: 'clearMarkers'): void
}>()

const QUICK_PROMPTS = [
  { label: '🌃 暗黑故宫', text: '把底图换成 Carto 暗黑底图，查一下北京故宫坐标并飞过去打个青色标注' },
  { label: '📐 京沪测距', text: '标出北京故宫和上海东方明珠，连一条青色线，算一下直线距离，拉远看清全貌' },
  { label: '🗺️ 电子路网', text: '把底图切换为高德电子街道图，并飞到杭州西湖' },
  { label: '🏔️ 地形瓦片', text: '把底图切换为自定义瓦片 https://a.tile.opentopomap.org/{z}/{x}/{y}.png' },
]

const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
})

const scrollContainerRef = ref<HTMLElement | null>(null)
const senderRef = ref<InstanceType<typeof XSender> | null>(null)

function renderMarkdown(raw: string): string {
  if (!raw) return ''
  return DOMPurify.sanitize(md.render(raw))
}

function extractThinkingText(steps?: AgentEvent[]): string {
  if (!steps?.length) return ''
  return steps
    .filter((s) => s.type === 'thinking' && s.result)
    .map((s) => (s.step ? `[第 ${s.step} 步] ${s.result}` : s.result))
    .join('\n\n')
}

function extractToolEvents(steps?: AgentEvent[]): AgentEvent[] {
  if (!steps?.length) return []
  return steps.filter(
    (s) => s.type === 'tool_call' || s.type === 'tool_result' || s.type === 'error',
  )
}

function thinkingStatus(item: ChatItem, idx: number): 'thinking' | 'end' | 'error' {
  const hasErr = item.agentSteps?.some((s) => s.type === 'error')
  if (hasErr) return 'error'
  if (props.isLoading && idx === props.messages.length - 1 && !item.text) {
    return 'thinking'
  }
  return 'end'
}

function handleSenderSubmit() {
  if (props.isLoading || !senderRef.value) return
  const val = senderRef.value.getModelValue()
  const text = (val?.text ?? '').trim()
  if (!text) return
  senderRef.value.onClear()
  emit('send', text)
}

function handleQuickSend(text: string) {
  if (props.isLoading) return
  emit('send', text)
}

watch(
  () => [props.messages.length, props.messages[props.messages.length - 1]?.text, props.messages[props.messages.length - 1]?.agentSteps?.length],
  async () => {
    await nextTick()
    if (scrollContainerRef.value) {
      scrollContainerRef.value.scrollTop = scrollContainerRef.value.scrollHeight
    }
  },
)
</script>

<template>
  <div class="chat-shell">
    <header class="pane-header">
      <h2 class="pane-title" :title="sessionTitle">{{ sessionTitle }}</h2>
      <div class="pane-actions">
        <el-button size="small" text @click="emit('resetView')">复位视角</el-button>
        <el-button size="small" text @click="emit('clearMarkers')">清空标绘</el-button>
      </div>
    </header>

    <div ref="scrollContainerRef" class="messages-scroll">
      <div v-for="(item, idx) in messages" :key="idx" class="bubble-row">
        <Bubble
          :placement="item.role === 'user' ? 'end' : 'start'"
          :variant="item.role === 'user' ? 'filled' : 'borderless'"
          shape="corner"
          max-width="100%"
          :loading="item.role === 'ai' && isLoading && idx === messages.length - 1 && !item.text && !extractThinkingText(item.agentSteps)"
        >
          <template v-if="item.role === 'ai'" #header>
            <!-- 1. 原生 Thinking 折叠思考过程（Element-Plus-X） -->
            <Thinking
              v-if="extractThinkingText(item.agentSteps)"
              :content="extractThinkingText(item.agentSteps)"
              :status="thinkingStatus(item, idx)"
              :model-value="isLoading && idx === messages.length - 1"
              max-width="100%"
              background-color="#1e1e26"
              color="#c7d2fe"
              class="thinking-card"
            />

            <!-- 2. 工具调用执行轨迹折叠栏 -->
            <details
              v-if="extractToolEvents(item.agentSteps).length > 0"
              class="tool-trace"
              :open="isLoading && idx === messages.length - 1"
            >
              <summary>
                🔧 工具执行轨迹 ·
                {{ item.agentSteps?.filter((s) => s.type === 'tool_result').length ?? 0 }} 次调用
              </summary>
              <div class="trace-list">
                <div
                  v-for="(ev, sIdx) in extractToolEvents(item.agentSteps)"
                  :key="sIdx"
                  class="trace-item"
                  :class="ev.type"
                >
                  <span v-if="ev.type === 'tool_call'">▶ {{ ev.tool }}({{ ev.args }})</span>
                  <span v-else-if="ev.type === 'tool_result'">
                    ✅ {{ ev.tool }}（{{ ev.durationMs }}ms）{{ ev.result }}
                  </span>
                  <span v-else-if="ev.type === 'error'">❌ {{ ev.result }}</span>
                </div>
              </div>
              <pre v-if="item.rawActions && item.rawActions.length > 0" class="raw-json">{{
                JSON.stringify(item.rawActions, null, 2)
              }}</pre>
            </details>
          </template>

          <template #content>
            <div v-if="item.role === 'user'" class="user-text">{{ item.text }}</div>
            <div
              v-else
              class="md-body"
              v-html="renderMarkdown(item.text || (isLoading && idx === messages.length - 1 ? '思考与执行中…' : ''))"
            />
          </template>

          <template v-if="item.role === 'ai' && item.seq != null" #footer>
            <el-button
              size="small"
              link
              type="info"
              :disabled="isLoading"
              @click="emit('rollback', item.seq)"
            >
              ↺ 撤回到此步 (seq {{ item.seq }})
            </el-button>
          </template>
        </Bubble>
      </div>
    </div>

    <div class="composer-area">
      <div class="quick-chips">
        <el-tag
          v-for="(q, idx) in QUICK_PROMPTS"
          :key="idx"
          size="small"
          effect="plain"
          type="info"
          class="quick-tag"
          @click="handleQuickSend(q.text)"
        >
          {{ q.label }}
        </el-tag>
      </div>

      <XSender
        ref="senderRef"
        variant="updown"
        submit-type="enter"
        :loading="isLoading"
        :disabled="isLoading"
        placeholder="给 GeoAI 发指令（Enter 发送，Shift+Enter 换行），例如：换暗黑底图并飞往故宫…"
        @submit="handleSenderSubmit"
      />
    </div>
  </div>
</template>

<style scoped>
.chat-shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.pane-header {
  height: 48px;
  padding: 0 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid #2a2a2e;
  flex-shrink: 0;
}

.pane-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: #f4f4f5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 220px;
}

.pane-actions {
  display: flex;
  gap: 2px;
}

.messages-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.bubble-row {
  width: 100%;
}

.thinking-card {
  margin-bottom: 8px;
}

.tool-trace {
  margin-bottom: 8px;
  padding: 6px 10px;
  border-radius: 8px;
  background: #1b1b20;
  border: 1px solid #2e2e36;
  font-size: 11.5px;
}

.tool-trace summary {
  cursor: pointer;
  color: #a1a1aa;
  user-select: none;
}

.trace-list {
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.trace-item {
  word-break: break-word;
  line-height: 1.45;
}

.trace-item.tool_call {
  color: #fbbf24;
}

.trace-item.tool_result {
  color: #4ade80;
}

.trace-item.error {
  color: #f87171;
}

.raw-json {
  margin: 6px 0 0;
  padding: 6px 8px;
  border-radius: 6px;
  background: #111115;
  color: #7dd3fc;
  font-size: 10.5px;
  overflow-x: auto;
  max-height: 180px;
}

.user-text {
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 13.5px;
  line-height: 1.55;
}

/* Markdown 渲染精致排版 */
.md-body {
  font-size: 13.5px;
  line-height: 1.65;
  color: #e4e4e7;
  word-break: break-word;
}

.md-body :deep(p) {
  margin: 0 0 8px;
}

.md-body :deep(p:last-child) {
  margin-bottom: 0;
}

.md-body :deep(h1),
.md-body :deep(h2),
.md-body :deep(h3) {
  margin: 10px 0 6px;
  font-size: 14px;
  font-weight: 600;
  color: #fafafa;
}

.md-body :deep(ul),
.md-body :deep(ol) {
  margin: 4px 0 8px;
  padding-left: 18px;
}

.md-body :deep(code) {
  padding: 1px 5px;
  border-radius: 4px;
  background: #27272a;
  color: #93c5fd;
  font-size: 12px;
  font-family: Consolas, 'JetBrains Mono', monospace;
}

.md-body :deep(pre) {
  margin: 8px 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: #121216;
  border: 1px solid #2b2b33;
  overflow-x: auto;
}

.md-body :deep(pre code) {
  padding: 0;
  background: transparent;
  color: #cbd5e1;
}

.composer-area {
  padding: 10px 12px 12px;
  border-top: 1px solid #2a2a2e;
  background: #1c1c20;
  flex-shrink: 0;
}

.quick-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}

.quick-tag {
  cursor: pointer;
  transition: opacity 0.15s;
}

.quick-tag:hover {
  opacity: 0.85;
}
</style>
