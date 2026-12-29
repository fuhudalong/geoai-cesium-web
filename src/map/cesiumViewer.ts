import * as Cesium from 'cesium'
import type { SceneNode, ScenePatch } from '../types/geo'
import { BASEMAP_PRESETS, buildDefaultBaseProviders, resolveBasemapProviders } from './basemapProviders'
import { renderFeatureNode } from './sceneRenderers'

/**
 * 三维地球声明式场景渲染引擎（与 Vue 彻底隔离，严禁将 Cesium.Viewer 放入 ref()/reactive()）。
 *
 * <h3>核心职责</h3>
 * <ol>
 *   <li>维护与后端 {@code SceneState} 同构的 {@code sceneNodes} 内存镜像；</li>
 *   <li>每个 {@code layer.vector} 节点 1:1 映射一个 Cesium {@code CustomDataSource}，
 *       实现原生图层显隐、透明度与级联删除；</li>
 *   <li>仅暴露 4 原语入口 {@link applyScenePatch}/{@link applyScenePatches} 与声明式存档同步 {@link syncSceneNodes}；</li>
 *   <li>通过 {@link subscribeSceneNodes} 向 Vue 的 {@code LayerPanel} 推送不可变节点快照，不泄漏 WebGL 对象。</li>
 * </ol>
 */

const DEFAULT_CHINA_VIEW = {
  lng: 108.94,
  lat: 34.34,
  height: 4_500_000,
}

const DEFAULT_LAYER_ID = 'layer-default'
const MILITARY_LAYER_ID = 'layer-military'

type SceneNodesListener = (nodes: SceneNode[]) => void

const sceneNodes = new Map<string, SceneNode>()
const vectorLayerSources = new Map<string, Cesium.CustomDataSource>()
const sceneListeners = new Set<SceneNodesListener>()
let currentBasemapStyle: Record<string, unknown> = { theme: 'default' }

export function subscribeSceneNodes(listener: SceneNodesListener): () => void {
  sceneListeners.add(listener)
  listener(getSceneNodesSnapshot())
  return () => {
    sceneListeners.delete(listener)
  }
}

export function getSceneNodesSnapshot(): SceneNode[] {
  return Array.from(sceneNodes.values()).map((n) => ({
    ...n,
    spec: deepCopyRecord(n.spec),
  }))
}

function notifySceneListeners(): void {
  if (sceneListeners.size === 0) return
  const snapshot = getSceneNodesSnapshot()
  for (const listener of sceneListeners) {
    listener(snapshot)
  }
}

// ==================== 1. Viewer 生命周期 ====================

export function createMapViewer(container: HTMLElement): Cesium.Viewer {
  const { base, labelOverlay, sourceName } = buildDefaultBaseProviders()
  console.log(`[GeoAI] 当前底图源: ${sourceName}`)

  const viewer = new Cesium.Viewer(container, {
    baseLayer: new Cesium.ImageryLayer(base),
    contextOptions: {
      webgl: {
        preserveDrawingBuffer: true,
      },
    },
    animation: false,
    timeline: false,
    baseLayerPicker: false,
    geocoder: false,
    homeButton: false,
    sceneModePicker: false,
    navigationHelpButton: false,
    fullscreenButton: false,
    infoBox: true,
    selectionIndicator: true,
  })

  if (labelOverlay) {
    viewer.imageryLayers.addImageryProvider(labelOverlay)
  }

  const creditContainer = viewer.cesiumWidget.creditContainer as HTMLElement
  creditContainer.style.display = 'none'

  resetView(viewer, false)
  return viewer
}

export function destroyMapViewer(viewer: Cesium.Viewer | null): void {
  sceneNodes.clear()
  vectorLayerSources.clear()
  sceneListeners.clear()
  currentBasemapStyle = { theme: 'default' }
  if (viewer && !viewer.isDestroyed()) {
    viewer.destroy()
  }
}

