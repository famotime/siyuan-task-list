import { describe, expect, it } from "vitest"
import { collectGroupKeySet, collectGroupKeys } from "@/utils/tree"
import type { TaskGroup } from "@/data/types"

function createMockGroup(key: string, children: TaskGroup[] = []): TaskGroup {
  return {
    key,
    kind: "doc",
    title: key,
    level: 0,
    children,
    listGroups: [],
    total: 0,
    done: 0,
  }
}

describe("src/utils/tree.ts", () => {
  describe("collectGroupKeys", () => {
    it("should return single key for leaf group", () => {
      const g = createMockGroup("doc-1")
      expect(collectGroupKeys(g)).toEqual(["doc-1"])
    })

    it("should recursively collect keys in depth-first order", () => {
      const g = createMockGroup("doc-1", [
        createMockGroup("h-1", [
          createMockGroup("h-1-1"),
        ]),
        createMockGroup("h-2"),
      ])
      expect(collectGroupKeys(g)).toEqual(["doc-1", "h-1", "h-1-1", "h-2"])
    })
  })

  describe("collectGroupKeySet", () => {
    it("should collect keys across a group forest into a set", () => {
      const forest = [
        createMockGroup("doc-1", [
          createMockGroup("h-1"),
        ]),
        createMockGroup("doc-2"),
      ]
      expect(collectGroupKeySet(forest)).toEqual(new Set(["doc-1", "h-1", "doc-2"]))
    })

    it("should return an empty set for an empty forest", () => {
      expect(collectGroupKeySet([])).toEqual(new Set())
    })
  })
})
