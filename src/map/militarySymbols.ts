/**
 * 轻量军标 SVG 图标生成器（零第三方重依赖，完美适配 Cesium 1.124 BillboardGraphics）。
 *
 * 支持 8 类常见战术军标（红方 / 蓝方 / 中立阵营配色）：
 * - hq        指挥所 / 司令部（旗帜 + 五角星）
 * - infantry  步兵 / 集团军（标准矩形交叉线 ✕）
 * - armor     装甲 / 坦克（标准椭圆履带）
 * - artillery 炮兵 / 火箭炮（实心圆点）
 * - navy      海军 / 渡江船队（船锚）
 * - airforce  空军 / 航空兵（双翼）
 * - crossing  渡口 / 突破口（双锋突破标）
 * - target    目标 / 高地（准星靶标）
 */

const FACTION_PALETTE: Record<string, { stroke: string; fill: string }> = {
  red: { stroke: '#ff4d4f', fill: 'rgba(127, 29, 29, 0.88)' },
  blue: { stroke: '#3b82f6', fill: 'rgba(30, 58, 138, 0.88)' },
  neutral: { stroke: '#f59e0b', fill: 'rgba(120, 53, 15, 0.88)' },
}

const iconCache = new Map<string, string>()

export function buildMilitarySymbolDataUrl(unitType = 'infantry', faction = 'red'): string {
  const safeUnit = unitType.toLowerCase()
  const safeFaction = faction.toLowerCase()
  const key = `${safeUnit}::${safeFaction}`
  const cached = iconCache.get(key)
  if (cached) return cached

  const palette = FACTION_PALETTE[safeFaction] ?? FACTION_PALETTE.red
  const glyph = buildGlyphSvg(safeUnit)

  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="52" height="40" viewBox="0 0 52 40">',
    `<rect x="4" y="4" width="44" height="32" rx="4" fill="${palette.fill}" stroke="${palette.stroke}" stroke-width="2.6"/>`,
    glyph,
    '</svg>',
  ].join('')

  const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  iconCache.set(key, dataUrl)
  return dataUrl
}

function buildGlyphSvg(unitType: string): string {
  switch (unitType) {
    case 'hq':
      return '<polygon points="26,9 29,17 37,17 30.5,22 33,30 26,25 19,30 21.5,22 15,17 23,17" fill="#ffffff"/>'
    case 'armor':
      return '<rect x="13" y="13" width="26" height="14" rx="7" fill="none" stroke="#ffffff" stroke-width="2.4"/>'
    case 'artillery':
      return '<circle cx="26" cy="20" r="6.5" fill="#ffffff"/>'
    case 'navy':
      return '<path d="M26 10v18M20 15h12M17 22c2 5 6 7 9 7s7-2 9-7" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round"/>'
    case 'airforce':
      return '<path d="M12 24l14-10 14 10M26 14v14M20 26h12" fill="none" stroke="#ffffff" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>'
    case 'crossing':
      return '<path d="M13 20h24M29 13l8 7-8 7M21 13l8 7-8 7" fill="none" stroke="#ffffff" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>'
    case 'target':
      return '<circle cx="26" cy="20" r="8" fill="none" stroke="#ffffff" stroke-width="2.2"/><path d="M26 9v5M26 26v5M15 20h5M32 20h5" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round"/>'
    case 'infantry':
    default:
      return '<line x1="6" y1="6" x2="46" y2="34" stroke="#ffffff" stroke-width="2.2"/><line x1="46" y1="6" x2="6" y2="34" stroke="#ffffff" stroke-width="2.2"/>'
  }
}
