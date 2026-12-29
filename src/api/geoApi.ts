import type {
  AgentEvent,
  AiHealthInfo,
  KbChunkView,
  KbCollectionView,
  KbDocumentView,
  KbPreviewChunk,
  KnowledgeSearchResponse,
  ModelEndpointUpsertRequest,
  ModelEndpointView,
  ModelProbeResult,
  ScenePatch,
  SessionDetailView,
  SessionView,
  ThinkingLevel,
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
  signal?: AbortSignal,
  options?: {
    modelEndpointId?: string | null
    thinkingLevel?: ThinkingLevel
    kbIds?: string[]
  },
): Promise<void> {
  const response = await fetch('/api/geo/agent/stream', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({
      sessionId,
      message,
      modelEndpointId: options?.modelEndpointId || undefined,
      thinkingLevel: options?.thinkingLevel || undefined,
      kbIds: options?.kbIds && options.kbIds.length > 0 ? options.kbIds : undefined,
    }),
    signal,
  })

  if (!response.ok || !response.body) {
    const errorText = await response.text()
    throw new Error(`Agent 流式接口报错 (${response.status}): ${errorText}`)
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''

  const emitLine = (line: string) => {
    if (!line.startsWith('data:')) return
    const raw = line.slice(5).trim()
    if (!raw) return
    try {
      onEvent(JSON.parse(raw) as AgentEvent)
    } catch (err) {
      console.warn('[GeoAI] 跳过无法解析的 SSE 行:', raw, err)
    }
  }

  while (true) {
    const { done, value } = await reader.read()
    if (done) break

    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''

    for (const line of lines) {
      emitLine(line)
    }
  }

  // Flush 解码器残余字节与最后一行（无末尾换行符时）
  buffer += decoder.decode()
  if (buffer.trim()) {
    for (const line of buffer.split('\n')) {
      emitLine(line)
    }
  }
}

/**
 * 2b. 客户端双向工具回传接口：浏览器执行完 Cesium 相机读取或截图后，POST 结果唤醒后端挂起线程
 */
export async function submitClientToolResult(
  sessionId: string,
  runId: string,
  callId: string,
  result: string,
): Promise<void> {
  const response = await fetch('/api/geo/agent/tool-result', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, runId, callId, result }),
  })
  if (!response.ok) {
    const errText = await response.text().catch(() => '')
    console.warn(`[GeoAI] 客户端工具回传失败 (${response.status}):`, errText)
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
    throw new Error(`切换模型启用状态失败 (${response.status})`)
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

/**
 * 4b. 将用户在地图图层面板上的手动操作（显隐、透明度、删层、清屏）同步为 SCENE_PATCH 落库，
 * 保证 F5 刷新重放与大模型下一轮看到的 SceneState 始终一致。
 */
export async function submitUiScenePatch(sessionId: string, patch: ScenePatch): Promise<void> {
  if (!sessionId) return
  try {
    const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/scene-patch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
    if (!response.ok) {
      console.warn(`[GeoAI] 同步图层手动变更失败 (${response.status})`)
    }
  } catch (err) {
    console.warn('[GeoAI] 同步图层手动变更异常:', err)
  }
}

/**
 * 5. 独立知识库（RAG）管理、切片预览与语义召回测试接口（对应后端 KnowledgeController）
 */
async function readApiError(response: Response, fallback: string): Promise<string> {
  try {
    const data = (await response.json()) as { error?: string; message?: string }
    if (data.error) return data.error
    if (data.message) return data.message
  } catch {
    // ignore non-json
  }
  return `${fallback} (${response.status})`
}

export async function fetchKbCollections(): Promise<KbCollectionView[]> {
  const response = await fetch('/api/kb/collections')
  if (!response.ok) throw new Error(await readApiError(response, '获取知识库列表失败'))
  return (await response.json()) as KbCollectionView[]
}

export async function createKbCollection(
  name: string,
  description: string,
): Promise<KbCollectionView> {
  const response = await fetch('/api/kb/collections', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, description }),
  })
  if (!response.ok) throw new Error(await readApiError(response, '创建知识库失败'))
  return (await response.json()) as KbCollectionView
}

export async function updateKbCollection(
  kbId: string,
  name: string,
  description: string,
): Promise<KbCollectionView> {
  const response = await fetch(`/api/kb/collections/${encodeURIComponent(kbId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, description }),
  })
  if (!response.ok) throw new Error(await readApiError(response, '更新知识库失败'))
  return (await response.json()) as KbCollectionView
}

export async function deleteKbCollection(kbId: string): Promise<void> {
  const response = await fetch(`/api/kb/collections/${encodeURIComponent(kbId)}`, {
    method: 'DELETE',
  })
  if (!response.ok) throw new Error(await readApiError(response, '删除知识库失败'))
}

export async function fetchKbDocuments(kbId: string): Promise<KbDocumentView[]> {
  const response = await fetch(`/api/kb/collections/${encodeURIComponent(kbId)}/documents`)
  if (!response.ok) throw new Error(await readApiError(response, '获取文档列表失败'))
  return (await response.json()) as KbDocumentView[]
}

export async function ingestKbText(
  kbId: string,
  payload: {
    title: string
    content: string
    sourceType?: string
    maxChars?: number
    overlap?: number
  },
): Promise<KbDocumentView> {
  const response = await fetch(`/api/kb/collections/${encodeURIComponent(kbId)}/documents/text`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!response.ok) throw new Error(await readApiError(response, '文档入库失败'))
  return (await response.json()) as KbDocumentView
}

export async function previewKbChunks(
  content: string,
  maxChars?: number,
  overlap?: number,
): Promise<KbPreviewChunk[]> {
  const response = await fetch('/api/kb/chunks/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content, maxChars, overlap }),
  })
  if (!response.ok) throw new Error(await readApiError(response, '切片预览失败'))
  return (await response.json()) as KbPreviewChunk[]
}

export async function fetchKbDocChunks(docId: string): Promise<KbChunkView[]> {
  const response = await fetch(`/api/kb/documents/${encodeURIComponent(docId)}/chunks`)
  if (!response.ok) throw new Error(await readApiError(response, '获取切片失败'))
  return (await response.json()) as KbChunkView[]
}

export async function deleteKbDocument(docId: string): Promise<void> {
  const response = await fetch(`/api/kb/documents/${encodeURIComponent(docId)}`, {
    method: 'DELETE',
  })
  if (!response.ok) throw new Error(await readApiError(response, '删除文档失败'))
}

export async function searchKb(
  query: string,
  kbIds?: string[],
  topK = 5,
): Promise<KnowledgeSearchResponse> {
  const response = await fetch('/api/kb/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query,
      kbIds: kbIds && kbIds.length > 0 ? kbIds : undefined,
      topK,
    }),
  })
  if (!response.ok) throw new Error(await readApiError(response, '语义召回测试失败'))
  return (await response.json()) as KnowledgeSearchResponse
}
