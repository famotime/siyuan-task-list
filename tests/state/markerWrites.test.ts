import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  MarkerWriteController,
  type MarkerWriteDeps,
  type MarkerWriteTaskRef,
} from "@/state/markerWrites"
import type { TaskHistoryItem } from "@/data/types"

const BASE_TIME = 1_700_000_000_000

function createTask(overrides: Partial<MarkerWriteTaskRef> = {}): MarkerWriteTaskRef {
  return {
    id: "task-1",
    marker: " ",
    done: false,
    status: "todo",
    rootId: "doc-1",
    hpath: "/Doc 1",
    content: "Task Content",
    ...overrides,
  }
}

interface Harness {
  controller: MarkerWriteController
  store: Map<string, MarkerWriteTaskRef>
  persistCalls: { id: string, marker: string }[][]
  historyBatches: TaskHistoryItem[][]
  confirmCalls: number[]
  errors: unknown[]
  reactiveCount: () => number
  /** 模拟渲染树副本（buildTaskGroups flatten 会 spread 出副本，App 收到的是副本对象） */
  renderCopy: (id: string) => MarkerWriteTaskRef
  /** 触发防抖落盘 */
  flush: () => Promise<void>
  /** 模拟刷新合并（传入底层集合对象） */
  retain: () => void
}

function createHarness(
  options: { persistImpl?: (items: { id: string, marker: string }[]) => Promise<void> } = {},
): Harness {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
  vi.setSystemTime(BASE_TIME)

  const rawTasks = [createTask(), createTask({ id: "task-2", content: "Second" })]
  const store = new Map(rawTasks.map((t) => [t.id, t] as const))

  const persistCalls: { id: string, marker: string }[][] = []
  const historyBatches: TaskHistoryItem[][] = []
  const confirmCalls: number[] = []
  const errors: unknown[] = []
  let reactiveCalls = 0

  const deps: MarkerWriteDeps = {
    persist: async (items) => {
      persistCalls.push(items)
      if (options.persistImpl) {
        await options.persistImpl(items)
      }
    },
    getTask: (id) => store.get(id),
    applyTaskState: (id, state) => {
      const raw = store.get(id)
      if (raw) {
        Object.assign(raw, state)
      }
    },
    notifyReactive: () => {
      reactiveCalls++
    },
    recordHistory: (records) => {
      historyBatches.push(records)
    },
    onWriteError: (err) => {
      errors.push(err)
    },
    scheduleConfirmRefresh: (delay) => {
      confirmCalls.push(delay)
    },
  }
  const controller = new MarkerWriteController(deps)

  return {
    controller,
    store,
    persistCalls,
    historyBatches,
    confirmCalls,
    errors,
    reactiveCount: () => reactiveCalls,
    renderCopy: (id) => ({ ...store.get(id)! }),
    flush: () => vi.advanceTimersByTimeAsync(350),
    retain: () => controller.retainOnRefresh([...store.values()]),
  }
}

