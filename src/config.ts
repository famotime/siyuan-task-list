/**
 * 插件配置定义与规范化校验。
 */
import { ALL_TASK_STATUSES } from "@/data/status"
import { normalizeScope } from "@/data/scope"
import { TASK_TIME_FILTERS } from "@/data/time"
import type {
  DocSortMode,
  PathFavorite,
  ScopeSelection,
  StatusFilter,
  StatusFilterConfig,
  TaskStatus,
  TaskTimeFilter,
} from "@/data/types"

export const STORAGE_NAME = "config.json"
export const HISTORY_STORAGE_NAME = "history.json"
export const DOCK_TYPE = "tasklist-dock"

export interface TaskListConfig {
  /** 单次汇集条数上限（同时作为查询 LIMIT，避免内核 search.limit=64 默认截断） */
  limit: number
  /** 上次使用的汇总范围 */
  scope: ScopeSelection
  /** 上次使用的任务状态筛选（全部/待办/进行中/已完成/已取消等） */
  statusFilter?: StatusFilter
  /** 是否以标题作为分组层（false = 任务平铺到文档层） */
  showHeadings: boolean
  /** 作为分组层展示的标题层级（1-6 子集） */
  headingLevels: number[]
  /** 折叠的分组 key（notebook/doc/heading） */
  foldedKeys: string[]
  /** 未完成任务排序靠前（同级列表块内） */
  sortTodoFirst: boolean
  /** 分组徽标统计未完成项（开启时分子显示所有未完成项数量，关闭时显示已完成数量） */
  countUnfinished: boolean
  /** 点击任务状态图标弹出细分状态菜单（开启时左键弹出菜单，关闭时直接切换待办/完成） */
  clickStatusMenu: boolean
  /** 文档排序规则（更新时间/创建时间/文件名 的正序或倒序） */
  docSort: DocSortMode
  /** 任务时间范围筛选（不限/当天/近3天/近7天/近30天） */
  timeFilter: TaskTimeFilter
  /** 常用路径与筛选条件收藏项（最多10项） */
  favorites: PathFavorite[]
}

export const DEFAULT_CONFIG: Readonly<TaskListConfig> = Object.freeze({
  limit: 2000,
  scope: { mode: "activeDoc" as const, includeLinked: false },
  statusFilter: "all" as const,
  showHeadings: true,
  headingLevels: [1, 2, 3, 4, 5, 6],
  foldedKeys: [],
  sortTodoFirst: false,
  countUnfinished: false,
  clickStatusMenu: false,
  docSort: "updated-desc",
  timeFilter: "all",
  favorites: [],
})

/**
 * 校验单个 statusFilter 值并规范化；非法时返回 undefined，由调用方决定回退值。
 */
function sanitizeStatusFilterValue(value: unknown): StatusFilter | undefined {
  // 合法状态集与 data/status.ts 的五类状态保持同源，避免常量漂移（曾混入非法 "doing"）。
  // "all" 只是单值筛选预设；数组/对象成员仅接受五类真实状态（混入 "all" 会匹配不到任何任务）
  const VALID_SINGLE_STATUSES = new Set<string>(["all", ...ALL_TASK_STATUSES])
  if (typeof value === "string" && VALID_SINGLE_STATUSES.has(value)) {
    return value as StatusFilter
  }
  if (Array.isArray(value)) {
    const validArray = value.filter(
      (s: any) => typeof s === "string" && ALL_TASK_STATUSES.includes(s as TaskStatus),
    ) as TaskStatus[]
    return validArray.length > 0 ? validArray : undefined
  }
  if (value && typeof value === "object") {
    // 成员键与 StatusFilterConfig / StatusFilterSelect 产出一致取 "types"；
    // 兼容读取历史 "statuses" 键，回写统一为 "types"
    const raw: any = value
    const rawTypes: unknown[] = Array.isArray(raw.types)
      ? raw.types
      : Array.isArray(raw.statuses)
        ? raw.statuses
        : []
    const validTypes = rawTypes.filter(
      (s: any) => typeof s === "string" && ALL_TASK_STATUSES.includes(s as TaskStatus),
    ) as TaskStatus[]
    if (validTypes.length === 0) {
      return undefined
    }
    const cfg: StatusFilterConfig = { types: validTypes }
    if (Array.isArray(raw.customMarkers)) {
      const markers = raw.customMarkers.filter((m: any) => typeof m === "string")
      if (markers.length > 0) {
        cfg.customMarkers = markers
      }
    }
    return cfg
  }
  return undefined
}

