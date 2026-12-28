<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  createKbCollection,
  deleteKbCollection,
  deleteKbDocument,
  fetchKbCollections,
  fetchKbDocChunks,
  fetchKbDocuments,
  ingestKbText,
  previewKbChunks,
  searchKb,
  updateKbCollection,
} from '../api/geoApi'
import type {
  KbChunkView,
  KbCollectionView,
  KbDocumentView,
  KbPreviewChunk,
  KnowledgeHit,
} from '../types/geo'

const props = defineProps<{
  collections: KbCollectionView[]
}>()

const emit = defineEmits<{
  (e: 'update:collections', list: KbCollectionView[]): void
  (e: 'back'): void
}>()

const activeKbId = ref<string>('')
const subView = ref<'docs' | 'search'>('docs')
const errorMsg = ref<string | null>(null)
const successMsg = ref<string | null>(null)

// 建库 / 编辑库弹窗
const kbModalOpen = ref(false)
const kbEditingId = ref<string | null>(null)
const kbFormName = ref('')
const kbFormDesc = ref('')
const kbSaving = ref(false)

// 当前库文档列表
const documents = ref<KbDocumentView[]>([])
const loadingDocs = ref(false)

// 上传 .md / 粘贴文本 + 切分参数
const ingestTitle = ref('')
const ingestContent = ref('')
const ingestSourceType = ref<'markdown' | 'text'>('markdown')
const chunkMaxChars = ref(600)
const chunkOverlap = ref(80)
const ingesting = ref(false)
const previewing = ref(false)
const previewChunks = ref<KbPreviewChunk[]>([])
const fileInputRef = ref<HTMLInputElement | null>(null)

// 查看已入库文档切片弹窗
const chunksModalOpen = ref(false)
const chunksModalTitle = ref('')
const docChunks = ref<KbChunkView[]>([])
const loadingChunks = ref(false)

// 召回测试沙盒
const searchQuery = ref('')
const searchScope = ref<'current' | 'all'>('current')
const searchTopK = ref(5)
const searching = ref(false)
const searchTookMs = ref<number | null>(null)
const searchHits = ref<KnowledgeHit[]>([])

const activeKb = computed(
  () => props.collections.find((c) => c.id === activeKbId.value) ?? null,
)

watch(
  () => props.collections,
  (list) => {
    if (!list.length) {
      activeKbId.value = ''
      documents.value = []
      return
    }
    if (!list.some((c) => c.id === activeKbId.value)) {
      activeKbId.value = list[0].id
    }
  },
  { immediate: true },
)

watch(activeKbId, async (kbId) => {
  errorMsg.value = null
  successMsg.value = null
  if (!kbId) {
    documents.value = []
    return
  }
  await loadDocuments(kbId)
}, { immediate: true })

async function refreshCollections() {
  const list = await fetchKbCollections()
  emit('update:collections', list)
}

async function loadDocuments(kbId: string) {
  loadingDocs.value = true
  try {
    documents.value = await fetchKbDocuments(kbId)
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '加载文档失败'
  } finally {
    loadingDocs.value = false
  }
}

function openCreateKb() {
  kbEditingId.value = null
  kbFormName.value = ''
  kbFormDesc.value = ''
  errorMsg.value = null
  kbModalOpen.value = true
}

function openEditKb(kb: KbCollectionView) {
  kbEditingId.value = kb.id
  kbFormName.value = kb.name
  kbFormDesc.value = kb.description
  errorMsg.value = null
  kbModalOpen.value = true
}

async function handleSaveKb() {
  if (!kbFormName.value.trim()) {
    errorMsg.value = '请填写知识库名称'
    return
  }
  kbSaving.value = true
  errorMsg.value = null
  try {
    if (kbEditingId.value) {
      await updateKbCollection(kbEditingId.value, kbFormName.value, kbFormDesc.value)
    } else {
      const created = await createKbCollection(kbFormName.value, kbFormDesc.value)
      activeKbId.value = created.id
    }
    await refreshCollections()
    kbModalOpen.value = false
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '保存知识库失败'
  } finally {
    kbSaving.value = false
  }
}

async function handleDeleteKb(kbId: string) {
  errorMsg.value = null
  try {
    await deleteKbCollection(kbId)
    await refreshCollections()
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '删除知识库失败'
  }
}

function triggerFilePick() {
  fileInputRef.value?.click()
}

