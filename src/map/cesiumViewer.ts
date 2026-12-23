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

/**
 * 1. 创建并初始化 Cesium Viewer（地球实例）
 * 这里用免费的 ArcGIS 卫星影像瓦片，不需要 Cesium Ion Token 也能直接看到地球。
 * 以后想换天地图，只需把 url 换成天地图的 WMTS/XYZ 地址并附上你的 tk。
 */
export function createMapViewer(container: HTMLElement): Cesium.Viewer {
  const satelliteProvider = new Cesium.UrlTemplateImageryProvider({
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  })

  const viewer = new Cesium.Viewer(container, {
    baseLayer: new Cesium.ImageryLayer(satelliteProvider),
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
) {
  const cssColor = Cesium.Color.fromCssColorString(colorName)
  const safeColor = cssColor ?? Cesium.Color.RED

  viewer.entities.add({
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
}

/**
 * 4. 清空所有标注
 */
export function clearMarkers(viewer: Cesium.Viewer) {
  viewer.entities.removeAll()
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

/**
 * 6. 统一调度器：把后端 Spring AI 返回的 MapAction JSON 执行成真实地图动作
 */
export function executeMapAction(viewer: Cesium.Viewer, action: MapAction) {
  console.log('[GeoAI] 执行地图指令:', action)

  switch (action.action) {
    case 'FLY_TO':
      if (action.lng != null && action.lat != null) {
        if (action.label) {
          addMarker(viewer, action.lng, action.lat, action.label, action.color ?? 'red')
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
        )
      }
      break

    case 'CLEAR_MARKERS':
      clearMarkers(viewer)
      break

    case 'RESET_VIEW':
      resetView(viewer)
      break

    case 'CHAT':
    default:
      // 普通对话，不动地图
      break
  }
}