/**
 * 单个收藏项的深度规范化：脏字段一律回退默认值，避免半损坏数据进入运行时。
 * （id/docId 合法性由调用方先行过滤）
 */
function sanitizeFavorite(raw: any): PathFavorite {
  const levels = Array.isArray(raw.headingLevels)
    ? [...new Set<number>(raw.headingLevels)]
        .filter((lvl) => Number.isInteger(lvl) && lvl >= 1 && lvl <= 6)
        .sort((a, b) => a - b)
    : []
  return {
    id: raw.id,
    docId: raw.docId,
    box: typeof raw.box === "string" ? raw.box : "",
    path: typeof raw.path === "string" ? raw.path : "",
    hpath: typeof raw.hpath === "string" ? raw.hpath : "",
    title: typeof raw.title === "string" ? raw.title : "",
    includeSubdocs: Boolean(raw.includeSubdocs),
    includeLinked: Boolean(raw.includeLinked),
    status: sanitizeStatusFilterValue(raw.status) ?? "all",
    showHeadings: raw.showHeadings !== false,
    headingLevels: levels.length > 0 ? levels : [...DEFAULT_CONFIG.headingLevels],
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : 0,
  }
}

/**
 * 校验并规范化从 storage 或外部传入的配置数据。
 * @param saved 未受信任的配置数据对象
 * @param base 基准配置（默认为 DEFAULT_CONFIG）
 */
export function sanitizeConfig(
  saved: any,
  base: TaskListConfig = DEFAULT_CONFIG,
): TaskListConfig {
  const result: TaskListConfig = {
    ...base,
    scope: { ...base.scope },
    statusFilter: base.statusFilter ?? "all",
    headingLevels: [...base.headingLevels],
    foldedKeys: [...base.foldedKeys],
    favorites: [...base.favorites],
  }

  if (!saved || typeof saved !== "object") {
    return result
  }

  if (Number.isFinite(saved.limit) && saved.limit >= 100) {
    result.limit = Math.min(Math.floor(saved.limit), 100000)
  }

  // ScopeSelection 深度规范化：mode→字段矩阵唯一来源（data/scope.ts），
  // 脏字段（类型不符/越档字段）一律收敛，杜绝透传进查询与持久化
  result.scope = normalizeScope(saved.scope, result.scope)

  const statusFilter = sanitizeStatusFilterValue(saved.statusFilter)
  if (statusFilter !== undefined) {
    result.statusFilter = statusFilter
  }

  if (typeof saved.showHeadings === "boolean") {
    result.showHeadings = saved.showHeadings
  }

  if (Array.isArray(saved.headingLevels)) {
    const levels = [...new Set<number>(saved.headingLevels)]
      .filter((lvl) => Number.isInteger(lvl) && lvl >= 1 && lvl <= 6)
    if (levels.length > 0) {
      result.headingLevels = levels.sort((a, b) => a - b)
    }
  }

  if (Array.isArray(saved.foldedKeys)) {
    result.foldedKeys = saved.foldedKeys.filter((key: any) => typeof key === "string")
  }

  if (typeof saved.sortTodoFirst === "boolean") {
    result.sortTodoFirst = saved.sortTodoFirst
  }

  if (typeof saved.countUnfinished === "boolean") {
    result.countUnfinished = saved.countUnfinished
  }

  if (typeof saved.clickStatusMenu === "boolean") {
    result.clickStatusMenu = saved.clickStatusMenu
  }

  const VALID_DOC_SORTS: ReadonlySet<string> = new Set([
    "updated-desc",
    "updated-asc",
    "created-desc",
    "created-asc",
    "title-asc",
    "title-desc",
  ])
  if (typeof saved.docSort === "string" && VALID_DOC_SORTS.has(saved.docSort)) {
    result.docSort = saved.docSort as DocSortMode
  } else {
    result.docSort = base.docSort ?? "updated-desc"
  }

  const VALID_TIME_FILTERS: ReadonlySet<string> = new Set(TASK_TIME_FILTERS)
  if (typeof saved.timeFilter === "string" && VALID_TIME_FILTERS.has(saved.timeFilter)) {
    result.timeFilter = saved.timeFilter as TaskTimeFilter
  } else {
    result.timeFilter = base.timeFilter ?? "all"
  }

  if (Array.isArray(saved.favorites)) {
    result.favorites = saved.favorites
      .filter((fav: any) => fav && typeof fav.id === "string" && typeof fav.docId === "string")
      .map((fav: any) => sanitizeFavorite(fav))
      .slice(0, 10)
  }

  return result
}