async function handleFileSelected(ev: Event) {
  const input = ev.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  try {
    const text = await file.text()
    ingestTitle.value = file.name.replace(/\.(md|markdown|txt)$/i, '')
    ingestContent.value = text
    ingestSourceType.value = /\.md$|\.markdown$/i.test(file.name) ? 'markdown' : 'text'
    previewChunks.value = []
    successMsg.value = `已读取本地文件「${file.name}」（${text.length} 字），可先预览切分再向量化入库`
    errorMsg.value = null
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '读取文件失败'
  } finally {
    input.value = ''
  }
}

async function handlePreviewChunks() {
  if (!ingestContent.value.trim()) {
    errorMsg.value = '请先选择 .md/.txt 文件或粘贴文档正文'
    return
  }
  previewing.value = true
  errorMsg.value = null
  try {
    previewChunks.value = await previewKbChunks(
      ingestContent.value,
      chunkMaxChars.value,
      chunkOverlap.value,
    )
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '切片预览失败'
  } finally {
    previewing.value = false
  }
}

async function handleIngest() {
  if (!activeKbId.value) return
  if (!ingestTitle.value.trim() || !ingestContent.value.trim()) {
    errorMsg.value = '请填写文档标题并输入或导入正文'
    return
  }
  ingesting.value = true
  errorMsg.value = null
  successMsg.value = null
  try {
    const doc = await ingestKbText(activeKbId.value, {
      title: ingestTitle.value.trim(),
      content: ingestContent.value,
      sourceType: ingestSourceType.value,
      maxChars: chunkMaxChars.value,
      overlap: chunkOverlap.value,
    })
    ingestTitle.value = ''
    ingestContent.value = ''
    previewChunks.value = []
    successMsg.value = `「${doc.title}」入库成功：切分 ${doc.chunkCount} 段，模型 ${doc.embeddingModel ?? 'bge-m3'}`
    await Promise.all([refreshCollections(), loadDocuments(activeKbId.value)])
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '向量化入库失败'
  } finally {
    ingesting.value = false
  }
}

async function openDocChunks(doc: KbDocumentView) {
  chunksModalTitle.value = `${doc.title}（${doc.chunkCount} 段切片）`
  chunksModalOpen.value = true
  loadingChunks.value = true
  docChunks.value = []
  try {
    docChunks.value = await fetchKbDocChunks(doc.id)
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '加载切片失败'
  } finally {
    loadingChunks.value = false
  }
}

async function handleDeleteDoc(docId: string) {
  if (!activeKbId.value) return
  errorMsg.value = null
  try {
    await deleteKbDocument(docId)
    await Promise.all([refreshCollections(), loadDocuments(activeKbId.value)])
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '删除文档失败'
  }
}

async function handleSearchTest() {
  if (!searchQuery.value.trim()) return
  searching.value = true
  errorMsg.value = null
  try {
    const kbIds =
      searchScope.value === 'current' && activeKbId.value ? [activeKbId.value] : undefined
    const res = await searchKb(searchQuery.value.trim(), kbIds, searchTopK.value)
    searchTookMs.value = res.tookMs
    searchHits.value = res.hits
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '召回测试失败'
  } finally {
    searching.value = false
  }
}

function scoreColor(score: number): string {
  if (score >= 0.7) return 'green'
  if (score >= 0.5) return 'blue'
  return 'default'
}
</script>

