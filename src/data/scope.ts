/**
 * 汇总范围解析：把 ScopeSelection 翻译成任务主查询的 SQL 谓词。
 *
 * 内核事实：
 * - 任务项为 blocks.type='i' AND subtype='t'
 * - 子文档在存储上是 /<父文档id>/<子文档id>.sy，故子树前缀为 /<docId>/
 * - 出链文档取 refs 表（块引用+嵌入块），一层不递归：
 *   SELECT DISTINCT def_block_root_id FROM refs WHERE root_id IN (...)
 * - 查询必须显式 LIMIT（否则内核按 search.limit=64 截断）
 */
import { sql, sqlWithMeta } from "@/api"
import { getTimeFilterCutoff } from "@/data/time"
import { chunk, esc, inList } from "@/utils/sql"
import type {
  DocEntry,
  ScopeMode,
  ScopeSelection,
  TaskTimeField,
  TaskTimeFilter,
} from "@/data/types"

/**
 * 子文档存储路径前缀：思源文档路径为 /<各级祖先id>/<文档id>.sy，
 * 其子文档位于 <自身路径去 .sy>/${文档id}.sy 形态之下，故子树前缀
 * = 自身路径去 ".sy" 加 "/"（覆盖全部后代层级）。
 */
function subdocPrefix(path: string): string {
  return `${path.replace(/\.sy$/, "")}/`
}

export const TASK_QUERY_COLUMNS = "id, parent_id, root_id, box, path, hpath, content, markdown, created, updated"

/** 范围枚举与文档列表查询的行数上限（显式外层 LIMIT；语句自带 LIMIT 时内核 truncated 恒为 false，需按行数启发式感知截断） */
export const SCOPE_DOC_CAP = 2000

/** 范围枚举层静默上限的提示码（UI 层映射为 i18n 文案） */
export type ScopeNoticeCode = "subdocsTruncated" | "linkedTruncated"

export interface ScopeContext {
  selection: ScopeSelection
  /** 语句外层 LIMIT（显式携带，避免内核 64 条默认截断） */
  limit: number
  /** 笔记本列表（用于解析以笔记本名开头的排除路径） */
  notebooks?: { id: string, name: string }[]
  /** 任务时间范围筛选（非 "all" 时下推到 SQL 主查询） */
  timeFilter?: TaskTimeFilter
  /** 时间筛选匹配字段（"updated" | "created"） */
  timeField?: TaskTimeField
  /** 可选基准时间（供测试注入） */
  now?: Date
}

export interface TaskQueryBuild {
  stmt: string
  /** 子文档/链接文档枚举命中上限时的提示码；空数组表示无 */
  scopeNotices: ScopeNoticeCode[]
}

/** 解析出指定范围涉及的基准文档 id（path 档 includeLinked 时用于链接文档回溯） */
export async function resolveScopeDocIds(sel: ScopeSelection): Promise<{ ids: string[], truncated: boolean }> {
  if (sel.mode === "activeDoc" && sel.docId) {
    return { ids: [sel.docId], truncated: false }
  }
  if (sel.mode === "path" && sel.box && sel.path) {
    const sub = sel.includeSubdocs
      ? ` OR path LIKE '${esc(subdocPrefix(sel.path))}%'`
      : ""
    const rows = await sql(
      `SELECT id FROM blocks WHERE type='d' AND box='${esc(sel.box)}' AND (path='${esc(sel.path)}'${sub}) LIMIT ${sel.includeSubdocs ? SCOPE_DOC_CAP : 1}`,
    )
    return {
      ids: rows.map((row: any) => row.id as string),
      truncated: Boolean(sel.includeSubdocs) && rows.length >= SCOPE_DOC_CAP,
    }
  }
  return { ids: [], truncated: false }
}