// ==================== 2. 4 原语场景补丁引擎 ====================

export function applyScenePatch(viewer: Cesium.Viewer, patch: ScenePatch, animate = true): void {
  if (viewer.isDestroyed() || !patch || !patch.op) return
  console.log('[GeoAI] 执行 ScenePatch:', patch)
  applyPatchInternal(viewer, patch, animate)
  notifySceneListeners()
}

export function applyScenePatches(viewer: Cesium.Viewer, patches: ScenePatch[], animate = true): void {
  if (viewer.isDestroyed() || !patches || patches.length === 0) return
  for (const patch of patches) {
    if (viewer.isDestroyed()) return
    console.log('[GeoAI] 执行 ScenePatch:', patch)
    applyPatchInternal(viewer, patch, animate)
  }
  notifySceneListeners()
}

/**
 * 声明式同步完整场景存档（用于 F5 刷新、切换会话、撤回到 seq N，一次到位零抖动）。
 */
export function syncSceneNodes(viewer: Cesium.Viewer, nodes: SceneNode[], animate = false): void {
  if (viewer.isDestroyed()) return

  // 1. 清空现有矢量图层与内存镜像
  clearAllVectorLayers(viewer)
  sceneNodes.clear()

  // 2. 恢复系统默认态（如果目标快照里没有覆盖对应系统槽位，保持干净默认态）
  const hasBasemap = nodes.some((n) => n.id === '$basemap')
  const hasFilter = nodes.some((n) => n.id === '$basemap_filter')
  const hasEnv = nodes.some((n) => n.id === '$environment')
  const hasCamera = nodes.some((n) => n.id === '$camera')

  currentBasemapStyle = { theme: 'default' }
  if (!hasBasemap) {
    applyBasemap(viewer, { provider: 'default' })
  }
  if (!hasFilter) {
    applyBasemapFilter(viewer, { theme: 'default' })
  }
  if (!hasEnv) {
    applyEnvironment(viewer, {
      timeOfDay: 'noon',
      enableLighting: false,
      enableFog: true,
      skyAtmosphere: true,
    })
  }

  // 3. 按 系统槽位 → 图层容器 → 要素节点 有序落地
  const ordered = [
    ...nodes.filter((n) => n.id.startsWith('$')),
    ...nodes.filter((n) => !n.id.startsWith('$') && n.kind.startsWith('layer.')),
    ...nodes.filter((n) => !n.id.startsWith('$') && !n.kind.startsWith('layer.')),
  ]

  for (const node of ordered) {
    applyPatchInternal(
      viewer,
      {
        op: 'UPSERT',
        id: node.id,
        kind: node.kind,
        layerId: node.layerId ?? null,
        name: node.name,
        summary: node.summary ?? null,
        spec: node.spec ?? {},
      },
      animate,
    )
  }

  if (!hasCamera) {
    resetView(viewer, animate)
  }

  notifySceneListeners()
}

export function resetScene(viewer: Cesium.Viewer, animate = true): void {
  syncSceneNodes(viewer, [], animate)
}

export function clearScene(viewer: Cesium.Viewer): void {
  applyScenePatch(viewer, { op: 'CLEAR' })
}

function applyPatchInternal(viewer: Cesium.Viewer, patch: ScenePatch, animate: boolean): void {
  switch (patch.op) {
    case 'UPSERT':
      applyUpsertInternal(viewer, patch, animate)
      break
    case 'PATCH':
      applyMergePatchInternal(viewer, patch, animate)
      break
    case 'REMOVE':
      applyRemoveInternal(viewer, patch.id ?? '', animate)
      break
    case 'CLEAR':
      applyClearInternal(viewer, patch.layerId ?? null)
      break
    default:
      break
  }
}

