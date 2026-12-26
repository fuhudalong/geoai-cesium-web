import type {
  AgentEvent,
  AiHealthInfo,
  ModelEndpointUpsertRequest,
  ModelEndpointView,
  ModelProbeResult,
  SessionDetailView,
  SessionView,
} from '../types/geo'

/**
 * 统一 HTTP / SSE 请求层。
 * /api/... 会被 vite.config.ts 代理到 http://localhost:8080/api/...
 */

/**
 * 1. 查询后端当前生效的默认模型配置
 */
export async function fetchAiHealth(): Promise<AiHealthInfo> {
  const response = await fetch('/api/ai/health')
  if (!response.ok) {
    throw new Error(`健康检查失败 (${response.status})`)
  }
  return (await response.json()) as AiHealthInfo
}

/**
 * 2. 一体化对话 + 地图指挥（显式 Agent 循环 SSE）
 */
export async function streamGeoAgent(
  sessionId: string,
  message: string,
  onEvent: (event: AgentEvent) => void,
): Promise<void> {
  const response = await fetch('/api/geo/agent/stream', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({ sessionId, message }),
  })

  if (!response.ok || !response.body) {
    const errorText = await response.text()
    throw new Error(`Agent 流式接口报错 (${response.status}): ${errorText}`)
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''

  while (true) {
    const { done, value } = await reader.read()
    if (done) break

    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''

    for (const line of lines) {
      if (line.startsWith('data:')) {
        const raw = line.slice(5).trim()
        if (!raw) continue
        try {
          onEvent(JSON.parse(raw) as AgentEvent)
        } catch (err) {
          console.warn('[GeoAI] 跳过无法解析的 SSE 行:', raw, err)
        }
      }
    }
  }
}

/**
 * 3. 模型路由配置与测速接口（对应后端 com.learning.ai.llm.LlmController）
 */
export async function fetchModels(): Promise<ModelEndpointView[]> {
  const response = await fetch('/api/llm/models')
  if (!response.ok) {
    throw new Error(`获取模型列表失败 (${response.status})`)
  }
  return (await response.json()) as ModelEndpointView[]
}

export async function setDefaultModel(id: string): Promise<ModelEndpointView[]> {
  const response = await fetch(`/api/llm/models/${encodeURIComponent(id)}/default`, {
    method: 'POST',
  })
  if (!response.ok) {
    throw new Error(`切换默认模型失败 (${response.status})`)
  }
  return (await response.json()) as ModelEndpointView[]
}

export async function toggleModelEnabled(id: string): Promise<ModelEndpointView[]> {
  const response = await fetch(`/api/llm/models/${encodeURIComponent(id)}/toggle`, {
    method: 'POST',
  })
  if (!response.ok) {
    throw new Error(`切换模型状态失败 (${response.status})`)
  }
  return (await response.json()) as ModelEndpointView[]
}

export async function testModel(id: string): Promise<ModelProbeResult> {
  const response = await fetch(`/api/llm/models/${encodeURIComponent(id)}/test`, {
    method: 'POST',
  })
  if (!response.ok) {
    throw new Error(`测速请求失败 (${response.status})`)
  }
  return (await response.json()) as ModelProbeResult
}

export async function upsertModel(
  payload: ModelEndpointUpsertRequest,
): Promise<ModelEndpointView[]> {
  const response = await fetch('/api/llm/models', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!response.ok) {
    const errText = await response.text()
    throw new Error(`保存模型失败 (${response.status}): ${errText}`)
  }
  return (await response.json()) as ModelEndpointView[]
}

export async function deleteModel(id: string): Promise<ModelEndpointView[]> {
  const response = await fetch(`/api/llm/models/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
  if (!response.ok) {
    let msg = `删除模型失败 (${response.status})`
    try {
      const data = (await response.json()) as { message?: string }
      if (data.message) msg = data.message
    } catch {
      // ignore non-json error body
    }
    throw new Error(msg)
  }
  return (await response.json()) as ModelEndpointView[]
}

/**
 * 4. 多会话管理、历史恢复与线性撤回接口（对应后端 SessionController）
 */
export async function fetchSessions(): Promise<SessionView[]> {
  const response = await fetch('/api/sessions')
  if (!response.ok) {
    throw new Error(`获取会话列表失败 (${response.status})`)
  }
  return (await response.json()) as SessionView[]
}

export async function createSession(title?: string): Promise<SessionView> {
  const response = await fetch('/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(title ? { title } : {}),
  })
  if (!response.ok) {
    throw new Error(`新建会话失败 (${response.status})`)
  }
  return (await response.json()) as SessionView
}

export async function fetchSessionDetail(sessionId: string): Promise<SessionDetailView> {
  const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`)
  if (!response.ok) {
    throw new Error(`加载会话详情失败 (${response.status})`)
  }
  return (await response.json()) as SessionDetailView
}

export async function rollbackSession(
  sessionId: string,
  seq: number,
): Promise<SessionDetailView> {
  const response = await fetch(
    `/api/sessions/${encodeURIComponent(sessionId)}/rollback?seq=${seq}`,
    { method: 'POST' },
  )
  if (!response.ok) {
    throw new Error(`撤回失败 (${response.status})`)
  }
  return (await response.json()) as SessionDetailView
}

export async function deleteSessionApi(sessionId: string): Promise<void> {
  const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
  })
  if (!response.ok) {
    throw new Error(`删除会话失败 (${response.status})`)
  }
}
