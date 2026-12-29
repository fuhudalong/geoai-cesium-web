<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  deleteModel,
  setDefaultModel,
  testModel,
  toggleModelEnabled,
  upsertModel,
} from '../api/geoApi'
import type {
  ModelEndpointUpsertRequest,
  ModelEndpointView,
  ModelProbeResult,
  ModelRole,
} from '../types/geo'

const ROLE_ORDER: ModelRole[] = ['SMART', 'FAST', 'VISION', 'LOCAL', 'EMBEDDING']
const ROLE_LABELS: Record<ModelRole, string> = {
  SMART: 'SMART · 主力推理',
  FAST: 'FAST · 快速路由',
  VISION: 'VISION · 多模态视觉',
  LOCAL: 'LOCAL · 本地算力',
  EMBEDDING: 'EMBEDDING · 语义向量 (RAG)',
}

const props = defineProps<{
  models: ModelEndpointView[]
}>()

const emit = defineEmits<{
  (e: 'update:models', list: ModelEndpointView[], preferredId?: string): void
  (e: 'back'): void
  (e: 'healthRefresh'): void
}>()

const errorMsg = ref<string | null>(null)
const probeResults = ref<Record<string, ModelProbeResult>>({})
const probingId = ref<string | null>(null)
const togglingId = ref<string | null>(null)
const editing = ref<ModelEndpointUpsertRequest | null>(null)
const modalOpen = ref(false)
const isNew = ref(false)
const saving = ref(false)

const enabledSmartCount = computed(
  () => props.models.filter((m) => m.role === 'SMART' && m.enabled).length,
)

/** 至少保留一个启用的 SMART 主模型，避免误关后无主模型可用 */
function isDisableLocked(m: ModelEndpointView): boolean {
  return m.enabled && m.role === 'SMART' && enabledSmartCount.value <= 1
}

const grouped = computed(() =>
  ROLE_ORDER.map((role) => ({
    role,
    label: ROLE_LABELS[role],
    items: props.models.filter((m) => m.role === role),
  })),
)

function openCreate() {
  isNew.value = true
  editing.value = {
    id: '',
    role: 'SMART',
    provider: 'siliconflow',
    displayName: '',
    baseUrl: 'https://api.siliconflow.cn',
    completionsPath: '/v1/chat/completions',
    modelName: 'Qwen/Qwen3.8-27B',
    apiKeyEnv: '',
    apiKey: '',
    supportsThinking: true,
    supportsVision: false,
    enabled: true,
    isDefault: false,
    priority: 50,
  }
  errorMsg.value = null
  modalOpen.value = true
}