function applyUpsertInternal(viewer: Cesium.Viewer, patch: ScenePatch, animate: boolean): void {
  const id = patch.id?.trim()
  const kind = patch.kind?.trim()
  if (!id || !kind) return

  const spec = patch.spec ? deepCopyRecord(patch.spec) : {}
  const name = patch.name?.trim() || id

  // 1. 系统槽位节点（$basemap / $basemap_filter / $environment / $camera）
  if (id.startsWith('$')) {
    const node: SceneNode = { id, kind, layerId: null, name, summary: patch.summary ?? null, spec }
    sceneNodes.set(id, node)
    applySystemSlot(viewer, node, animate)
    return
  }

  // 2. 图层容器节点（layer.vector 等）
  if (kind.startsWith('layer.')) {
    const prevOpacity = sceneNodes.has(id) ? readNodeOpacity(sceneNodes.get(id)!) : null
    const node: SceneNode = { id, kind, layerId: null, name, summary: patch.summary ?? null, spec }
    sceneNodes.set(id, node)
    const ds = ensureVectorDataSource(viewer, id)
    ds.name = name
    ds.show = readNodeVisible(node)
    if (prevOpacity !== null && Math.abs(prevOpacity - readNodeOpacity(node)) > 1e-4) {
      rerenderVectorLayer(id)
    }
    return
  }

  // 3. 地图要素节点（自动归属并懒创建目标图层）
  const effectiveLayerId = patch.layerId?.trim() || DEFAULT_LAYER_ID
  const old = sceneNodes.get(id)
  if (old?.layerId && old.layerId !== effectiveLayerId) {
    vectorLayerSources.get(old.layerId)?.entities.removeById(id)
  }

  const layerNode = ensureVectorLayerNode(viewer, effectiveLayerId)
  const ds = ensureVectorDataSource(viewer, effectiveLayerId)
  const node: SceneNode = {
    id,
    kind,
    layerId: effectiveLayerId,
    name,
    summary: patch.summary ?? null,
    spec,
  }
  sceneNodes.set(id, node)
  renderFeatureNode(ds, node, readNodeOpacity(layerNode))
}

function applyMergePatchInternal(viewer: Cesium.Viewer, patch: ScenePatch, animate: boolean): void {
  const id = patch.id?.trim()
  if (!id) return
  const old = sceneNodes.get(id)
  if (!old) return

  const nextName = patch.name?.trim() || old.name
  const nextSummary = patch.summary?.trim() || old.summary
  const nextSpec = deepMergeRecord(old.spec, patch.spec ?? {})

  if (id.startsWith('$')) {
    const updated: SceneNode = { ...old, name: nextName, summary: nextSummary, spec: nextSpec }
    sceneNodes.set(id, updated)
    applySystemSlot(viewer, updated, animate)
    return
  }

  if (old.kind.startsWith('layer.')) {
    const oldOpacity = readNodeOpacity(old)
    const updated: SceneNode = { ...old, name: nextName, summary: nextSummary, spec: nextSpec }
    sceneNodes.set(id, updated)
    const ds = ensureVectorDataSource(viewer, id)
    ds.name = nextName
    ds.show = readNodeVisible(updated)
    if (Math.abs(oldOpacity - readNodeOpacity(updated)) > 1e-4) {
      rerenderVectorLayer(id)
    }
    return
  }

  const nextLayerId = patch.layerId?.trim() || old.layerId || DEFAULT_LAYER_ID
  if (old.layerId && old.layerId !== nextLayerId) {
    vectorLayerSources.get(old.layerId)?.entities.removeById(id)
  }
  const layerNode = ensureVectorLayerNode(viewer, nextLayerId)
  const ds = ensureVectorDataSource(viewer, nextLayerId)
  const updated: SceneNode = {
    ...old,
    layerId: nextLayerId,
    name: nextName,
    summary: nextSummary,
    spec: nextSpec,
  }
  sceneNodes.set(id, updated)
  renderFeatureNode(ds, updated, readNodeOpacity(layerNode))
}