describe("src/state/markerWrites.ts", () => {
  beforeEach(() => {
    vi.spyOn(Math, "random").mockReturnValue(0.123456)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("apply 即时更新任务状态并同步底层对象，写入防抖队列但不落盘", () => {
    const h = createHarness()
    const copy = h.renderCopy("task-1")
    h.controller.apply(copy, "x")

    expect(copy.marker).toBe("x")
    expect(copy.done).toBe(true)
    expect(copy.status).toBe("done")
    expect(copy.prevMarker).toBe(" ")
    expect(h.store.get("task-1")!.marker).toBe("x")
    expect(h.reactiveCount()).toBe(1)
    expect(h.controller.pendingWriteCount).toBe(1)
    expect(h.persistCalls).toHaveLength(0)
  })

  it("350ms 防抖后单项写回，按落盘顺序生成历史记录并调度确认刷新", async () => {
    const h = createHarness()
    const copy = h.renderCopy("task-1")
    h.controller.apply(copy, "x")
    await h.flush()

    expect(h.persistCalls).toEqual([[{ id: "task-1", marker: "x" }]])
    expect(h.historyBatches).toHaveLength(1)
    expect(h.historyBatches[0]).toHaveLength(1)
    const record = h.historyBatches[0][0]
    expect(record.taskId).toBe("task-1")
    expect(record.rootId).toBe("doc-1")
    expect(record.docTitle).toBe("/Doc 1")
    expect(record.content).toBe("Task Content")
    expect(record.fromMarker).toBe(" ")
    expect(record.toMarker).toBe("x")
    expect(record.fromStatus).toBe("todo")
    expect(record.toStatus).toBe("done")
    expect(record.timestamp).toBe(BASE_TIME + 350)
    expect(record.undone).toBeUndefined()
    expect(h.confirmCalls).toEqual([2600])
    expect(h.errors).toHaveLength(0)
  })

  it("多项同时落盘走单次批量写回", async () => {
    const h = createHarness()
    h.controller.apply(h.renderCopy("task-1"), "x")
    h.controller.apply(h.renderCopy("task-2"), "/")
    await h.flush()

    expect(h.persistCalls).toEqual([
      [
        { id: "task-1", marker: "x" },
        { id: "task-2", marker: "/" },
      ],
    ])
    expect(h.historyBatches[0]).toHaveLength(2)
  })

  it("自定义标记写回历史状态分类正确", async () => {
    const h = createHarness()
    h.controller.apply(h.renderCopy("task-1"), "!")
    await h.flush()

    expect(h.historyBatches[0][0].fromStatus).toBe("todo")
    expect(h.historyBatches[0][0].toStatus).toBe("custom")
  })

  it("快速反悔：终态等于初态的项不发起写回", async () => {
    const h = createHarness()
    const copy = h.renderCopy("task-1")
    h.controller.apply(copy, "x")
    h.controller.apply(copy, " ")
    await h.flush()

    expect(h.persistCalls).toHaveLength(0)
    expect(h.historyBatches).toHaveLength(0)
    expect(h.confirmCalls).toHaveLength(0)
    expect(copy.marker).toBe(" ")
    expect(copy.done).toBe(false)
    expect(copy.prevMarker).toBeUndefined()
  })

  it("写回失败按最初 initialState 精准回滚并提示错误", async () => {
    const h = createHarness({
      persistImpl: async () => {
        throw new Error("boom")
      },
    })
    const copy = h.renderCopy("task-1")
    h.controller.apply(copy, "x")
    await h.flush()

    expect(copy.marker).toBe(" ")
    expect(copy.done).toBe(false)
    expect(copy.status).toBe("todo")
    expect(copy.prevMarker).toBeUndefined()
    expect(h.store.get("task-1")!.marker).toBe(" ")
    expect(h.errors).toHaveLength(1)
    expect(h.historyBatches).toHaveLength(0)
    expect(h.confirmCalls).toHaveLength(0)
    // 回滚后乐观保护清除：刷新不再强制保留写回结果
    h.store.get("task-1")!.marker = "x"
    h.retain()
    expect(h.store.get("task-1")!.marker).toBe("x")
  })

  it("防抖期间重复点击保留最初 initialState，失败回滚到最初状态", async () => {
    const h = createHarness({
      persistImpl: async () => {
        throw new Error("boom")
      },
    })
    const copy = h.renderCopy("task-1")
    h.controller.apply(copy, "x")
    h.controller.apply(copy, "/")
    await h.flush()

    expect(h.persistCalls[0][0].marker).toBe("/")
    expect(copy.marker).toBe(" ")
    expect(copy.status).toBe("todo")
  })

  it("写回在途期间产生新一轮变更的项不回滚，保留最新状态等待下次落盘", async () => {
    let rejectPersist!: (err: unknown) => void
    const h = createHarness({
      persistImpl: () => new Promise((_, reject) => { rejectPersist = reject }),
    })
    const copy = h.renderCopy("task-1")
    h.controller.apply(copy, "x")
    await h.flush() // persist 在途
    h.controller.apply(copy, "/") // 在途期间新一轮变更
    rejectPersist(new Error("boom"))
    await vi.advanceTimersByTimeAsync(1)

    expect(copy.marker).toBe("/")
    expect(h.store.get("task-1")!.marker).toBe("/")
    expect(h.controller.pendingWriteCount).toBe(1)

    // 新一轮变更按防抖继续落盘
    await h.flush()
    expect(h.persistCalls).toEqual([[{ id: "task-1", marker: "x" }], [{ id: "task-1", marker: "/" }]])
    expect(h.controller.pendingWriteCount).toBe(0)
  })

  it("pendingConfirm 在 6 秒窗口内保护写回结果不被过期刷新覆盖", () => {
    const h = createHarness()
    h.controller.apply(h.renderCopy("task-1"), "x")
    // 模拟刷新取回尚未重索引的过期状态
    h.store.get("task-1")!.marker = " "
    h.store.get("task-1")!.done = false

    h.retain()

    expect(h.store.get("task-1")!.marker).toBe("x")
    expect(h.store.get("task-1")!.done).toBe(true)
    expect(h.store.get("task-1")!.status).toBe("done")
  })

  it("pendingConfirm 超时后恢复以服务端数据为准", async () => {
    const h = createHarness()
    h.controller.apply(h.renderCopy("task-1"), "x")
    await h.flush()
    vi.advanceTimersByTime(6001)
    // 模拟服务端已落盘为完成态之后的另一次远端变更
    h.store.get("task-1")!.marker = "/"
    h.store.get("task-1")!.done = false

    h.retain()

    expect(h.store.get("task-1")!.marker).toBe("/")
    expect(h.store.get("task-1")!.done).toBe(false)
  })

  it("flush 可在防抖到期前立即触发（卸载前冲刷）", async () => {
    const h = createHarness()
    const copy = h.renderCopy("task-1")
    h.controller.apply(copy, "x")

    expect(h.controller.hasScheduledFlush()).toBe(true)
    await h.controller.flush()
    expect(h.persistCalls).toEqual([[{ id: "task-1", marker: "x" }]])
    expect(h.controller.hasScheduledFlush()).toBe(false)
    expect(h.controller.pendingWriteCount).toBe(0)
  })
})