<template>
  <div class="kb-shell">
    <header class="pane-header">
      <h2 class="pane-title">知识库配置（RAG）</h2>
      <div class="header-actions">
        <a-button size="small" type="primary" @click="openCreateKb">＋ 新建库</a-button>
        <a-button size="small" type="text" @click="emit('back')">返回对话</a-button>
      </div>
    </header>

    <div class="kb-body">
      <a-alert v-if="errorMsg" :message="errorMsg" type="error" show-icon closable @close="errorMsg = null" />
      <a-alert v-if="successMsg" :message="successMsg" type="success" show-icon closable @close="successMsg = null" />

      <!-- 1. 多知识库切换栏 -->
      <div class="section-block">
        <div class="section-label">我的知识库（{{ collections.length }}）</div>
        <div v-if="collections.length === 0" class="empty-box">
          <div class="empty-text">还没有知识库，先创建一个（例如：经典战史库 / 地理规划库）</div>
          <a-button size="small" type="primary" @click="openCreateKb">＋ 创建第一个知识库</a-button>
        </div>
        <div v-else class="kb-list">
          <div
            v-for="kb in collections"
            :key="kb.id"
            class="kb-card"
            :class="{ active: kb.id === activeKbId }"
            @click="activeKbId = kb.id"
          >
            <div class="kb-card-top">
              <span class="kb-name">{{ kb.name }}</span>
              <span class="kb-meta">{{ kb.documentCount }} 篇 · {{ kb.chunkCount }} 切片</span>
            </div>
            <div v-if="kb.description" class="kb-desc" :title="kb.description">
              {{ kb.description }}
            </div>
            <div class="kb-card-actions" @click.stop>
              <a-button size="small" type="link" @click="openEditKb(kb)">编辑</a-button>
              <a-popconfirm
                title="删除知识库将级联清空其所有文档与向量，确定删除？"
                ok-text="删除"
                cancel-text="取消"
                @confirm="handleDeleteKb(kb.id)"
              >
                <a-button size="small" type="link" danger>删除</a-button>
              </a-popconfirm>
            </div>
          </div>
        </div>
      </div>

      <!-- 2. 选中知识库的工作区 -->
      <template v-if="activeKb">
        <div class="sub-switch">
          <a-segmented
            v-model:value="subView"
            size="small"
            block
            :options="[
              { label: '📄 文档导入与切分', value: 'docs' },
              { label: '🔍 语义召回测试', value: 'search' },
            ]"
          />
        </div>

        <!-- 2A. 文档导入、切分预览与文档列表 -->
        <template v-if="subView === 'docs'">
          <div class="panel-card">
            <div class="panel-card-head">
              <span class="panel-card-title">导入 Markdown / 文本</span>
              <a-button size="small" @click="triggerFilePick">📂 选择 .md / .txt 文件</a-button>
              <input
                ref="fileInputRef"
                type="file"
                accept=".md,.markdown,.txt,text/markdown,text/plain"
                style="display: none"
                @change="handleFileSelected"
              />
            </div>

            <a-input
              v-model:value="ingestTitle"
              size="small"
              placeholder="文档标题（如：渡江战役三路突击纪要）"
              class="mb-8"
            />
            <a-textarea
              v-model:value="ingestContent"
              :rows="5"
              placeholder="粘贴 Markdown / 文献正文，或点击右上角导入本地 .md 文件（支持按 # / ## 标题自动归属章节）…"
              class="mb-8"
            />

            <div class="chunk-params">
              <label class="param-item">
                <span>单段上限(字)</span>
                <a-input-number v-model:value="chunkMaxChars" size="small" :min="150" :max="2000" :step="50" style="width: 82px" />
              </label>
              <label class="param-item">
                <span>重叠 Overlap(字)</span>
                <a-input-number v-model:value="chunkOverlap" size="small" :min="0" :max="400" :step="20" style="width: 76px" />
              </label>
            </div>

            <div class="ingest-actions">
              <a-button size="small" :loading="previewing" @click="handlePreviewChunks">
                ✂ 预览切分
              </a-button>
              <a-button size="small" type="primary" :loading="ingesting" @click="handleIngest">
                ⚡ 向量化入库
              </a-button>
            </div>

            <!-- 切分预览列表 -->
            <div v-if="previewChunks.length > 0" class="preview-box">
              <div class="preview-head">
                切分预览（共 {{ previewChunks.length }} 段，尚未写入数据库）
                <a-button size="small" type="link" @click="previewChunks = []">收起</a-button>
              </div>
              <div v-for="c in previewChunks" :key="c.index" class="chunk-item">
                <div class="chunk-meta">
                  <span>#{{ c.index + 1 }}</span>
                  <span v-if="c.heading" class="chunk-heading">{{ c.heading }}</span>
                  <span class="chunk-len">{{ c.content.length }} 字</span>
                </div>
                <div class="chunk-text">{{ c.content }}</div>
              </div>
            </div>
          </div>

          <div class="panel-card">
            <div class="panel-card-head">
              <span class="panel-card-title">库内文档（{{ documents.length }}）</span>
              <a-button size="small" type="text" :loading="loadingDocs" @click="loadDocuments(activeKb.id)">
                刷新
              </a-button>
            </div>

            <div v-if="documents.length === 0" class="empty-inline">
              当前知识库暂无文档，导入一篇 Markdown 试试！
            </div>
            <div v-else class="doc-list">
              <div v-for="doc in documents" :key="doc.id" class="doc-row">
                <div class="doc-main">
                  <div class="doc-title">{{ doc.title }}</div>
                  <div class="doc-sub">
                    <a-tag :color="doc.status === 'ready' ? 'green' : 'red'">{{ doc.status }}</a-tag>
                    <span>{{ doc.chunkCount }} 切片</span>
                    <span v-if="doc.embeddingModel">· {{ doc.embeddingModel }}</span>
                  </div>
                </div>
                <div class="doc-ops">
                  <a-button size="small" type="link" @click="openDocChunks(doc)">查看切片</a-button>
                  <a-popconfirm title="确定删除这篇文档及其向量？" ok-text="删除" cancel-text="取消" @confirm="handleDeleteDoc(doc.id)">
                    <a-button size="small" type="link" danger>删除</a-button>
                  </a-popconfirm>
                </div>
              </div>
            </div>
          </div>
        </template>

        <!-- 2B. 语义召回测试沙盒 -->
        <template v-else>
          <div class="panel-card">
            <div class="panel-card-head">
              <span class="panel-card-title">召回测试（pgvector 余弦相似度）</span>
            </div>
            <div class="search-controls">
              <a-select v-model:value="searchScope" size="small" style="width: 132px">
                <a-select-option value="current">仅当前库</a-select-option>
                <a-select-option value="all">全部知识库</a-select-option>
              </a-select>
              <a-select v-model:value="searchTopK" size="small" style="width: 96px">
                <a-select-option :value="3">Top 3</a-select-option>
                <a-select-option :value="5">Top 5</a-select-option>
                <a-select-option :value="8">Top 8</a-select-option>
                <a-select-option :value="10">Top 10</a-select-option>
              </a-select>
            </div>
            <div class="search-input-row">
              <a-input
                v-model:value="searchQuery"
                size="small"
                placeholder="输入自然语言问题（即使换同义词也能召回）…"
                @press-enter="handleSearchTest"
              />
              <a-button size="small" type="primary" :loading="searching" @click="handleSearchTest">
                召回
              </a-button>
            </div>

            <div v-if="searchTookMs !== null" class="search-summary">
              耗时 {{ searchTookMs }} ms · 召回 {{ searchHits.length }} 条切片
            </div>

            <div v-if="searchHits.length > 0" class="hit-list">
              <div v-for="(h, idx) in searchHits" :key="h.chunkId" class="hit-card">
                <div class="hit-head">
                  <span class="hit-rank">#{{ idx + 1 }}</span>
                  <a-tag :color="scoreColor(h.score)">相似度 {{ h.score.toFixed(3) }}</a-tag>
                  <span class="hit-doc">《{{ h.docTitle }}》</span>
                  <span v-if="h.heading" class="hit-heading">· {{ h.heading }}</span>
                </div>
                <div class="hit-kb">来源库：{{ h.kbName }}</div>
                <div class="hit-content">{{ h.content }}</div>
              </div>
            </div>
            <div v-else-if="searchTookMs !== null" class="empty-inline">
              未召回到相关切片（请先向知识库导入文档）
            </div>
          </div>
        </template>
      </template>
    </div>

    <!-- 新建/编辑知识库弹窗 -->
    <a-modal
      v-model:open="kbModalOpen"
      :title="kbEditingId ? '编辑知识库' : '新建知识库'"
      :confirm-loading="kbSaving"
      ok-text="保存"
      cancel-text="取消"
      width="440px"
      @ok="handleSaveKb"
    >
      <a-form layout="vertical" size="small">
        <a-form-item label="知识库名称" required>
          <a-input v-model:value="kbFormName" placeholder="如：经典战史库 / 地质灾害应急库" />
        </a-form-item>
        <a-form-item label="给 AI 看的路由说明（description）">
          <a-textarea
            v-model:value="kbFormDesc"
            :rows="3"
            placeholder="简述库里收录了什么资料，大模型会自动根据这段描述决定什么时候查这个库"
          />
        </a-form-item>
      </a-form>
    </a-modal>

    <!-- 查看文档切片弹窗 -->
    <a-modal
      v-model:open="chunksModalOpen"
      :title="chunksModalTitle"
      :footer="null"
      width="620px"
    >
      <div v-if="loadingChunks" class="empty-inline">加载切片中…</div>
      <div v-else class="modal-chunks-scroll">
        <div v-for="c in docChunks" :key="c.id" class="chunk-item">
          <div class="chunk-meta">
            <span>#{{ c.chunkIndex + 1 }}</span>
            <span v-if="c.heading" class="chunk-heading">{{ c.heading }}</span>
            <span class="chunk-len">{{ c.content.length }} 字</span>
          </div>
          <div class="chunk-text">{{ c.content }}</div>
        </div>
      </div>
    </a-modal>
  </div>
