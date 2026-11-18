/**
 * 任务勾选写回状态机：乐观更新、防抖落盘、失败回滚与索引延迟保护。
 *
 * 架构约定：本模块位于 src/state/，无 DOM / window 依赖（setTimeout 与 Date.now
 * 为 Node/前端双环境全局，可经依赖注入替换），确保 Vitest 环境可无缝测试。
 * App.vue 仅保留接线：内核写回 API、底层集合对象应用、历史记录落盘与提示回调。
 *
 * 内核事实：勾选写回（updateTaskListItemMarker / batchUpdateTaskListItemMarker）
 * 失败时抛出错误；写回成功后内核重新索引存在 1~2 秒延迟窗口，期间的自动刷新会
 * 读到过期状态，需在窗口内强制保留写回结果（pendingConfirm）。
 *
 * 并发与真源约定：
 * - flush 串行排水：在途期间新进入队列的变更由本次循环继续接管，绝不并发发起
 *   两批写回（并发批次的到达序与回滚恢复序都无法保证，会把最新前台态覆盖回旧值）；
 * - confirmedStates 保存每个任务的「服务端最后确认态」：首个 apply 播种、落盘成功
 *   更新、回滚与历史 fromMarker 均以它为准。前台乐观态可能从未落盘成功，不可作为
 *   回滚起点或历史起点（否则双失败链会产生 UI 与内核永久不一致）。
 */
import type { TaskHistoryItem, TaskStatus } from "@/data/types"
import { isTaskDone, resolveTaskStatus } from "@/data/status"

/** 写回状态快照（应用到底层集合对象的最小字段集） */
export interface TaskStateSnapshot {
  marker: string
  done: boolean
  status: TaskStatus
  prevMarker?: string
}

/** 控制器可触达的任务对象形态（TaskItem 的运行时子集 + 历史记录元数据） */
export interface MarkerWriteTaskRef {
  id: string
  marker: string
  done: boolean
  status: TaskStatus
  prevMarker?: string
  rootId: string
  hpath: string
  content: string
}

/** 待落盘队列项：记录服务端确认态以便落盘失败时精准回滚 */
export interface PendingWriteItem {
  id: string
  marker: string
  task: MarkerWriteTaskRef
  initialState: TaskStateSnapshot
  /** 关联的撤销历史记录 id：写回确认成功后由宿主统一标记已撤销 */
  undoRecordIds?: string[]
}

/** 写回控制器的宿主环境依赖（App.vue 注入实现） */
export interface MarkerWriteDeps {
  /** 落盘：向内核写入一批标记；失败必须 reject 以触发回滚 */
  persist: (items: { id: string, marker: string }[]) => Promise<void>
  /** 读取底层集合对象（乐观保护与回滚需作用于真实数据源） */
  getTask: (id: string) => MarkerWriteTaskRef | undefined
  /** 将快照应用到底层集合对象 */
  applyTaskState: (id: string, state: TaskStateSnapshot) => void
  /** 触发视图响应式重绘（App 层负责整体替换 collection） */
  notifyReactive: () => void
  /** 写回成功后的操作历史记录（控制器按落盘顺序构造） */
  recordHistory: (records: TaskHistoryItem[]) => void
  /** 写回失败提示 */
  onWriteError: (err: unknown) => void
  /** 撤销关联的历史记录在服务端确认写回后标记（避免乐观提交与回滚不一致） */
  onUndoCommitted?: (recordIds: string[]) => void
  /** 写回成功后在内核索引稳定时调度一次确认刷新 */
  scheduleConfirmRefresh: (delayMs: number) => void
  /** 可注入时钟（测试用）；默认 Date.now */
  now?: () => number
  /** 可注入历史记录 id 生成器（测试用）；默认 `${时间戳}-${随机串}` */
  genHistoryId?: () => string
}

/** 乐观保护窗口：超过此时长后刷新恢复以服务端数据为准 */
const CONFIRM_TTL_MS = 6000
/** 前台变更到后台落盘的防抖间隔 */
const FLUSH_DEBOUNCE_MS = 350
/** 落盘成功后等待内核索引稳定再做确认刷新的延时 */
const CONFIRM_REFRESH_DELAY_MS = 2600

interface PendingConfirmEntry {
  marker: string
  done: boolean
  /** apply 时计算的前台 prevMarker：索引延迟窗口内刷新后仍需保留 */
  prevMarker?: string
  until: number
}

export class MarkerWriteController {
  private readonly deps: MarkerWriteDeps
  private readonly pendingWrites = new Map<string, PendingWriteItem>()
  private readonly pendingConfirm = new Map<string, PendingConfirmEntry>()
  /** 服务端最后确认态（id -> 快照）：回滚、历史起点与 no-op 过滤的唯一真源 */
  private readonly confirmedStates = new Map<string, TaskStateSnapshot>()
  private flushTimer?: ReturnType<typeof setTimeout>
  private isFlushing = false

