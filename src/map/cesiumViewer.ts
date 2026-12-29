import * as Cesium from 'cesium'
import type { MapAction } from '../types/geo'
import { buildMilitarySymbolDataUrl } from './militarySymbols'

/**
 * GIS 前端最核心的架构习惯：把 Cesium 代码和 Vue 页面彻底隔离开！
 *
 * 为什么？
 * 1. Cesium Viewer 是一个重量级 WebGL 对象，千万不要放进 Vue 的 ref()/reactive() 里深度监听，
 *    否则会严重卡顿甚至报错。
 * 2. 所有地图动作（飞行、打点、清空、复位）都收敛在这个文件里，以后换 OpenLayers / Mapbox
 *    或者页面改版，逻辑都不用搅在一起。
 */

const DEFAULT_CHINA_VIEW = {
  lng: 108.94,
  lat: 34.34,
  height: 4_500_000,
}

// 按后端分配的 entityId 索引前端 Cesium 实体与 GeoJSON 图层，支持精准更新与单删
const markerRegistry = new Map<string, Cesium.Entity>()
const geoJsonRegistry = new Map<string, Cesium.GeoJsonDataSource>()
// 防异步加载竞态：记录全局场景代数与单实体加载版本号
const geoJsonLoadVersion = new Map<string, number>()
let sceneEpoch = 0
let currentBasemapStyle: Record<string, unknown> = { theme: 'default' }

interface BasemapProviderBundle {
  base: Cesium.ImageryProvider
  labelOverlay?: Cesium.ImageryProvider
  sourceName: string
}

function buildAmapSatelliteProviders(): BasemapProviderBundle {
  // submodules 分流到 webst01~04，利用浏览器 HTTP 多域名并发加载瓦片
  return {
    base: new Cesium.UrlTemplateImageryProvider({
      url: 'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}',
      subdomains: ['1', '2', '3', '4'],
      maximumLevel: 18,
    }),
    labelOverlay: new Cesium.UrlTemplateImageryProvider({
      url: 'https://webst0{s}.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}',
      subdomains: ['1', '2', '3', '4'],
      maximumLevel: 18,
    }),
    sourceName: '高德卫星影像 + 中文注记',
  }
}

function buildTiandituProviders(tdtTk: string): BasemapProviderBundle {
  return {
    base: new Cesium.UrlTemplateImageryProvider({
      url: `https://t{s}.tianditu.gov.cn/DataServer?T=img_w&x={x}&y={y}&l={z}&tk=${tdtTk}`,
      subdomains: ['0', '1', '2', '3', '4', '5', '6', '7'],
      maximumLevel: 18,
    }),
    labelOverlay: new Cesium.UrlTemplateImageryProvider({
      url: `https://t{s}.tianditu.gov.cn/DataServer?T=cia_w&x={x}&y={y}&l={z}&tk=${tdtTk}`,
      subdomains: ['0', '1', '2', '3', '4', '5', '6', '7'],
      maximumLevel: 18,
    }),
    sourceName: '天地图影像 + 注记 (WGS84)',
  }
}

function buildOsmProviders(): BasemapProviderBundle {
  return {
    base: new Cesium.OpenStreetMapImageryProvider({
      url: 'https://tile.openstreetmap.org/',
    }),
    sourceName: 'OpenStreetMap (WGS84)',
  }
}

/**
 * 根据环境构造默认底图图层组合（按优先级自动降级）：
 * 1. VITE_CUSTOM_TILE_URL：本地/内网自定义 XYZ 瓦片（全离线）
 * 2. VITE_TIANDITU_TK：天地图影像 + 中文注记（WGS84/CGCS2000，无坐标偏移）
 * 3. VITE_MAP_PROVIDER=osm：OpenStreetMap（WGS84 无偏移）
 * 4. 默认免 Key 开箱即用：高德卫星影像 + 中文路网注记（GCJ-02）
 */
