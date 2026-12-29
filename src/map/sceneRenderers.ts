import * as Cesium from 'cesium'
import type { SceneNode } from '../types/geo'
import { buildMilitarySymbolDataUrl } from './militarySymbols'

/**
 * 插件式要素渲染注册表（按 SceneNode.kind 分发，100% 同步写入图层 CustomDataSource）。
 *
 * <h3>为什么废弃 GeoJsonDataSource.load() 改为同步插件渲染器？</h3>
 * <ol>
 *   <li><b>零异步竞态</b>：不再需要 sceneEpoch / loadVersion 兜底，增删改 100% 同步原子生效；</li>
 *   <li><b>原生图层归属</b>：每个 SceneNode 直接以 {@code entity.id === node.id} 写入所属图层的 CustomDataSource，
 *       整层显隐（{@code ds.show}）、透明度乘法与级联删除全天然支持；</li>
 *   <li><b>开闭原则</b>：未来新增 {@code geo.building} / {@code geo.heatmap} 只需调用 {@link registerFeatureRenderer}，
 *       主调度器 {@code cesiumViewer.ts} 0 改动。</li>
 * </ol>
 */
export type FeatureRenderer = (
  dataSource: Cesium.CustomDataSource,
  node: SceneNode,
  layerOpacity: number,
) => void

const rendererRegistry = new Map<string, FeatureRenderer>()

export function registerFeatureRenderer(kind: string, renderer: FeatureRenderer): void {
  rendererRegistry.set(kind, renderer)
}

export function renderFeatureNode(
  dataSource: Cesium.CustomDataSource,
  node: SceneNode,
  layerOpacity: number,
): void {
  dataSource.entities.removeById(node.id)
  const renderer = rendererRegistry.get(node.kind)
  if (!renderer) {
    console.warn(`[GeoAI] 未注册的场景要素渲染器 kind=${node.kind}`, node)
    return
  }
  renderer(dataSource, node, clampOpacity(layerOpacity))
}

// ==================== 辅助函数 ====================

function clampOpacity(v: number): number {
  return Math.max(0.05, Math.min(1.0, Number.isFinite(v) ? v : 1.0))
}

function parseColor(raw: unknown, fallback: Cesium.Color): Cesium.Color {
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Cesium.Color.fromCssColorString(raw.trim())
    if (parsed) return parsed
  }
  return fallback
}

function asNumber(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null
}

function parseCoordList(raw: unknown): Cesium.Cartesian3[] {
  if (!Array.isArray(raw)) return []
  const pts: Cesium.Cartesian3[] = []
  for (const item of raw) {
    if (Array.isArray(item) && item.length >= 2) {
      const lng = asNumber(item[0])
      const lat = asNumber(item[1])
      if (lng != null && lat != null) {
        pts.push(Cesium.Cartesian3.fromDegrees(lng, lat))
      }
    }
  }
  return pts
}

function parseLabelPosition(raw: unknown): Cesium.Cartesian3 | undefined {
  if (!Array.isArray(raw) || raw.length < 2) return undefined
  const lng = asNumber(raw[0])
  const lat = asNumber(raw[1])
  return lng != null && lat != null ? Cesium.Cartesian3.fromDegrees(lng, lat) : undefined
}

function buildFloatingLabel(
  text: string,
  opacity: number,
  options?: {
    bold?: boolean
    verticalOrigin?: Cesium.VerticalOrigin
    pixelOffset?: Cesium.Cartesian2
  },
): Cesium.LabelGraphics.ConstructorOptions {
  return {
    text,
    font: options?.bold ? 'bold 13px sans-serif' : '14px sans-serif',
    fillColor: Cesium.Color.WHITE.withAlpha(opacity),
    outlineColor: Cesium.Color.BLACK.withAlpha(opacity),
    outlineWidth: 3,
    style: Cesium.LabelStyle.FILL_AND_OUTLINE,
    verticalOrigin: options?.verticalOrigin ?? Cesium.VerticalOrigin.CENTER,
    pixelOffset: options?.pixelOffset ?? Cesium.Cartesian2.ZERO,
    disableDepthTestDistance: Number.POSITIVE_INFINITY,
  }
}

// ==================== 内置 6 类要素渲染器 ====================

/** 1. 常规点标注（geo.marker） */
registerFeatureRenderer('geo.marker', (ds, node, opacity) => {
  const lng = asNumber(node.spec.lng)
  const lat = asNumber(node.spec.lat)
  if (lng == null || lat == null) return
  const color = parseColor(node.spec.color, Cesium.Color.YELLOW)

  ds.entities.add({
    id: node.id,
    name: node.name,
    position: Cesium.Cartesian3.fromDegrees(lng, lat),
    point: {
      pixelSize: 12,
      color: color.withAlpha(opacity),
      outlineColor: Cesium.Color.WHITE.withAlpha(opacity),
      outlineWidth: 2,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    },
    label: buildFloatingLabel(node.name, opacity, {
      verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
      pixelOffset: new Cesium.Cartesian2(0, -16),
    }),
  })
})

/** 2. 折线连线（geo.line） */
registerFeatureRenderer('geo.line', (ds, node, opacity) => {
  const positions = parseCoordList(node.spec.coordinates)
  if (positions.length < 2) return
  const color = parseColor(node.spec.color, Cesium.Color.CYAN)
  const width = asNumber(node.spec.width) ?? 4
  const dashed = node.spec.dashed === true

  ds.entities.add({
    id: node.id,
    name: node.name,
    polyline: {
      positions,
      width,
      material: dashed
        ? new Cesium.PolylineDashMaterialProperty({
            color: color.withAlpha(opacity),
            dashLength: 18,
          })
        : new Cesium.ColorMaterialProperty(color.withAlpha(opacity)),
    },
  })
})

