/**
 * 文档选择列表的组合式逻辑：按笔记本加载（实例级缓存）、关键字过滤与展示截断。
 * DocPicker 与 ExcludeManager 共用，避免两份独立的缓存/过滤实现漂移；
 * 键盘导航与滚动定位的交互差异保留在各组件内。
 */
import { computed, ref, type Ref } from "vue"
import { listDocsOfNotebook } from "@/data/scope"
import type { DocEntry } from "@/data/types"
import { normalizeKeyword } from "@/utils/text"

/** 大笔记本下拉列表的展示上限（与历史实现一致） */
const VISIBLE_DOC_CAP = 300

interface NotebookDocCache {
  docs: DocEntry[]
  /** 笔记本文档数命中查询上限（结果可能不完整） */
  sourceTruncated: boolean
}

/**
 * @param getBoxId 当前笔记本 id（可为响应式来源的读取函数）
 * @param keyword 关键字过滤来源 ref（命中标题或 hpath）
 */
export function useDocList(getBoxId: () => string, keyword: Ref<string>) {
  const docs = ref<DocEntry[]>([])
  const loading = ref(false)
  const sourceTruncated = ref(false)
  const cache = new Map<string, NotebookDocCache>()

  /** 按当前笔记本加载文档（命中实例缓存不发请求；失败回退空列表） */
  async function load(): Promise<void> {
    const boxId = getBoxId()
    if (!boxId) {
      docs.value = []
      sourceTruncated.value = false
      return
    }
    const cached = cache.get(boxId)
    if (cached) {
      docs.value = cached.docs
      sourceTruncated.value = cached.sourceTruncated
      return
    }
    loading.value = true
    try {
      const { docs: loaded, sourceTruncated: truncated } = await listDocsOfNotebook(boxId)
      cache.set(boxId, { docs: loaded, sourceTruncated: truncated })
      docs.value = loaded
      sourceTruncated.value = truncated
    } catch {
      docs.value = []
      sourceTruncated.value = false
    } finally {
      loading.value = false
    }
  }

  const filteredDocs = computed(() => {
    const kw = normalizeKeyword(keyword.value)
    if (!kw) {
      return docs.value
    }
    return docs.value.filter((doc) =>
      doc.title.toLowerCase().includes(kw) || doc.hpath.toLowerCase().includes(kw),
    )
  })

  const visibleDocs = computed(() => filteredDocs.value.slice(0, VISIBLE_DOC_CAP))

  return { docs, loading, sourceTruncated, load, filteredDocs, visibleDocs }
}