</template>

<style scoped>
.kb-shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.pane-header {
  height: 48px;
  padding: 0 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid #2a2a2e;
  flex-shrink: 0;
}

.pane-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: #f4f4f5;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.kb-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.section-label {
  font-size: 12px;
  font-weight: 600;
  color: #a1a1aa;
  margin-bottom: 6px;
}

.empty-box {
  padding: 18px 14px;
  border: 1px dashed #323238;
  border-radius: 10px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.empty-text,
.empty-inline {
  font-size: 12px;
  color: #71717a;
}

.kb-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.kb-card {
  padding: 9px 11px;
  border-radius: 8px;
  border: 1px solid #2a2a2e;
  background: #18181c;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}

.kb-card:hover {
  border-color: #3f3f46;
}

.kb-card.active {
  border-color: #38bdf8;
  background: rgba(56, 189, 248, 0.08);
}

.kb-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.kb-name {
  font-size: 13px;
  font-weight: 600;
  color: #f4f4f5;
}

.kb-meta {
  font-size: 11px;
  color: #a1a1aa;
  flex-shrink: 0;
}

.kb-desc {
  margin-top: 4px;
  font-size: 11.5px;
  color: #a1a1aa;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.kb-card-actions {
  margin-top: 4px;
  display: flex;
  justify-content: flex-end;
  gap: 4px;
}

.panel-card {
  padding: 12px;
  border-radius: 10px;
  border: 1px solid #2a2a2e;
  background: #18181c;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.panel-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.panel-card-title {
  font-size: 12.5px;
  font-weight: 600;
  color: #e4e4e7;
}

.mb-8 {
  margin-bottom: 2px;
}

.chunk-params {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
}

.param-item {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: #a1a1aa;
}

.ingest-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.preview-box {
  margin-top: 6px;
  padding-top: 8px;
  border-top: 1px solid #2a2a2e;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 260px;
  overflow-y: auto;
}

.preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11.5px;
  color: #38bdf8;
}

.chunk-item {
  padding: 8px 10px;
  border-radius: 6px;
  background: #121215;
  border: 1px solid #27272a;
}

.chunk-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: #71717a;
  margin-bottom: 4px;
}

