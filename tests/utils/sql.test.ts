import { describe, expect, it } from "vitest"
import { chunk, esc, inList } from "@/utils/sql"

describe("src/utils/sql.ts", () => {
  describe("esc", () => {
    it("should double single quotes", () => {
      expect(esc("a'b")).toBe("a''b")
      expect(esc("it's a 'test'")).toBe("it''s a ''test''")
    })

    it("should leave values without quotes unchanged", () => {
      expect(esc("plain")).toBe("plain")
      expect(esc("")).toBe("")
      expect(esc("a\"b")).toBe("a\"b")
    })
  })

  describe("chunk", () => {
    it("should split into fixed-size chunks with a remainder tail", () => {
      expect(chunk([1, 2, 3, 4, 5, 6, 7], 3)).toEqual([[1, 2, 3], [4, 5, 6], [7]])
    })

    it("should return one chunk for exact multiples", () => {
      expect(chunk([1, 2, 3, 4], 2)).toEqual([[1, 2], [3, 4]])
    })

    it("should return empty array for empty input", () => {
      expect(chunk([], 3)).toEqual([])
    })

    it("should default to 400 items per chunk", () => {
      const items = Array.from({ length: 401 }, (_, i) => i)
      const parts = chunk(items)
      expect(parts).toHaveLength(2)
      expect(parts[0]).toHaveLength(400)
      expect(parts[1]).toHaveLength(1)
    })

    it("should not mutate the source array", () => {
      const source = [1, 2, 3]
      chunk(source, 2)
      expect(source).toEqual([1, 2, 3])
    })
  })

  describe("inList", () => {
    it("should join escaped quoted values", () => {
      expect(inList(["a", "b'c"])).toBe("'a','b''c'")
    })

    it("should return empty string for empty input", () => {
      expect(inList([])).toBe("")
    })
  })
})
