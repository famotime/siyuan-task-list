<template>
  <div class="tl-panel">
    <ScopeBar
      v-model="scope"
      v-model:doc-sort="docSort"
      v-model:time-filter="timeFilter"
      :loading="loading"
      :notebooks="notebooks"
      :resolved-doc-id="resolvedDocId"
      :favorites="favorites"
      :is-favorited="isCurrentFavorited"
      :status-filter="statusFilter"
      :show-headings="showHeadings"
      :heading-levels="headingLevels"
      :history="historyList"
      @refresh="refresh()"
      @toggle-favorite="onToggleFavorite"
      @apply-favorite="onApplyFavorite"
      @remove-favorite="onRemoveFavorite"
      @jump-history="onJumpHistory"
      @undo-history="onUndoHistory"
      @clear-history="onClearHistory"
    />
    <FilterBar
      v-model:status="statusFilter"
      v-model:keyword="keyword"
      v-model:show-headings="showHeadings"
      v-model:heading-levels="headingLevels"
      :custom-markers="customMarkers"
    />
    <div class="tl-body">
      <!-- 无任何数据：加载占位 / 全屏错误占位 -->
      <div
        v-if="!collection && loading"
        class="tl-placeholder"
      >
        {{ i18n.loading }}
      </div>
      <div
        v-else-if="!collection && errorMessage"
        class="tl-placeholder tl-placeholder--error"
      >
        {{ errorMessage }}
      </div>
      <template v-else>
        <!-- 已有数据：刷新失败降级为顶部横幅，保留旧列表上下文 -->
        <div
          v-if="errorMessage"
          class="tl-truncated tl-placeholder--error"
        >
          {{ errorMessage }}
        </div>
        <div
          v-if="truncated"
          class="tl-truncated"
        >
          {{ truncatedText }}
        </div>
        <div
          v-if="scopeNoticeText"
          class="tl-truncated"
        >
          {{ scopeNoticeText }}
        </div>
        <div
          v-if="groups.length === 0"
          class="tl-placeholder"
        >
          <TlIcon
            path="M8 6h13 M8 12h13 M8 18h13 M3 6h.01 M3 12h.01 M3 18h.01"
            class="tl-empty__icon"
          />
          <div class="tl-empty__title">
            {{ i18n.empty }}
          </div>
          <div class="tl-empty__hint">
            {{ i18n.emptyHint }}
          </div>
        </div>
        <TaskTree
          v-else
          :groups="groups"
          :folded="folded"
          :can-exclude="canExclude"
          :keyword="keywordFilter"
          :count-unfinished="countUnfinished"
          :click-status-menu="clickStatusMenu"
          :favorited-doc-ids="favoritedDocIds"
          @toggle="onToggle"
          @update-marker="onUpdateMarker"
          @jump="onJump"
          @toggle-fold="onToggleFold"
          @toggle-fold-all="onToggleFoldAll"
          @exclude-doc="onExcludeDoc"
          @toggle-doc-favorite="onToggleDocFavorite"
        />
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { getActiveEditor, openTab } from "siyuan"
import { computed, onMounted, onUnmounted, ref, watch } from "vue"
import FilterBar from "@/components/task-panel/FilterBar.vue"
import ScopeBar from "@/components/task-panel/ScopeBar.vue"
import TaskTree from "@/components/task-panel/TaskTree.vue"
import TlIcon from "@/components/_shared/TlIcon.vue"
import {
  batchUpdateTaskListItemMarker,
  lsNotebooks,
  pushErrMsg,
  pushMsg,
  updateTaskListItemMarker,
} from "@/api"
import { normalizeExcludePaths, fetchDocBlockInfo, normalizeScope, scopeEquals, type ScopeNoticeCode } from "@/data/scope"
import { addHistoryRecord, markHistoryUndone, sanitizeHistory } from "@/data/history"
import { extractCustomMarkers, statusFiltersEqual } from "@/data/status"
import { resolveTaskTimeField } from "@/data/time"
import { MarkerWriteController, type MarkerWriteTaskRef } from "@/state/markerWrites"
import { createDefaultDocFavorite, isFavoriteMatching, arraysEqual } from "@/utils/favorite"
import { collectGroupKeySet, collectGroupKeys } from "@/utils/tree"
import {
  buildTaskGroups,
  collectTasks,
  filterTasksByKeyword,
  type StatusFilter,
  type TaskCollection,
} from "@/data/tasks"
import type {
  DocSortMode,
  PathFavorite,
  ScopeSelection,
  TaskGroup,
  TaskHistoryItem,
  TaskItem,
  TaskTimeFilter,
} from "@/data/types"
import { HISTORY_STORAGE_NAME } from "@/config"
import { usePlugin } from "@/main"

