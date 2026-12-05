import { describe, expect, it } from "vitest"
import {
  filterTasksByTime,
  formatSiYuanDayStart,
  getTimeFilterCutoff,
  matchesTimeCutoff,
  resolveTaskTimeField,
} from "@/data/time"
import type { TaskItem } from "@/data/types"

function makeTask(overrides: Partial<TaskItem> = {}): TaskItem {
  return {
    id: "t1",
    content: "Task",
    marker: " ",
    done: false,
    status: "todo",
    box: "nb-1",
    rootId: "doc-1",
    hpath: "/Doc",
    parentId: "list-1",
    parentTaskId: null,
    created: "20261101100000",
    updated: "20261101100000",
    headingPath: [],
    headingId: null,
    srcOrder: 0,
    ...overrides,
  }
}

describe("src/data/time.ts", () => {
  describe("resolveTaskTimeField", () => {
    it("should map created sort modes to created field and others to updated", () => {
      expect(resolveTaskTimeField("created-desc")).toBe("created")
      expect(resolveTaskTimeField("created-asc")).toBe("created")
      expect(resolveTaskTimeField("updated-desc")).toBe("updated")
      expect(resolveTaskTimeField("updated-asc")).toBe("updated")
      expect(resolveTaskTimeField("title-asc")).toBe("updated")
      expect(resolveTaskTimeField("title-desc")).toBe("updated")
    })
  })

  describe("getTimeFilterCutoff", () => {
    const now = new Date(2026, 11, 6, 15, 30, 45) // 2026-12-06 15:30:45 local

    it("should return null for all", () => {
      expect(getTimeFilterCutoff("all", now)).toBeNull()
    })

    it("should compute inclusive local calendar day boundaries", () => {
      expect(formatSiYuanDayStart(now)).toBe("20261206000000")
      expect(getTimeFilterCutoff("today", now)).toBe("20261206000000")
      expect(getTimeFilterCutoff("3d", now)).toBe("20261204000000")
      expect(getTimeFilterCutoff("7d", now)).toBe("20261130000000")
      expect(getTimeFilterCutoff("30d", now)).toBe("20261107000000")
    })

    it("should handle month and year rollovers accurately", () => {
      const jan2 = new Date(2026, 0, 2, 9, 0, 0) // 2026-01-02
      expect(getTimeFilterCutoff("3d", jan2)).toBe("20251231000000")

      const mar2 = new Date(2026, 2, 2, 9, 0, 0) // 2026-03-02 (non-leap year)
      expect(getTimeFilterCutoff("7d", mar2)).toBe("20260224000000")
    })
  })

  describe("matchesTimeCutoff", () => {
    it("should compare 14-digit and 8-digit timestamps against cutoff", () => {
      const cutoff = "20261206000000"
      expect(matchesTimeCutoff("20261206000000", cutoff)).toBe(true)
      expect(matchesTimeCutoff("20261206235959", cutoff)).toBe(true)
      expect(matchesTimeCutoff("20261206", cutoff)).toBe(true)
      expect(matchesTimeCutoff("20261205235959", cutoff)).toBe(false)
      expect(matchesTimeCutoff("", cutoff)).toBe(false)
      expect(matchesTimeCutoff(undefined, cutoff)).toBe(false)
    })
  })

  describe("filterTasksByTime", () => {
    const now = new Date(2026, 11, 6, 12, 0, 0) // 2026-12-06

    it("should return original list when filter is all", () => {
      const list = [makeTask({ id: "t1", updated: "20200101000000" })]
      expect(filterTasksByTime(list, "all", "updated", now)).toBe(list)
    })

    it("should filter by updated or created according to field argument", () => {
      const list = [
        makeTask({ id: "t1", created: "20261101100000", updated: "20261206100000" }),
        makeTask({ id: "t2", created: "20261205100000", updated: "20261205100000" }),
      ]
      expect(filterTasksByTime(list, "today", "updated", now).map((t) => t.id)).toEqual(["t1"])
      expect(filterTasksByTime(list, "3d", "created", now).map((t) => t.id)).toEqual(["t2"])
    })

    it("should keep ancestors and descendants of matched tasks without leaking unrelated siblings", () => {
      // 树结构：
      // p-old (old)
      //   ├─ c-hit (today)
      //   │    └─ g-old (old, c-hit 的后代，应保留)
      //   └─ c-old-sibling (old, p-old 下另一分支，不应牵连保留)
      // p-hit (today)
      //   └─ c-of-hit (old, p-hit 的后代，应保留)
      // x-old (old, 独立老任务，不应保留)
      const list = [
        makeTask({ id: "p-old", parentTaskId: null, updated: "20261101100000" }),
        makeTask({ id: "c-hit", parentTaskId: "p-old", updated: "20261206080000" }),
        makeTask({ id: "g-old", parentTaskId: "c-hit", updated: "20261105100000" }),
        makeTask({ id: "c-old-sibling", parentTaskId: "p-old", updated: "20261102100000" }),
        makeTask({ id: "p-hit", parentTaskId: null, updated: "20261206090000" }),
        makeTask({ id: "c-of-hit", parentTaskId: "p-hit", updated: "20261103100000" }),
        makeTask({ id: "x-old", parentTaskId: null, updated: "20261104100000" }),
      ]

      const kept = filterTasksByTime(list, "today", "updated", now)
      expect(kept.map((t) => t.id)).toEqual(["p-old", "c-hit", "g-old", "p-hit", "c-of-hit"])
    })
  })
})
