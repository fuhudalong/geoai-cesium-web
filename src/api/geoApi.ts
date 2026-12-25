import type { AgentEvent, AiHealthInfo } from '../types/geo'

/**
 * 统一 HTTP / SSE 请求层。
 * /api/... 会被 vite.config.ts 代理到 http://localhost:8080/api/...
 */

/**
 * 1. 查询后端当前生效的模型配置（Profile / Model / Key 是否已配）
 */
export async function fetchAiHealth(): Promise<AiHealthInfo> {
  const response = await fetch('/api/ai/health')
  if (!response.ok) {
    throw new Error(`健康检查失败 (${response.status})`)
  }
  return (await response.json()) as AiHealthInfo
}

/**
 * 2. 显式 Agent 循环流式接口（/api/geo/agent/stream）
 * 后端按 SSE 实时推送每一步 step_start / tool_call / tool_result / final / error JSON。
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
 * 3. 通用 SSE 流式对话接口（/api/ai/chat/stream）
 */
export async function streamAiChat(
  sessionId: string,
  message: string,
  onChunk: (chunk: string) => void,
): Promise<void> {
  const response = await fetch('/api/ai/chat/stream', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({ sessionId, message }),
  })

  if (!response.ok || !response.body) {
    const errorText = await response.text()
    throw new Error(`流式接口报错 (${response.status}): ${errorText}`)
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
        const chunk = line.slice(5)
        if (chunk) {
          onChunk(chunk)
        }
      }
    }
  }
}