const plugin = usePlugin()
const i18n = plugin.i18n

const scope = ref<ScopeSelection>({ ...plugin.config.scope })
const statusFilter = ref<StatusFilter>(plugin.config.statusFilter ?? "all")
const keyword = ref("")
/** 防抖后的过滤关键字：输入框即时回显，分组重算按 200ms 节流 */
const keywordFilter = ref("")
let keywordTimer: ReturnType<typeof setTimeout> | undefined
const notebooks = ref<{ id: string, name: string }[]>([])
const favorites = ref<PathFavorite[]>([])
const collection = ref<TaskCollection | null>(null)
const loading = ref(false)
const errorMessage = ref("")
const truncated = ref(false)
const historyList = ref<TaskHistoryItem[]>([])
/** 当前文档档解析出的文档 id（用于 switch-protyle 变更检测与范围摘要回显） */
const resolvedDocId = ref<string>("")
/** 汇总条数上限镜像：plugin.config 非响应式，设置修改经 onConfigUpdated 同步到此处 */
const limit = ref(plugin.config.limit)

async function saveHistory() {
  await plugin.saveData(HISTORY_STORAGE_NAME, historyList.value).catch(() => {})
}

// ---------- 视图状态（标题分组层级 + 折叠态 + 文档排序，持久化到插件 config） ----------

const showHeadings = ref(true)
const headingLevels = ref<number[]>([1, 2, 3, 4, 5, 6])
const folded = ref(new Set<string>())
const sortTodoFirst = ref(plugin.config.sortTodoFirst ?? false)
const countUnfinished = ref(plugin.config.countUnfinished ?? false)
const clickStatusMenu = ref(plugin.config.clickStatusMenu ?? false)
const docSort = ref<DocSortMode>(plugin.config.docSort ?? "updated-desc")
const timeFilter = ref<TaskTimeFilter>(plugin.config.timeFilter ?? "all")

const groups = computed<TaskGroup[]>(() => {
  if (!collection.value) {
    return []
  }
  const baseTasks = filterTasksByKeyword(collection.value.tasks, keywordFilter.value)
  return buildTaskGroups(baseTasks, collection.value.notebookNames, i18n.untitledGroup, {
    showHeadings: showHeadings.value,
    headingLevels: headingLevels.value,
    sortTodoFirst: sortTodoFirst.value,
    statusFilter: statusFilter.value,
    docSort: docSort.value,
    docMetas: collection.value.docMetas,
  })
})

const customMarkers = computed(() =>
  extractCustomMarkers(collection.value?.tasks ?? []),
)

const truncatedText = computed(() =>
  (i18n.truncated || "").replace("${n}", String(limit.value)),
)

/** 范围枚举层（子文档/链接文档）命中上限的提示文案 */
const scopeNotices = computed<ScopeNoticeCode[]>(() => collection.value?.scopeNotices ?? [])
const scopeNoticeText = computed(() =>
  scopeNotices.value
    .map((code) => (i18n as Record<string, string>)[code] || "")
    .filter(Boolean)
    .join(" · "),
)

/** 文档级排除按钮的显示条件：排除谓词仅在 notebook / all 档下推到查询 */
const canExclude = computed(() =>
  scope.value.mode === "notebook" || scope.value.mode === "all",
)

// ---------- 任务勾选写回状态机（乐观更新/防抖落盘/回滚，见 src/state/markerWrites.ts） ----------

let debounceTimer: ReturnType<typeof setTimeout> | undefined
let confirmTimer: ReturnType<typeof setTimeout> | undefined
let saveTimer: ReturnType<typeof setTimeout> | undefined
let viewSaveTimer: ReturnType<typeof setTimeout> | undefined

