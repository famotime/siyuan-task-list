import { describe, expect, it } from "vitest"
import { DEFAULT_CONFIG, sanitizeConfig } from "@/config"

describe("src/config.ts", () => {
  it("should return default config when saved data is null or undefined", () => {
    const config = sanitizeConfig(null)
    expect(config).toEqual(DEFAULT_CONFIG)
  })

  describe("limit sanitization", () => {
    it("should clamp limit between 100 and 100000", () => {
      expect(sanitizeConfig({ limit: 50 }).limit).toBe(DEFAULT_CONFIG.limit) // <100 ignored
      expect(sanitizeConfig({ limit: 500 }).limit).toBe(500)
      expect(sanitizeConfig({ limit: 200000 }).limit).toBe(100000)
      expect(sanitizeConfig({ limit: "invalid" as any }).limit).toBe(DEFAULT_CONFIG.limit)
    })
  })

  describe("headingLevels sanitization", () => {
    it("should filter valid 1-6 integers, deduplicate, and sort", () => {
      const config = sanitizeConfig({ headingLevels: [4, 2, 2, 1, 7, 0, -1] })
      expect(config.headingLevels).toEqual([1, 2, 4])
    })

    it("should keep base levels if provided array is empty or invalid", () => {
      const config = sanitizeConfig({ headingLevels: [9, 10] })
      expect(config.headingLevels).toEqual(DEFAULT_CONFIG.headingLevels)
    })
  })

  describe("favorites sanitization", () => {
    it("should keep valid favorites and slice to at most 10", () => {
      const manyFavs = Array.from({ length: 15 }, (_, i) => ({
        id: `fav-${i}`,
        docId: `doc-${i}`,
        box: "b",
        path: "/p",
        hpath: "/h",
        title: `Fav ${i}`,
        status: "all" as const,
        showHeadings: true,
        headingLevels: [1],
        createdAt: 1000,
      }))

      const config = sanitizeConfig({ favorites: manyFavs })
      expect(config.favorites).toHaveLength(10)
      expect(config.favorites[0].id).toBe("fav-0")
      expect(config.favorites[9].id).toBe("fav-9")
    })

    it("should filter out malformed favorite items", () => {
      const config = sanitizeConfig({
        favorites: [
          { id: "fav-1", docId: "doc-1" },
          { id: "fav-no-doc" },
          null,
          "invalid",
        ],
      })
      expect(config.favorites).toHaveLength(1)
      expect(config.favorites[0].id).toBe("fav-1")
    })

    it("should deep-sanitize favorite fields and fall back to defaults", () => {
      const config = sanitizeConfig({
        favorites: [
          {
            id: "fav-1",
            docId: "doc-1",
            box: 123,
            status: "doing",
            showHeadings: "no",
            headingLevels: [9, 2, 2, "x"],
            createdAt: "yesterday",
          },
        ],
      })
      // 部分合法的层级保留合法项（与顶层 headingLevels 语义一致）
      expect(config.favorites[0]).toEqual({
        id: "fav-1",
        docId: "doc-1",
        box: "",
        path: "",
        hpath: "",
        title: "",
        includeSubdocs: false,
        includeLinked: false,
        status: "all",
        showHeadings: true,
        headingLevels: [2],
        createdAt: 0,
      })
    })

    it("should keep valid favorite fields intact", () => {
      const config = sanitizeConfig({
        favorites: [
          {
            id: "fav-1",
            docId: "doc-1",
            box: "b",
            path: "/p",
            hpath: "/h",
            title: "T",
            includeSubdocs: true,
            status: { types: ["todo"], customMarkers: ["!"] },
            showHeadings: false,
            headingLevels: [3, 1],
            createdAt: 1000,
          },
        ],
      })
      expect(config.favorites[0]).toMatchObject({
        box: "b",
        path: "/p",
        status: { types: ["todo"], customMarkers: ["!"] },
        showHeadings: false,
        headingLevels: [1, 3],
        createdAt: 1000,
      })
    })
  })

  describe("scope and flags", () => {
    it("should safely merge scope and boolean flags", () => {
      const config = sanitizeConfig({
        scope: { mode: "notebook", box: "nb-1" },
        statusFilter: "todo",
        showHeadings: false,
        sortTodoFirst: true,
        countUnfinished: true,
        clickStatusMenu: true,
        foldedKeys: ["k1", "k2", 123 as any],
        docSort: "title-desc",
      })
      expect(config.scope.mode).toBe("notebook")
      expect(config.scope.box).toBe("nb-1")
      expect(config.statusFilter).toBe("todo")
      expect(config.showHeadings).toBe(false)
      expect(config.sortTodoFirst).toBe(true)
      expect(config.countUnfinished).toBe(true)
      expect(config.clickStatusMenu).toBe(true)
      expect(config.foldedKeys).toEqual(["k1", "k2"])
      expect(config.docSort).toBe("title-desc")
    })

    it("should sanitize valid statusFilter variants and fallback when invalid", () => {
      expect(sanitizeConfig({ statusFilter: "done" }).statusFilter).toBe("done")
      expect(sanitizeConfig({ statusFilter: "in_progress" }).statusFilter).toBe("in_progress")
      // 非法状态（"doing" 并非合法 TaskStatus）整串拒绝，回退默认
      expect(sanitizeConfig({ statusFilter: "doing" as any }).statusFilter).toBe("all")
      expect(sanitizeConfig({ statusFilter: "garbage" as any }).statusFilter).toBe("all")
      // 数组与对象形态中非法项被剔除；合法项（含 in_progress）保留
      expect(sanitizeConfig({ statusFilter: ["todo", "doing"] }).statusFilter).toEqual(["todo"])
      expect(sanitizeConfig({ statusFilter: ["todo", "in_progress", "garbage"] }).statusFilter).toEqual([
        "todo",
        "in_progress",
      ])
      // 对象形态以 "types" 为准（与 StatusFilterConfig / StatusFilterSelect 产出一致）
      expect(
        sanitizeConfig({ statusFilter: { types: ["todo"], customMarkers: ["!"] } }).statusFilter,
      ).toEqual({ types: ["todo"], customMarkers: ["!"] })
      // 兼容读取历史 "statuses" 键，回写统一为 "types"
      expect(
        sanitizeConfig({ statusFilter: { statuses: ["todo", "doing"], customMarkers: ["!", 123] } }).statusFilter,
      ).toEqual({ types: ["todo"], customMarkers: ["!"] })
      // "all" 仅是单值预设，不是合法成员；成员全非法时整体回退默认
      expect(sanitizeConfig({ statusFilter: ["all", "todo"] }).statusFilter).toEqual(["todo"])
      expect(sanitizeConfig({ statusFilter: { types: ["doing"] } }).statusFilter).toBe("all")
      expect(sanitizeConfig({ statusFilter: 123 as any }).statusFilter).toBe("all")
      expect(sanitizeConfig({ statusFilter: "" as any }).statusFilter).toBe("all")
    })

    it("should ignore invalid scope mode", () => {
      const config = sanitizeConfig({ scope: { mode: "invalidMode" as any } })
      expect(config.scope.mode).toBe("activeDoc")
    })

    it("should sanitize dirty scope fields through the mode field matrix", () => {
      // 越档字段与类型不符字段一律收敛，不得透传进查询与持久化
      expect(sanitizeConfig({
        scope: {
          mode: "activeDoc",
          docId: 123 as any,
          box: "b1",
          includeLinked: "yes" as any,
          excludePaths: ["/docs/a", 42 as any],
        },
      }).scope).toEqual({ mode: "activeDoc", includeLinked: false, excludePaths: ["/docs/a"] })

      expect(sanitizeConfig({
        scope: { mode: "notebook", box: "b1", docId: "d1", includeLinked: true },
      }).scope).toEqual({ mode: "notebook", box: "b1" })

      // 非对象 scope 回退默认
      expect(sanitizeConfig({ scope: "path" as any }).scope).toEqual(DEFAULT_CONFIG.scope)
    })

    it("should fallback docSort to default when invalid", () => {
      expect(sanitizeConfig({ docSort: "unknown-sort" }).docSort).toBe("updated-desc")
      expect(sanitizeConfig({ docSort: 123 as any }).docSort).toBe("updated-desc")
    })

    it("should sanitize timeFilter and fallback to all when invalid", () => {
      expect(sanitizeConfig({ timeFilter: "today" }).timeFilter).toBe("today")
      expect(sanitizeConfig({ timeFilter: "3d" }).timeFilter).toBe("3d")
      expect(sanitizeConfig({ timeFilter: "7d" }).timeFilter).toBe("7d")
      expect(sanitizeConfig({ timeFilter: "30d" }).timeFilter).toBe("30d")
      expect(sanitizeConfig({ timeFilter: "all" }).timeFilter).toBe("all")
      expect(sanitizeConfig({ timeFilter: "90d" as any }).timeFilter).toBe("all")
      expect(sanitizeConfig({ timeFilter: 42 as any }).timeFilter).toBe("all")
    })
  })
})
