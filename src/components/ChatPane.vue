<script setup lang="ts">
import { computed, h, nextTick, ref, watch } from 'vue'
import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'
import { Bubble, Sender, ThoughtChain } from 'ant-design-x-vue'
import type { ThoughtChainItemType } from 'ant-design-x-vue'
import type {
  AgentEvent,
  ChatItem,
  KbCollectionView,
  ModelEndpointView,
  PlanStep,
  ThinkingLevel,
} from '../types/geo'

const props = defineProps<{
  sessionTitle: string
  messages: ChatItem[]
  isLoading: boolean
  models: ModelEndpointView[]
  selectedModelId: string
  thinkingLevel: ThinkingLevel
  knowledgeBases: KbCollectionView[]
  selectedKbIds: string[]
}>()

const emit = defineEmits<{
  (e: 'send', text: string): void
  (e: 'cancel'): void
  (e: 'rollback', seq: number): void
  (e: 'resetView'): void
  (e: 'clearMarkers'): void
  (e: 'update:selectedModelId', id: string): void
  (e: 'update:thinkingLevel', level: ThinkingLevel): void
  (e: 'update:selectedKbIds', ids: string[]): void
}>()

const THINKING_OPTIONS: Array<{ value: ThinkingLevel; label: string; enLabel: string }> = [
  { value: 'low', label: '低', enLabel: 'Low' },
  { value: 'medium', label: '中', enLabel: 'Medium' },
  { value: 'high', label: '高', enLabel: 'High' },
]

const CHAT_ROLE_RANK: Record<string, number> = { SMART: 0, FAST: 1, LOCAL: 2 }

// 可供主对话执行的模型列表（过滤掉未启用、纯 VISION 或纯 EMBEDDING 向量模型，按 SMART → FAST → LOCAL 排序）
const selectableModels = computed(() =>
  props.models
    .filter((m) => m.enabled && m.role !== 'VISION' && m.role !== 'EMBEDDING')
    .sort((a, b) => (CHAT_ROLE_RANK[a.role] ?? 9) - (CHAT_ROLE_RANK[b.role] ?? 9)),
)

const selectedModelObj = computed(() =>
  selectableModels.value.find((m) => m.id === props.selectedModelId) ?? null,
)

const supportsThinking = computed(() => !!selectedModelObj.value?.supportsThinking)

const currentThinkingLabel = computed(
  () => THINKING_OPTIONS.find((o) => o.value === props.thinkingLevel)?.enLabel ?? 'Medium',
)

/** 将后端 updatePlan 推送的 PlanStep[] 映射为 ant-design-x-vue 原生 ThoughtChain 节点 */
function toThoughtChainItems(steps?: PlanStep[]): ThoughtChainItemType[] {
  if (!steps?.length) return []
  return steps.map((ps, idx) => ({
    key: `plan-${idx}`,
    title: ps.title,
    status:
      ps.status === 'done'
        ? 'success'
        : ps.status === 'in_progress'
          ? 'loading'
          : ps.status === 'failed'
            ? 'error'
            : undefined,
    blink: ps.status === 'in_progress',
  }))
}

/** 复用 ant-design-vue 原生 a-dropdown + a-menu + a-sub-menu 处理模型与思考强度级联选择 */
function handleModelMenuClick(info: { key: string | number }) {
  const key = String(info.key)
  if (key.startsWith('think::')) {
    const [, modelId, level] = key.split('::')
    if (modelId && (level === 'low' || level === 'medium' || level === 'high')) {
      emit('update:selectedModelId', modelId)
      emit('update:thinkingLevel', level)
    }
    return
  }
  if (key.startsWith('model::')) {
    const modelId = key.slice('model::'.length)
    if (modelId) {
      emit('update:selectedModelId', modelId)
    }
  }
}

const QUICK_PROMPTS = [
  {
    label: '⚔️ 红蓝分层推演',
    text: '创建红方进攻层 layer-red 和蓝方防线层 layer-blue，在长江南京段标注红方第7兵团与渡江进攻箭头、蓝方南岸防线与守军，拉到合适视角',
  },
  { label: '🌃 暗黑故宫', text: '把底图换成 Carto 暗黑底图，查一下北京故宫坐标并飞过去打个青色标注' },
  { label: '📐 京沪测距', text: '标出北京故宫和上海东方明珠，连一条青色线，算一下直线距离，拉远看清全貌' },
  { label: '🗺️ 电子路网', text: '把底图切换为高德电子街道图，并飞到杭州西湖' },
]

const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
})

const inputValue = ref('')
const kbMentionOpen = ref(false)
const kbMentionQuery = ref('')

const selectedKbs = computed(() =>
  props.selectedKbIds
    .map((id) => props.knowledgeBases.find((kb) => kb.id === id))
    .filter((kb): kb is KbCollectionView => !!kb),
)