function buildDefaultBaseProviders(): BasemapProviderBundle {
  const customUrl = import.meta.env.VITE_CUSTOM_TILE_URL?.trim()
  if (customUrl) {
    return {
      base: new Cesium.UrlTemplateImageryProvider({ url: customUrl }),
      sourceName: '自定义离线瓦片',
    }
  }

  const tdtTk = import.meta.env.VITE_TIANDITU_TK?.trim()
  if (tdtTk) {
    return buildTiandituProviders(tdtTk)
  }

  if (import.meta.env.VITE_MAP_PROVIDER?.trim().toLowerCase() === 'osm') {
    return buildOsmProviders()
  }

  return buildAmapSatelliteProviders()
}

/**
 * 统一解析底图源配置（供初始化与 switchBasemap 复用，消除重复定义）
 */
function resolveBasemapProviders(provider: string, customUrl = ''): BasemapProviderBundle {
  if (provider === 'custom' && (customUrl.startsWith('http://') || customUrl.startsWith('https://'))) {
    return {
      base: new Cesium.UrlTemplateImageryProvider({ url: customUrl }),
      sourceName: `自定义底图 (${customUrl})`,
    }
  }
  if (provider === 'amap_road') {
    return {
      base: new Cesium.UrlTemplateImageryProvider({
        url: 'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}',
        subdomains: ['1', '2', '3', '4'],
        maximumLevel: 18,
      }),
      sourceName: '高德电子街道图',
    }
  }
  if (provider === 'amap_satellite') {
    return buildAmapSatelliteProviders()
  }
  if (provider === 'osm') {
    return buildOsmProviders()
  }
  if (provider === 'carto_dark') {
    return {
      base: new Cesium.UrlTemplateImageryProvider({
        url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png',
        subdomains: ['a', 'b', 'c', 'd'],
        maximumLevel: 19,
      }),
      sourceName: 'CartoDB Dark Matter (WGS84)',
    }
  }
  if (provider === 'arcgis_satellite') {
    return {
      base: new Cesium.UrlTemplateImageryProvider({
        url: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        maximumLevel: 19,
      }),
      sourceName: 'ArcGIS World Imagery (WGS84)',
    }
  }
  if (provider === 'tianditu') {
    const tdtTk = import.meta.env.VITE_TIANDITU_TK?.trim()
    if (tdtTk) {
      return buildTiandituProviders(tdtTk)
    }
    console.warn('[GeoAI] 未配置 VITE_TIANDITU_TK，自动回退默认底图')
  }
  return buildDefaultBaseProviders()
}

/**
 * 1. 创建并初始化 Cesium Viewer（地球实例）
 */