function openEdit(m: ModelEndpointView) {
  isNew.value = false
  editing.value = {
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
  errorMsg.value = null
  modalOpen.value = true
}

async function handleSave() {
  if (!editing.value) return
  if (
    !editing.value.id.trim() ||
    !editing.value.displayName.trim() ||
    !editing.value.modelName.trim() ||
    !editing.value.baseUrl.trim()
  ) {
    errorMsg.value = '请填写必填项：唯一 ID、显示名称、模型名与 Base URL'
    return
  }
  saving.value = true
  try {
    const savedId = editing.value.id.trim()
    const shouldActivate =
      Boolean(editing.value.isDefault) &&
      (editing.value.role === 'SMART' || editing.value.role === 'FAST')
    const updated = await upsertModel(editing.value)
    emit('update:models', updated, shouldActivate ? savedId : undefined)
    emit('healthRefresh')
    modalOpen.value = false
    editing.value = null
    errorMsg.value = null
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    saving.value = false
  }
}

async function handleSetDefault(id: string) {
  try {
    const updated = await setDefaultModel(id)
    const target = updated.find((m) => m.id === id)
    // 切换 SMART/FAST 默认模型时，把该 id 透传给父组件立即切换当前对话模型
    const preferredId =
      target && (target.role === 'SMART' || target.role === 'FAST') ? target.id : undefined
    emit('update:models', updated, preferredId)
    emit('healthRefresh')
    errorMsg.value = null
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '切换失败'
  }
}

async function handleToggleEnabled(m: ModelEndpointView) {
  if (isDisableLocked(m)) {
    errorMsg.value = '至少需要保留一个启用的 SMART 主模型'
    return
  }
  togglingId.value = m.id
  try {
    const updated = await toggleModelEnabled(m.id)
    emit('update:models', updated)
    emit('healthRefresh')
    errorMsg.value = null
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '切换启用状态失败'
  } finally {
    togglingId.value = null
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

async function handleDelete(m: ModelEndpointView) {
  try {
    const updated = await deleteModel(m.id)
    emit('update:models', updated)
    emit('healthRefresh')
    errorMsg.value = null
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '删除失败'
  }
}

function handleCancelModal() {
  errorMsg.value = null
  editing.value = null
}
</script>

<template>
  <div class="models-shell">
    <header class="pane-header">
      <h2 class="pane-title">模型路由与测速</h2>
      <div class="pane-actions">
        <a-button size="small" type="primary" @click="openCreate">+ 新增</a-button>
        <a-button size="small" type="text" @click="emit('back')">返回对话</a-button>
      </div>
    </header>

    <div class="models-scroll">
      <a-alert
        v-if="errorMsg && !modalOpen"
        :message="errorMsg"
        type="error"
        show-icon
        class="mb-10"
      />

      <div v-for="group in grouped" :key="group.role" class="role-group">
        <div class="role-label">{{ group.label }}</div>
        <div v-if="group.items.length === 0" class="empty-hint">暂无端点</div>
        <a-card
          v-for="m in group.items"
          :key="m.id"
          size="small"
          class="model-card"
          :class="{ 'is-default': m.isDefault && m.enabled, 'is-disabled': !m.enabled }"
        >
          <div class="model-top">
            <span class="model-title">{{ m.displayName }}</span>
            <div class="model-top-right">
              <a-tag v-if="m.isDefault && m.enabled" color="blue">默认</a-tag>
              <a-tag v-if="!m.enabled" color="default">已禁用</a-tag>
              <a-switch
                size="small"
                :checked="m.enabled"
                :loading="togglingId === m.id"
                :disabled="isDisableLocked(m)"
                :title="isDisableLocked(m) ? '至少保留一个启用的 SMART 主模型' : (m.enabled ? '点击禁用该端点' : '点击启用该端点')"
                @change="handleToggleEnabled(m)"
              />
            </div>
          </div>
          <div class="model-code"><code>{{ m.modelName }}</code></div>
          <div class="tag-row">
            <a-tag :color="m.apiKeyConfigured ? 'green' : 'orange'">
              {{ m.apiKeyConfigured ? (m.apiKeyMasked ? `就绪 ${m.apiKeyMasked}` : '就绪') : '未配 Key' }}
            </a-tag>
            <a-tag v-if="m.supportsThinking">思考</a-tag>
            <a-tag v-if="m.supportsVision">视觉</a-tag>
          </div>
          <div class="card-btns">
            <a-button size="small" :disabled="m.isDefault && m.enabled" @click="handleSetDefault(m.id)">
              {{ m.isDefault && m.enabled ? '当前默认' : '设为默认' }}
            </a-button>
            <a-button
              size="small"
              type="primary"
              ghost
              :loading="probingId === m.id"
              @click="handleProbe(m.id)"
            >
              测速
            </a-button>
            <a-button size="small" type="text" @click="openEdit(m)">编辑</a-button>
            <a-popconfirm
              v-if="!m.isDefault"
              :title="`确定删除模型端点「${m.displayName}」？`"
              ok-text="删除"
              cancel-text="取消"
              @confirm="handleDelete(m)"
            >
              <a-button size="small" type="text" danger>删除</a-button>
            </a-popconfirm>
          </div>
          <div
            v-if="probeResults[m.id]"
            class="probe-box"
            :class="probeResults[m.id].ok ? 'ok' : 'err'"
          >
            {{
              probeResults[m.id].ok
                ? `✅ ${probeResults[m.id].latencyMs} ms · ${probeResults[m.id].message}`
                : `❌ ${probeResults[m.id].message}`
            }}
          </div>
        </a-card>
      </div>
    </div>

    <a-modal
      v-model:open="modalOpen"
      :title="isNew ? '新增模型端点' : `编辑模型端点：${editing?.id ?? ''}`"
      :confirm-loading="saving"
      ok-text="保存"
      cancel-text="取消"
      width="480px"
      @ok="handleSave"
      @cancel="handleCancelModal"
    >
      <a-alert v-if="errorMsg" :message="errorMsg" type="error" show-icon class="mb-10" />
      <a-form v-if="editing" layout="vertical" size="small">
        <a-form-item label="唯一 ID" required>
          <a-input v-model:value="editing.id" :disabled="!isNew" placeholder="如 sf-qwen38-27b" />
        </a-form-item>
        <div class="two-col">
          <a-form-item label="角色" required>
            <a-select v-model:value="editing.role" style="width: 100%">
              <a-select-option v-for="r in ROLE_ORDER" :key="r" :value="r">{{ r }}</a-select-option>
            </a-select>
          </a-form-item>
          <a-form-item label="供应商" required>
            <a-input v-model:value="editing.provider" placeholder="siliconflow / ollama" />
          </a-form-item>
        </div>
        <a-form-item label="显示名称" required>
          <a-input v-model:value="editing.displayName" placeholder="如 SiliconFlow · Qwen3.8-27B" />
        </a-form-item>
        <a-form-item label="模型名（modelName）" required>
          <a-input
            v-model:value="editing.modelName"
            placeholder="Qwen/Qwen3.8-27B 或 deepseek-ai/DeepSeek-V4.1-Flash"
          />
        </a-form-item>
        <a-form-item label="Base URL" required>
          <a-input v-model:value="editing.baseUrl" placeholder="https://api.siliconflow.cn" />
        </a-form-item>
        <a-form-item label="Completions 路径">
          <a-input v-model:value="editing.completionsPath" placeholder="/v1/chat/completions" />
        </a-form-item>
        <a-form-item :label="isNew ? 'API Key（AES-256-GCM 加密入库）' : '新 API Key（留空保持原密钥）'">
          <a-input-password v-model:value="editing.apiKey" autocomplete="off" />
        </a-form-item>
        <div class="switch-row">
          <a-checkbox v-model:checked="editing.supportsThinking">思考</a-checkbox>
          <a-checkbox v-model:checked="editing.supportsVision">视觉</a-checkbox>
          <a-checkbox v-model:checked="editing.isDefault">设为默认</a-checkbox>
        </div>
      </a-form>
    </a-modal>
  </div>
</template>

<style scoped>
.models-shell {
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
}

.pane-actions {
  display: flex;
  gap: 6px;
}

.models-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.mb-10 {
  margin-bottom: 10px;
}

.two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.switch-row {
  display: flex;
  gap: 14px;
}

.card-btns {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.role-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.model-card {
  flex-shrink: 0;
}

.model-card.is-default {
  border-color: #1677ff;
}

.model-card.is-disabled {
  opacity: 0.58;
}

.role-label {
  font-size: 11.5px;
  font-weight: 600;
  color: #9ca3af;
}

.empty-hint {
  font-size: 12px;
  color: #71717a;
}

.model-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}

.model-top-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.model-title {
  font-size: 13px;
  font-weight: 600;
}

.model-code {
  font-size: 11.5px;
  color: #93c5fd;
  margin-bottom: 8px;
  word-break: break-all;
}

.tag-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-bottom: 10px;
}

.probe-box {
  margin-top: 8px;
  font-size: 11.5px;
  padding: 5px 8px;
  border-radius: 6px;
}

.probe-box.ok {
  background: rgba(34, 197, 94, 0.12);
  color: #86efac;
}

.probe-box.err {
  background: rgba(239, 68, 68, 0.12);
  color: #fca5a5;
}
</style>