const filteredMentionKbs = computed(() => {
  const q = kbMentionQuery.value.trim().toLowerCase()
  if (!q) return props.knowledgeBases
  return props.knowledgeBases.filter(
    (kb) => kb.name.toLowerCase().includes(q) || kb.description.toLowerCase().includes(q),
  )
})

function handleInputChange(val: string) {
  inputValue.value = val
  // 检测输入框末尾是否正在输入 @知识库 关键词（借鉴 ba/web kb-mention.ts）
  const match = /(?:^|\s)@([^\s@]*)$/.exec(val)
  if (match && props.knowledgeBases.length > 0) {
    kbMentionQuery.value = match[1] ?? ''
    kbMentionOpen.value = true
  } else {
    kbMentionOpen.value = false
    kbMentionQuery.value = ''
  }
}

function selectMentionKb(kb: KbCollectionView) {
  if (!props.selectedKbIds.includes(kb.id)) {
    emit('update:selectedKbIds', [...props.selectedKbIds, kb.id])
  }
  // 清除输入框末尾触发弹层的 @关键词，转为结构化药丸（不靠后端正则抠文本）
  inputValue.value = inputValue.value.replace(/(^|\s)@[^\s@]*$/, '$1')
  kbMentionOpen.value = false
  kbMentionQuery.value = ''
}

function toggleKbId(kbId: string) {
  if (props.selectedKbIds.includes(kbId)) {
    emit(
      'update:selectedKbIds',
      props.selectedKbIds.filter((id) => id !== kbId),
    )
  } else {
    emit('update:selectedKbIds', [...props.selectedKbIds, kbId])
  }
}

function removeSelectedKb(kbId: string) {
  emit(
    'update:selectedKbIds',
    props.selectedKbIds.filter((id) => id !== kbId),
  )
}
const scrollContainerRef = ref<HTMLElement | null>(null)
// 智能滚动：仅当用户本来就停在底部附近时，流式输出才自动跟随滚到底部
const stickToBottom = ref(true)
const copiedKey = ref<string | null>(null)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

function handleMessagesScroll() {
  const el = scrollContainerRef.value
  if (!el) return
  stickToBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 80
}

function scrollToBottom() {
  const el = scrollContainerRef.value
  if (!el) return
  el.scrollTop = el.scrollHeight
  stickToBottom.value = true
}

async function copyText(text: string, key: string) {
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    copiedKey.value = key
    if (copiedTimer) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      if (copiedKey.value === key) copiedKey.value = null
    }, 1500)
  } catch (err) {
    console.warn('[GeoAI] 复制失败:', err)
  }
}

function renderMarkdownVNode(content: string) {
  const html = DOMPurify.sanitize(md.render(content || ''))
  return h('div', { class: 'md-body', innerHTML: html })
}

type TimelineNode =
  | {
      kind: 'thinking'
      agent: string
      step: number | null
      text: string
      durationMs: number | null
    }
  | {
      kind: 'tool'
      agent: string
      step: number | null
      tool: string
      args: string | null
      result: string | null
      durationMs: number | null
      status: 'running' | 'done'
    }
  | {
      kind: 'error'
      agent: string
      step: number | null
      message: string
    }

/**
 * 将后端按真实时间顺序推送的 agentSteps（thinking / tool_call / tool_result / error）
 * 归并为一条交错时间线，保留“思考 -> 调工具 -> 看结果 -> 继续思考”的因果顺序，并区分主/子智能体。
 */
function buildTimeline(steps?: AgentEvent[]): TimelineNode[] {
  if (!steps?.length) return []
  const nodes: TimelineNode[] = []

  for (const ev of steps) {
    const agent = ev.agent ?? 'main'
    if (ev.type === 'thinking' && ev.result) {
      nodes.push({
        kind: 'thinking',
        agent,
        step: ev.step,
        text: ev.result,
        durationMs: ev.durationMs,
      })
    } else if (ev.type === 'tool_call') {
      nodes.push({
        kind: 'tool',
        agent,
        step: ev.step,
        tool: ev.tool ?? 'tool',
        args: ev.args,
        result: null,
        durationMs: null,
        status: 'running',
      })
    } else if (ev.type === 'tool_result') {
      const toolName = ev.tool ?? 'tool'
      // 优先配对同智能体、同工具最近一条处于 running 状态的调用记录
      let matched: Extract<TimelineNode, { kind: 'tool' }> | undefined
      for (let i = nodes.length - 1; i >= 0; i--) {
        const node = nodes[i]
        if (node.kind === 'tool' && node.status === 'running' && node.tool === toolName && node.agent === agent) {
          matched = node
          break
        }
      }
      if (matched) {
        matched.result = ev.result
        matched.durationMs = ev.durationMs
        matched.status = 'done'
      } else {
        nodes.push({
          kind: 'tool',
          agent,
          step: ev.step,
          tool: toolName,
          args: null,
          result: ev.result,
          durationMs: ev.durationMs,
          status: 'done',
        })
      }
    } else if (ev.type === 'error') {
      nodes.push({
        kind: 'error',
        agent,
        step: ev.step,
        message: ev.result ?? '执行异常',
      })
    }
  }

  return nodes
}