function applyRemoveInternal(viewer: Cesium.Viewer, rawId: string, animate: boolean): void {
  const id = rawId.trim()
  if (!id) return

  if (id === '$camera') {
    sceneNodes.delete('$camera')
    resetView(viewer, animate)
    return
  }

  const old = sceneNodes.get(id)
  sceneNodes.delete(id)
  if (!old) return

  if (old.kind.startsWith('layer.')) {
    const ds = vectorLayerSources.get(id)
    if (ds) {
      viewer.dataSources.remove(ds, true)
      vectorLayerSources.delete(id)
    }
    for (const [nodeId, node] of Array.from(sceneNodes.entries())) {
      if (node.layerId === id) {
        sceneNodes.delete(nodeId)
      }
    }
    return
  }

  if (old.layerId) {
    vectorLayerSources.get(old.layerId)?.entities.removeById(id)
  }
}

function applyClearInternal(viewer: Cesium.Viewer, rawLayerId: string | null): void {
  const targetLayer = rawLayerId?.trim()
  if (targetLayer) {
    vectorLayerSources.get(targetLayer)?.entities.removeAll()
    for (const [nodeId, node] of Array.from(sceneNodes.entries())) {
      if (node.layerId === targetLayer) {
        sceneNodes.delete(nodeId)
      }
    }
    return
  }

  clearAllVectorLayers(viewer)
  for (const [nodeId] of Array.from(sceneNodes.entries())) {
    if (!nodeId.startsWith('$')) {
      sceneNodes.delete(nodeId)
    }
  }
}

function clearAllVectorLayers(viewer: Cesium.Viewer): void {
  viewer.entities.removeAll()
  for (const ds of vectorLayerSources.values()) {
    viewer.dataSources.remove(ds, true)
  }
  vectorLayerSources.clear()
}

function ensureVectorLayerNode(viewer: Cesium.Viewer, layerId: string): SceneNode {
  const existing = sceneNodes.get(layerId)
  if (existing) return existing

  const displayName =
    layerId === DEFAULT_LAYER_ID
      ? '默认标注层'
      : layerId === MILITARY_LAYER_ID
        ? '军事态势层'
        : layerId
  const node: SceneNode = {
    id: layerId,
    kind: 'layer.vector',
    layerId: null,
    name: displayName,
    summary: '矢量图层',
    spec: { visible: true, opacity: 1.0 },
  }
  sceneNodes.set(layerId, node)
  const ds = ensureVectorDataSource(viewer, layerId)
  ds.name = displayName
  ds.show = true
  return node
}

function ensureVectorDataSource(viewer: Cesium.Viewer, layerId: string): Cesium.CustomDataSource {
  const existing = vectorLayerSources.get(layerId)
  if (existing) return existing

  const ds = new Cesium.CustomDataSource(layerId)
  vectorLayerSources.set(layerId, ds)
  void viewer.dataSources.add(ds)
  return ds
}

function rerenderVectorLayer(layerId: string): void {
  const layerNode = sceneNodes.get(layerId)
  const ds = vectorLayerSources.get(layerId)
  if (!layerNode || !ds) return
  const opacity = readNodeOpacity(layerNode)
  ds.entities.removeAll()
  for (const node of sceneNodes.values()) {
    if (node.layerId === layerId) {
      renderFeatureNode(ds, node, opacity)
    }
  }
}

function readNodeVisible(node: SceneNode): boolean {
  return node.spec.visible !== false
}

function readNodeOpacity(node: SceneNode): number {
  const raw = node.spec.opacity
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0.05, Math.min(1.0, raw)) : 1.0
}

// ==================== 3. 系统槽位执行器 ====================

