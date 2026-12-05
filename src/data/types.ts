/**
 * 任务清单领域模型与视图模型。
 * 术语见仓库根目录 GLOSSARY.md。
 */
import type { TextRange } from "@/utils/text"

/** 任务项完成状态分类：待办( )、进行中(/)、完成(x)、放弃(-)、自定义(其它字符) */
export type TaskStatus = "todo" | "in_progress" | "done" | "canceled" | "custom"

/** 任务状态统计明细（用于分组徽标悬停 Tooltip） */
export interface TaskStatusCounts {
  todo: number
  inProgress: number
  done: number
  canceled: number
  custom: number
}

/** 文档排列规则（更新时间/创建时间/文件名 的正序或倒序） */
export type DocSortMode =
  | "updated-desc"
  | "updated-asc"
  | "created-desc"
  | "created-asc"
  | "title-asc"
  | "title-desc"

/** 任务时间范围筛选（不限 / 当天 / 近 3 天 / 近 7 天 / 近 30 天） */
export type TaskTimeFilter = "all" | "today" | "3d" | "7d" | "30d"

/** 时间筛选字段维度（任务块更新时间或创建时间） */
export type TaskTimeField = "updated" | "created"

/** 文档根块（.sy）基础元数据（用于排序） */
export interface DocMeta {
  id: string
  title: string
  created: string
  updated: string
}

/** 标题树节点（文档内标题） */
export interface HeadingNode {
  id: string
  /** 标题纯文本 */
  content: string
  /** 1-6 */
  level: number
  /** 语义父标题 id；文档级标题为 null */
  parentId: string | null
  /** 同级顺序（getDocOutline 提供的文档序；大纲外标题排在末尾） */
  order: number
}

/** 汇总视图中的任务行 */
export interface TaskItem {
  /** 源块 id */
  id: string
  /** 纯文本内容（不含任务标记） */
  content: string
  /** 块引在 content 中的显示文字范围，供任务行加下划线 */
  blockRefRanges?: TextRange[]
  /** 任务标记字符：" " 未完成、"x" 已完成、"/" "-" "!" 等自定义标记 */
  marker: string
  done: boolean
  /** 细分状态类别 */
  status: TaskStatus
  box: string
  /** 所在文档 id */
  rootId: string
  /** 文档底层存储路径（.sy 路径，收藏与路径范围回溯使用） */
  docPath?: string
  /** 文档可读路径 */
  hpath: string
  /** 直接父块（列表块）id */
  parentId: string
  /** 直接父任务项 id（若当前任务为嵌套子任务）；顶级任务项为 null */
  parentTaskId?: string | null
  created?: string
  updated: string
  /** 从文档级到最近父标题的标题路径（不含文档自身） */
  headingPath: HeadingNode[]
  /** 最近父标题 id；无标题祖先时为 null（归入文档"无标题"分组） */
  headingId: string | null
  /** 在文档内的全局源顺序；获取失败时为 Number.MAX_SAFE_INTEGER（按 id 兜底） */
  srcOrder: number
  /** 任务相对当前分组的层级深度：0 为顶级任务，1 为一级子任务，以此类推 */
  subDepth?: number
  /** 运行时字段：本会话中被勾选前的自定义标记，取消勾选时还原，避免丢失 */
  prevMarker?: string
}

/** 列表块任务簇：同一列表块的任务，显示顺序 = 未完成在前 + 源顺序稳定排序 */
export interface TaskListGroup {
  /** 列表块（父块）id */
  key: string
  tasks: TaskItem[]
}

/** 汇总视图分组树节点：笔记本 → 文档 → 标题树 → 列表块簇 */
export interface TaskGroup {
  key: string
  /** 分组种类：渲染层据此决定图标（doc）与 # 层级前缀（heading） */
  kind: "notebook" | "doc" | "heading"
  title: string
  /** doc 档：根文档 id */
  docId?: string
  /** doc 档：底层 .sy 存储路径 */
  docPath?: string
  /** doc 档：所在笔记本 box id */
  box?: string
  /** doc 档：去掉叶名后的可读父路径（如 "/传送目录"，根文档为空串） */
  parentPath?: string
  /** doc 档：完整可读路径（tooltip / aria-label 用） */
  hpath?: string
  /** 标题层级 1-6，非标题分组为 0 */
  level: number
  children: TaskGroup[]
  listGroups: TaskListGroup[]
  /** 该分组下全部任务的统计（未完成 = total - done，全部 = total；基于当前搜索关键字过滤集） */
  total: number
  done: number
  /** 各细分状态统计数量（悬停 tooltip 展示） */
  statusCounts?: TaskStatusCounts
}

/** 汇总范围四档 */
export type ScopeMode = "activeDoc" | "path" | "notebook" | "all"

/** 任务状态过滤配置对象（支持多选与自定义标记细分） */
export interface StatusFilterConfig {
  /** 允许展示的状态类型列表 */
  types: TaskStatus[]
  /** 若指定，则自定义状态只匹配这些特定单字符；若为空或未定义，则匹配所有自定义单字符 */
  customMarkers?: string[]
}

/** 任务状态过滤：支持单选预设、状态数组多选或细分配置对象 */
export type StatusFilter =
  | "all"
  | TaskStatus
  | TaskStatus[]
  | StatusFilterConfig

/** 常用路径与筛选条件收藏项（最多10项） */
export interface PathFavorite {
  id: string
  /** 根文档 id */
  docId: string
  /** 笔记本 id */
  box: string
  /** 根文档 .sy 路径 */
  path: string
  /** 根文档可读路径 */
  hpath: string
  /** 文档展示标题 */
  title: string
  /** 是否包含子文档 */
  includeSubdocs?: boolean
  /** 是否包含链接文档 */
  includeLinked?: boolean
  /** 任务完成状态过滤（全部/未完成/已完成） */
  status: StatusFilter
  /** 是否开启标题分组 */
  showHeadings: boolean
  /** 标题分组层级（1-6） */
  headingLevels: number[]
  /** 收藏时间戳 */
  createdAt: number
}

/** 任务状态变更历史记录项 */
export interface TaskHistoryItem {
  id: string
  taskId: string
  rootId?: string
  docTitle?: string
  content: string
  fromMarker: string
  toMarker: string
  fromStatus: TaskStatus
  toStatus: TaskStatus
  timestamp: number
  undone?: boolean
}

export interface ScopeSelection {
  mode: ScopeMode
  /** activeDoc / path 档：根文档 id */
  docId?: string
  /** notebook / path 档：笔记本 id */
  box?: string
  /** path 档：根文档 .sy 路径（blocks.path 形态，如 /20240101120000-abc.sy） */
  path?: string
  /** path 档：根文档可读路径（用于展示） */
  hpath?: string
  /** path 档：是否包含子文档 */
  includeSubdocs?: boolean
  /** activeDoc / path 档：是否包含链接文档（块引用+嵌入块，一层） */
  includeLinked?: boolean
  /** notebook / all 档：排除的文档路径前缀（hpath，如 "/日记"；文档自身与子树一并排除） */
  excludePaths?: string[]
}

/** 文档选择器中的文档条目 */
export interface DocEntry {
  id: string
  box: string
  path: string
  hpath: string
  title: string
}