const expandedToolKeys = ref<Record<string, boolean>>({})
const expandedThinkingKeys = ref<Record<string, boolean>>({})
const collapsedProcessKeys = ref<Record<number, boolean>>({})
const thinkingBoxRefs = new Map<string, HTMLElement>()

function setThinkingBoxRef(key: string, el: unknown) {
  if (el instanceof HTMLElement) {
    thinkingBoxRefs.set(key, el)
  } else {
    thinkingBoxRefs.delete(key)
  }
}

function toggleToolExpand(key: string) {
  expandedToolKeys.value[key] = !expandedToolKeys.value[key]
}

function toggleThinkingExpand(key: string) {
  const next = !expandedThinkingKeys.value[key]
  expandedThinkingKeys.value[key] = next
  if (next) {
    void nextTick(() => {
      const box = thinkingBoxRefs.get(key)
      if (box) box.scrollTop = box.scrollHeight
    })
  }
}

function toggleProcessCollapse(msgIdx: number) {
  collapsedProcessKeys.value[msgIdx] = !collapsedProcessKeys.value[msgIdx]
}

function getThinkingPreview(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= 56) return flat
  return `…${flat.slice(-56)}`
}

function formatToolDuration(ms: number | null): string {
  if (ms == null) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  const minutes = Math.floor(seconds / 60)
  const remaining = Math.round(seconds % 60)
  return remaining > 0 ? `${minutes}m${remaining}s` : `${minutes}m`
}

function formatArgs(args: string | null): string {
  if (!args) return ''
  try {
    return JSON.stringify(JSON.parse(args), null, 2)
  } catch {
    return args
  }
}

const renderedMessages = computed(() => {
  const lastIdx = props.messages.length - 1
  return props.messages.map((item, idx) => {
    const isLast = idx === lastIdx
    const timeline = buildTimeline(item.agentSteps)
    const toolCount = timeline.filter((n) => n.kind === 'tool').length
    const thinkingCount = timeline.filter((n) => n.kind === 'thinking').length
    const timelineTextLen = timeline.reduce((sum, n) => {
      if (n.kind === 'thinking') return sum + n.text.length
      if (n.kind === 'tool') return sum + (n.args?.length ?? 0) + (n.result?.length ?? 0)
      return sum + n.message.length
    }, 0)
    // 与 ba AssistantTurnBlock 一致：仅当该思考条本身是当前最后一个节点且正文未开始时才标记为“正在思考”
    const activeThinkingIdx =
      props.isLoading && isLast && !item.text && timeline.length > 0 && timeline[timeline.length - 1].kind === 'thinking'
        ? timeline.length - 1
        : -1
    const isProcessRunning = props.isLoading && isLast && !item.text
    const isBubbleLoading =
      item.role === 'ai' && props.isLoading && isLast && !item.text && timeline.length === 0
    return {
      item,
      idx,
      isLast,
      timeline,
      toolCount,
      thinkingCount,
      timelineTextLen,
      activeThinkingIdx,
      isProcessRunning,
      isBubbleLoading,
    }
  })
})

function handleSubmit(message: string) {
  const text = (message || inputValue.value).trim()
  if (!text || props.isLoading) return
  inputValue.value = ''
  stickToBottom.value = true
  emit('send', text)
}

function handleQuickSend(text: string) {
  if (props.isLoading) return
  stickToBottom.value = true
  emit('send', text)
}