.chunk-heading {
  color: #38bdf8;
  font-weight: 500;
}

.chunk-len {
  margin-left: auto;
}

.chunk-text {
  font-size: 12px;
  color: #d4d4d8;
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.5;
}

.doc-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.doc-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  background: #121215;
  border: 1px solid #27272a;
}

.doc-main {
  min-width: 0;
  flex: 1;
}

.doc-title {
  font-size: 12.5px;
  font-weight: 500;
  color: #f4f4f5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.doc-sub {
  margin-top: 4px;
  font-size: 11px;
  color: #a1a1aa;
  display: flex;
  align-items: center;
  gap: 6px;
}

.doc-ops {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.search-controls {
  display: flex;
  gap: 8px;
}

.search-input-row {
  display: flex;
  gap: 6px;
}

.search-summary {
  font-size: 11.5px;
  color: #a1a1aa;
}

.hit-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.hit-card {
  padding: 10px;
  border-radius: 8px;
  background: #121215;
  border: 1px solid #27272a;
}

.hit-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}

.hit-rank {
  font-weight: 700;
  color: #38bdf8;
}

.hit-doc {
  font-weight: 600;
  color: #f4f4f5;
}

.hit-heading {
  color: #a1a1aa;
  font-size: 11.5px;
}

.hit-kb {
  margin-top: 3px;
  font-size: 11px;
  color: #71717a;
}

.hit-content {
  margin-top: 6px;
  font-size: 12px;
  color: #d4d4d8;
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.55;
}

.modal-chunks-scroll {
  max-height: 60vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
</style>