const markerWrites = new MarkerWriteController({
  // 单项走单条写回、多项走批量写回；写回失败必须抛出（区别于 request 的静默 null）以触发回滚
  persist: (items) =>
    items.length === 1
      ? updateTaskListItemMarker(items[0].id, items[0].marker)
      : batchUpdateTaskListItemMarker(items),
  getTask: (id) => collection.value?.tasks.find((t) => t.id === id),
  applyTaskState: (id, state) => {
    const raw = collection.value?.tasks.find((t) => t.id === id)
    if (raw) {
      raw.marker = state.marker
      raw.done = state.done
      raw.status = state.status
      raw.prevMarker = state.prevMarker
    }
  },
  notifyReactive: () => {
    if (collection.value) {
      collection.value = { ...collection.value, tasks: [...collection.value.tasks] }
    }
  },
  recordHistory: (records) => {
    for (const record of records) {
      historyList.value = addHistoryRecord(historyList.value, record)
    }
    void saveHistory()
  },
  onWriteError: () => pushErrMsg(i18n.toggleFailed || "Failed to write back", 4000),
  // 撤销关联的历史记录在写回确认后标记：落盘失败时任务回滚、历史保持未撤销，两者始终一致
  onUndoCommitted: (recordIds) => {
    for (const recordId of recordIds) {
      historyList.value = markHistoryUndone(historyList.value, recordId)
    }
    pushMsg(i18n.undoSuccess || "已还原任务状态", 3000)
    void saveHistory()
  },
  // 落盘成功：在内核索引稳定后做一次确认刷新
  scheduleConfirmRefresh: (delay) => {
    clearTimeout(confirmTimer)
    confirmTimer = setTimeout(() => refresh(), delay)
  },
})

/** 请求纪元：并发刷新（范围防抖/手动/切换文档/落盘确认）只有最新一次允许写状态 */
let refreshSeq = 0

async function refresh() {
  const seq = ++refreshSeq
  loading.value = true
  errorMessage.value = ""
  try {
    const sel: ScopeSelection = { ...scope.value }
    if (sel.mode === "activeDoc") {
      // 当前文档档在查询时解析活动编辑器，不回写 scope（避免与 watch 死循环）
      sel.docId = getActiveEditor()?.protyle?.block?.rootID || undefined
      resolvedDocId.value = sel.docId ?? ""
    }
    const result = await collectTasks(sel, limit.value, {
      timeFilter: timeFilter.value,
      timeField: resolveTaskTimeField(docSort.value),
    })
    // 纪元守卫：过期响应直接丢弃（旧范围数据不得覆盖新范围，loading 归最新请求管）
    if (seq !== refreshSeq) {
      return
    }
    collection.value = result
    truncated.value = result.truncated
    // 索引延迟窗口保护：刷新后短时保留刚写回的勾选状态与尚未落盘的前台修改
    markerWrites.retainOnRefresh(result.tasks)
    // 折叠键修剪：仅在全量时间范围下修剪，避免临时启用时间筛选时误删旧分组折叠记忆
    if (timeFilter.value === "all") {
      pruneFoldedKeys()
    }
    // 注意：refresh 内严禁写插件存储——每次写盘都会触发内核存储变更广播，
    // 极易与面板刷新形成自激励循环（范围持久化仅在 scope watch 中防抖执行）
  } catch (error: any) {
    if (seq !== refreshSeq) {
      return
    }
    errorMessage.value = (i18n.queryFailed || "Query failed: ${msg}").replace(
      "${msg}",
      error?.message ?? String(error),
    )
  } finally {
    if (seq === refreshSeq) {
      loading.value = false
    }
  }
}

function scheduleRefresh(delay = 500) {
  clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    refresh()
  }, delay)
}

/**
 * 修剪折叠键：以「全量分组树」为准——忽略关键字与状态筛选、标题层级全开，
 * 使折叠态不因搜索/筛选/层级开关而丢失；文档或笔记本不再产生分组时其 key 移除，
 * 防止 config.json 中陈旧 key 无限累积。
 */