watch(
  () => {
    const last = renderedMessages.value[renderedMessages.value.length - 1]
    return [
      renderedMessages.value.length,
      last?.item.text.length ?? 0,
      last?.timeline.length ?? 0,
      last?.timelineTextLen ?? 0,
    ]
  },
  async () => {
    await nextTick()
    if (stickToBottom.value && scrollContainerRef.value) {
      scrollContainerRef.value.scrollTop = scrollContainerRef.value.scrollHeight
    }
    // 正在流式输出的思考小框如果处于展开状态，同步自动滚到底部
    const last = renderedMessages.value[renderedMessages.value.length - 1]
    if (last && last.activeThinkingIdx >= 0) {
      const key = `${last.idx}-${last.activeThinkingIdx}`
      if (expandedThinkingKeys.value[key]) {
        const box = thinkingBoxRefs.get(key)
        if (box) box.scrollTop = box.scrollHeight
      }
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

    <div ref="scrollContainerRef" class="messages-scroll" @scroll="handleMessagesScroll">
      <div v-for="entry in renderedMessages" :key="entry.idx" class="bubble-row">
        <Bubble
          :placement="entry.item.role === 'user' ? 'end' : 'start'"
          :variant="entry.item.role === 'user' ? 'filled' : 'borderless'"
          :loading="entry.isBubbleLoading"
          :content="entry.item.text || (isLoading && entry.isLast ? '思考与执行中…' : '')"
          :content-render="entry.item.role === 'ai' ? renderMarkdownVNode : undefined"
        >
          <template
            v-if="entry.item.role === 'ai' && (entry.timeline.length > 0 || (entry.item.planSteps && entry.item.planSteps.length > 0))"
            #header
          >
            <!-- 必须用纵向容器包裹：Ant Design X 的 .ant-bubble-header 默认横向 flex，不包会把任务清单挤到思考过程侧面 -->
            <div class="bubble-header-stack">
              <!-- 复用 ant-design-x-vue 原生 ThoughtChain 渲染任务进度清单（固定位于思考过程正上方） -->
              <div
                v-if="entry.item.planSteps && entry.item.planSteps.length > 0"
                class="plan-chain-wrap"
              >
                <div class="plan-card-head">
                  <span class="plan-card-title">任务进度</span>
                  <span class="plan-card-count">
                    {{ entry.item.planSteps.filter((s) => s.status === 'done').length }}/{{ entry.item.planSteps.length }}
                  </span>
                </div>
                <ThoughtChain :items="toThoughtChainItems(entry.item.planSteps)" />
              </div>

              <!-- 整条思考与工具链路外层可折叠 -->
              <div v-if="entry.timeline.length > 0" class="process-wrap">
              <button
                type="button"
                class="process-toggle"
                @click="toggleProcessCollapse(entry.idx)"
              >
                <span
                  class="process-toggle-chevron"
                  :class="{ open: !collapsedProcessKeys[entry.idx] }"
                >▸</span>
                <span v-if="entry.isProcessRunning" class="process-toggle-dot"></span>
                <span class="process-toggle-text">
                  {{ entry.isProcessRunning ? '思考与执行中…' : '思考与执行过程' }}
                  <span class="process-toggle-meta">
                    · {{ entry.thinkingCount }} 段思考
                    <template v-if="entry.toolCount > 0"> · {{ entry.toolCount }} 次工具</template>
                  </span>
                </span>
              </button>

              <!-- 独立链路交替展示：白条（思考，单行滚动，点击在对话内展开滚动小框） <-> 绿条（工具调用，点击内联展开） -->
              <div v-show="!collapsedProcessKeys[entry.idx]" class="process-bars">
                <template v-for="(node, nIdx) in entry.timeline" :key="`${entry.idx}-${nIdx}`">
                  <!-- 1. 思考白条 -->
                  <div
                    v-if="node.kind === 'thinking'"
                    class="step-item"
                    :class="{ 'subagent-step': node.agent !== 'main' }"
                  >
                    <button
                      type="button"
                      class="step-bar thinking-bar"
                      :class="{
                        active: nIdx === entry.activeThinkingIdx,
                        expanded: !!expandedThinkingKeys[`${entry.idx}-${nIdx}`],
                      }"
                      @click="toggleThinkingExpand(`${entry.idx}-${nIdx}`)"
                    >
                      <span class="bar-dot thinking-dot"></span>
                      <span v-if="node.agent !== 'main'" class="subagent-pill">{{ node.agent }}</span>
                      <span class="bar-label">
                        {{ nIdx === entry.activeThinkingIdx ? '正在思考' : '已思考' }}
                      </span>
                      <span class="bar-scroll-preview">
                        {{ getThinkingPreview(node.text) }}
                      </span>
                      <span class="thinking-badge">
                        {{ expandedThinkingKeys[`${entry.idx}-${nIdx}`] ? '收起' : '思考详情' }}
                      </span>
                      <span v-if="node.durationMs != null" class="bar-meta">
                        {{ formatToolDuration(node.durationMs) }}
                      </span>
                    </button>
                    <!-- 对话内展开的思考详情小框（流式时自动滚动刷新） -->
                    <div
                      v-if="expandedThinkingKeys[`${entry.idx}-${nIdx}`]"
                      :ref="(el) => setThinkingBoxRef(`${entry.idx}-${nIdx}`, el)"
                      class="step-detail thinking-detail"
                    >
                      <div class="thinking-detail-head">
                        <span>{{ node.step != null ? `Step ${node.step} · 思考详情` : '思考详情' }}</span>
                        <span class="thinking-detail-actions">
                          <span class="thinking-detail-meta">
                            {{ node.text.length }} 字
                            <template v-if="node.durationMs != null">
                              · {{ formatToolDuration(node.durationMs) }}
                            </template>
                          </span>
                          <button
                            type="button"
                            class="copy-inline-btn"
                            @click.stop="copyText(node.text, `think-${entry.idx}-${nIdx}`)"
                          >
                            {{ copiedKey === `think-${entry.idx}-${nIdx}` ? '已复制' : '复制' }}
                          </button>
                        </span>
                      </div>
                      <div class="thinking-detail-body">{{ node.text }}</div>
                    </div>
                  </div>

                  <!-- 2. 工具调用绿条（子智能体委派工具高亮紫条，子智能体内部步骤缩进） -->
                  <div
                    v-else-if="node.kind === 'tool'"
                    class="step-item"
                    :class="{ 'subagent-step': node.agent !== 'main' }"
                  >
                    <button
                      type="button"
                      class="step-bar tool-bar"
                      :class="{
                        running: node.status === 'running',
                        expanded: !!expandedToolKeys[`${entry.idx}-${nIdx}`],
                        'subagent-parent-bar': node.tool === 'delegateToVisionInspector',
                      }"
                      @click="toggleToolExpand(`${entry.idx}-${nIdx}`)"
                    >
                      <span
                        class="bar-chevron"
                        :class="{ open: !!expandedToolKeys[`${entry.idx}-${nIdx}`] }"
                      >▸</span>
                      <span class="bar-dot tool-dot">{{ node.status === 'done' ? '✓' : '…' }}</span>
                      <span v-if="node.agent !== 'main'" class="subagent-pill">{{ node.agent }}</span>
                      <span class="bar-tool-status">
                        {{ node.status === 'done' ? '已完成' : '执行中' }}
                      </span>
                      <span class="bar-tool-name">{{ node.tool }}</span>
                      <span v-if="node.durationMs != null" class="bar-meta bar-mono">
                        {{ formatToolDuration(node.durationMs) }}
                      </span>
                    </button>
                    <div v-if="expandedToolKeys[`${entry.idx}-${nIdx}`]" class="step-detail tool-detail">
                      <div class="detail-label">工具</div>
                      <div class="detail-mono">{{ node.tool }}</div>
                      <template v-if="node.args">
                        <div class="detail-label">参数</div>
                        <pre class="detail-pre">{{ formatArgs(node.args) }}</pre>
                      </template>
                      <template v-if="node.result">
                        <div class="detail-label">结果</div>
                        <pre class="detail-pre">{{ node.result }}</pre>
                      </template>
                    </div>
                  </div>

                  <!-- 3. 异常红条 -->
                  <div v-else class="step-bar error-bar">
                    <span>✕</span>
                    <span class="error-text">{{ node.message }}</span>
                  </div>
                </template>

                <!-- 场景变更 Patch JSON（可选展开） -->
                <details
                  v-if="entry.item.rawPatches && entry.item.rawPatches.length > 0"
                  class="tl-raw-wrap"
                >
                  <summary class="tl-raw-summary">
                    查看场景变更 Patch JSON（{{ entry.item.rawPatches.length }} 条）
                  </summary>
                  <pre class="raw-json">{{ JSON.stringify(entry.item.rawPatches, null, 2) }}</pre>
                </details>
              </div>
            </div>
            </div>
          </template>

          <template v-if="entry.item.role === 'ai' && (entry.item.text || entry.item.seq != null)" #footer>
            <div class="bubble-footer-actions">
              <a-button
                v-if="entry.item.text"
                size="small"
                type="link"
                class="footer-action-btn"
                @click="copyText(entry.item.text, `msg-${entry.idx}`)"
              >
                {{ copiedKey === `msg-${entry.idx}` ? '✓ 已复制' : '复制' }}
              </a-button>
              <a-button
                v-if="entry.item.seq != null"
                size="small"
                type="link"
                class="rollback-btn"
                :disabled="isLoading"
                @click="emit('rollback', entry.item.seq)"
              >
                ↺ 撤回到此步 (seq {{ entry.item.seq }})
              </a-button>
            </div>
          </template>
        </Bubble>
      </div>
    </div>

    <div class="composer-area">
      <button
        v-if="!stickToBottom"
        type="button"
        class="scroll-bottom-btn"
        @click="scrollToBottom"
      >
        ↓ 回到底部
      </button>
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

      <!-- @ 触发的知识库候选弹层（对标 ba kb-mention） -->
      <div v-if="kbMentionOpen" class="kb-mention-popover">
        <div class="kb-mention-head">选择要挂载的知识库（@）</div>
        <div v-if="filteredMentionKbs.length === 0" class="kb-mention-empty">无匹配知识库</div>
        <button
          v-for="kb in filteredMentionKbs"
          :key="kb.id"
          type="button"
          class="kb-mention-item"
          @mousedown.prevent="selectMentionKb(kb)"
        >
          <span class="kb-mention-name">@{{ kb.name }}</span>
          <span class="kb-mention-meta">{{ kb.documentCount }} 篇 · {{ kb.chunkCount }} 切片</span>
          <span v-if="kb.description" class="kb-mention-desc">{{ kb.description }}</span>
        </button>
      </div>

      <!-- 已挂载的 @知识库 药丸条 + 快捷勾选 -->
      <div v-if="knowledgeBases.length > 0" class="kb-pill-bar">
        <a-dropdown placement="topLeft" :trigger="['click']" :disabled="isLoading">
          <button type="button" class="kb-pick-btn" :disabled="isLoading">
            @ 知识库
          </button>
          <template #overlay>
            <a-menu>
              <a-menu-item
                v-for="kb in knowledgeBases"
                :key="kb.id"
                @click="toggleKbId(kb.id)"
              >
                <span>{{ selectedKbIds.includes(kb.id) ? '✓ ' : '' }}@{{ kb.name }}</span>
                <span style="margin-left: 8px; color: #71717a; font-size: 11px">
                  {{ kb.chunkCount }} 切片
                </span>
              </a-menu-item>
            </a-menu>
          </template>
        </a-dropdown>

        <span v-for="kb in selectedKbs" :key="kb.id" class="kb-mention-pill">
          @{{ kb.name }}
          <button type="button" class="kb-pill-x" @click="removeSelectedKb(kb.id)">×</button>
        </span>
        <span v-if="selectedKbs.length === 0" class="kb-auto-hint">
          输入 @ 可指定知识库（未指定时自动路由）
        </span>
      </div>

      <Sender
        :value="inputValue"
        :loading="isLoading"
        :suffix="false"
        submit-type="enter"
        :auto-size="{ minRows: 2, maxRows: 5 }"
        placeholder="给 GeoAI 发指令，输入 @ 选择知识库（Enter 发送，Shift+Enter 换行）…"
        @change="handleInputChange"
        @submit="handleSubmit"
        @cancel="emit('cancel')"
      >
        <!-- 复用 Sender #footer 插槽：左下角放模型+思考强度级联菜单，右下角放发送/停止按钮 -->
        <template #footer="{ info: { components: { SendButton, LoadingButton } } }">
          <div class="sender-footer-bar">
            <a-dropdown
              placement="topLeft"
              :trigger="['click']"
              :disabled="isLoading || selectableModels.length === 0"
            >
              <button
                type="button"
                class="model-trigger"
                :disabled="isLoading || selectableModels.length === 0"
              >
                <span class="model-spark">✦</span>
                <span class="model-trigger-name">
                  {{ selectedModelObj ? selectedModelObj.displayName : '选择执行模型' }}
                </span>
                <span v-if="supportsThinking" class="model-trigger-level">
                  {{ currentThinkingLabel }}
                </span>
                <span class="model-trigger-caret">⌄</span>
              </button>

              <template #overlay>
                <a-menu class="model-cascade-menu" @click="handleModelMenuClick">
                  <a-menu-item-group title="Model">
                    <template v-for="m in selectableModels" :key="m.id">
                      <a-sub-menu
                        v-if="m.supportsThinking && m.apiKeyConfigured"
                        :key="`sub::${m.id}`"
                      >
                        <template #title>
                          <span class="cascade-row">
                            <span class="model-spark">✦</span>
                            <span class="cascade-name">{{ m.displayName }}</span>
                            <span class="cascade-meta">
                              {{ m.id === selectedModelId ? currentThinkingLabel : 'Thinking' }}
                            </span>
                          </span>
                        </template>
                        <a-menu-item-group title="Thinking">
                          <a-menu-item
                            v-for="opt in THINKING_OPTIONS"
                            :key="`think::${m.id}::${opt.value}`"
                          >
                            <span
                              class="cascade-sub-row"
                              :class="{ active: m.id === selectedModelId && thinkingLevel === opt.value }"
                            >
                              <span>{{ opt.enLabel }}</span>
                              <span class="cascade-meta">{{ opt.label }}</span>
                            </span>
                          </a-menu-item>
                        </a-menu-item-group>
                      </a-sub-menu>

                      <a-menu-item
                        v-else
                        :key="`model::${m.id}`"
                        :disabled="!m.apiKeyConfigured"
                      >
                        <span class="cascade-row">
                          <span class="model-spark">✦</span>
                          <span class="cascade-name">{{ m.displayName }}</span>
                          <span class="cascade-meta">
                            {{ m.apiKeyConfigured ? m.role : '缺Key' }}
                          </span>
                        </span>
                      </a-menu-item>
                    </template>
                  </a-menu-item-group>
                </a-menu>
              </template>
            </a-dropdown>

            <component :is="isLoading ? LoadingButton : SendButton" />
          </div>
        </template>
      </Sender>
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

.bubble-row :deep(.ant-bubble-header) {
  width: 100%;
}

.bubble-header-stack {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.process-wrap {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-bottom: 6px;
}

.plan-chain-wrap {
  width: 100%;
  padding: 8px 10px 4px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid #2e2e36;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.plan-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: #a1a1aa;
}

.plan-card-title {
  font-weight: 600;
  color: #e4e4e7;
}

.plan-card-count {
  font-family: Consolas, 'JetBrains Mono', monospace;
  color: #4ade80;
}

.process-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: fit-content;
  padding: 2px 6px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: #a1a1aa;
  font-size: 11.5px;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}

.process-toggle:hover {
  background: rgba(255, 255, 255, 0.06);
  color: #e4e4e7;
}

.process-toggle-chevron {
  font-size: 10.5px;
  transition: transform 0.15s ease;
}

.process-toggle-chevron.open {
  transform: rotate(90deg);
}

.process-toggle-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #4ade80;
  animation: pulse-dot 1.2s ease-in-out infinite;
}

