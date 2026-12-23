/**
 * 前端类型定义：和后端 Spring Boot 的接口返回字段一一对应！
 *
 * 读大项目时的秘诀：
 * 先看 types/ 目录，你就能立刻知道这个项目里流动的数据长什么样。
 */
export type MapActionType =
  | 'FLY_TO'
  | 'ADD_MARKER'
  | 'CLEAR_MARKERS'
  | 'RESET_VIEW'
  | 'CHAT'

export interface MapAction {
  action: MapActionType
  lng: number | null
  lat: number | null
  height: number | null
  label: string | null
  color: string | null
  reply: string
}

export interface AiHealthInfo {
  status: string
  profile: string
  baseUrl: string
  model: string
  apiKeyConfigured: boolean
}

export interface ChatItem {
  role: 'user' | 'ai'
  text: string
  rawAction?: MapAction
}