function pruneFoldedKeys() {
  if (!collection.value || folded.value.size === 0) {
    return
  }
  const fullGroups = buildTaskGroups(
    collection.value.tasks,
    collection.value.notebookNames,
    i18n.untitledGroup,
    {
      showHeadings: true,
      headingLevels: [1, 2, 3, 4, 5, 6],
      docSort: docSort.value,
      docMetas: collection.value.docMetas,
    },
  )
  const validKeys = collectGroupKeySet(fullGroups)
  const next = [...folded.value].filter((key) => validKeys.has(key))
  if (next.length !== folded.value.size) {
    folded.value = new Set(next)
  }
}

function onUpdateMarker(task: MarkerWriteTaskRef, newMarker: string) {
  markerWrites.apply(task, newMarker)
}

async function onToggle(task: TaskItem) {
  // 对齐思源原生切换行为：未完成项（待办/进行中/放弃/自定义）点击直接标记为完成；完成项点击切换为待办（若有先前自定义标记则优先恢复）
  if (task.status !== "done") {
    return onUpdateMarker(task, "x")
  }
  const customPrevious = task.prevMarker
  const restoreMarker = customPrevious && customPrevious.trim() && customPrevious.trim().toLowerCase() !== "x"
    ? customPrevious
    : " "
  return onUpdateMarker(task, restoreMarker)
}

function onJump(task: TaskItem) {
  // app 必须传宿主 App 实例（plugin.app），传插件实例会导致 openFile 内部
  // 模型/页签归属判断失配，跳转在 getBlockInfo 之后静默中断
  // cb-get-context：渲染文档全文（否则聚焦模式只渲染目标块附近），
  // cb-get-focus：滚动定位到目标块；高亮由下方 afterOpen 自绘闪烁动画承担
  // （cb-get-hl 的常驻高亮不符合"闪烁后消失"的预期，故不使用）
  openTab({
    app: plugin.app,
    doc: {
      id: task.id,
      action: ["cb-get-focus", "cb-get-context"],
    },
    afterOpen: (model: any) => flashBlock(model, task.id),
  })
}

function onJumpHistory(item: TaskHistoryItem) {
  openTab({
    app: plugin.app,
    doc: {
      id: item.taskId,
      action: ["cb-get-focus", "cb-get-context"],
    },
    afterOpen: (model: any) => flashBlock(model, item.taskId),
  })
}

async function onUndoHistory(item: TaskHistoryItem) {
  if (item.undone) {
    return
  }
  try {
    // 统一走写回状态机：任务不在当前集合时构造轻量 ref，
    // 保证乐观写回、历史记录与确认刷新调度行为一致
    const currentTask = collection.value?.tasks.find((t) => t.id === item.taskId)
    const taskRef: MarkerWriteTaskRef = currentTask ?? {
      id: item.taskId,
      marker: item.toMarker,
      done: item.toStatus === "done",
      status: item.toStatus,
      rootId: item.rootId ?? "",
      hpath: item.docTitle ?? "",
      content: item.content,
    }
    onUpdateMarker(taskRef, item.fromMarker)
    // 「已撤销」标记与成功提示移至写回确认回调（onUndoCommitted）：
    // 落盘失败时任务回滚且历史保持未撤销，避免乐观提交与回滚不一致
    markerWrites.attachUndoRecords(item.taskId, [item.id])
  } catch (err: any) {
    pushErrMsg(
      `${i18n.undoFailed || "还原任务状态失败"}: ${err?.message ?? String(err)}`,
      4000,
    )
  }
}

async function onClearHistory() {
  historyList.value = []
  await saveHistory()
}

/** 在途闪烁定时器：卸载时统一清理，避免面板关闭后仍轮询脱管 DOM */
const flashIntervals = new Set<number>()