.process-toggle-meta {
  color: #71717a;
}

.process-bars {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.step-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

/* 子智能体内部步骤：缩进 + 紫色竖线（对标 ba 紫色 subagent 视觉区分） */
.subagent-step {
  margin-left: 16px;
  padding-left: 8px;
  border-left: 2px solid rgba(167, 139, 250, 0.55);
}

.subagent-pill {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(139, 92, 246, 0.22);
  border: 1px solid rgba(167, 139, 250, 0.5);
  color: #c4b5fd;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.3;
}

.thinking-bar .subagent-pill {
  background: #ede9fe;
  border-color: #c4b5fd;
  color: #6d28d9;
}

.tool-bar.subagent-parent-bar {
  background: rgba(139, 92, 246, 0.16);
  border-color: rgba(167, 139, 250, 0.5);
  color: #ddd6fe;
}

.tool-bar.subagent-parent-bar .tool-dot {
  background: #8b5cf6;
}

.tool-bar.subagent-parent-bar .bar-tool-status,
.tool-bar.subagent-parent-bar .bar-tool-name,
.tool-bar.subagent-parent-bar .bar-meta,
.tool-bar.subagent-parent-bar .bar-chevron {
  color: #c4b5fd;
}

.step-bar {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 7px;
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
  transition: filter 0.15s ease, border-color 0.15s ease;
  overflow: hidden;
}

.step-bar:hover {
  filter: brightness(1.06);
}

/* 思考：白色滚动条 */
.thinking-bar {
  background: #f4f4f5;
  border: 1px solid #e4e4e7;
  color: #27272a;
}

.thinking-bar.active .thinking-dot {
  animation: pulse-dot 1.2s ease-in-out infinite;
}

.thinking-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #52525b;
  flex-shrink: 0;
}