/** 3. 多边形区域（geo.polygon） */
registerFeatureRenderer('geo.polygon', (ds, node, opacity) => {
  const positions = parseCoordList(node.spec.coordinates)
  if (positions.length < 3) return
  const color = parseColor(node.spec.color, Cesium.Color.CYAN)
  const fillAlpha = asNumber(node.spec.fillAlpha) ?? 0.32
  const labelPos = parseLabelPosition(node.spec.labelPos)

  ds.entities.add({
    id: node.id,
    name: node.name,
    position: labelPos,
    polygon: {
      hierarchy: new Cesium.PolygonHierarchy(positions),
      material: new Cesium.ColorMaterialProperty(color.withAlpha(fillAlpha * opacity)),
      outline: true,
      outlineColor: color.withAlpha(opacity),
      outlineWidth: 2,
    },
    label: labelPos ? buildFloatingLabel(node.name, opacity) : undefined,
  })
})

/** 4. 军标部队 / 指挥所 / 渡口 / 目标（military.unit） */
registerFeatureRenderer('military.unit', (ds, node, opacity) => {
  const lng = asNumber(node.spec.lng)
  const lat = asNumber(node.spec.lat)
  if (lng == null || lat == null) return
  const unitType = typeof node.spec.unitType === 'string' ? node.spec.unitType : 'infantry'
  const faction = typeof node.spec.faction === 'string' ? node.spec.faction : 'red'

  ds.entities.add({
    id: node.id,
    name: node.name,
    position: Cesium.Cartesian3.fromDegrees(lng, lat),
    billboard: {
      image: buildMilitarySymbolDataUrl(unitType, faction),
      width: 44,
      height: 34,
      color: Cesium.Color.WHITE.withAlpha(opacity),
      verticalOrigin: Cesium.VerticalOrigin.CENTER,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    },
    label: buildFloatingLabel(node.name, opacity, {
      bold: true,
      verticalOrigin: Cesium.VerticalOrigin.TOP,
      pixelOffset: new Cesium.Cartesian2(0, 20),
    }),
  })
})

/** 5. 军标燕尾进攻箭头（military.arrow） */
registerFeatureRenderer('military.arrow', (ds, node, opacity) => {
  const positions = parseCoordList(node.spec.coordinates)
  if (positions.length < 3) return
  const color = parseColor(node.spec.color, Cesium.Color.fromCssColorString('#ef4444'))
  const fillAlpha = asNumber(node.spec.fillAlpha) ?? 0.5
  const labelPos = parseLabelPosition(node.spec.labelPos)

  ds.entities.add({
    id: node.id,
    name: node.name,
    position: labelPos,
    polygon: {
      hierarchy: new Cesium.PolygonHierarchy(positions),
      material: new Cesium.ColorMaterialProperty(color.withAlpha(fillAlpha * opacity)),
      outline: true,
      outlineColor: color.withAlpha(opacity),
      outlineWidth: 2,
    },
    label: labelPos ? buildFloatingLabel(node.name, opacity, { bold: true }) : undefined,
  })
})

/** 6. 军标防线 / 兵力集结区 / 合围圈（military.zone） */
registerFeatureRenderer('military.zone', (ds, node, opacity) => {
  const positions = parseCoordList(node.spec.coordinates)
  const geometryType = typeof node.spec.geometryType === 'string' ? node.spec.geometryType : 'Polygon'
  const color = parseColor(node.spec.color, Cesium.Color.fromCssColorString('#3b82f6'))
  const dashed = node.spec.dashed === true
  const labelPos = parseLabelPosition(node.spec.labelPos)

  if (geometryType === 'LineString') {
    if (positions.length < 2) return
    ds.entities.add({
      id: node.id,
      name: node.name,
      position: labelPos,
      polyline: {
        positions,
        width: dashed ? 5 : 4,
        material: dashed
          ? new Cesium.PolylineDashMaterialProperty({
              color: color.withAlpha(opacity),
              dashLength: 18,
            })
          : new Cesium.ColorMaterialProperty(color.withAlpha(opacity)),
      },
      label: labelPos ? buildFloatingLabel(node.name, opacity, { bold: true }) : undefined,
    })
    return
  }

  if (positions.length < 3) return
  const fillAlpha = asNumber(node.spec.fillAlpha) ?? 0.28
  const closedRing = [...positions, positions[0]]

  ds.entities.add({
    id: node.id,
    name: node.name,
    position: labelPos,
    polygon: {
      hierarchy: new Cesium.PolygonHierarchy(positions),
      material: new Cesium.ColorMaterialProperty(color.withAlpha(fillAlpha * opacity)),
      outline: !dashed,
      outlineColor: color.withAlpha(opacity),
      outlineWidth: 2,
    },
    polyline: dashed
      ? {
          positions: closedRing,
          width: 3,
          material: new Cesium.PolylineDashMaterialProperty({
            color: color.withAlpha(opacity),
            dashLength: 16,
          }),
        }
      : undefined,
    label: labelPos ? buildFloatingLabel(node.name, opacity, { bold: true }) : undefined,
  })
})