/** 目标块渲染完成后加一次性闪烁框（约 1.8s 后自动移除） */
function flashBlock(model: any, blockId: string) {
  const protyle = model?.editor?.protyle
  if (!protyle?.element) {
    return
  }
  let tries = 0
  const timer = window.setInterval(() => {
    tries++
    const el = protyle.element.querySelector(`[data-node-id="${blockId}"]`) as HTMLElement | null
    if (el) {
      window.clearInterval(timer)
      flashIntervals.delete(timer)
      el.classList.remove("tl-jump-flash")
      // 强制回流以重启动画
      void el.offsetWidth
      el.classList.add("tl-jump-flash")
      window.setTimeout(() => el.classList.remove("tl-jump-flash"), 1900)
    } else if (tries > 30) {
      window.clearInterval(timer)
      flashIntervals.delete(timer)
    }
  }, 100)
  flashIntervals.add(timer)
}

function onSwitchProtyle(event: CustomEvent<any>) {
  if (scope.value.mode !== "activeDoc") {
    return
  }
  const rootId = event.detail?.protyle?.block?.rootID
  if (rootId && rootId !== resolvedDocId.value) {
    scheduleRefresh(100)
  }
}

/** 集合内容等价（长度与成员一致；持久化来源为 Set 展开数组，无重复项） */
function sameStringSet(keys: string[], set: Set<string>): boolean {
  if (keys.length !== set.size) {
    return false
  }
  return keys.every((key) => set.has(key))
}

onMounted(async () => {
  plugin.eventBus.on("switch-protyle", onSwitchProtyle)
  // 监听插件设置保存与跨实例配置同步通知，全字段回灌面板视图状态
  ;(plugin as any).onConfigUpdated = (cfg: any) => {
    sortTodoFirst.value = Boolean(cfg.sortTodoFirst)
    countUnfinished.value = Boolean(cfg.countUnfinished)
    clickStatusMenu.value = Boolean(cfg.clickStatusMenu)
    // 以下字段等值跳过：防止「回灌赋值 → 触发持久化 → 再次广播」的回显循环，
    // 并避免本地 flush 用过期 ref 值整包覆盖远端实例的修改
    if (typeof cfg.limit === "number" && cfg.limit !== limit.value) {
      limit.value = cfg.limit
    }
    if (!scopeEquals(cfg.scope, scope.value)) {
      scope.value = normalizeScope(cfg.scope, scope.value)
    }
    if (!statusFiltersEqual(cfg.statusFilter, statusFilter.value)) {
      statusFilter.value = cfg.statusFilter ?? "all"
    }
    if (cfg.showHeadings !== showHeadings.value) {
      showHeadings.value = cfg.showHeadings !== false
    }
    if (!arraysEqual(cfg.headingLevels, headingLevels.value)) {
      headingLevels.value = Array.isArray(cfg.headingLevels) && cfg.headingLevels.length > 0
        ? [...cfg.headingLevels]
        : [1, 2, 3, 4, 5, 6]
    }
    const remoteFolded: string[] = Array.isArray(cfg.foldedKeys) ? cfg.foldedKeys : []
    if (!sameStringSet(remoteFolded, folded.value)) {
      folded.value = new Set(remoteFolded)
    }
    if ((cfg.docSort ?? "updated-desc") !== docSort.value) {
      docSort.value = cfg.docSort ?? "updated-desc"
    }
    if ((cfg.timeFilter ?? "all") !== timeFilter.value) {
      timeFilter.value = cfg.timeFilter ?? "all"
    }
    if (JSON.stringify(Array.isArray(cfg.favorites) ? cfg.favorites : []) !== JSON.stringify(favorites.value)) {
      favorites.value = Array.isArray(cfg.favorites) ? [...cfg.favorites] : []
    }
  }
  // 面板挂载可能早于插件 onload 的配置加载完成，先等待再初始化范围与视图状态
  await (plugin as any).readyPromise?.catch?.(() => {})
  scope.value = normalizeScope(plugin.config.scope)
  statusFilter.value = plugin.config.statusFilter ?? "all"
  showHeadings.value = plugin.config.showHeadings !== false
  headingLevels.value = Array.isArray(plugin.config.headingLevels) && plugin.config.headingLevels.length > 0
    ? [...plugin.config.headingLevels]
    : [1, 2, 3, 4, 5, 6]
  folded.value = new Set(Array.isArray(plugin.config.foldedKeys) ? plugin.config.foldedKeys : [])
  sortTodoFirst.value = Boolean(plugin.config.sortTodoFirst)
  countUnfinished.value = Boolean(plugin.config.countUnfinished)
  clickStatusMenu.value = Boolean(plugin.config.clickStatusMenu)
  docSort.value = plugin.config.docSort ?? "updated-desc"
  timeFilter.value = plugin.config.timeFilter ?? "all"
  limit.value = plugin.config.limit
  favorites.value = Array.isArray(plugin.config.favorites) ? [...plugin.config.favorites] : []
  const savedHistory = await plugin.loadData(HISTORY_STORAGE_NAME).catch(() => null)
  historyList.value = sanitizeHistory(savedHistory)
  try {
    const result = await lsNotebooks()
    notebooks.value = (result?.notebooks ?? [])
      .filter((nb: any) => !nb.closed)
      .map((nb: any) => ({ id: nb.id, name: nb.name }))
  } catch {
    notebooks.value = []
  }
  // 范围初始化/校准的赋值会触发 scope watch 的防抖刷新（100ms），不再显式 refresh：
  // 避免启动阶段多个 collectTasks 并发在途（过期响应可能覆盖新范围）
  await validateAndCalibrateScope()
})