.bar-label {
  font-weight: 600;
  color: #18181b;
  flex-shrink: 0;
}

.bar-scroll-preview {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: #52525b;
}

.thinking-bar .bar-meta,
.thinking-bar .bar-chevron {
  color: #71717a;
}

/* 工具调用：绿色条 */
.tool-bar {
  background: rgba(22, 163, 74, 0.16);
  border: 1px solid rgba(34, 197, 94, 0.42);
  color: #bbf7d0;
}

.tool-bar.running {
  border-color: rgba(74, 222, 128, 0.85);
}

.tool-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #16a34a;
  color: #ffffff;
  font-size: 9.5px;
  font-weight: 700;
  flex-shrink: 0;
}

.bar-tool-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-family: Consolas, 'JetBrains Mono', monospace;
  font-weight: 600;
  color: #86efac;
}

.bar-meta {
  flex-shrink: 0;
  font-size: 11px;
  color: #86efac;
  opacity: 0.8;
}

.bar-chevron {
  flex-shrink: 0;
  font-size: 11px;
  color: #86efac;
  opacity: 0.85;
  transition: transform 0.15s ease;
}

.bar-chevron.open {
  transform: rotate(90deg);
}

.thinking-badge {
  flex-shrink: 0;
  padding: 2px 7px;
  border-radius: 999px;
  background: #e4e4e7;
  color: #3f3f46;
  font-size: 10px;
  line-height: 1.2;
}