export function createMapViewer(container: HTMLElement): Cesium.Viewer {
  const { base, labelOverlay, sourceName } = buildDefaultBaseProviders()
  console.log(`[GeoAI] 当前底图源: ${sourceName}`)

  const viewer = new Cesium.Viewer(container, {
    baseLayer: new Cesium.ImageryLayer(base),
    // 允许通过 canvas.toDataURL 截取当前 WebGL 三维地球画面（防止截到全黑画布）
    contextOptions: {
      webgl: {
        preserveDrawingBuffer: true,
      },
    },
    // 关闭学习阶段用不到的默认小部件，让界面和 DOM 结构更干净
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

  // 如果有中文注记/路网透明叠加层，叠在影像底图之上
  if (labelOverlay) {
    viewer.imageryLayers.addImageryProvider(labelOverlay)
  }

  // 隐藏底部版权信息栏（正式上线请按数据源要求保留合规署名）
  const creditContainer = viewer.cesiumWidget.creditContainer as HTMLElement
  creditContainer.style.display = 'none'

  // 初始化时先把镜头定位到中国上空
  resetView(viewer, false)

  return viewer
}

/**
 * 2. 飞到指定经纬度（WGS84）
 * 记住一个关键区别：人类和后端传的是 (经度 lng, 纬度 lat, 高度 height)，
 * Cesium 内部渲染用的是笛卡尔坐标 Cartesian3，必须通过 fromDegrees 转换。
 */
export function flyToLocation(
  viewer: Cesium.Viewer,
  lng: number,
  lat: number,
  height = 50_000,
  animate = true,
) {
  viewer.camera.flyTo({
    destination: Cesium.Cartesian3.fromDegrees(lng, lat, height),
    duration: animate ? 1.8 : 0,
  })
}

/**
 * 3. 在地图上添加一个点标注（Entity）
 */
export function addMarker(
  viewer: Cesium.Viewer,
  lng: number,
  lat: number,
  label: string,
  colorName = 'red',
  entityId?: string | null,
) {
  const cssColor = Cesium.Color.fromCssColorString(colorName)
  const safeColor = cssColor ?? Cesium.Color.RED

  if (entityId && markerRegistry.has(entityId)) {
    const old = markerRegistry.get(entityId)!
    viewer.entities.remove(old)
    markerRegistry.delete(entityId)
  }

  const entity = viewer.entities.add({
    id: entityId ?? undefined,
    position: Cesium.Cartesian3.fromDegrees(lng, lat),
    point: {
      pixelSize: 12,
      color: safeColor,
      outlineColor: Cesium.Color.WHITE,
      outlineWidth: 2,
    },
    label: {
      text: label,
      font: '14px sans-serif',
      fillColor: Cesium.Color.WHITE,
      outlineColor: Cesium.Color.BLACK,
      outlineWidth: 3,
      style: Cesium.LabelStyle.FILL_AND_OUTLINE,
      verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
      pixelOffset: new Cesium.Cartesian2(0, -16),
    },
  })

  if (entityId) {
    markerRegistry.set(entityId, entity)
  }
}

/**
 * 3b. 渲染标准 RFC 7946 GeoJSON 矢量图形（点 / 线 / 面）
 * 返回 Promise 以便 executeMapActions 顺序等待，同时通过 epoch / version 防止清空或删除后的竞态回写。
 */
export async function addGeoJson(
  viewer: Cesium.Viewer,
  geojson: Record<string, unknown>,
  label?: string | null,
  colorName = 'cyan',
  entityId?: string | null,
): Promise<void> {
  const safeColor = Cesium.Color.fromCssColorString(colorName) ?? Cesium.Color.CYAN
  const epochAtStart = sceneEpoch
  let loadVersion = 0

  if (entityId) {
    loadVersion = (geoJsonLoadVersion.get(entityId) ?? 0) + 1
    geoJsonLoadVersion.set(entityId, loadVersion)
    if (geoJsonRegistry.has(entityId)) {
      const oldDs = geoJsonRegistry.get(entityId)!
      viewer.dataSources.remove(oldDs, true)
      geoJsonRegistry.delete(entityId)
    }
  }

  try {
    const dataSource = await Cesium.GeoJsonDataSource.load(geojson, {
      stroke: safeColor,
      fill: safeColor.withAlpha(0.35),
      strokeWidth: 4,
      markerColor: safeColor,
      clampToGround: false,
    })

    // 若加载期间发生过清屏、销毁或同 ID 被更新/删除，直接丢弃过期结果
    if (
      viewer.isDestroyed() ||
      sceneEpoch !== epochAtStart ||
      (entityId && geoJsonLoadVersion.get(entityId) !== loadVersion)
    ) {
      return
    }

    dataSource.name = label ?? 'GeoJSON 图层'
    const props = (geojson.properties ?? {}) as Record<string, unknown>
    const tacticalType = typeof props.tacticalType === 'string' ? props.tacticalType : ''
    const isDashed = props.dashed === true

    for (const entity of dataSource.entities.values) {
      // 1. 军标部队/设施点：用高清 SVG Billboard 军标框 + 番号标签渲染
      if (tacticalType === 'MILITARY_UNIT' && entity.position) {
        const unitType = typeof props.unitType === 'string' ? props.unitType : 'infantry'
        const faction = typeof props.faction === 'string' ? props.faction : 'red'
        entity.billboard = new Cesium.BillboardGraphics({
          image: buildMilitarySymbolDataUrl(unitType, faction),
          width: 44,
          height: 34,
          verticalOrigin: Cesium.VerticalOrigin.CENTER,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        })
        entity.label = new Cesium.LabelGraphics({
          text: label ?? (typeof props.name === 'string' ? props.name : '部队'),
          font: 'bold 13px sans-serif',
          fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          verticalOrigin: Cesium.VerticalOrigin.TOP,
          pixelOffset: new Cesium.Cartesian2(0, 20),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        })
      }

      // 2. 折线 / 防线（防线使用醒目虚线材质）
      if (entity.polyline) {
        entity.polyline.width = new Cesium.ConstantProperty(isDashed ? 5 : 4)
        entity.polyline.material = isDashed
          ? new Cesium.PolylineDashMaterialProperty({
              color: safeColor,
              dashLength: 18,
            })
          : new Cesium.ColorMaterialProperty(safeColor)
      }

      // 3. 多边形 / 进攻箭头 / 集结区 / 合围圈
      if (entity.polygon) {
        const alpha = tacticalType === 'ATTACK_ARROW' ? 0.5 : 0.28
        entity.polygon.material = new Cesium.ColorMaterialProperty(safeColor.withAlpha(alpha))
        entity.polygon.outline = new Cesium.ConstantProperty(true)
        entity.polygon.outlineColor = new Cesium.ConstantProperty(safeColor)
        entity.polygon.outlineWidth = new Cesium.ConstantProperty(2)
      }
    }

    // 4. 为进攻箭头 / 防线 / 集结区在中心点追加悬浮战术标签，便于态势一目了然
    const labelPos = Array.isArray(props.labelPos) ? props.labelPos : null
    if (
      tacticalType &&
      tacticalType !== 'MILITARY_UNIT' &&
      labelPos &&
      labelPos.length >= 2 &&
      typeof labelPos[0] === 'number' &&
      typeof labelPos[1] === 'number' &&
      label
    ) {
      dataSource.entities.add({
        position: Cesium.Cartesian3.fromDegrees(labelPos[0], labelPos[1]),
        label: {
          text: label,
          font: 'bold 13px sans-serif',
          fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          verticalOrigin: Cesium.VerticalOrigin.CENTER,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      })
    }
    if (entityId) {
      geoJsonRegistry.set(entityId, dataSource)
    }
    await viewer.dataSources.add(dataSource)
  } catch (err) {
    console.error('[GeoAI] GeoJSON 加载失败:', err)
  }
}

/**
 * 3c. 按 entityId 精准修改已有实体的颜色或名称
 */
export function updateEntity(
  entityId: string,
  colorName?: string | null,
  newLabel?: string | null,
) {
  const safeColor = colorName ? Cesium.Color.fromCssColorString(colorName) : undefined

  const marker = markerRegistry.get(entityId)
  if (marker) {
    if (safeColor && marker.point) {
      marker.point.color = new Cesium.ConstantProperty(safeColor)
    }
    if (newLabel && marker.label) {
      marker.label.text = new Cesium.ConstantProperty(newLabel)
    }
    return
  }

  const ds = geoJsonRegistry.get(entityId)
  if (ds) {
    if (newLabel) ds.name = newLabel
    if (safeColor) {
      for (const entity of ds.entities.values) {
        if (entity.polyline) {
          entity.polyline.material = new Cesium.ColorMaterialProperty(safeColor)
        }
        if (entity.polygon) {
          entity.polygon.material = new Cesium.ColorMaterialProperty(safeColor.withAlpha(0.35))
          entity.polygon.outlineColor = new Cesium.ConstantProperty(safeColor)
        }
        if (entity.point) {
          entity.point.color = new Cesium.ConstantProperty(safeColor)
        }
      }
    }
  }
}

/**
 * 3d. 按 entityId 精准删除单个实体
 */
export function removeEntity(viewer: Cesium.Viewer, entityId: string) {
  // 使正在途中的同 ID GeoJSON 异步加载失效
  geoJsonLoadVersion.set(entityId, (geoJsonLoadVersion.get(entityId) ?? 0) + 1)

  const marker = markerRegistry.get(entityId)
  if (marker) {
    viewer.entities.remove(marker)
    markerRegistry.delete(entityId)
    return
  }
  const ds = geoJsonRegistry.get(entityId)
  if (ds) {
    viewer.dataSources.remove(ds, true)
    geoJsonRegistry.delete(entityId)
  }
}

/**
 * 4. 清空所有标注与 GeoJSON 图层
 */
export function clearMarkers(viewer: Cesium.Viewer) {
  sceneEpoch += 1
  viewer.entities.removeAll()
  viewer.dataSources.removeAll(true)
  markerRegistry.clear()
  geoJsonRegistry.clear()
  geoJsonLoadVersion.clear()
}

/**
 * 4b. 完整复位场景（新建会话或切换会话前调用：清标绘 + 复位底图/滤镜/光照/视角）
 */
export function resetScene(viewer: Cesium.Viewer, animate = true) {
  clearMarkers(viewer)
  currentBasemapStyle = { theme: 'default' }
  switchBasemap(viewer, { provider: 'default' })
  setEnvironment(viewer, {
    timeOfDay: 'noon',
    enableLighting: false,
    enableFog: true,
    skyAtmosphere: true,
  })
  resetView(viewer, animate)
}

/**
 * 4c. 销毁 Cesium Viewer 并清理模块级缓存，防止热重载或卸载后残留旧句柄
 */
export function destroyMapViewer(viewer: Cesium.Viewer | null) {
  sceneEpoch += 1
  markerRegistry.clear()
  geoJsonRegistry.clear()
  geoJsonLoadVersion.clear()
  currentBasemapStyle = { theme: 'default' }
  if (viewer && !viewer.isDestroyed()) {
    viewer.destroy()
  }
}

/**
 * 5. 回到中国默认视角
 */
export function resetView(viewer: Cesium.Viewer, animate = true) {
  flyToLocation(
    viewer,
    DEFAULT_CHINA_VIEW.lng,
    DEFAULT_CHINA_VIEW.lat,
    DEFAULT_CHINA_VIEW.height,
    animate,
  )
}

const BASEMAP_PRESETS: Record<
  string,
  { brightness: number; contrast: number; saturation: number; hue: number; gamma: number }
> = {
  default: { brightness: 1.0, contrast: 1.0, saturation: 1.0, hue: 0.0, gamma: 1.0 },
  dark: { brightness: 0.45, contrast: 1.35, saturation: 0.35, hue: 0.0, gamma: 0.8 },
  night: { brightness: 0.32, contrast: 1.45, saturation: 0.65, hue: 0.6, gamma: 0.75 },
  blueprint: { brightness: 0.55, contrast: 1.4, saturation: 1.25, hue: 1.4, gamma: 0.85 },
  vintage: { brightness: 0.9, contrast: 1.1, saturation: 0.45, hue: -0.2, gamma: 1.15 },
}

/**
 * 5a. 动态切换地球底图瓦片源（支持内置高德影像/电子路网/OSM/Carto暗黑/ArcGIS/天地图，以及任意自定义 XYZ 瓦片 URL）
 */
export function switchBasemap(viewer: Cesium.Viewer, spec: Record<string, unknown>) {
  const provider = typeof spec.provider === 'string' ? spec.provider.trim().toLowerCase() : 'default'
  const customUrl = typeof spec.customUrl === 'string' ? spec.customUrl.trim() : ''
  const { base, labelOverlay, sourceName } = resolveBasemapProviders(provider, customUrl)

  viewer.imageryLayers.removeAll(true)
  viewer.imageryLayers.addImageryProvider(base)
  if (labelOverlay) {
    viewer.imageryLayers.addImageryProvider(labelOverlay)
  }
  // 重新应用当前已激活的底图滤镜风格，避免换底图后滤镜丢失
  updateBasemapStyle(viewer, currentBasemapStyle)
  console.log(`[GeoAI] 已切换底图源: ${sourceName}`)
}

/**
 * 5b. 动态调整底图配色与滤镜（无需重启或重新拉瓦片，毫秒级生效）
 */
export function updateBasemapStyle(viewer: Cesium.Viewer, style: Record<string, unknown>) {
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

/**
 * 5c. 动态切换地球环境光照、雾效与大气层（模拟黎明/正午/黄昏/午夜太阳角）
 */
export function setEnvironment(viewer: Cesium.Viewer, env: Record<string, unknown>) {
  const timeOfDay = typeof env.timeOfDay === 'string' ? env.timeOfDay.toLowerCase() : 'noon'
  const enableLighting = typeof env.enableLighting === 'boolean' ? env.enableLighting : false
  const enableFog = typeof env.enableFog === 'boolean' ? env.enableFog : true
  const skyAtmosphere = typeof env.skyAtmosphere === 'boolean' ? env.skyAtmosphere : true

  viewer.scene.globe.enableLighting = enableLighting
  viewer.scene.fog.enabled = enableFog
  if (viewer.scene.skyAtmosphere) {
    viewer.scene.skyAtmosphere.show = skyAtmosphere
  }

  // 以中国东八区（UTC+8）为例设置太阳时刻，对应 UTC 小时
  const utcIsoByTime: Record<string, string> = {
    dawn: '2026-06-21T22:00:00Z', // 北京时间 06:00
    noon: '2026-06-21T04:00:00Z', // 北京时间 12:00
    dusk: '2026-06-21T10:30:00Z', // 北京时间 18:30
    midnight: '2026-06-21T16:00:00Z', // 北京时间 00:00
  }
  const iso = utcIsoByTime[timeOfDay]
  if (iso) {
    viewer.clock.currentTime = Cesium.JulianDate.fromIso8601(iso)
    viewer.clock.shouldAnimate = false
  }
}

/**
 * 6. 统一调度器：把后端 Spring AI 返回的 MapAction JSON 执行成真实地图动作
 */
export async function executeMapAction(viewer: Cesium.Viewer, action: MapAction): Promise<void> {
  console.log('[GeoAI] 执行地图指令:', action)

  switch (action.action) {
    case 'FLY_TO':
      if (action.lng != null && action.lat != null) {
        if (action.label) {
          addMarker(
            viewer,
            action.lng,
            action.lat,
            action.label,
            action.color ?? 'red',
            action.entityId,
          )
        }
        flyToLocation(viewer, action.lng, action.lat, action.height ?? 50_000)
      }
      break

    case 'ADD_MARKER':
      if (action.lng != null && action.lat != null) {
        addMarker(
          viewer,
          action.lng,
          action.lat,
          action.label ?? '标注点',
          action.color ?? 'yellow',
          action.entityId,
        )
      }
      break

    case 'ADD_GEOJSON':
      if (action.geojson) {
        await addGeoJson(viewer, action.geojson, action.label, action.color ?? 'cyan', action.entityId)
      }
      break

    case 'UPDATE_ENTITY':
      if (action.entityId) {
        updateEntity(action.entityId, action.color, action.label)
      }
      break

    case 'REMOVE_ENTITY':
      if (action.entityId) {
        removeEntity(viewer, action.entityId)
      }
      break

    case 'SWITCH_BASEMAP':
      if (action.style) {
        switchBasemap(viewer, action.style)
      }
      break

    case 'UPDATE_STYLE':
      if (action.style) {
        updateBasemapStyle(viewer, action.style)
      }
      break

    case 'SET_ENVIRONMENT':
      if (action.style) {
        setEnvironment(viewer, action.style)
      }
      break

    case 'CLEAR_MARKERS':
      clearMarkers(viewer)
      break

    case 'RESET_VIEW':
      resetView(viewer)
      break

    default:
      break
  }
}

/**
 * 7. 按顺序执行多工具 Agent 返回的动作指令队列（严格串行，防止异步 GeoJSON 竞态）
 */
export async function executeMapActions(viewer: Cesium.Viewer, actions: MapAction[]): Promise<void> {
  for (const action of actions) {
    if (viewer.isDestroyed()) return
    await executeMapAction(viewer, action)
  }
}

/**
 * 8. 初代客户端双向工具：读取 Cesium 当前真实相机姿态与视野范围（bbox）
 */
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

/**
 * 9. 初代客户端双向工具：截取当前三维地球画面（缩放到 maxWidth 的 JPEG Base64）
 */
export function captureMapScreenshot(
  viewer: Cesium.Viewer,
  maxWidth = 960,
  quality = 0.72,
): Record<string, unknown> {
  if (viewer.isDestroyed()) {
    return { ok: false, error: 'Cesium Viewer 已销毁' }
  }
  try {
    // 强制同步渲染一帧，确保刚执行的标绘或换底图已绘制到画布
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
