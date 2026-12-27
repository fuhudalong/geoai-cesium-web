import * as Cesium from 'cesium'
import type { MapAction } from '../types/geo'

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
let currentBasemapStyle: Record<string, unknown> = { theme: 'default' }

/**
 * 根据环境构造底图图层组合（支持 3 种来源，按优先级自动降级）：
 * 1. 若配置了 VITE_CUSTOM_TILE_URL：走本地/内网自定义 XYZ 瓦片（全离线）
 * 2. 若配置了 VITE_TIANDITU_TK：走天地图影像 + 中文注记（标准 WGS84/CGCS2000，无坐标偏移）
 * 3. 默认免 Key 开箱即用：走国内极速直连的高德卫星影像 + 中文路网注记叠加层
 *    （注意：高德为 GCJ-02 火星坐标，学习调试极快；正式测绘项目建议切天地图或自建 WGS84 瓦片）
 */
function buildBaseProviders(): {
  base: Cesium.ImageryProvider
  labelOverlay?: Cesium.ImageryProvider
  sourceName: string
} {
  const customUrl = import.meta.env.VITE_CUSTOM_TILE_URL?.trim()
  if (customUrl) {
    return {
      base: new Cesium.UrlTemplateImageryProvider({ url: customUrl }),
      sourceName: '自定义离线瓦片',
    }
  }

  const tdtTk = import.meta.env.VITE_TIANDITU_TK?.trim()
  if (tdtTk) {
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

  // 可选：在 .env.local 配置 VITE_MAP_PROVIDER=osm 可切换为无火星偏移的 OpenStreetMap (WGS84/EPSG:3857)
  if (import.meta.env.VITE_MAP_PROVIDER?.trim().toLowerCase() === 'osm') {
    return {
      base: new Cesium.OpenStreetMapImageryProvider({
        url: 'https://tile.openstreetmap.org/',
      }),
      sourceName: 'OpenStreetMap (WGS84 无偏移)',
    }
  }

  // 默认：高德卫星影像 (style=6) + 透明路网中文地名注记 (style=8)
  // subdomains 分流到 webst01~04，利用浏览器 HTTP 多域名并发加载瓦片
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
    sourceName: '高德影像 + 中文注记 (免Key直连)',
  }
}

/**
 * 1. 创建并初始化 Cesium Viewer（地球实例）
 */