.bar-tool-status {
  flex-shrink: 0;
  font-size: 10.5px;
  color: #4ade80;
}

.bar-mono {
  font-family: Consolas, 'JetBrains Mono', monospace;
}

/* 异常：红色条 */
.error-bar {
  background: rgba(239, 68, 68, 0.14);
  border: 1px solid rgba(248, 113, 113, 0.45);
  color: #fca5a5;
  cursor: default;
}

.error-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

/* 点击绿条后内联展开的参数与结果卡片（对标 ba ToolCallBlock） */
.step-detail {
  margin-left: 14px;
  border-radius: 8px;
  padding: 10px 12px;
  font-size: 11.5px;
  background: #141a16;
  border: 1px solid rgba(34, 197, 94, 0.3);
}

.detail-label {
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #6ee7b7;
  margin-bottom: 4px;
}

.detail-label:not(:first-child) {
  margin-top: 8px;
}

.detail-mono {
  font-family: Consolas, 'JetBrains Mono', monospace;
  color: #e4e4e7;
  font-size: 11.5px;
}

.detail-pre {
  margin: 0;
  padding: 7px 9px;
  border-radius: 6px;
  background: #111613;
  color: #d4d4d8;
  font-size: 11px;
  font-family: Consolas, 'JetBrains Mono', monospace;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 240px;
  overflow-y: auto;
}

