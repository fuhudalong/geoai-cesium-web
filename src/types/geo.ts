/**
 * 前端类型定义：和后端 Spring Boot 的接口返回字段一一对应！
 *
 * 读大项目时的秘诀：
 * 先看 types/ 目录，你就能立刻知道这个项目里流动的数据长什么样。
 */
export type MapActionType =
  | 'FLY_TO'
  | 'ADD_MARKER'
  | 'ADD_GEOJSON'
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
  reply: string | null
  geojson?: Record<string, unknown> | null
}

/**
 * W2 多工具 Agent 接口返回体：对应后端 GeoAgentResponse.java
 */
export interface GeoAgentResponse {
  reply: string
  actions: MapAction[]
}

/**
 * W2 显式 Agent 循环 SSE 事件：对应后端 AgentEvent.java
 */
export type AgentEventType =
  | 'step_start'
  | 'tool_call'
  | 'tool_result'
  | 'final'
  | 'error'

export interface AgentEvent {
  type: AgentEventType
  step: number | null
  maxSteps: number | null
  tool: string | null
  args: string | null
  result: string | null
  durationMs: number | null
  reply: string | null
  actions: MapAction[] | null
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
  rawActions?: MapAction[]
  agentSteps?: AgentEvent[]
}
