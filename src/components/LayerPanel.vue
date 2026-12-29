<script setup lang="ts">
import { computed, ref } from 'vue'
import type { SceneNode, ScenePatch } from '../types/geo'

const props = defineProps<{
  nodes: SceneNode[]
}>()

const emit = defineEmits<{
  /** 仅实时更新本地 Cesium（例如拖动透明度滑块时 60fps 预览，不刷数据库） */
  (e: 'preview', patch: ScenePatch): void
  /** 提交持久化变更（本地 Cesium + POST /api/sessions/{id}/scene-patch 落库） */
  (e: 'commit', patch: ScenePatch): void
}>()

const expanded = ref(true)

interface LayerItemView {
  id: string
  name: string
  kind: string
  visible: boolean
  opacity: number
  featureCount: number
}

const layers = computed<LayerItemView[]>(() => {
  const countByLayer = new Map<string, number>()
  for (const n of props.nodes) {
    if (!n.id.startsWith('$') && !n.kind.startsWith('layer.') && n.layerId) {
      countByLayer.set(n.layerId, (countByLayer.get(n.layerId) ?? 0) + 1)
    }
  }
  return props.nodes
    .filter((n) => !n.id.startsWith('$') && n.kind.startsWith('layer.'))
    .map((layer) => ({
      id: layer.id,
      name: layer.name,
      kind: layer.kind,
      visible: layer.spec.visible !== false,
      opacity:
        typeof layer.spec.opacity === 'number' && Number.isFinite(layer.spec.opacity)
          ? Math.max(0.1, Math.min(1.0, layer.spec.opacity))
          : 1.0,
      featureCount: countByLayer.get(layer.id) ?? 0,
    }))
})

function toggleVisible(layer: LayerItemView) {
  emit('commit', {
    op: 'PATCH',
    id: layer.id,
    spec: { visible: !layer.visible },
  })
}

function handleOpacityInput(layer: LayerItemView, ev: Event) {
  const value = Number((ev.target as HTMLInputElement).value)
  if (!Number.isFinite(value)) return
  emit('preview', {
    op: 'PATCH',
    id: layer.id,
    spec: { opacity: value },
  })
}

function handleOpacityCommit(layer: LayerItemView, ev: Event) {
  const value = Number((ev.target as HTMLInputElement).value)
  if (!Number.isFinite(value)) return
  emit('commit', {
    op: 'PATCH',
    id: layer.id,
    spec: { opacity: value },
  })
}

function handleRemoveLayer(layer: LayerItemView) {
  emit('commit', {
    op: 'REMOVE',
    id: layer.id,
  })
}
</script>

<template>
  <div class="layer-panel" :class="{ collapsed: !expanded || layers.length === 0 }">
    <button
      type="button"
      class="panel-header"
      @click="layers.length > 0 && (expanded = !expanded)"
    >
      <span class="panel-title">
        <span class="panel-icon">◫</span>
        <span>图层</span>
        <span class="panel-badge">{{ layers.length }}</span>
      </span>
      <span v-if="layers.length > 0" class="panel-caret">{{ expanded ? '▾' : '▸' }}</span>
    </button>

    <div v-if="expanded && layers.length > 0" class="layer-list">
      <div
        v-for="layer in layers"
        :key="layer.id"
        class="layer-card"
        :class="{ hidden: !layer.visible }"
      >
        <div class="layer-row-top">
          <button
            type="button"
            class="eye-btn"
            :class="{ off: !layer.visible }"
            :title="layer.visible ? '隐藏此图层' : '显示此图层'"
            @click="toggleVisible(layer)"
          >
            {{ layer.visible ? '◉' : '○' }}
          </button>
          <span class="layer-name" :title="`${layer.name} (${layer.id})`">{{ layer.name }}</span>
          <span class="layer-count" title="图层内要素数量">{{ layer.featureCount }}</span>
          <button
            type="button"
            class="del-btn"
            title="删除图层及其全部要素"
            @click="handleRemoveLayer(layer)"
          >
            ×
          </button>
        </div>

        <div class="layer-row-opacity">
          <span class="opacity-label">透明度</span>
          <input
            type="range"
            class="opacity-slider"
            min="0.1"
            max="1"
            step="0.05"
            :value="layer.opacity"
            @input="handleOpacityInput(layer, $event)"
            @change="handleOpacityCommit(layer, $event)"
          />
          <span class="opacity-val">{{ Math.round(layer.opacity * 100) }}%</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.layer-panel {
  position: absolute;
  top: 14px;
  right: 14px;
  z-index: 20;
  width: 248px;
  background: rgba(20, 20, 26, 0.84);
  backdrop-filter: blur(10px);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 10px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.36);
  color: #e4e4e7;
  overflow: hidden;
  user-select: none;
}

.layer-panel.collapsed {
  width: auto;
}

.panel-header {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 11px;
  background: transparent;
  border: none;
  color: #f4f4f5;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}

.panel-header:hover {
  background: rgba(255, 255, 255, 0.05);
}

.panel-title {
  display: flex;
  align-items: center;
  gap: 6px;
}

.panel-icon {
  color: #38bdf8;
  font-size: 13px;
}

.panel-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.18);
  color: #7dd3fc;
  font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.panel-caret {
  color: #a1a1aa;
  font-size: 11px;
}

.layer-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px 8px 8px;
  max-height: 320px;
  overflow-y: auto;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}

.layer-card {
  padding: 7px 8px;
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.06);
  display: flex;
  flex-direction: column;
  gap: 6px;
  transition: opacity 0.15s ease;
}

.layer-card.hidden {
  opacity: 0.58;
}

.layer-row-top {
  display: flex;
  align-items: center;
  gap: 6px;
}

.eye-btn {
  border: none;
  background: transparent;
  color: #38bdf8;
  font-size: 14px;
  line-height: 1;
  padding: 0 2px;
  cursor: pointer;
}

.eye-btn.off {
  color: #71717a;
}

.layer-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  color: #fafafa;
}

.layer-count {
  font-size: 11px;
  color: #a1a1aa;
  background: rgba(255, 255, 255, 0.07);
  padding: 1px 6px;
  border-radius: 999px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.del-btn {
  border: none;
  background: transparent;
  color: #71717a;
  font-size: 15px;
  line-height: 1;
  padding: 0 2px;
  cursor: pointer;
}

.del-btn:hover {
  color: #f87171;
}

.layer-row-opacity {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-left: 20px;
}

.opacity-label {
  font-size: 11px;
  color: #a1a1aa;
  flex-shrink: 0;
}

.opacity-slider {
  flex: 1;
  min-width: 0;
  accent-color: #38bdf8;
  cursor: pointer;
  height: 4px;
}

.opacity-val {
  width: 34px;
  text-align: right;
  font-size: 11px;
  color: #d4d4d8;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
</style>
