/**
 * hpath（文档可读路径，形如 "/a/b/c"）解析纯函数。
 * 供数据层（tasks 分组）与组件层（文档选择器/chip 摘要）共用，
 * 消除各处零散的同语义实现；无 DOM 依赖。
 */
import type { DocEntry } from "@/data/types"

/**
 * hpath 拆为父路径与叶名；根文档父路径为空串。
 * parentPath 各级以 " / " 连接（用于文档树父级提示）。
 */
export function splitHpath(hpath: string): { parentPath: string, leaf: string } {
  const segs = hpath.replace(/^\/+/, "").split("/").filter(Boolean)
  return {
    parentPath: segs.slice(0, -1).join(" / "),
    leaf: segs[segs.length - 1] ?? "",
  }
}

/** hpath 叶名（最后一段）；空值/无有效段返回空串 */
export function hpathLeaf(hpath?: string): string {
  return splitHpath(hpath ?? "").leaf
}

/** 文档树展示深度：根文档为 0（hpath 有效段数 - 1） */
export function docDepth(doc: Pick<DocEntry, "hpath">): number {
  return Math.max(0, doc.hpath.split("/").filter(Boolean).length - 1)
}

/** 文档的父路径展示文本（" / " 连接；根文档为空串） */
export function docParentOf(doc: Pick<DocEntry, "hpath">): string {
  return splitHpath(doc.hpath).parentPath
}