function applySystemSlot(viewer: Cesium.Viewer, node: SceneNode, animate: boolean): void {
  switch (node.id) {
    case '$basemap':
      applyBasemap(viewer, node.spec)
      break
    case '$basemap_filter':
      applyBasemapFilter(viewer, node.spec)
      break
    case '$environment':
      applyEnvironment(viewer, node.spec)
      break
    case '$camera': {
      const lng = typeof node.spec.lng === 'number' ? node.spec.lng : null
      const lat = typeof node.spec.lat === 'number' ? node.spec.lat : null
      const height = typeof node.spec.height === 'number' ? node.spec.height : 50_000
      if (lng != null && lat != null) {
        flyToLocation(viewer, lng, lat, height, animate)
      }
      break
    }
    default:
      break
  }
}

export function flyToLocation(
  viewer: Cesium.Viewer,
  lng: number,
  lat: number,
  height = 50_000,
  animate = true,
): void {
  viewer.camera.flyTo({
    destination: Cesium.Cartesian3.fromDegrees(lng, lat, height),
    duration: animate ? 1.8 : 0,
  })
}

export function resetView(viewer: Cesium.Viewer, animate = true): void {
  flyToLocation(
    viewer,
    DEFAULT_CHINA_VIEW.lng,
    DEFAULT_CHINA_VIEW.lat,
    DEFAULT_CHINA_VIEW.height,
    animate,
  )
}

function applyBasemap(viewer: Cesium.Viewer, spec: Record<string, unknown>): void {
  const provider = typeof spec.provider === 'string' ? spec.provider.trim().toLowerCase() : 'default'
  const customUrl = typeof spec.customUrl === 'string' ? spec.customUrl.trim() : ''
  const { base, labelOverlay, sourceName } = resolveBasemapProviders(provider, customUrl)

  viewer.imageryLayers.removeAll(true)
  viewer.imageryLayers.addImageryProvider(base)
  if (labelOverlay) {
    viewer.imageryLayers.addImageryProvider(labelOverlay)
  }
  applyBasemapFilter(viewer, currentBasemapStyle)
  console.log(`[GeoAI] 已切换底图源: ${sourceName}`)
}

function applyBasemapFilter(viewer: Cesium.Viewer, style: Record<string, unknown>): void {
  currentBasemapStyle = { ...style }
  const theme = typeof style.theme === 'string' ? style.theme.toLowerCase() : 'default'
  const preset = BASEMAP_PRESETS[theme] ?? BASEMAP_PRESETS.default

  const brightness = typeof style.brightness === 'number' ? style.brightness : preset.brightness
  const contrast = typeof style.contrast === 'number' ? style.contrast : preset.contrast
  const saturation = typeof style.saturation === 'number' ? style.saturation : preset.saturation
  const hue = typeof style.hue === 'number' ? style.hue : preset.hue
  const gamma = typeof style.gamma === 'number' ? style.gamma : preset.gamma

  for (let i = 0; i < viewer.imageryLayers.length; i++) {
    const layer = viewer.imageryLayers.get(i)
    layer.brightness = brightness
    layer.contrast = contrast
    layer.saturation = saturation
    layer.hue = hue
    layer.gamma = gamma
  }
}

function applyEnvironment(viewer: Cesium.Viewer, env: Record<string, unknown>): void {
  const timeOfDay = typeof env.timeOfDay === 'string' ? env.timeOfDay.toLowerCase() : 'noon'
  const enableLighting = typeof env.enableLighting === 'boolean' ? env.enableLighting : false
  const enableFog = typeof env.enableFog === 'boolean' ? env.enableFog : true
  const skyAtmosphere = typeof env.skyAtmosphere === 'boolean' ? env.skyAtmosphere : true

  viewer.scene.globe.enableLighting = enableLighting
  viewer.scene.fog.enabled = enableFog
  if (viewer.scene.skyAtmosphere) {
    viewer.scene.skyAtmosphere.show = skyAtmosphere
  }

  const utcIsoByTime: Record<string, string> = {
    dawn: '2026-06-21T22:00:00Z',
    noon: '2026-06-21T04:00:00Z',
    dusk: '2026-06-21T10:30:00Z',
    midnight: '2026-06-21T16:00:00Z',
  }
  const iso = utcIsoByTime[timeOfDay]
  if (iso) {
    viewer.clock.currentTime = Cesium.JulianDate.fromIso8601(iso)
    viewer.clock.shouldAnimate = false
  }
}