/** 链接文档：出链目标文档（一层、去重、排除范围自身） */
export async function resolveLinkedDocIds(baseDocIds: string[]): Promise<{ ids: string[], truncated: boolean }> {
  if (baseDocIds.length === 0) {
    return { ids: [], truncated: false }
  }
  const chunks = chunk(baseDocIds)
  const linked = new Set<string>()
  const baseSet = new Set(baseDocIds)
  let truncated = false
  for (const ids of chunks) {
    // join blocks 限定目标必须真实存在且为文档块
    const rows = await sql(
      `SELECT DISTINCT r.def_block_root_id AS id FROM refs r ` +
      `JOIN blocks b ON b.id = r.def_block_root_id AND b.type='d' ` +
      `WHERE r.root_id IN (${inList(ids)}) LIMIT ${SCOPE_DOC_CAP}`,
    )
    if (rows.length >= SCOPE_DOC_CAP) {
      truncated = true
    }
    for (const row of rows as any[]) {
      if (row.id && !baseSet.has(row.id)) {
        linked.add(row.id)
      }
    }
  }
  return { ids: [...linked], truncated }
}

/** 构造任务主查询语句，并汇报范围枚举层（子文档/链接文档）命中上限的提示码 */
export async function buildTaskQuery(ctx: ScopeContext): Promise<TaskQueryBuild> {
  const { selection: sel, limit } = ctx
  const scopeNotices: ScopeNoticeCode[] = []

  // 范围信息不完整（如路径档尚未选择文档）时，返回空结果而不是退化成全库查询
  const incomplete
    = (sel.mode === "activeDoc" && !sel.docId)
      || (sel.mode === "path" && (!sel.box || !sel.path))
      || (sel.mode === "notebook" && !sel.box)
  if (incomplete) {
    return {
      stmt: `SELECT ${TASK_QUERY_COLUMNS} FROM blocks WHERE type='i' AND subtype='t' AND 1=0 LIMIT ${limit}`,
      scopeNotices,
    }
  }

  let predicate = "1=1"

  if (sel.mode === "notebook" && sel.box) {
    predicate = `box='${esc(sel.box)}'`
  } else if (sel.mode === "path" && sel.box && sel.path) {
    const parts: string[] = []
    if (sel.includeSubdocs) {
      parts.push(`(box='${esc(sel.box)}' AND (path='${esc(sel.path)}' OR path LIKE '${esc(subdocPrefix(sel.path))}%'))`)
    } else {
      parts.push(`(box='${esc(sel.box)}' AND path='${esc(sel.path)}')`)
    }
    if (sel.includeLinked) {
      const base = await resolveScopeDocIds(sel)
      if (base.truncated) {
        scopeNotices.push("subdocsTruncated")
      }
      const linked = await resolveLinkedDocIds(base.ids)
      if (linked.truncated) {
        scopeNotices.push("linkedTruncated")
      }
      for (const ids of chunk(linked.ids)) {
        parts.push(`root_id IN (${inList(ids)})`)
      }
    }
    predicate = parts.length > 1 ? `(${parts.join(" OR ")})` : parts[0]
  } else if (sel.mode === "activeDoc" && sel.docId) {
    const parts = [`root_id='${esc(sel.docId)}'`]
    if (sel.includeLinked) {
      const linked = await resolveLinkedDocIds([sel.docId])
      if (linked.truncated) {
        scopeNotices.push("linkedTruncated")
      }
      for (const ids of chunk(linked.ids)) {
        parts.push(`root_id IN (${inList(ids)})`)
      }
    }
    predicate = parts.length > 1 ? `(${parts.join(" OR ")})` : parts[0]
  }
  // mode === "all"：无谓词

  // 排除路径（notebook / all 档）：命中前缀的文档自身与子树一并排除
  if (sel.mode === "notebook" || sel.mode === "all") {
    const rawExcluded = normalizeExcludePaths(sel.excludePaths ?? [])
    if (rawExcluded.length > 0) {
      const nbs = ctx.notebooks ?? []
      const fallbackBox = sel.mode === "notebook" ? sel.box : undefined
      const conds: string[] = []
      for (const raw of rawExcluded) {
        const parsed = parseExcludePath(raw, nbs, fallbackBox)
        const sub = `(hpath = '${esc(parsed.hpath)}' OR hpath LIKE '${esc(parsed.hpath)}/%')`
        if (sel.mode === "all" && parsed.boxId) {
          conds.push(`(box = '${esc(parsed.boxId)}' AND ${sub})`)
        } else {
          conds.push(sub)
        }
      }
      if (conds.length > 0) {
        predicate += ` AND NOT (${conds.join(" OR ")})`
      }
    }
  }

  const timeCutoff = ctx.timeFilter && ctx.timeFilter !== "all"
    ? getTimeFilterCutoff(ctx.timeFilter, ctx.now)
    : null
  const timeColumn = ctx.timeField === "created" ? "created" : "updated"
  if (timeCutoff) {
    predicate += ` AND ${timeColumn} >= '${esc(timeCutoff)}'`
  }
  const orderBy = timeCutoff ? `${timeColumn} DESC, root_id` : "root_id, updated"

  return {
    stmt: (
      `SELECT ${TASK_QUERY_COLUMNS} FROM blocks ` +
      `WHERE type='i' AND subtype='t' AND ${predicate} ` +
      `ORDER BY ${orderBy} LIMIT ${limit}`
    ),
    scopeNotices,
  }
}

