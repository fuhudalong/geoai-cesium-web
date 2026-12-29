/**
 * 前端类型定义：和后端 Spring Boot 的接口返回字段一一对应。
 */
export type ScenePatchOp = 'UPSERT' | 'PATCH' | 'REMOVE' | 'CLEAR'

/**
 * 三维地球统一场景节点（对应后端 SceneNode.java）
 * - 系统槽位（id 以 "$" 开头）：$basemap / $basemap_filter / $environment / $camera
 * - 图层容器（kind 以 "layer." 开头）：layer.vector 等
 * - 地图要素（kind 如 geo.marker / geo.line / geo.polygon / military.arrow / military.zone / military.unit）
 */
export interface SceneNode {
  id: string
  kind: string
  layerId?: string | null
  name: string
  summary?: string | null
  spec: Record<string, unknown>
}

/**
 * 4 原语场景增量补丁（对应后端 ScenePatch.java，彻底取代旧 MapAction）
 */
export interface ScenePatch {
  op: ScenePatchOp
  id?: string | null
  kind?: string | null
  layerId?: string | null
  name?: string | null
  summary?: string | null
  spec?: Record<string, unknown> | null
}

/**
 * 显式 Agent 循环 SSE 事件：对应后端 AgentEvent.java
 */
export type AgentEventType =
  | 'step_start'
  | 'thinking_delta'
  | 'thinking'
  | 'text_delta'
  | 'tool_call'
  | 'tool_result'
  | 'client_tool_request'
  | 'plan_update'
  | 'final'
  | 'error'

export interface AgentEvent {
  type: AgentEventType
  seq: number | null
  step: number | null
  maxSteps: number | null
  tool: string | null
  args: string | null
  result: string | null
  durationMs: number | null
  reply: string | null
  patches?: ScenePatch[] | null
  /** 发射该事件的智能体角色名（main 或子智能体名如 vision-inspector） */
  agent?: string | null
}

export interface SessionView {
  sessionId: string
  title: string
  createdAt: string
  updatedAt: string
}

export interface HistoryEventView {
  entryId: string
  seq: number
  runId: string | null
  eventType: string
  content: string | null
  payload: Record<string, unknown> | null
  createdAt: string
}

export interface SessionDetailView {
  session: SessionView
  events: HistoryEventView[]
  sceneNodes: SceneNode[]
}

export interface AiHealthInfo {
  status: string
  profile: string
  baseUrl: string
  model: string
  apiKeyConfigured: boolean
}

export type ModelRole = 'SMART' | 'FAST' | 'VISION' | 'LOCAL' | 'EMBEDDING'
export type ThinkingLevel = 'low' | 'medium' | 'high'

export interface ModelEndpointView {
  id: string
  role: ModelRole
  provider: string
  displayName: string
  baseUrl: string
  completionsPath: string
  modelName: string
  apiKeyEnv: string | null
  apiKeyConfigured: boolean
  apiKeyMasked: string | null
  supportsThinking: boolean
  supportsVision: boolean
  enabled: boolean
  isDefault: boolean
  priority: number
  updatedAt: string | null
}

export interface ModelEndpointUpsertRequest {
  id: string
  role: ModelRole
  provider: string
  displayName: string
  baseUrl: string
  completionsPath?: string
  modelName: string
  apiKeyEnv?: string | null
  apiKey?: string | null
  supportsThinking?: boolean
  supportsVision?: boolean
  enabled?: boolean
  isDefault?: boolean
  priority?: number
}

export interface ModelProbeResult {
  id: string
  modelName: string
  ok: boolean
  latencyMs: number
  message: string
}

export interface PlanStep {
  title: string
  status: 'pending' | 'in_progress' | 'done' | 'failed'
}

export interface ChatItem {
  role: 'user' | 'ai'
  text: string
  isWelcome?: boolean
  seq?: number | null
  rawPatches?: ScenePatch[]
  agentSteps?: AgentEvent[]
  planSteps?: PlanStep[]
}

/**
 * 知识库（RAG）视图类型：与后端 com.learning.ai.rag 一一对应
 */
export interface KbCollectionView {
  id: string
  name: string
  description: string
  documentCount: number
  chunkCount: number
  createdAt: string | null
  updatedAt: string | null
}

export interface KbDocumentView {
  id: string
  kbId: string
  title: string
  sourceType: string
  status: 'pending' | 'ready' | 'failed'
  errorMessage: string | null
  chunkCount: number
  embeddingModel: string | null
  createdAt: string | null
  updatedAt: string | null
}

export interface KbChunkView {
  id: number
  docId: string
  chunkIndex: number
  heading: string
  content: string
}

export interface KbPreviewChunk {
  index: number
  heading: string
  content: string
}

export interface KnowledgeHit {
  chunkId: number
  kbId: string
  kbName: string
  docId: string
  docTitle: string
  heading: string
  content: string
  score: number
}

export interface KnowledgeSearchResponse {
  tookMs: number
  hits: KnowledgeHit[]
}
