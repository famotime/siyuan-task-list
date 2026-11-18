import { describe, expect, it } from "vitest"
import { docDepth, docParentOf, hpathLeaf, splitHpath } from "@/data/hpath"

describe("src/data/hpath.ts", () => {
  describe("splitHpath", () => {
    it("should split multi-level hpath into parentPath and leaf", () => {
      expect(splitHpath("/a/b/c")).toEqual({ parentPath: "a / b", leaf: "c" })
    })

    it("should return empty parentPath for root doc", () => {
      expect(splitHpath("/root")).toEqual({ parentPath: "", leaf: "root" })
    })

    it("should return empty parts for root path and empty string", () => {
      expect(splitHpath("/")).toEqual({ parentPath: "", leaf: "" })
      expect(splitHpath("")).toEqual({ parentPath: "", leaf: "" })
    })

    it("should tolerate redundant leading slashes", () => {
      expect(splitHpath("///a/b")).toEqual({ parentPath: "a", leaf: "b" })
    })
  })

  describe("hpathLeaf", () => {
    it("should return the last segment", () => {
      expect(hpathLeaf("/a/b/c")).toBe("c")
      expect(hpathLeaf("/Doc 1")).toBe("Doc 1")
    })

    it("should return empty string for nullish or segment-less input", () => {
      expect(hpathLeaf(undefined)).toBe("")
      expect(hpathLeaf("")).toBe("")
      expect(hpathLeaf("/")).toBe("")
      expect(hpathLeaf("///")).toBe("")
    })
  })

  describe("docDepth", () => {
    it("should return 0 for root doc", () => {
      expect(docDepth({ hpath: "/Doc 1" })).toBe(0)
    })

    it("should count ancestor levels (hpath segments - 1)", () => {
      expect(docDepth({ hpath: "/a/b/c" })).toBe(2)
    })

    it("should clamp root path to 0", () => {
      expect(docDepth({ hpath: "/" })).toBe(0)
    })
  })

  describe("docParentOf", () => {
    it("should join ancestor segments with ' / '", () => {
      expect(docParentOf({ hpath: "/a/b/c" })).toBe("a / b")
    })

    it("should return empty string for root doc", () => {
      expect(docParentOf({ hpath: "/Doc 1" })).toBe("")
    })
  })
})