  constructor(deps: MarkerWriteDeps) {
    this.deps = deps
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  /** 是否有待落盘的防抖计时（卸载前判断是否需要冲刷） */
  hasScheduledFlush(): boolean {
    return this.flushTimer !== undefined
  }

  /** 待落盘队列规模（测试与调试用） */
  get pendingWriteCount(): number {
    return this.pendingWrites.size
  }

  /**
   * 前台即时切换状态（0ms 视觉响应）：
   * 1. 记录服务端确认态进入防抖队列（重复点击仅更新目标 marker，保留最初 initialState）；
   * 2. 计算 prevMarker 还原标记（完成时记住来源自定义标记，取消完成时清空）；
   * 3. 同步 mutate 传入任务对象（渲染树副本），底层集合对象经 applyTaskState 应用；
   * 4. 记录乐观保护，防止期间意外刷新读到过期状态覆盖前台；
   * 5. 调度防抖落盘。
   */
  apply(task: MarkerWriteTaskRef, targetMarker: string): void {
    const targetDone = isTaskDone(targetMarker)
    const targetStatus = resolveTaskStatus(targetMarker)

    // 1. 记录进入防抖队列前的服务端确认态。rawTask 可能已被上一轮尚未落盘成功的
    //    乐观写污染，不可直接作为回滚起点；确认态缺失时才从当前对象播种。
    const rawTask = this.deps.getTask(task.id)
    let writeItem = this.pendingWrites.get(task.id)
    if (!writeItem) {
      if (!this.confirmedStates.has(task.id)) {
        const snapshot = rawTask ?? task
        this.confirmedStates.set(task.id, {
          marker: snapshot.marker,
          done: snapshot.done,
          status: snapshot.status,
          prevMarker: snapshot.prevMarker,
        })
      }
      writeItem = {
        id: task.id,
        marker: targetMarker,
        task,
        initialState: { ...this.confirmedStates.get(task.id)! },
      }
    } else {
      writeItem.marker = targetMarker
    }

    // 2. prevMarker 还原标记
    if (targetDone) {
      task.prevMarker = task.marker !== targetMarker ? task.marker : task.prevMarker
    } else if (task.done) {
      task.prevMarker = undefined
    }

    // 3. 前台即时切换：mutate 渲染树副本，底层集合对象由宿主应用
    task.done = targetDone
    task.marker = targetMarker
    task.status = targetStatus
    this.deps.applyTaskState(task.id, {
      marker: targetMarker,
      done: targetDone,
      status: targetStatus,
      prevMarker: task.prevMarker,
    })

    // 4. 触发响应式重绘
    this.deps.notifyReactive()

    // 5. 乐观保护 + 防抖落盘
    this.pendingConfirm.set(task.id, {
      marker: targetMarker,
      done: targetDone,
      prevMarker: task.prevMarker,
      until: this.now() + CONFIRM_TTL_MS,
    })
    this.pendingWrites.set(task.id, writeItem)
    this.scheduleFlush(FLUSH_DEBOUNCE_MS)
  }

  /**
   * 关联撤销历史记录：写回确认（flush 成功）后由宿主统一标记已撤销。
   * 失败路径不标记，保持历史「已撤销」标记与任务实际状态一致。
   */
  attachUndoRecords(taskId: string, recordIds: string[]): void {
    if (recordIds.length === 0) {
      return
    }
    const entry = this.pendingWrites.get(taskId)
    if (entry) {
      entry.undoRecordIds = [...(entry.undoRecordIds ?? []), ...recordIds]
    } else {
      // 队列已空（写回已被在途批次取走等罕见时序）：直接确认，避免撤销标记悬挂
      this.deps.onUndoCommitted?.(recordIds)
    }
  }

  private scheduleFlush(delay: number): void {
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer)
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined
      void this.flush()
    }, delay)
  }

  /**
   * 后台批量/单项落盘：防抖结束后统一向内核写入，彻底消除前台点击卡顿与网络竞态。
   * 可在防抖到期前主动调用（如宿主卸载前冲刷）。
   * 串行排水：isFlushing 期间的并发调用（定时器到期、卸载冲刷）直接返回，
   * 由在途循环接管后续批次，绝不并发发起两批写回。
   */
  async flush(): Promise<void> {
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer)
      this.flushTimer = undefined
    }
    if (this.isFlushing) {
      return
    }
    if (this.pendingWrites.size === 0) {
      return
    }

    this.isFlushing = true
    try {
      while (this.pendingWrites.size > 0) {
        const drained = await this.drainOnce()
        if (!drained) {
          // 本批次写回失败：停止排水，剩余新变更交由下一次防抖落盘
          break
        }
      }
    } finally {
      this.isFlushing = false
    }
  }

  /**
   * 排水单批次：取走当前全部待落盘项并向内核写入。
   * 返回 false 表示写回失败且已执行回滚与错误提示。
   */
  private async drainOnce(): Promise<boolean> {
    this.pruneExpiredConfirm()

    const batch = Array.from(this.pendingWrites.values())
    this.pendingWrites.clear()

    // 以服务端确认态解析本次写回的起点：写回在途期间的乐观态从未落盘成功，
    // 不可作为起点（否则双失败链回滚出服务端从未存在过的状态、历史起点失真）
    const fromStates = new Map<string, TaskStateSnapshot>()
    for (const item of batch) {
      fromStates.set(item.id, this.confirmedStates.get(item.id) ?? item.initialState)
    }

    // 过滤终态与确认态一致的项（含快速反悔与撤销目标已在服务端达成两种情况）
    const toSave = batch.filter((item) => item.marker !== fromStates.get(item.id)!.marker)
    const noopUndoIds = batch
      .filter((item) => item.marker === fromStates.get(item.id)!.marker)
      .flatMap((item) => item.undoRecordIds ?? [])

    if (toSave.length === 0) {
      if (noopUndoIds.length > 0) {
        this.deps.onUndoCommitted?.(noopUndoIds)
      }
      return true
    }

    try {
      await this.deps.persist(toSave.map((item) => ({ id: item.id, marker: item.marker })))

      // 落盘成功：按落盘顺序记入操作历史（from 取服务端确认态）
      const timestamp = this.now()
      this.deps.recordHistory(toSave.map((item) => ({
        id: this.deps.genHistoryId?.()
          ?? `${timestamp}-${Math.random().toString(36).slice(2, 7)}`,
        taskId: item.id,
        rootId: item.task.rootId,
        docTitle: item.task.hpath || "",
        content: item.task.content || "",
        fromMarker: fromStates.get(item.id)!.marker,
        toMarker: item.marker,
        fromStatus: fromStates.get(item.id)!.status,
        toStatus: resolveTaskStatus(item.marker),
        timestamp,
      })))

      // 落盘成功：更新服务端确认态（prevMarker 取最新乐观保护的还原标记）
      for (const item of toSave) {
        this.confirmedStates.set(item.id, {
          marker: item.marker,
          done: isTaskDone(item.marker),
          status: resolveTaskStatus(item.marker),
          prevMarker: this.pendingConfirm.get(item.id)?.prevMarker,
        })
      }

      // 撤销关联记录在写回确认后标记
      const undoIds = [...noopUndoIds, ...toSave.flatMap((item) => item.undoRecordIds ?? [])]
      if (undoIds.length > 0) {
        this.deps.onUndoCommitted?.(undoIds)
      }

      // 落盘成功：在内核索引稳定后做一次确认刷新
      this.deps.scheduleConfirmRefresh(CONFIRM_REFRESH_DELAY_MS)
      return true
    } catch (err) {
      // 落盘失败：对未产生新一轮变更的任务执行安全回滚（回到服务端确认态）
      for (const item of toSave) {
        if (this.pendingWrites.has(item.id)) {
          continue
        }
        const rollback = fromStates.get(item.id)!
        item.task.done = rollback.done
        item.task.marker = rollback.marker
        item.task.status = rollback.status
        item.task.prevMarker = rollback.prevMarker
        this.pendingConfirm.delete(item.id)
        this.deps.applyTaskState(item.id, { ...rollback })
      }
      this.deps.notifyReactive()
      this.deps.onWriteError(err)
      return false
    }
  }

  /**
   * 刷新合并：新集合的任务行可能与乐观更新结果短暂不一致。
   * - pendingConfirm（已落盘、索引未稳定）：窗口内强制保留写回结果；
   * - pendingWrites（尚未落盘的前台修改）：保留最新前台状态；
   * 超出窗口后恢复以服务端数据为准。直接 mutate 传入的任务对象。
   */
  retainOnRefresh(tasks: MarkerWriteTaskRef[]): void {
    this.pruneExpiredConfirm()
    // 刷新数据即服务端权威态：确认态快照仅在仍有待落盘变更时继续保留
    // （否则回滚等路径删除 pendingConfirm 后，快照会失去过期清理挂载点而永久滞留）
    for (const id of [...this.confirmedStates.keys()]) {
      if (!this.pendingWrites.has(id)) {
        this.confirmedStates.delete(id)
      }
    }

    const byId = new Map(tasks.map((task) => [task.id, task] as const))
    for (const [id, pending] of this.pendingConfirm) {
      const task = byId.get(id)
      if (task && (task.marker !== pending.marker || task.done !== pending.done)) {
        task.marker = pending.marker
        task.done = pending.done
        task.status = resolveTaskStatus(pending.marker)
        task.prevMarker = pending.prevMarker
      }
    }
    for (const [id, item] of this.pendingWrites) {
      const task = byId.get(id)
      if (task && task.marker !== item.marker) {
        task.marker = item.marker
        task.done = isTaskDone(item.marker)
        task.status = resolveTaskStatus(item.marker)
        task.prevMarker = item.task.prevMarker
      }
    }
  }

  /** 清理过期的乐观保护：过期后刷新数据即服务端权威态，确认态快照随之失效 */
  private pruneExpiredConfirm(): void {
    const now = this.now()
    for (const [id, pending] of this.pendingConfirm) {
      if (now > pending.until) {
        this.pendingConfirm.delete(id)
        if (!this.pendingWrites.has(id)) {
          this.confirmedStates.delete(id)
        }
      }
    }
  }
}