onUnmounted(() => {
  plugin.eventBus.off("switch-protyle", onSwitchProtyle)
  if ((plugin as any).onConfigUpdated) {
    (plugin as any).onConfigUpdated = undefined
  }
  clearTimeout(debounceTimer)
  clearTimeout(keywordTimer)
  if (saveTimer) {
    flushScopeAndStatusSave()
  }
  clearTimeout(confirmTimer)
  if (viewSaveTimer) {
    flushViewSave()
  }
  if (markerWrites.hasScheduledFlush()) {
    void markerWrites.flush()
  }
  for (const timer of flashIntervals) {
    window.clearInterval(timer)
  }
  flashIntervals.clear()
})

function flushScopeAndStatusSave() {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = undefined
  }
  plugin.config.scope = { ...scope.value }
  plugin.config.statusFilter = statusFilter.value
  plugin.saveConfig()
}

function scheduleScopeAndStatusSave(delay = 800) {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    flushScopeAndStatusSave()
  }, delay)
}

function flushViewSave() {
  if (viewSaveTimer) {
    clearTimeout(viewSaveTimer)
    viewSaveTimer = undefined
  }
  plugin.config.showHeadings = showHeadings.value
  plugin.config.headingLevels = [...headingLevels.value]
  plugin.config.foldedKeys = [...folded.value]
  plugin.config.docSort = docSort.value
  plugin.config.timeFilter = timeFilter.value
  plugin.saveConfig()
}

/**
 * 校验已持久化的范围是否依然有效。
 * 若笔记本已被关闭/删除，或路径文档已被删除，则自动降级为「当前文档」模式（保留状态过滤）。
 * 若文档存在但路径或笔记本已变更（如移动/重命名），静默校准为最新信息。
 */
async function validateAndCalibrateScope(): Promise<void> {
  if (scope.value.mode === "notebook") {
    const boxValid = scope.value.box ? notebooks.value.some((nb) => nb.id === scope.value.box) : false
    if (!boxValid) {
      scope.value = normalizeScope({ mode: "activeDoc", includeLinked: scope.value.includeLinked === true })
    }
  } else if (scope.value.mode === "path") {
    const boxValid = scope.value.box ? notebooks.value.some((nb) => nb.id === scope.value.box) : false
    let docValid = false
    if (boxValid && scope.value.docId) {
      try {
        const row = await fetchDocBlockInfo(scope.value.docId)
        if (row) {
          docValid = true
          if (row.path !== scope.value.path || row.hpath !== scope.value.hpath || row.box !== scope.value.box) {
            scope.value = {
              ...scope.value,
              box: row.box,
              path: row.path,
              hpath: row.hpath,
            }
          }
        }
      } catch {
        docValid = false
      }
    }
    if (!boxValid || !docValid) {
      scope.value = normalizeScope({ mode: "activeDoc", includeLinked: scope.value.includeLinked === true })
    }
  }
}