export function createMapViewer(container: HTMLElement): Cesium.Viewer {
  const { base, labelOverlay, sourceName } = buildBaseProviders()
  console.log(`[GeoAI] 当前底图源: ${sourceName}`)

  const viewer = new Cesium.Viewer(container, {
    baseLayer: new Cesium.ImageryLayer(base),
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
 */
export function addGeoJson(
  viewer: Cesium.Viewer,
  geojson: Record<string, unknown>,
  label?: string | null,
  colorName = 'cyan',
  entityId?: string | null,
) {
  const safeColor = Cesium.Color.fromCssColorString(colorName) ?? Cesium.Color.CYAN

  if (entityId && geoJsonRegistry.has(entityId)) {
    const oldDs = geoJsonRegistry.get(entityId)!
    viewer.dataSources.remove(oldDs, true)
    geoJsonRegistry.delete(entityId)
  }

  void Cesium.GeoJsonDataSource.load(geojson, {
    stroke: safeColor,
    fill: safeColor.withAlpha(0.35),
    strokeWidth: 4,
    markerColor: safeColor,
    clampToGround: false,
  })
    .then((dataSource) => {
      dataSource.name = label ?? 'GeoJSON 图层'
      for (const entity of dataSource.entities.values) {
        if (entity.polyline) {
          entity.polyline.width = new Cesium.ConstantProperty(4)
          entity.polyline.material = new Cesium.ColorMaterialProperty(safeColor)
        }
        if (entity.polygon) {
          entity.polygon.material = new Cesium.ColorMaterialProperty(safeColor.withAlpha(0.35))
          entity.polygon.outlineColor = new Cesium.ConstantProperty(safeColor)
        }
      }
      if (entityId) {
        geoJsonRegistry.set(entityId, dataSource)
      }
      return viewer.dataSources.add(dataSource)
    })
    .catch((err) => {
      console.error('[GeoAI] GeoJSON 加载失败:', err)
    })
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
  viewer.entities.removeAll()
  viewer.dataSources.removeAll(true)
  markerRegistry.clear()
  geoJsonRegistry.clear()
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

  let base: Cesium.ImageryProvider
  let labelOverlay: Cesium.ImageryProvider | undefined
  let sourceName: string

  if (provider === 'custom' && (customUrl.startsWith('http://') || customUrl.startsWith('https://'))) {
    base = new Cesium.UrlTemplateImageryProvider({ url: customUrl })
    sourceName = `自定义底图 (${customUrl})`
  } else if (provider === 'amap_road') {
    base = new Cesium.UrlTemplateImageryProvider({
      url: 'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}',
      subdomains: ['1', '2', '3', '4'],
      maximumLevel: 18,
    })
    sourceName = '高德电子街道图'
  } else if (provider === 'amap_satellite') {
    base = new Cesium.UrlTemplateImageryProvider({
      url: 'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}',
      subdomains: ['1', '2', '3', '4'],
      maximumLevel: 18,
    })
    labelOverlay = new Cesium.UrlTemplateImageryProvider({
      url: 'https://webst0{s}.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}',
      subdomains: ['1', '2', '3', '4'],
      maximumLevel: 18,
    })
    sourceName = '高德卫星影像 + 中文注记'
  } else if (provider === 'osm') {
    base = new Cesium.OpenStreetMapImageryProvider({
      url: 'https://tile.openstreetmap.org/',
    })
    sourceName = 'OpenStreetMap (WGS84)'
  } else if (provider === 'carto_dark') {
    base = new Cesium.UrlTemplateImageryProvider({
      url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png',
      subdomains: ['a', 'b', 'c', 'd'],
      maximumLevel: 19,
    })
    sourceName = 'CartoDB Dark Matter (WGS84)'
  } else if (provider === 'arcgis_satellite') {
    base = new Cesium.UrlTemplateImageryProvider({
      url: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      maximumLevel: 19,
    })
    sourceName = 'ArcGIS World Imagery (WGS84)'
  } else if (provider === 'tianditu') {
    const tdtTk = import.meta.env.VITE_TIANDITU_TK?.trim()
    if (tdtTk) {
      base = new Cesium.UrlTemplateImageryProvider({
        url: `https://t{s}.tianditu.gov.cn/DataServer?T=img_w&x={x}&y={y}&l={z}&tk=${tdtTk}`,
        subdomains: ['0', '1', '2', '3', '4', '5', '6', '7'],
        maximumLevel: 18,
      })
      labelOverlay = new Cesium.UrlTemplateImageryProvider({
        url: `https://t{s}.tianditu.gov.cn/DataServer?T=cia_w&x={x}&y={y}&l={z}&tk=${tdtTk}`,
        subdomains: ['0', '1', '2', '3', '4', '5', '6', '7'],
        maximumLevel: 18,
      })
      sourceName = '天地图影像 + 注记 (WGS84)'
    } else {
      console.warn('[GeoAI] 未配置 VITE_TIANDITU_TK，自动回退默认底图')
      const fallback = buildBaseProviders()
      base = fallback.base
      labelOverlay = fallback.labelOverlay
      sourceName = fallback.sourceName
    }
  } else {
    const def = buildBaseProviders()
    base = def.base
    labelOverlay = def.labelOverlay
    sourceName = def.sourceName
  }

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
export function executeMapAction(viewer: Cesium.Viewer, action: MapAction) {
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
        addGeoJson(viewer, action.geojson, action.label, action.color ?? 'cyan', action.entityId)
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
 * 7. 按顺序执行多工具 Agent 返回的动作指令队列
 */
export function executeMapActions(viewer: Cesium.Viewer, actions: MapAction[]) {
  for (const action of actions) {
    executeMapAction(viewer, action)
  }
}