// ==================== 4. 客户端双向工具（读取相机 / 截屏） ====================

export function getLiveCameraInfo(viewer: Cesium.Viewer): Record<string, unknown> {
  if (viewer.isDestroyed()) {
    return { ok: false, error: 'Cesium Viewer 已销毁' }
  }
  const carto = viewer.camera.positionCartographic
  const rect = viewer.camera.computeViewRectangle()
  const round = (n: number, digits = 5) => Number(n.toFixed(digits))

  const info: Record<string, unknown> = {
    ok: true,
    lng: round(Cesium.Math.toDegrees(carto.longitude)),
    lat: round(Cesium.Math.toDegrees(carto.latitude)),
    heightMeters: Math.round(carto.height),
    headingDeg: round(Cesium.Math.toDegrees(viewer.camera.heading), 2),
    pitchDeg: round(Cesium.Math.toDegrees(viewer.camera.pitch), 2),
    rollDeg: round(Cesium.Math.toDegrees(viewer.camera.roll), 2),
  }
  if (rect) {
    info.viewBbox = {
      west: round(Cesium.Math.toDegrees(rect.west)),
      south: round(Cesium.Math.toDegrees(rect.south)),
      east: round(Cesium.Math.toDegrees(rect.east)),
      north: round(Cesium.Math.toDegrees(rect.north)),
    }
  }
  return info
}

export function captureMapScreenshot(
  viewer: Cesium.Viewer,
  maxWidth = 960,
  quality = 0.72,
): Record<string, unknown> {
  if (viewer.isDestroyed()) {
    return { ok: false, error: 'Cesium Viewer 已销毁' }
  }
  try {
    viewer.scene.render()
    const srcCanvas = viewer.scene.canvas
    const srcW = srcCanvas.width
    const srcH = srcCanvas.height
    if (!srcW || !srcH) {
      return { ok: false, error: '地图画布尺寸为空' }
    }

    const scale = srcW > maxWidth ? maxWidth / srcW : 1
    const dstW = Math.max(1, Math.round(srcW * scale))
    const dstH = Math.max(1, Math.round(srcH * scale))

    const offscreen = document.createElement('canvas')
    offscreen.width = dstW
    offscreen.height = dstH
    const ctx = offscreen.getContext('2d')
    if (!ctx) {
      return { ok: false, error: '无法创建离屏 2D 画布' }
    }
    ctx.drawImage(srcCanvas, 0, 0, dstW, dstH)

    const dataUrl = offscreen.toDataURL('image/jpeg', quality)
    return {
      ok: true,
      width: dstW,
      height: dstH,
      bytes: dataUrl.length,
      mimeType: 'image/jpeg',
      dataUrl,
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

// ==================== 5. 递归深拷贝 / Merge 辅助 ====================

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function deepCopyRecord(src: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(src)) {
    if (isPlainRecord(v)) {
      out[k] = deepCopyRecord(v)
    } else if (Array.isArray(v)) {
      out[k] = v.map((item) => (isPlainRecord(item) ? deepCopyRecord(item) : item))
    } else {
      out[k] = v
    }
  }
  return out
}

function deepMergeRecord(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const out = deepCopyRecord(base)
  for (const [k, pv] of Object.entries(patch)) {
    const bv = out[k]
    if (isPlainRecord(pv) && isPlainRecord(bv)) {
      out[k] = deepMergeRecord(bv, pv)
    } else if (isPlainRecord(pv)) {
      out[k] = deepCopyRecord(pv)
    } else if (Array.isArray(pv)) {
      out[k] = pv.map((item) => (isPlainRecord(item) ? deepCopyRecord(item) : item))
    } else {
      out[k] = pv
    }
  }
  return out
}