// 用户改动范围时：防抖刷新 + 防抖持久化（refresh 路径绝不写盘）
watch(scope, () => {
  scheduleRefresh(100)
  scheduleScopeAndStatusSave(800)
}, { deep: true })

// 任务状态筛选改动：防抖持久化（视图由 computed groups 自动重算，无需 refresh 读库）
watch(statusFilter, () => {
  scheduleScopeAndStatusSave(600)
}, { deep: true })

// 汇总上限改动：重新读库（与范围刷新共用同一防抖计时，启动期赋值自动合并为单次刷新）
watch(limit, () => {
  scheduleRefresh(100)
})

// 关键字过滤防抖：避免每次按键全量重跑 buildTaskGroups（大库下输入卡顿）
watch(keyword, () => {
  clearTimeout(keywordTimer)
  keywordTimer = setTimeout(() => {
    keywordFilter.value = keyword.value
  }, 200)
})

// 时间筛选或启用状态下的创建/更新时间维度切换时重新查库（"all" 状态下切排序仅重排内存）
const effectiveTimeQueryKey = computed(() =>
  timeFilter.value === "all"
    ? "all"
    : `${timeFilter.value}:${resolveTaskTimeField(docSort.value)}`,
)
watch(effectiveTimeQueryKey, () => {
  scheduleRefresh(100)
})

// 视图状态（标题层级开关 / 折叠态 / 文档排序 / 时间筛选）改动：防抖持久化。几个 ref 均以整体替换
// 方式更新（折叠态每次生成新 Set），plain watch 即可感知
watch([showHeadings, headingLevels, folded, docSort, timeFilter], () => {
  clearTimeout(viewSaveTimer)
  viewSaveTimer = setTimeout(() => {
    flushViewSave()
  }, 600)
})

function onToggleFold(key: string) {
  const next = new Set(folded.value)
  if (next.has(key)) {
    next.delete(key)
  } else {
    next.add(key)
  }
  folded.value = next
}

/**
 * 文档节点悬浮操作：全部展开 / 全部折叠该文档的所有层级。
 * - 若文档自身折叠或存在任意未展开的子标题：全部展开（从 folded 移除文档及所有子层级 key）
 * - 若文档自身及所有子标题均处于展开态：全部折叠（将文档及所有子层级 key 全部写入 folded）
 */
function onToggleFoldAll(group: TaskGroup) {
  const allKeys = collectGroupKeys(group)
  const isExpanded = allKeys.every((k) => !folded.value.has(k))
  const next = new Set(folded.value)
  if (isExpanded) {
    for (const key of allKeys) {
      next.add(key)
    }
  } else {
    for (const key of allKeys) {
      next.delete(key)
    }
  }
  folded.value = next
}

/**
 * 文档节点悬浮按钮：将该文档（含子文档）加入排除清单。
 * 路径从具体笔记本作为根目录显示（形如 /笔记本名/文档路径）。
 * 整体替换 scope 触发既有 deep watch（100ms 防抖刷新、800ms 防抖持久化），此处不再手动刷新。
 * 移除仍走范围浮层的"排除路径"列表。
 */
function onExcludeDoc(group: TaskGroup) {
  const hpath = (group.hpath ?? "").trim()
  if (!hpath || hpath === "/") {
    return
  }
  const nbName
    = (group.box ? notebooks.value.find((nb) => nb.id === group.box)?.name : "")
      || (scope.value.mode === "notebook" && scope.value.box ? notebooks.value.find((nb) => nb.id === scope.value.box)?.name : "")
      || ""
  const fullPath = nbName ? `/${nbName}${hpath}` : hpath

  scope.value = normalizeScope({
    ...scope.value,
    excludePaths: normalizeExcludePaths([...(scope.value.excludePaths ?? []), fullPath]),
  })
}

// ---------- 常用路径收藏 ----------

const favoritedDocIds = computed(() => new Set(favorites.value.map((f) => f.docId)))

