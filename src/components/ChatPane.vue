<script setup lang="ts">
import { h, nextTick, ref, watch } from 'vue'
import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'
import { Bubble, Sender, Think } from 'ant-design-x-vue'
import type { AgentEvent, ChatItem } from '../types/geo'

const props = defineProps<{
  sessionTitle: string
  messages: ChatItem[]
  isLoading: boolean
}>()

const emit = defineEmits<{
  (e: 'send', text: string): void
  (e: 'cancel'): void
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

const inputValue = ref('')
const scrollContainerRef = ref<HTMLElement | null>(null)

function renderMarkdownVNode(content: string) {
  const html = DOMPurify.sanitize(md.render(content || ''))
  return h('div', { class: 'md-body', innerHTML: html })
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

function isThinkingNow(item: ChatItem, idx: number): boolean {
  return props.isLoading && idx === props.messages.length - 1 && !item.text
}

function handleSubmit(message: string) {
  const text = (message || inputValue.value).trim()
  if (!text || props.isLoading) return
  inputValue.value = ''
  emit('send', text)
}

function handleQuickSend(text: string) {
  if (props.isLoading) return
  emit('send', text)
}

watch(
  () => [
    props.messages.length,
    props.messages[props.messages.length - 1]?.text,
    props.messages[props.messages.length - 1]?.agentSteps?.length,
  ],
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
        <a-button size="small" type="text" @click="emit('resetView')">复位视角</a-button>
        <a-button size="small" type="text" @click="emit('clearMarkers')">清空标绘</a-button>
      </div>
    </header>

    <div ref="scrollContainerRef" class="messages-scroll">
      <div v-for="(item, idx) in messages" :key="idx" class="bubble-row">
        <Bubble
          :placement="item.role === 'user' ? 'end' : 'start'"
          :variant="item.role === 'user' ? 'filled' : 'borderless'"
          :loading="item.role === 'ai' && isLoading && idx === messages.length - 1 && !item.text && !extractThinkingText(item.agentSteps)"
          :content="item.text || (isLoading && idx === messages.length - 1 ? '思考与执行中…' : '')"
          :content-render="item.role === 'ai' ? renderMarkdownVNode : undefined"
        >
          <template v-if="item.role === 'ai'" #header>
            <div class="ai-header-stack">
              <!-- 1. Ant Design X Vue 原生 Think 折叠思考卡片 -->
              <Think
                v-if="extractThinkingText(item.agentSteps)"
                :title="isThinkingNow(item, idx) ? '深度思考中…' : '已深度思考'"
                :loading="isThinkingNow(item, idx)"
                :default-expanded="isLoading && idx === messages.length - 1"
                class="think-card"
              >
                <div class="think-text">{{ extractThinkingText(item.agentSteps) }}</div>
              </Think>

              <!-- 2. 工具执行轨迹折叠栏 -->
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
            </div>
          </template>

          <template v-if="item.role === 'ai' && item.seq != null" #footer>
            <a-button
              size="small"
              type="link"
              class="rollback-btn"
              :disabled="isLoading"
              @click="emit('rollback', item.seq)"
            >
              ↺ 撤回到此步 (seq {{ item.seq }})
            </a-button>
          </template>
        </Bubble>
      </div>
    </div>

    <div class="composer-area">
      <div class="quick-chips">
        <a-tag
          v-for="(q, idx) in QUICK_PROMPTS"
          :key="idx"
          class="quick-tag"
          @click="handleQuickSend(q.text)"
        >
          {{ q.label }}
        </a-tag>
      </div>

      <Sender
        :value="inputValue"
        :loading="isLoading"
        submit-type="enter"
        placeholder="给 GeoAI 发指令（Enter 发送，Shift+Enter 换行，生成中可点右侧按钮停止）…"
        @change="(val: string) => (inputValue = val)"
        @submit="handleSubmit"
        @cancel="emit('cancel')"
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
  gap: 4px;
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

.ai-header-stack {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 4px;
}

.think-text {
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 12px;
  line-height: 1.55;
  color: #c7d2fe;
}

.tool-trace {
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

.rollback-btn {
  padding: 0;
  height: auto;
  font-size: 11.5px;
  color: #a1a1aa;
}

/* Markdown 渲染排版 */
:deep(.md-body) {
  font-size: 13.5px;
  line-height: 1.65;
  color: #e4e4e7;
  word-break: break-word;
}

:deep(.md-body p) {
  margin: 0 0 8px;
}

:deep(.md-body p:last-child) {
  margin-bottom: 0;
}

:deep(.md-body h1),
:deep(.md-body h2),
:deep(.md-body h3) {
  margin: 10px 0 6px;
  font-size: 14px;
  font-weight: 600;
  color: #fafafa;
}

:deep(.md-body ul),
:deep(.md-body ol) {
  margin: 4px 0 8px;
  padding-left: 18px;
}

:deep(.md-body code) {
  padding: 1px 5px;
  border-radius: 4px;
  background: #27272a;
  color: #93c5fd;
  font-size: 12px;
  font-family: Consolas, 'JetBrains Mono', monospace;
}

:deep(.md-body pre) {
  margin: 8px 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: #121216;
  border: 1px solid #2b2b33;
  overflow-x: auto;
}

:deep(.md-body pre code) {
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
  margin: 0;
  user-select: none;
}

.quick-tag:hover {
  border-color: #1677ff;
  color: #93c5fd;
}
</style>
