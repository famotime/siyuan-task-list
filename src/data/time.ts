/**
 * 任务时间范围筛选纯函数：时间字段联动、自然日边界计算与嵌套任务双向保留过滤。
 * 无 DOM 依赖，确保 Node/Vitest 环境可测。
 */
import type {
  DocSortMode,
  TaskItem,
  TaskTimeField,
  TaskTimeFilter,
} from "@/data/types"

export const TASK_TIME_FILTERS: readonly TaskTimeFilter[] = ["all", "today", "3d", "7d", "30d"]

const TIME_FILTER_DAYS: Record<Exclude<TaskTimeFilter, "all">, number> = {
  "today": 1,
  "3d": 3,
  "7d": 7,
  "30d": 30,
}

/**
 * 依据当前文档排序规则决定时间筛选匹配的任务字段：
 * 按创建时间排序时匹配任务 `created`，按更新时间或文件名排序时匹配任务 `updated`。
 */
export function resolveTaskTimeField(docSort: DocSortMode = "updated-desc"): TaskTimeField {
  return docSort === "created-desc" || docSort === "created-asc" ? "created" : "updated"
}

function pad2(n: number): string {
  return String(n).padStart(2, "0")
}

/** 将本地日期格式化为思源 14 位时间戳的当日零点字符串（YYYYMMDD000000） */
export function formatSiYuanDayStart(date: Date): string {
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}000000`
}

/**
 * 计算本地自然日口径的时间下限（YYYYMMDD000000，含今天共 N 天）；
 * `"all"` 返回 `null`。
 */
export function getTimeFilterCutoff(
  filter: TaskTimeFilter = "all",
  now: Date = new Date(),
): string | null {
  if (filter === "all") {
    return null
  }
  const days = TIME_FILTER_DAYS[filter]
  if (!days) {
    return null
  }
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1))
  return formatSiYuanDayStart(start)
}

/**
 * 判断思源时间戳是否落入指定下限（含边界）。
 * 兼容 8 位日期串（如测试桩 `"20261206"`）与标准 14 位时间戳。
 */
export function matchesTimeCutoff(timestamp: string | undefined, cutoff: string): boolean {
  const raw = (timestamp ?? "").trim()
  if (!raw) {
    return false
  }
  const normalized = raw.length < 14 ? raw.padEnd(14, "0") : raw.slice(0, 14)
  return normalized >= cutoff
}

/**
 * 按任务自身时间筛选，并执行嵌套父子双向保留：
 * - 任一任务本身命中时间范围时，向下保留其全部后代子任务；
 * - 同时向上保留其直系祖先父任务作为缩进上下文（不额外牵连祖先下其他未命中的兄弟任务）。
 */
export function filterTasksByTime(
  tasks: TaskItem[],
  filter: TaskTimeFilter = "all",
  field: TaskTimeField = "updated",
  now: Date = new Date(),
): TaskItem[] {
  const cutoff = getTimeFilterCutoff(filter, now)
  if (!cutoff || tasks.length === 0) {
    return tasks
  }

  const byId = new Map<string, TaskItem>()
  const childrenByParent = new Map<string, TaskItem[]>()
  const matched = new Set<string>()

  for (const task of tasks) {
    byId.set(task.id, task)
    const pid = task.parentTaskId
    if (pid) {
      const siblings = childrenByParent.get(pid)
      if (siblings) {
        siblings.push(task)
      } else {
        childrenByParent.set(pid, [task])
      }
    }
    const ts = field === "created" ? task.created : task.updated
    if (matchesTimeCutoff(ts, cutoff)) {
      matched.add(task.id)
    }
  }

  if (matched.size === 0) {
    return []
  }

  const keep = new Set<string>(matched)

  // 向上保留命中任务的直系祖先父任务（仅沿 parentTaskId 回溯，不触发祖先的其它分支向下展开）
  for (const id of matched) {
    let pid = byId.get(id)?.parentTaskId
    while (pid && byId.has(pid) && !keep.has(pid)) {
      keep.add(pid)
      pid = byId.get(pid)?.parentTaskId
    }
  }

  // 向下保留命中任务的全部后代子任务
  const frontier = [...matched]
  while (frontier.length > 0) {
    const pid = frontier.pop()!
    for (const child of childrenByParent.get(pid) ?? []) {
      if (!keep.has(child.id)) {
        keep.add(child.id)
        frontier.push(child.id)
      }
    }
  }

  return tasks.filter((task) => keep.has(task.id))
}
