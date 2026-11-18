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
  /** 写回确认后标记已撤销的历史记录 id 批次 */
  undoCommitted: string[][]
  reactiveCount: () => number
  /** 模拟渲染树副本（buildTaskGroups flatten 会 spread 出副本，App 收到的是副本对象） */
  renderCopy: (id: string) => MarkerWriteTaskRef
  /** 触发防抖落盘 */
  flush: () => Promise<void>
  /** 模拟刷新合并（传入底层集合对象） */
  retain: () => void
}

function createHarness(
  options: {
    persistImpl?: (items: { id: string, marker: string }[]) => Promise<void>
    onUndoCommitted?: (recordIds: string[]) => void
  } = {},
): Harness {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
  vi.setSystemTime(BASE_TIME)

  const rawTasks = [createTask(), createTask({ id: "task-2", content: "Second" })]
  const store = new Map(rawTasks.map((t) => [t.id, t] as const))

  const persistCalls: { id: string, marker: string }[][] = []
  const historyBatches: TaskHistoryItem[][] = []
  const confirmCalls: number[] = []
  const errors: unknown[] = []
  const undoCommitted: string[][] = []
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
    onUndoCommitted: (recordIds) => {
      undoCommitted.push(recordIds)
      options.onUndoCommitted?.(recordIds)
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
    undoCommitted,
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

  it("flush 串行排水：并发调用不发起第二批写回，在途期间的新变更由循环接管", async () => {
    const resolvers: Array<() => void> = []
    const h = createHarness({
      persistImpl: () => new Promise((resolve) => { resolvers.push(resolve) }),
    })
    h.controller.apply(h.renderCopy("task-1"), "x")
    const flushing = vi.advanceTimersByTimeAsync(350)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.persistCalls).toHaveLength(1)

    // 在途期间：卸载冲刷式的并发调用直接返回；新变更进入队列
    await h.controller.flush()
    h.controller.apply(h.renderCopy("task-2"), "/")
    expect(h.persistCalls).toHaveLength(1)

    resolvers[0]!()
    await flushing
    await vi.advanceTimersByTimeAsync(0)
    // 排水循环继续接管第二批，无需等待新的防抖周期
    expect(h.persistCalls).toHaveLength(2)
    expect(h.persistCalls[1]).toEqual([{ id: "task-2", marker: "/" }])
    resolvers[1]!()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.controller.pendingWriteCount).toBe(0)
    expect(h.confirmCalls).toHaveLength(2)
  })

  it("双失败链：回滚与历史起点以服务端确认态为准，而非未落盘的乐观态", async () => {
    const resolvers: Array<() => void> = []
    const rejectors: Array<(err: unknown) => void> = []
    const h = createHarness({
      persistImpl: () => new Promise((resolve, reject) => {
        resolvers.push(resolve)
        rejectors.push(reject)
      }),
    })
    const copy = h.renderCopy("task-1")
    h.controller.apply(copy, "x") // 确认态播种 " "，目标 "x"
    const flushing1 = vi.advanceTimersByTimeAsync(350)
    await vi.advanceTimersByTimeAsync(0)
    h.controller.apply(copy, "/") // 在途期间 "x" → "/"（新变更保留，第一批失败时跳过回滚）
    rejectors[0]!(new Error("boom"))
    await flushing1
    await vi.advanceTimersByTimeAsync(1)
    expect(h.errors).toHaveLength(1)
    expect(copy.marker).toBe("/")

    // 第二批也失败：回滚到确认态 " "，而非从未落盘成功的 "x"
    const flushing2 = vi.advanceTimersByTimeAsync(350)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.persistCalls).toEqual([
      [{ id: "task-1", marker: "x" }],
      [{ id: "task-1", marker: "/" }],
    ])
    rejectors[1]!(new Error("boom again"))
    await flushing2
    await vi.advanceTimersByTimeAsync(1)

    expect(copy.marker).toBe(" ")
    expect(copy.status).toBe("todo")
    expect(h.store.get("task-1")!.marker).toBe(" ")
    expect(h.historyBatches).toHaveLength(0)
  })

  it("写回在途期间的新变更：历史 from 取服务端确认态而非被污染的前台态", async () => {
    const resolvers: Array<() => void> = []
    const h = createHarness({
      persistImpl: () => new Promise((resolve) => { resolvers.push(resolve) }),
    })
    const copy = h.renderCopy("task-1")
    h.controller.apply(copy, "x") // 确认态播种 " "
    const flushing1 = vi.advanceTimersByTimeAsync(350)
    await vi.advanceTimersByTimeAsync(0)
    h.controller.apply(copy, "!") // 在途期间 "x" → "!"，此时 rawTask 已被乐观污染为 "x"
    resolvers[0]!()
    await flushing1
    await vi.advanceTimersByTimeAsync(0)
    resolvers[1]!()
    await vi.advanceTimersByTimeAsync(0)

    expect(h.persistCalls).toEqual([
      [{ id: "task-1", marker: "x" }],
      [{ id: "task-1", marker: "!" }],
    ])
    expect(h.historyBatches).toHaveLength(2)
    expect(h.historyBatches[0][0].fromMarker).toBe(" ")
    // 第二批的 from 是第一批落盘成功后的服务端确认态 "x"
    expect(h.historyBatches[1][0].fromMarker).toBe("x")
  })

  it("pendingConfirm 窗口内刷新后保留 prevMarker，取消完成仍可还原自定义标记", async () => {
    const h = createHarness()
    const copy = h.renderCopy("task-1")
    h.controller.apply(copy, "!")
    await h.flush()
    h.controller.apply(copy, "x") // prevMarker 记忆 "!"

    // 模拟刷新取回索引未稳定的服务端旧数据
    h.store.get("task-1")!.marker = "!"
    h.store.get("task-1")!.done = false
    h.retain()

    expect(h.store.get("task-1")!.marker).toBe("x")
    expect(h.store.get("task-1")!.done).toBe(true)
    expect(h.store.get("task-1")!.prevMarker).toBe("!")
  })

  it("确认态快照在 TTL 过期且无待落盘变更时清理，新写回回滚到刷新后的快照", async () => {
    const rejectors: Array<(err: unknown) => void> = []
    const h = createHarness({
      persistImpl: () => new Promise((_resolve, reject) => { rejectors.push(reject) }),
    })
    const copy = h.renderCopy("task-1")
    h.controller.apply(copy, "x")
    const flushing1 = vi.advanceTimersByTimeAsync(350)
    await vi.advanceTimersByTimeAsync(0)
    rejectors[0]!(new Error("boom"))
    await flushing1
    await vi.advanceTimersByTimeAsync(1)
    expect(copy.marker).toBe(" ") // 已回滚，确认态快照仍为 " "

    // 模拟刷新取回服务端最新数据（远端已改为 "/"），TTL 过期同步清理确认态
    vi.advanceTimersByTime(6001)
    h.store.get("task-1")!.marker = "/"
    h.store.get("task-1")!.done = false
    h.retain()

    // 新一轮写回失败：回滚到刷新后的快照 "/"（而非首轮播种的 " "）
    h.controller.apply(h.renderCopy("task-1"), "!")
    const flushing2 = vi.advanceTimersByTimeAsync(350)
    await vi.advanceTimersByTimeAsync(0)
    rejectors[1]!(new Error("boom"))
    await flushing2
    await vi.advanceTimersByTimeAsync(1)

    expect(h.store.get("task-1")!.marker).toBe("/")
  })

  it("撤销标记经 attachUndoRecords 关联，目标态已在服务端达成时无需写回直接确认", async () => {
    const h = createHarness()
    h.controller.apply(h.renderCopy("task-1"), " ") // 目标态与确认态一致
    h.controller.attachUndoRecords("task-1", ["rec-1"])
    await h.flush()

    expect(h.persistCalls).toHaveLength(0)
    expect(h.historyBatches).toHaveLength(0)
    expect(h.undoCommitted).toEqual([["rec-1"]])
  })

  it("撤销写回失败不确认撤销标记，任务回滚后历史保持未撤销", async () => {
    const h = createHarness({
      persistImpl: async () => {
        throw new Error("boom")
      },
    })
    const copy = h.renderCopy("task-1")
    h.controller.apply(copy, "!")
    h.controller.attachUndoRecords("task-1", ["rec-1"])
    await h.flush()

    expect(h.errors).toHaveLength(1)
    expect(h.undoCommitted).toHaveLength(0)
    expect(copy.marker).toBe(" ")
  })

  it("撤销不在集合内的任务：以轻量 ref 的当前态作为服务端确认态", async () => {
    const h = createHarness()
    const ghost: MarkerWriteTaskRef = {
      id: "task-9",
      marker: "x",
      done: true,
      status: "done",
      rootId: "doc-9",
      hpath: "/Doc 9",
      content: "Ghost",
    }
    h.controller.apply(ghost, " ")
    await h.flush()

    expect(h.persistCalls).toEqual([[{ id: "task-9", marker: " " }]])
    expect(h.historyBatches[0][0]).toMatchObject({ taskId: "task-9", fromMarker: "x", toMarker: " " })
  })
})
