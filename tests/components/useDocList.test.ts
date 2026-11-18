import { beforeEach, describe, expect, it, vi } from "vitest"
import { ref } from "vue"
import { useDocList } from "@/components/task-panel/scope/useDocList"
import { listDocsOfNotebook } from "@/data/scope"
import type { DocEntry } from "@/data/types"

vi.mock("@/data/scope", () => ({
  listDocsOfNotebook: vi.fn(),
}))

const mockList = vi.mocked(listDocsOfNotebook)

function doc(id: string, hpath: string, title = hpath): DocEntry {
  return { id, box: "b1", path: `${hpath.replace(/\//g, "-")}.sy`, hpath, title }
}

function listResult(docs: DocEntry[], sourceTruncated = false) {
  return { docs, sourceTruncated }
}

describe("components/task-panel/scope/useDocList", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("空笔记本不发请求，列表保持为空", async () => {
    const keyword = ref("")
    const { docs, loading, load, visibleDocs } = useDocList(() => "", keyword)

    await load()

    expect(mockList).not.toHaveBeenCalled()
    expect(docs.value).toEqual([])
    expect(loading.value).toBe(false)
    expect(visibleDocs.value).toEqual([])
  })

  it("同笔记本重复加载命中实例缓存，只请求一次", async () => {
    mockList.mockResolvedValue(listResult([doc("d1", "/A")]))
    const keyword = ref("")
    const { docs, load } = useDocList(() => "b1", keyword)

    await load()
    await load()

    expect(mockList).toHaveBeenCalledTimes(1)
    expect(docs.value).toHaveLength(1)
    expect(docs.value[0].id).toBe("d1")
  })

  it("切换笔记本后按新 box 加载", async () => {
    const boxId = ref("b1")
    const keyword = ref("")
    mockList.mockResolvedValueOnce(listResult([doc("d1", "/A")]))
    mockList.mockResolvedValueOnce(listResult([doc("d2", "/B")]))
    const { docs, load } = useDocList(() => boxId.value, keyword)

    await load()
    boxId.value = "b2"
    await load()

    expect(mockList).toHaveBeenCalledTimes(2)
    expect(mockList).toHaveBeenNthCalledWith(1, "b1")
    expect(mockList).toHaveBeenNthCalledWith(2, "b2")
    expect(docs.value.map((d) => d.id)).toEqual(["d2"])
  })

  it("加载期间 loading 为真，结束后复位", async () => {
    let resolveList!: (value: ReturnType<typeof listResult>) => void
    mockList.mockImplementation(() => new Promise((resolve) => {
      resolveList = resolve
    }))
    const keyword = ref("")
    const { loading, load } = useDocList(() => "b1", keyword)

    const pending = load()
    expect(loading.value).toBe(true)
    resolveList(listResult([doc("d1", "/A")]))
    await pending

    expect(loading.value).toBe(false)
  })

  it("请求失败回退空列表并复位 loading", async () => {
    mockList.mockRejectedValue(new Error("boom"))
    const keyword = ref("")
    const { docs, loading, load } = useDocList(() => "b1", keyword)

    await load()

    expect(docs.value).toEqual([])
    expect(loading.value).toBe(false)
  })

  it("关键字过滤：匹配标题与 hpath，大小写不敏感", async () => {
    mockList.mockResolvedValue(listResult([
      doc("d1", "/Work/Alpha", "Alpha Doc"),
      doc("d2", "/Life/Beta", "Beta"),
    ]))
    const keyword = ref("")
    const { filteredDocs, load } = useDocList(() => "b1", keyword)

    await load()
    keyword.value = "alpha"
    expect(filteredDocs.value.map((d) => d.id)).toEqual(["d1"])

    keyword.value = "/life"
    expect(filteredDocs.value.map((d) => d.id)).toEqual(["d2"])

    keyword.value = "  "
    expect(filteredDocs.value).toHaveLength(2)
  })

  it("展示层截断为 300 条", async () => {
    mockList.mockResolvedValue(listResult(
      Array.from({ length: 350 }, (_, i) => doc(`d${i}`, `/D${i}`)),
    ))
    const keyword = ref("")
    const { visibleDocs, load } = useDocList(() => "b1", keyword)

    await load()

    expect(visibleDocs.value).toHaveLength(300)
    expect(visibleDocs.value[0].id).toBe("d0")
  })

  it("命中查询上限时透传 sourceTruncated，缓存切换后复位", async () => {
    mockList.mockResolvedValueOnce(listResult(
      Array.from({ length: 300 }, (_, i) => doc(`d${i}`, `/D${i}`)),
      true,
    ))
    mockList.mockResolvedValueOnce(listResult([doc("d2", "/B")]))
    const boxId = ref("b1")
    const keyword = ref("")
    const { sourceTruncated, load } = useDocList(() => boxId.value, keyword)

    await load()
    expect(sourceTruncated.value).toBe(true)

    boxId.value = "b2"
    await load()
    expect(sourceTruncated.value).toBe(false)
  })

  it("切换笔记本后旧请求晚返回不覆盖新列表", async () => {
    let resolveB1!: (value: ReturnType<typeof listResult>) => void
    mockList.mockImplementation((box: string) => {
      if (box === "b1") {
        return new Promise((resolve) => {
          resolveB1 = resolve
        })
      }
      return Promise.resolve(listResult([doc("d2", "/B")]))
    })
    const boxId = ref("b1")
    const keyword = ref("")
    const { docs, sourceTruncated, load } = useDocList(() => boxId.value, keyword)

    const pendingB1 = load()
    boxId.value = "b2"
    await load()
    resolveB1(listResult([doc("d1", "/A")], true))
    await pendingB1

    expect(docs.value.map((d) => d.id)).toEqual(["d2"])
    expect(sourceTruncated.value).toBe(false)
  })

  it("缓存命中使在途请求过期，旧响应不回填且 loading 复位", async () => {
    // b2 首次建立缓存
    mockList.mockResolvedValueOnce(listResult([doc("d2", "/B")]))
    let resolveB1!: (value: ReturnType<typeof listResult>) => void
    mockList.mockImplementation(() => new Promise((resolve) => {
      resolveB1 = resolve
    }))
    const boxId = ref("b2")
    const keyword = ref("")
    const { docs, loading, load } = useDocList(() => boxId.value, keyword)

    await load()
    boxId.value = "b1"
    const pendingB1 = load()
    expect(loading.value).toBe(true)
    boxId.value = "b2"
    await load() // 缓存命中：纪元推进
    resolveB1(listResult([doc("d1", "/A")]))
    await pendingB1

    expect(docs.value.map((d) => d.id)).toEqual(["d2"])
    expect(loading.value).toBe(false)
  })
})
