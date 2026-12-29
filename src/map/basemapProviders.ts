import * as Cesium from 'cesium'

/**
 * 底图瓦片数据源与滤镜预设配置（从 cesiumViewer.ts 拆出，专注影像层管理）。
 */
export interface BasemapProviderBundle {
  base: Cesium.ImageryProvider
  labelOverlay?: Cesium.ImageryProvider
  sourceName: string
}

export const BASEMAP_PRESETS: Record<
  string,
  { brightness: number; contrast: number; saturation: number; hue: number; gamma: number }
> = {
  default: { brightness: 1.0, contrast: 1.0, saturation: 1.0, hue: 0.0, gamma: 1.0 },
  dark: { brightness: 0.45, contrast: 1.35, saturation: 0.35, hue: 0.0, gamma: 0.8 },
  night: { brightness: 0.32, contrast: 1.45, saturation: 0.65, hue: 0.6, gamma: 0.75 },
  blueprint: { brightness: 0.55, contrast: 1.4, saturation: 1.25, hue: 1.4, gamma: 0.85 },
  vintage: { brightness: 0.9, contrast: 1.1, saturation: 0.45, hue: -0.2, gamma: 1.15 },
}

function buildAmapSatelliteProviders(): BasemapProviderBundle {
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

export function buildDefaultBaseProviders(): BasemapProviderBundle {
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

export function resolveBasemapProviders(provider: string, customUrl = ''): BasemapProviderBundle {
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
