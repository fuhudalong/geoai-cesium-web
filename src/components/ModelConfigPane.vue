<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  deleteModel,
  setDefaultModel,
  testModel,
  upsertModel,
} from '../api/geoApi'
import type {
  ModelEndpointUpsertRequest,
  ModelEndpointView,
  ModelProbeResult,
  ModelRole,
} from '../types/geo'

const ROLE_ORDER: ModelRole[] = ['SMART', 'FAST', 'VISION', 'LOCAL']
const ROLE_LABELS: Record<ModelRole, string> = {
  SMART: 'SMART · 主力推理',
  FAST: 'FAST · 快速路由',
  VISION: 'VISION · 多模态视觉',
  LOCAL: 'LOCAL · 本地算力',
}

const props = defineProps<{
  models: ModelEndpointView[]
}>()

const emit = defineEmits<{
  (e: 'update:models', list: ModelEndpointView[]): void
  (e: 'back'): void
  (e: 'healthRefresh'): void
}>()

const errorMsg = ref<string | null>(null)
const probeResults = ref<Record<string, ModelProbeResult>>({})
const probingId = ref<string | null>(null)
const editing = ref<ModelEndpointUpsertRequest | null>(null)
const dialogVisible = ref(false)
const isNew = ref(false)
const saving = ref(false)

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
  dialogVisible.value = true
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
  dialogVisible.value = true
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
    const updated = await upsertModel(editing.value)
    emit('update:models', updated)
    emit('healthRefresh')
    dialogVisible.value = false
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
    emit('update:models', updated)
    emit('healthRefresh')
    errorMsg.value = null
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '切换失败'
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
    errorMsg.value = null
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '删除失败'
  }
}
</script>

<template>
  <div class="models-shell">
    <header class="pane-header">
      <h2 class="pane-title">模型路由与测速</h2>
      <div class="pane-actions">
        <el-button size="small" type="primary" @click="openCreate">+ 新增</el-button>
        <el-button size="small" text @click="emit('back')">返回对话</el-button>
      </div>
    </header>

    <div class="models-scroll">
      <el-alert v-if="errorMsg && !dialogVisible" :title="errorMsg" type="error" show-icon :closable="false" class="mb-10" />

      <div v-for="group in grouped" :key="group.role" class="role-group">
        <div class="role-label">{{ group.label }}</div>
        <div v-if="group.items.length === 0" class="empty-hint">暂无端点</div>
        <el-card
          v-for="m in group.items"
          :key="m.id"
          shadow="never"
          class="model-card"
          :class="{ 'is-default': m.isDefault }"
        >
          <div class="model-top">
            <span class="model-title">{{ m.displayName }}</span>
            <el-tag v-if="m.isDefault" size="small" type="primary">默认</el-tag>
          </div>
          <div class="model-code"><code>{{ m.modelName }}</code></div>
          <div class="tag-row">
            <el-tag size="small" :type="m.apiKeyConfigured ? 'success' : 'warning'">
              {{ m.apiKeyConfigured ? (m.apiKeyMasked ? `就绪 ${m.apiKeyMasked}` : '就绪') : '未配 Key' }}
            </el-tag>
            <el-tag v-if="m.supportsThinking" size="small" type="info">思考</el-tag>
            <el-tag v-if="m.supportsVision" size="small" type="info">视觉</el-tag>
          </div>
          <div class="card-btns">
            <el-button size="small" :disabled="m.isDefault" @click="handleSetDefault(m.id)">
              {{ m.isDefault ? '当前默认' : '设为默认' }}
            </el-button>
            <el-button
              size="small"
              type="primary"
              plain
              :loading="probingId === m.id"
              @click="handleProbe(m.id)"
            >
              测速
            </el-button>
            <el-button size="small" text @click="openEdit(m)">编辑</el-button>
            <el-button v-if="!m.isDefault" size="small" text type="danger" @click="handleDelete(m)">
              删除
            </el-button>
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
        </el-card>
      </div>
    </div>

    <!-- 新增/编辑模型端点居中弹窗（彻底避免被左侧滚动容器挤压或遮挡） -->
    <el-dialog
      v-model="dialogVisible"
      :title="isNew ? '新增模型端点' : `编辑模型端点：${editing?.id ?? ''}`"
      width="480px"
      append-to-body
      destroy-on-close
    >
      <el-alert v-if="errorMsg" :title="errorMsg" type="error" show-icon :closable="false" class="mb-10" />
      <el-form v-if="editing" label-position="top" size="small" @submit.prevent="handleSave">
        <el-form-item label="唯一 ID" required>
          <el-input v-model="editing.id" :disabled="!isNew" placeholder="如 sf-qwen38-27b" />
        </el-form-item>
        <div class="two-col">
          <el-form-item label="角色" required>
            <el-select v-model="editing.role" style="width: 100%">
              <el-option v-for="r in ROLE_ORDER" :key="r" :label="r" :value="r" />
            </el-select>
          </el-form-item>
          <el-form-item label="供应商" required>
            <el-input v-model="editing.provider" placeholder="siliconflow / ollama" />
          </el-form-item>
        </div>
        <el-form-item label="显示名称" required>
          <el-input v-model="editing.displayName" placeholder="如 SiliconFlow · Qwen3.8-27B" />
        </el-form-item>
        <el-form-item label="模型名（modelName）" required>
          <el-input v-model="editing.modelName" placeholder="Qwen/Qwen3.8-27B 或 deepseek-ai/DeepSeek-V4.1-Flash" />
        </el-form-item>
        <el-form-item label="Base URL" required>
          <el-input v-model="editing.baseUrl" placeholder="https://api.siliconflow.cn" />
        </el-form-item>
        <el-form-item label="Completions 路径">
          <el-input v-model="editing.completionsPath" placeholder="/v1/chat/completions" />
        </el-form-item>
        <el-form-item :label="isNew ? 'API Key（AES-256-GCM 加密入库）' : '新 API Key（留空保持原密钥）'">
          <el-input v-model="editing.apiKey" type="password" show-password autocomplete="off" />
        </el-form-item>
        <div class="switch-row">
          <el-checkbox v-model="editing.supportsThinking">思考</el-checkbox>
          <el-checkbox v-model="editing.supportsVision">视觉</el-checkbox>
          <el-checkbox v-model="editing.isDefault">设为默认</el-checkbox>
        </div>
      </el-form>
      <template #footer>
        <el-button size="small" @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" size="small" :loading="saving" @click="handleSave">保存</el-button>
      </template>
    </el-dialog>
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
  margin-bottom: 8px;
}

.edit-card {
  border-color: #3b82f6;
}

.two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.switch-row {
  display: flex;
  gap: 12px;
  margin-bottom: 10px;
}

.form-btns,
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

.role-label {
  font-size: 11.5px;
  font-weight: 600;
  color: #9ca3af;
}

.empty-hint {
  font-size: 12px;
  color: #71717a;
}

.model-card.is-default {
  border-color: #3b82f6;
}

.model-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 4px;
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
  gap: 6px;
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