async function onToggleDocFavorite(group: TaskGroup) {
  const docId = group.docId || group.key.replace(/^d:/, "")
  if (!docId) {
    return
  }

  const matchIdx = favorites.value.findIndex((fav) => fav.docId === docId)
  if (matchIdx >= 0) {
    favorites.value.splice(matchIdx, 1)
    favorites.value = [...favorites.value]
    plugin.config.favorites = [...favorites.value]
    plugin.saveConfig()
    pushMsg(i18n.unfavorited || "已取消收藏", 3000)
    return
  }

  if (favorites.value.length >= 10) {
    pushMsg(i18n.favoriteLimitReached || "收藏已达 10 个上限，请先删除不需要的项", 4000)
    return
  }

  let docPath = group.docPath
  let box = group.box
  let hpath = group.hpath
  let title = group.title

  if (!docPath || !box) {
    try {
      const row = await fetchDocBlockInfo(docId)
      if (row) {
        box = box || row.box
        docPath = docPath || row.path
        hpath = hpath || row.hpath
        title = title || row.content || row.hpath.split("/").pop() || ""
      }
    } catch {
      // 容错兜底
    }
  }

  const newFav = createDefaultDocFavorite({
    docId,
    box: box || "",
    path: docPath || "",
    hpath: hpath || "",
    title: title || "",
    untitledLabel: i18n.untitledGroup || "未命名文档",
  })

  favorites.value = [newFav, ...favorites.value]
  plugin.config.favorites = [...favorites.value]
  plugin.saveConfig()
  pushMsg(i18n.favorited || "已添加到常用路径收藏", 3000)
}

const isCurrentFavorited = computed(() => {
  if (scope.value.mode !== "path" || !scope.value.docId) {
    return false
  }
  return favorites.value.some((fav) => matchesCurrentState(fav))
})

function matchesCurrentState(fav: PathFavorite): boolean {
  return isFavoriteMatching(fav, {
    docId: scope.value.docId,
    includeSubdocs: scope.value.includeSubdocs,
    includeLinked: scope.value.includeLinked,
    status: statusFilter.value,
    showHeadings: showHeadings.value,
    headingLevels: headingLevels.value,
  })
}

function onToggleFavorite() {
  if (scope.value.mode !== "path" || !scope.value.docId) {
    return
  }
  const matchIdx = favorites.value.findIndex((fav) => matchesCurrentState(fav))
  if (matchIdx >= 0) {
    favorites.value.splice(matchIdx, 1)
    favorites.value = [...favorites.value]
    plugin.config.favorites = [...favorites.value]
    plugin.saveConfig()
    return
  }
  if (favorites.value.length >= 10) {
    pushMsg(i18n.favoriteLimitReached || "收藏已达 10 个上限，请先删除不需要的项", 4000)
    return
  }
  const leafTitle = (scope.value.hpath || "").replace(/^\/+/, "").split("/").filter(Boolean).pop() || ""
  const newFav: PathFavorite = {
    id: `fav-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    docId: scope.value.docId,
    box: scope.value.box || "",
    path: scope.value.path || "",
    hpath: scope.value.hpath || "",
    title: leafTitle || (i18n.untitledGroup || "未命名文档"),
    includeSubdocs: Boolean(scope.value.includeSubdocs),
    includeLinked: Boolean(scope.value.includeLinked),
    status: statusFilter.value,
    showHeadings: showHeadings.value,
    headingLevels: [...headingLevels.value].sort((a, b) => a - b),
    createdAt: Date.now(),
  }
  favorites.value = [newFav, ...favorites.value]
  plugin.config.favorites = [...favorites.value]
  plugin.saveConfig()
}

function onApplyFavorite(fav: PathFavorite) {
  scope.value = normalizeScope({
    mode: "path",
    docId: fav.docId,
    box: fav.box,
    path: fav.path,
    hpath: fav.hpath,
    includeSubdocs: fav.includeSubdocs ?? false,
    includeLinked: fav.includeLinked ?? false,
    excludePaths: scope.value.excludePaths,
  })
  statusFilter.value = fav.status
  showHeadings.value = fav.showHeadings
  headingLevels.value = [...fav.headingLevels]
}

function onRemoveFavorite(favId: string) {
  favorites.value = favorites.value.filter((f) => f.id !== favId)
  plugin.config.favorites = [...favorites.value]
  plugin.saveConfig()
}
</script>
