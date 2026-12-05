import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  appendExcludeInput,
  buildTaskQuery,
  excludeFullPath,
  fetchDocBlockInfo,
  fetchDocTitleById,
  fetchTaskRowsByDocIds,
  normalizeExcludePaths,
  normalizeScope,
  parseExcludePath,
  scopeEquals,
} from "@/data/scope"
import * as api from "@/api"

vi.mock("@/api", () => ({
  sql: vi.fn(),
  sqlWithMeta: vi.fn(),
}))

describe("src/data/scope.ts", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe("normalizeExcludePaths", () => {
    it("should normalize leading and trailing slashes", () => {
      expect(normalizeExcludePaths(["folder/sub", "/docs/page/"])).toEqual([
        "/folder/sub",
        "/docs/page",
      ])
    })

    it("should discard empty, whitespace, and root path '/'", () => {
      expect(normalizeExcludePaths(["", "   ", "/", "///", "/valid"])).toEqual(["/valid"])
    })

    it("should deduplicate paths", () => {
      expect(normalizeExcludePaths(["/a/b", "a/b", "/a/b/"])).toEqual(["/a/b"])
    })

    it("should handle null or undefined input gracefully", () => {
      expect(normalizeExcludePaths(null as unknown as string[])).toEqual([])
    })
  })

  describe("parseExcludePath", () => {
    const notebooks = [
      { id: "box-work", name: "工作笔记" },
      { id: "box-life", name: "生活日志" },
    ]

    it("should match known notebook prefix", () => {
      const res = parseExcludePath("/工作笔记/项目A/计划", notebooks)
      expect(res).toEqual({
        boxId: "box-work",
        hpath: "/项目A/计划",
        displayPath: "/工作笔记/项目A/计划",
      })
    })

    it("should match exact notebook name", () => {
      const res = parseExcludePath("/工作笔记", notebooks)
      expect(res).toEqual({
        boxId: "box-work",
        hpath: "/",
        displayPath: "/工作笔记",
      })
    })

    it("should fallback to current notebook in single-notebook mode", () => {
      const res = parseExcludePath("/日常/待办", notebooks, "box-life")
      expect(res).toEqual({
        boxId: "box-life",
        hpath: "/日常/待办",
        displayPath: "/生活日志/日常/待办",
      })
    })

    it("should return unboxed path if no match and no fallback", () => {
      const res = parseExcludePath("/未知笔记本/文档", notebooks)
      expect(res).toEqual({
        boxId: undefined,
        hpath: "/未知笔记本/文档",
        displayPath: "/未知笔记本/文档",
      })
    })
  })

  describe("excludeFullPath", () => {
    it("should prefix notebook name when present", () => {
      expect(excludeFullPath("工作笔记", "/a/b")).toBe("/工作笔记/a/b")
    })

    it("should keep hpath unchanged without notebook name", () => {
      expect(excludeFullPath("", "/a/b")).toBe("/a/b")
    })
  })

  describe("appendExcludeInput", () => {
    const nbName = "工作笔记"

    it("should prepend notebook name to bare input", () => {
      expect(appendExcludeInput([], "docs/private", nbName)).toEqual(["/工作笔记/docs/private"])
    })

    it("should prepend notebook name to slash-leading input", () => {
      expect(appendExcludeInput([], "/docs/private", nbName)).toEqual(["/工作笔记/docs/private"])
    })

    it("should keep input that already carries the notebook prefix", () => {
      expect(appendExcludeInput([], "/工作笔记/docs", nbName)).toEqual(["/工作笔记/docs"])
      expect(appendExcludeInput([], "/工作笔记", nbName)).toEqual(["/工作笔记"])
    })

    it("should not special-case near-prefix inputs (matches legacy rule)", () => {
      expect(appendExcludeInput([], "/工作笔记foo", nbName)).toEqual(["/工作笔记/工作笔记foo"])
    })

    it("should skip prefixing when notebook name is empty", () => {
      expect(appendExcludeInput([], "foo", "")).toEqual(["/foo"])
    })

    it("should return the original array for empty or root-only input", () => {
      const current = ["/a"]
      expect(appendExcludeInput(current, "", nbName)).toBe(current)
      expect(appendExcludeInput(current, "   ", nbName)).toBe(current)
      expect(appendExcludeInput(current, "/", nbName)).toBe(current)
    })

    it("should deduplicate against existing entries", () => {
      expect(appendExcludeInput(["/工作笔记/a"], "a", nbName)).toEqual(["/工作笔记/a"])
    })

    it("should normalize trailing slashes", () => {
      expect(appendExcludeInput([], "/docs/private/", nbName)).toEqual(["/工作笔记/docs/private"])
    })
  })

  describe("fetchDocBlockInfo", () => {
    it("should query doc root block with full columns and return the first row", async () => {
      const row = { id: "d1", box: "b1", path: "/d1.sy", hpath: "/D1", content: "D1" }
      vi.mocked(api.sql).mockResolvedValue([row])
      const info = await fetchDocBlockInfo("d1")
      expect(info).toEqual(row)
      expect(api.sql).toHaveBeenCalledWith(
        "SELECT id, box, path, hpath, content FROM blocks WHERE id='d1' AND type='d' LIMIT 1",
      )
    })

    it("should escape single quotes in docId", async () => {
      vi.mocked(api.sql).mockResolvedValue([])
      await fetchDocBlockInfo("d'1")
      expect(api.sql).toHaveBeenCalledWith(
        "SELECT id, box, path, hpath, content FROM blocks WHERE id='d''1' AND type='d' LIMIT 1",
      )
    })

    it("should return null when no row matches", async () => {
      vi.mocked(api.sql).mockResolvedValue([])
      expect(await fetchDocBlockInfo("d1")).toBeNull()
    })

    it("should return null for empty docId without querying", async () => {
      expect(await fetchDocBlockInfo("")).toBeNull()
      expect(api.sql).not.toHaveBeenCalled()
    })
  })

  describe("fetchDocTitleById", () => {
    it("should return the content of the doc root block", async () => {
      vi.mocked(api.sql).mockResolvedValue([{ content: "My Doc" }])
      expect(await fetchDocTitleById("d1")).toBe("My Doc")
    })

    it("should return empty string when missing", async () => {
      vi.mocked(api.sql).mockResolvedValue([])
      expect(await fetchDocTitleById("d1")).toBe("")
    })

    it("should return empty string on query error", async () => {
      vi.mocked(api.sql).mockRejectedValue(new Error("boom"))
      expect(await fetchDocTitleById("d1")).toBe("")
    })

    it("should return empty string for empty docId without querying", async () => {
      expect(await fetchDocTitleById("")).toBe("")
      expect(api.sql).not.toHaveBeenCalled()
    })
  })

  describe("buildTaskQuery", () => {
    it("should short-circuit with 1=0 if scope is incomplete", async () => {
      const sqlActive = await buildTaskQuery({
        selection: { mode: "activeDoc" },
        limit: 100,
      })
      expect(sqlActive.stmt).toContain("1=0")
      expect(sqlActive.stmt).toContain("LIMIT 100")
      expect(sqlActive.scopeNotices).toEqual([])

      const sqlPath = await buildTaskQuery({
        selection: { mode: "path", box: "b1" }, // missing path
        limit: 100,
      })
      expect(sqlPath.stmt).toContain("1=0")

      const sqlNotebook = await buildTaskQuery({
        selection: { mode: "notebook" }, // missing box
        limit: 100,
      })
      expect(sqlNotebook.stmt).toContain("1=0")
    })

    it("should build notebook scope query correctly", async () => {
      const { stmt } = await buildTaskQuery({
        selection: { mode: "notebook", box: "box-1" },
        limit: 2000,
      })
      expect(stmt).toContain("box='box-1'")
      expect(stmt).toContain("ORDER BY root_id, updated LIMIT 2000")
    })

    it("should build path scope query with subdocs", async () => {
      const { stmt, scopeNotices } = await buildTaskQuery({
        selection: {
          mode: "path",
          box: "box-1",
          path: "/20240101-doc.sy",
          includeSubdocs: true,
        },
        limit: 1000,
      })
      expect(stmt).toContain("box='box-1'")
      expect(stmt).toContain("path='/20240101-doc.sy'")
      expect(stmt).toContain("path LIKE '/20240101-doc/%'")
      expect(stmt).toContain("LIMIT 1000")
      // 未开启 includeLinked 时不做链接文档枚举，无范围提示
      expect(scopeNotices).toEqual([])
    })

    it("should append exclude paths under notebook mode", async () => {
      const notebooks = [{ id: "box-1", name: "MyNotebook" }]
      const { stmt } = await buildTaskQuery({
        selection: {
          mode: "notebook",
          box: "box-1",
          excludePaths: ["/Templates", "/Archive"],
        },
        notebooks,
        limit: 2000,
      })
      expect(stmt).toContain("box='box-1'")
      expect(stmt).toContain("NOT (")
      expect(stmt).toContain("hpath = '/Templates' OR hpath LIKE '/Templates/%'")
      expect(stmt).toContain("hpath = '/Archive' OR hpath LIKE '/Archive/%'")
    })

    it("should handle exclude paths with boxId under all mode", async () => {
      const notebooks = [{ id: "box-life", name: "Life" }]
      const { stmt } = await buildTaskQuery({
        selection: {
          mode: "all",
          excludePaths: ["/Life/Private"],
        },
        notebooks,
        limit: 500,
      })
      expect(stmt).toContain("box = 'box-life'")
      expect(stmt).toContain("hpath = '/Private' OR hpath LIKE '/Private/%'")
      expect(stmt).toContain("LIMIT 500")
    })

    it("should surface scope notices when subdoc/linked enumeration hits the cap", async () => {
      vi.mocked(api.sql).mockResolvedValue(
        Array.from({ length: 2000 }, (_, i) => ({ id: `doc-${i}` })),
      )
      const { scopeNotices } = await buildTaskQuery({
        selection: {
          mode: "path",
          box: "box-1",
          path: "/20240101-doc.sy",
          includeSubdocs: true,
          includeLinked: true,
        },
        limit: 100,
      })
      // 基准子文档枚举与链接文档枚举均命中 2000 上限
      expect(scopeNotices).toEqual(["subdocsTruncated", "linkedTruncated"])
    })

    it("should surface linkedTruncated for activeDoc includeLinked", async () => {
      vi.mocked(api.sql).mockResolvedValue(
        Array.from({ length: 2000 }, (_, i) => ({ id: `doc-${i}` })),
      )
      const { scopeNotices } = await buildTaskQuery({
        selection: { mode: "activeDoc", docId: "d0", includeLinked: true },
        limit: 100,
      })
      expect(scopeNotices).toEqual(["linkedTruncated"])
    })

    it("should push timeFilter cutoff into SQL using updated or created column", async () => {
      const now = new Date(2026, 11, 6, 12, 0, 0)
      const { stmt: updatedStmt } = await buildTaskQuery({
        selection: { mode: "all" },
        limit: 2000,
        timeFilter: "7d",
        timeField: "updated",
        now,
      })
      expect(updatedStmt).toContain("AND updated >= '20261130000000'")
      expect(updatedStmt).toContain("ORDER BY updated DESC, root_id LIMIT 2000")

      const { stmt: createdStmt } = await buildTaskQuery({
        selection: { mode: "notebook", box: "b1" },
        limit: 500,
        timeFilter: "today",
        timeField: "created",
        now,
      })
      expect(createdStmt).toContain("box='b1'")
      expect(createdStmt).toContain("AND created >= '20261206000000'")
      expect(createdStmt).toContain("ORDER BY created DESC, root_id LIMIT 500")
    })
  })

  describe("fetchTaskRowsByDocIds", () => {
    it("should return empty without querying when docIds is empty", async () => {
      expect(await fetchTaskRowsByDocIds([], 2000)).toEqual([])
      expect(api.sql).not.toHaveBeenCalled()
    })

    it("should query task rows for matched docs with explicit LIMIT", async () => {
      vi.mocked(api.sql).mockResolvedValue([{ id: "t-old", root_id: "d1" }])
      const rows = await fetchTaskRowsByDocIds(["d1"], 500)
      expect(rows).toEqual([{ id: "t-old", root_id: "d1" }])
      expect(api.sql).toHaveBeenCalledWith(expect.stringContaining("root_id IN ('d1')"))
      expect(api.sql).toHaveBeenCalledWith(expect.stringContaining("LIMIT 2000"))
    })
  })

  describe("normalizeScope", () => {
    it("should enforce the activeDoc field matrix (docId is resolved at query time)", () => {
      expect(normalizeScope({
        mode: "activeDoc",
        docId: "d1",
        box: "b1",
        includeLinked: true,
        includeSubdocs: true,
      })).toEqual({ mode: "activeDoc", includeLinked: true })
    })

    it("should keep optional path fields and coerce booleans", () => {
      expect(normalizeScope({
        mode: "path",
        box: "b1",
        docId: "d1",
        path: "/d1.sy",
        hpath: "/D1",
        includeSubdocs: "yes",
        includeLinked: 1,
      })).toEqual({
        mode: "path",
        box: "b1",
        docId: "d1",
        path: "/d1.sy",
        hpath: "/D1",
        includeSubdocs: false,
        includeLinked: false,
      })
    })

    it("should allow an unfinished path scope (doc not picked yet)", () => {
      expect(normalizeScope({ mode: "path" })).toEqual({
        mode: "path",
        includeSubdocs: false,
        includeLinked: false,
      })
    })

    it("should enforce the notebook and all field matrices", () => {
      expect(normalizeScope({
        mode: "notebook",
        box: "b1",
        docId: "d1",
        includeLinked: true,
      })).toEqual({ mode: "notebook", box: "b1" })
      expect(normalizeScope({
        mode: "all",
        box: "b1",
        docId: "d1",
        includeLinked: true,
      })).toEqual({ mode: "all" })
    })

    it("should fall back to fallback.mode for invalid modes and non-object raw", () => {
      expect(normalizeScope({ mode: "bogus", box: "b1" }, { mode: "notebook", box: "b0" })).toEqual({
        mode: "notebook",
        box: "b1",
      })
      expect(normalizeScope(null)).toEqual({ mode: "activeDoc", includeLinked: false })
      expect(normalizeScope(undefined, { mode: "all" })).toEqual({ mode: "all" })
    })

    it("should sanitize dirty excludePaths in every mode", () => {
      expect(normalizeScope({
        mode: "notebook",
        box: "b1",
        excludePaths: ["docs/a", 42, "/docs/b/", "", "/"],
      })).toEqual({ mode: "notebook", box: "b1", excludePaths: ["/docs/a", "/docs/b"] })
      expect(normalizeScope({ mode: "all", excludePaths: [] })).toEqual({ mode: "all" })
    })

    it("should carry excludePaths across mode matrices", () => {
      const carried = normalizeScope({
        mode: "path",
        docId: "d1",
        excludePaths: ["/docs/a"],
      })
      expect(carried.excludePaths).toEqual(["/docs/a"])
      expect(normalizeScope({ ...carried, mode: "activeDoc" }).excludePaths).toEqual(["/docs/a"])
    })
  })

  describe("scopeEquals", () => {
    it("should treat field order and undefined holes as equivalent", () => {
      expect(scopeEquals(
        { mode: "path", docId: "d1", box: "b1" },
        { box: "b1", mode: "path", docId: "d1", hpath: undefined },
      )).toBe(true)
      expect(scopeEquals({ mode: "activeDoc" }, { mode: "activeDoc", includeLinked: false })).toBe(true)
    })

    it("should detect real differences", () => {
      expect(scopeEquals({ mode: "activeDoc" }, { mode: "all" })).toBe(false)
      expect(scopeEquals({ mode: "path", docId: "d1" }, { mode: "path", docId: "d2" })).toBe(false)
      expect(scopeEquals(
        { mode: "notebook", box: "b1" },
        { mode: "notebook", box: "b1", excludePaths: ["/a"] },
      )).toBe(false)
    })

    it("should handle undefined operands", () => {
      expect(scopeEquals(undefined, undefined)).toBe(true)
      expect(scopeEquals(undefined, { mode: "all" })).toBe(false)
      expect(scopeEquals({ mode: "all" }, undefined)).toBe(false)
    })
  })
})