export interface ParsedExcludePath {
  /** 匹配到的笔记本 box id；未匹配任何已知笔记本时为 undefined（通配全部笔记本） */
  boxId?: string
  /** 笔记本内实际 hpath（以 / 开头） */
  hpath: string
  /** 规范的显示路径（从具体笔记本作为根目录显示，形如 /笔记本名/子路径） */
  displayPath: string
}

/**
 * 解析排除路径：支持前缀为笔记本名称的完整可读路径（形如 /笔记本名/文档路径）。
 * 若未匹配笔记本名称且处于具体笔记本模式，则自动以 fallbackBoxId 对应的笔记本为根补齐显示路径。
 */
export function parseExcludePath(
  rawPath: string,
  notebooks: { id: string, name: string }[],
  fallbackBoxId?: string,
): ParsedExcludePath {
  let p = (rawPath ?? "").trim()
  if (!p) {
    return { hpath: "/", displayPath: "/" }
  }
  if (!p.startsWith("/")) {
    p = `/${p}`
  }
  while (p.length > 1 && p.endsWith("/")) {
    p = p.slice(0, -1)
  }

  // 1. 检查是否以已知笔记本名称开头：/笔记本名/... 或 /笔记本名
  for (const nb of notebooks) {
    if (nb.name) {
      const prefix = `/${nb.name}`
      if (p === prefix) {
        return {
          boxId: nb.id,
          hpath: "/",
          displayPath: prefix,
        }
      }
      if (p.startsWith(`${prefix}/`)) {
        return {
          boxId: nb.id,
          hpath: p.slice(prefix.length),
          displayPath: p,
        }
      }
    }
  }

  // 2. 若未显式携带笔记本前缀，但处于单笔记本模式下，由当前笔记本作为根目录补全
  if (fallbackBoxId) {
    const matchedNb = notebooks.find((nb) => nb.id === fallbackBoxId)
    if (matchedNb?.name) {
      return {
        boxId: fallbackBoxId,
        hpath: p,
        displayPath: `/${matchedNb.name}${p}`,
      }
    }
  }

  return {
    boxId: undefined,
    hpath: p,
    displayPath: p,
  }
}