/* 点击白条后在对话内展开的思考详情小框（流式输出时自动滚动到底部） */
.thinking-detail {
  background: #fafafa;
  border: 1px solid #d4d4d8;
  color: #27272a;
  max-height: 220px;
  overflow-y: auto;
}

.thinking-detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  font-weight: 600;
  color: #52525b;
  margin-bottom: 5px;
}

.thinking-detail-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.thinking-detail-meta {
  font-weight: 400;
  color: #71717a;
}

.copy-inline-btn {
  border: 1px solid #d4d4d8;
  background: #ffffff;
  color: #52525b;
  font-size: 10.5px;
  line-height: 1;
  padding: 2px 6px;
  border-radius: 4px;
  cursor: pointer;
}

.copy-inline-btn:hover {
  border-color: #71717a;
  color: #18181b;
}

.bubble-footer-actions {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.footer-action-btn {
  padding: 0;
  height: auto;
  font-size: 11.5px;
  color: #a1a1aa;
}

.footer-action-btn:hover {
  color: #e4e4e7;
}

.thinking-detail-body {
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 12px;
  line-height: 1.6;
  color: #27272a;
}

@keyframes pulse-dot {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.35;
    transform: scale(0.8);
  }
}

.tl-raw-wrap {
  margin-top: 2px;
}

.tl-raw-summary {
  cursor: pointer;
  font-size: 11px;
  color: #71717a;
  user-select: none;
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
  position: relative;
  padding: 10px 12px 12px;
  border-top: 1px solid #2a2a2e;
  background: #1c1c20;
  flex-shrink: 0;
}

.scroll-bottom-btn {
  position: absolute;
  top: -34px;
  right: 14px;
  height: 26px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid #3f3f46;
  background: rgba(28, 28, 32, 0.92);
  color: #e4e4e7;
  font-size: 11.5px;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
}

.scroll-bottom-btn:hover {
  border-color: #1677ff;
  color: #93c5fd;
}

.quick-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}

/* Sender 底部栏：左下模型+思考级联触发器，右下发送/停止按钮 */
.sender-footer-bar {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.model-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: #e4e4e7;
  font-size: 12.5px;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.model-trigger:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.06);
  border-color: #32323a;
}

.model-trigger:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.model-spark {
  font-size: 12px;
  background: linear-gradient(135deg, #38bdf8, #818cf8, #c084fc);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  flex-shrink: 0;
}

.model-trigger-name {
  font-weight: 500;
  color: #f4f4f5;
  max-width: 185px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-trigger-level {
  color: #a1a1aa;
  font-size: 12px;
}

.model-trigger-caret {
  color: #71717a;
  font-size: 12px;
  transform: translateY(-2px);
}

.cascade-row {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.cascade-name {
  font-weight: 500;
  color: #f4f4f5;
}

.cascade-meta {
  font-size: 11px;
  color: #a1a1aa;
}

.cascade-sub-row {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  min-width: 96px;
  gap: 12px;
}

.cascade-sub-row.active {
  font-weight: 600;
  color: #ffffff;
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

/* @ 知识库选择弹层与药丸条（对标 ba kb-mention） */
.kb-mention-popover {
  position: relative;
  margin-bottom: 6px;
  padding: 6px;
  border-radius: 10px;
  border: 1px solid #32323a;
  background: #1b1b20;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
  max-height: 200px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.kb-mention-head {
  padding: 2px 6px 4px;
  font-size: 11px;
  color: #a1a1aa;
}

.kb-mention-empty {
  padding: 6px;
  font-size: 12px;
  color: #71717a;
}

.kb-mention-item {
  width: 100%;
  text-align: left;
  padding: 6px 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #e4e4e7;
  cursor: pointer;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.kb-mention-item:hover {
  background: rgba(56, 189, 248, 0.14);
}

.kb-mention-name {
  font-size: 12.5px;
  font-weight: 600;
  color: #38bdf8;
}

.kb-mention-meta {
  font-size: 11px;
  color: #a1a1aa;
  margin-left: auto;
}

.kb-mention-desc {
  width: 100%;
  font-size: 11px;
  color: #71717a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.kb-pill-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}

.kb-pick-btn {
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid #32323a;
  background: #1c1c22;
  color: #d4d4d8;
  font-size: 11.5px;
  cursor: pointer;
}

.kb-pick-btn:hover:not(:disabled) {
  border-color: #38bdf8;
  color: #38bdf8;
}

.kb-mention-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid rgba(56, 189, 248, 0.45);
  background: rgba(56, 189, 248, 0.14);
  color: #7dd3fc;
  font-size: 11.5px;
  font-weight: 500;
}

.kb-pill-x {
  border: none;
  background: transparent;
  color: #7dd3fc;
  cursor: pointer;
  padding: 0 2px;
  font-size: 13px;
  line-height: 1;
}

.kb-pill-x:hover {
  color: #ffffff;
}

.kb-auto-hint {
  font-size: 11px;
  color: #71717a;
}
</style>
