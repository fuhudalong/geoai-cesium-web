import type { AgentEvent, AiHealthInfo, GeoAgentResponse, MapAction } from '../types/geo'

/**
 * 专门负责发 HTTP 请求的文件。
 * 学习期刻意不用 axios，用浏览器原生 fetch，让你看清请求的每一个细节：
 * - 请求地址 /api/... 会被 vite.config.ts 代理到 http://localhost:8080/api/...
 * - 响应状态码 response.ok
 * - 流式接口用 response.body.getReader() 逐块读取 SSE (Server-Sent Events)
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
 * 2. GeoAI 地图指令接口（一次性返回结构化 MapAction JSON）
 */
export async function sendGeoCommand(message: string): Promise<MapAction> {
  const response = await fetch('/api/geo/command', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      sessionId: 'geo-learning-session',
      message,
    }),
  })

  if (!response.ok) {
    const errorText = await response.text()
    throw new Error(`后端接口报错 (${response.status}): ${errorText}`)
  }

  return (await response.json()) as MapAction
}

/**
 * 2b. W2 GeoAI 多工具 Agent 接口（/api/geo/agent）
 * 一句话触发大模型自主调用 0~N 个后端 @Tool，返回自然语言总结 + MapAction 动作队列。
 */
export async function sendGeoAgent(message: string): Promise<GeoAgentResponse> {
  const response = await fetch('/api/geo/agent', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      sessionId: 'geo-agent-session',
      message,
    }),
  })

  if (!response.ok) {
    const errorText = await response.text()
    throw new Error(`Agent 接口报错 (${response.status}): ${errorText}`)
  }

  return (await response.json()) as GeoAgentResponse
}

/**
 * 2c. W2 显式 Agent 循环流式接口（/api/geo/agent/stream）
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
 * 3. SSE 流式对话接口（/api/ai/chat/stream）
 * 底层数据交互原理：
 * 后端返回 Content-Type: text/event-stream，格式是一行行 "data:某段文字\n\n"
 * 浏览器用 ReadableStream 边收边解码，每收到一小段就回调 onChunk(text)，实现打字机效果。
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

    // 把二进制 Uint8Array 解码成 UTF-8 字符串，stream: true 防止多字节中文被截断乱码
    buffer += decoder.decode(value, { stream: true })

    // SSE 协议按换行切分，处理所有以 "data:" 开头的有效行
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