/** 规范化排除路径：补前导 /、去尾部 /，丢弃空值与根路径，去重 */
export function normalizeExcludePaths(paths: string[]): string[] {
  const out: string[] = []
  for (const raw of paths ?? []) {
    let p = (raw ?? "").trim()
    if (!p) {
      continue
    }
    if (!p.startsWith("/")) {
      p = `/${p}`
    }
    while (p.length > 1 && p.endsWith("/")) {
      p = p.slice(0, -1)
    }
    if (p === "/" || out.includes(p)) {
      continue
    }
    out.push(p)
  }
  return out
}

const SCOPE_MODES: readonly ScopeMode[] = ["activeDoc", "path", "notebook", "all"]

/** 收敛可选字符串字段：非字符串或空串一律归 undefined */
function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

/**
 * ScopeSelection 深度规范化：mode→字段存在性矩阵的唯一来源。
 * 四档字段矩阵（与 buildTaskQuery 的谓词消费严格对齐）：
 * - activeDoc：mode + includeLinked + excludePaths（docId 查询时解析，不持久化）
 * - path：box/docId/path/hpath 可选（尚未选择文档时为 undefined），includeSubdocs/includeLinked 缺省 false
 * - notebook：box + excludePaths
 * - all：excludePaths
 * excludePaths 四档均保留（切换档位不丢排除清单），仅 notebook/all 档参与查询谓词。
 * 非法 mode 回退 fallback.mode；字段一律防御性收敛，杜绝脏数据进入查询与持久化。
 */
export function normalizeScope(
  raw: unknown,
  fallback: ScopeSelection = { mode: "activeDoc", includeLinked: false },
): ScopeSelection {
  if (!raw || typeof raw !== "object") {
    return normalizeScope(fallback)
  }
  const rawObj = raw as Record<string, unknown>
  const mode = SCOPE_MODES.includes(rawObj.mode as ScopeMode)
    ? rawObj.mode as ScopeMode
    : fallback.mode
  const excludePaths = normalizeExcludePaths(
    Array.isArray(rawObj.excludePaths)
      ? rawObj.excludePaths.filter((p): p is string => typeof p === "string")
      : [],
  )
  const base = {
    mode,
    excludePaths: excludePaths.length > 0 ? excludePaths : undefined,
  }
  switch (mode) {
    case "activeDoc":
      return { ...base, includeLinked: rawObj.includeLinked === true }
    case "path":
      return {
        ...base,
        box: optionalString(rawObj.box),
        docId: optionalString(rawObj.docId),
        path: optionalString(rawObj.path),
        hpath: optionalString(rawObj.hpath),
        includeSubdocs: rawObj.includeSubdocs === true,
        includeLinked: rawObj.includeLinked === true,
      }
    case "notebook":
      return { ...base, box: optionalString(rawObj.box) }
    case "all":
      return { ...base }
  }
}

/**
 * 判断两个范围选择是否语义等价：经 normalizeScope 规范化后比较。
 * 字段顺序与 undefined 字段差异不影响等价判定；用于跨实例配置同步的等值跳过，
 * 防止「回灌赋值 → 触发持久化 → 再次广播」的回显循环。
 */
export function scopeEquals(a?: ScopeSelection, b?: ScopeSelection): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  return JSON.stringify(normalizeScope(a)) === JSON.stringify(normalizeScope(b))
}

/** 排除路径显示拼装：有笔记本名时补 "/笔记本名" 前缀（与 parseExcludePath 显示规则一致） */
export function excludeFullPath(nbName: string, hpath: string): string {
  return nbName ? `/${nbName}${hpath}` : hpath
}

/**
 * 将手动输入的排除路径并入现有清单（ExcludeManager 回车/加号入口）。
 * 输入支持裸路径或带笔记本前缀路径；处于具体笔记本语境（nbName 非空）时补齐前缀，
 * 已携带该笔记本前缀的输入保持原样（沿用手动输入语义：前缀后无 "/" 的近似前缀
 * 也会被二次补全，行为与历史实现逐字符一致）。
 * 返回规范化后的新清单；输入无效（空白或规范化后为根路径）时返回原数组引用。
 */
