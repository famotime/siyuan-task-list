import { describe, expect, it } from "vitest"
import {
  BOOK_PATH,
  FILE_TEXT_PATH,
  FILES_PATH,
  ICON_CANCELED,
  ICON_CHECK,
  ICON_CUSTOM,
  ICON_IN_PROGRESS,
  ICON_UNCHECK,
  STAR_PATH,
} from "@/components/_shared/icons"

/**
 * 图标 path 常量快照断言：与收敛前各组件内联字面量逐字符一致，
 * 防止收敛过程中出现抄写漂移导致图标静默变化。
 */
describe("components/_shared/icons.ts", () => {
  it("should keep FILE_TEXT_PATH identical to the legacy literal", () => {
    expect(FILE_TEXT_PATH).toBe(
      "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z M14 2v4a2 2 0 0 0 2 2h4 M16 13H8 M16 17H8 M10 9H8",
    )
  })

  it("should keep STAR_PATH identical to the legacy literal", () => {
    expect(STAR_PATH).toBe(
      "M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z",
    )
  })

  it("should keep BOOK_PATH identical to the legacy literal", () => {
    expect(BOOK_PATH).toBe("M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20")
  })

  it("should keep FILES_PATH identical to the legacy literal", () => {
    expect(FILES_PATH).toBe(
      "M20 7h-3a2 2 0 0 1-2-2V2 M9 18a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h7l5 5v9a2 2 0 0 1-2 2Z M3 7.6v12.8A1.6 1.6 0 0 0 4.6 22h9.8",
    )
  })

  it("should keep status icons identical to the legacy literals", () => {
    const base = "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"
    expect(ICON_UNCHECK).toBe(base)
    expect(ICON_IN_PROGRESS).toBe(`${base}M9 15l6-6`)
    expect(ICON_CHECK).toBe(`${base}M9 12l2 2 4-4`)
    expect(ICON_CANCELED).toBe(`${base}M8 12h8`)
  })

  it("should keep custom-status pen icon identical to the legacy literal", () => {
    expect(ICON_CUSTOM).toBe("M12 20h9M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z")
  })
})