export function appendExcludeInput(currentPaths: string[], rawInput: string, nbName?: string): string[] {
  const raw = (rawInput ?? "").trim()
  if (!raw) {
    return currentPaths
  }
  const pathToAdd = normalizeExcludePaths([raw])[0] ?? ""
  if (!pathToAdd) {
    return currentPaths
  }
  const full = nbName && !pathToAdd.startsWith(`/${nbName}/`) && pathToAdd !== `/${nbName}`
    ? excludeFullPath(nbName, pathToAdd)
    : pathToAdd
  return normalizeExcludePaths([...currentPaths, full])
}

export interface TaskRow {
  id: string
  parent_id: string
  root_id: string
  box: string
  path: string
  hpath: string
  content: string
  markdown: string
  created?: string
  updated: string
}

export async function queryTaskRows(stmt: string): Promise<{ rows: TaskRow[], truncated: boolean }> {
  const { rows, truncated } = await sqlWithMeta<TaskRow>(stmt)
  return { rows, truncated }
}

/** 按命中文档 id 批量拉取这些文档内的全部任务行，用于补齐父子任务双向保留所需的祖先/后代上下文 */
export async function fetchTaskRowsByDocIds(docIds: string[], limit: number): Promise<TaskRow[]> {
  if (docIds.length === 0) {
    return []
  }
  const safeLimit = Math.max(limit, SCOPE_DOC_CAP)
  const chunks = chunk(docIds)
  const results = await Promise.all(
    chunks.map(async (ids) => {
      const rows = await sql(
        `SELECT ${TASK_QUERY_COLUMNS} FROM blocks ` +
        `WHERE type='i' AND subtype='t' AND root_id IN (${inList(ids)}) ` +
        `ORDER BY root_id, updated LIMIT ${safeLimit}`,
      )
      return (rows ?? []) as TaskRow[]
    }),
  )
  return results.flat()
}

/** 文档选择器：按 hpath 拉取笔记本内文档（拉全量构建树，上限 SCOPE_DOC_CAP） */
export async function listDocsOfNotebook(box: string): Promise<{ docs: DocEntry[], sourceTruncated: boolean }> {
  const { rows } = await sqlWithMeta(
    `SELECT id, box, path, hpath, content FROM blocks ` +
    `WHERE type='d' AND box='${esc(box)}' ORDER BY hpath LIMIT ${SCOPE_DOC_CAP}`,
  )
  const docs = (rows as any[]).map((row) => ({
    id: row.id,
    box: row.box,
    path: row.path,
    hpath: row.hpath,
    title: row.content || row.hpath.split("/").pop() || row.hpath,
  }))
  return { docs, sourceTruncated: docs.length >= SCOPE_DOC_CAP }
}

/** 文档根块（.sy）定位信息：范围校准、收藏回溯与标题回显共用 */
export interface DocBlockInfo {
  id: string
  box: string
  path: string
  hpath: string
  content: string
}

/**
 * 按块 id 取文档根块信息；id 为空、非文档块或不存在时返回 null。
 * 网络异常向外抛出，由调用方按各自容错策略处理。
 */
export async function fetchDocBlockInfo(docId: string): Promise<DocBlockInfo | null> {
  if (!docId) {
    return null
  }
  const rows = await sql(
    `SELECT id, box, path, hpath, content FROM blocks WHERE id='${esc(docId)}' AND type='d' LIMIT 1`,
  )
  return ((rows ?? []) as DocBlockInfo[])[0] ?? null
}

/** 按块 id 取文档标题（content）；id 为空、不存在或查询失败时返回空串 */
export async function fetchDocTitleById(docId: string): Promise<string> {
  if (!docId) {
    return ""
  }
  try {
    const rows = await sql(`SELECT content FROM blocks WHERE id='${esc(docId)}' AND type='d' LIMIT 1`)
    return rows?.[0]?.content || ""
  } catch {
    return ""
  }
}
