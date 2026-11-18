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

/** 待落盘队列项：记录任务初始状态以便落盘失败时精准回滚 */
export interface PendingWriteItem {
  id: string
  marker: string
  task: MarkerWriteTaskRef
  initialState: TaskStateSnapshot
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
  until: number
}

export class MarkerWriteController {
  private readonly deps: MarkerWriteDeps
  private readonly pendingWrites = new Map<string, PendingWriteItem>()
  private readonly pendingConfirm = new Map<string, PendingConfirmEntry>()
  private flushTimer?: ReturnType<typeof setTimeout>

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
   * 1. 记录真实初始状态进入防抖队列（重复点击仅更新目标 marker，保留最初 initialState）；
   * 2. 计算 prevMarker 还原标记（完成时记住来源自定义标记，取消完成时清空）；
   * 3. 同步 mutate 传入任务对象（渲染树副本），底层集合对象经 applyTaskState 应用；
   * 4. 记录乐观保护，防止期间意外刷新读到过期状态覆盖前台；
   * 5. 调度防抖落盘。
   */
  apply(task: MarkerWriteTaskRef, targetMarker: string): void {
    const targetDone = isTaskDone(targetMarker)
    const targetStatus = resolveTaskStatus(targetMarker)

    // 1. 同步记录进入防抖队列前的真实初始状态
    const rawTask = this.deps.getTask(task.id)
    let writeItem = this.pendingWrites.get(task.id)
    if (!writeItem) {
      const snapshot = rawTask ?? task
      writeItem = {
        id: task.id,
        marker: targetMarker,
        task,
        initialState: {
          marker: snapshot.marker,
          done: snapshot.done,
          status: snapshot.status,
          prevMarker: snapshot.prevMarker,
        },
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
      until: this.now() + CONFIRM_TTL_MS,
    })
    this.pendingWrites.set(task.id, writeItem)
    this.scheduleFlush(FLUSH_DEBOUNCE_MS)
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
   */
  async flush(): Promise<void> {
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer)
      this.flushTimer = undefined
    }
    if (this.pendingWrites.size === 0) {
      return
    }

    const batch = Array.from(this.pendingWrites.values())
    this.pendingWrites.clear()

    // 过滤快速点击反悔后最终状态与初始状态完全一致的项
    const toSave = batch.filter((item) => item.marker !== item.initialState.marker)
    if (toSave.length === 0) {
      return
    }

    try {
      await this.deps.persist(toSave.map((item) => ({ id: item.id, marker: item.marker })))

      // 落盘成功：按落盘顺序记入操作历史
      const timestamp = this.now()
      this.deps.recordHistory(toSave.map((item) => ({
        id: this.deps.genHistoryId?.()
          ?? `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        taskId: item.id,
        rootId: item.task.rootId,
        docTitle: item.task.hpath || "",
        content: item.task.content || "",
        fromMarker: item.initialState.marker,
        toMarker: item.marker,
        fromStatus: item.initialState.status,
        toStatus: resolveTaskStatus(item.marker),
        timestamp,
      })))

      // 落盘成功：在内核索引稳定后做一次确认刷新
      this.deps.scheduleConfirmRefresh(CONFIRM_REFRESH_DELAY_MS)
    } catch (err) {
      // 落盘失败：对未产生新一轮变更的任务执行安全回滚
      for (const item of toSave) {
        if (this.pendingWrites.has(item.id)) {
          continue
        }
        item.task.done = item.initialState.done
        item.task.marker = item.initialState.marker
        item.task.status = item.initialState.status
        item.task.prevMarker = item.initialState.prevMarker
        this.pendingConfirm.delete(item.id)
        this.deps.applyTaskState(item.id, { ...item.initialState })
      }
      this.deps.notifyReactive()
      this.deps.onWriteError(err)
    }
  }

  /**
   * 刷新合并：新集合的任务行可能与乐观更新结果短暂不一致。
   * - pendingConfirm（已落盘、索引未稳定）：窗口内强制保留写回结果；
   * - pendingWrites（尚未落盘的前台修改）：保留最新前台状态；
   * 超出窗口后恢复以服务端数据为准。直接 mutate 传入的任务对象。
   */
  retainOnRefresh(tasks: MarkerWriteTaskRef[]): void {
    const now = this.now()
    for (const [id, pending] of this.pendingConfirm) {
      if (now > pending.until) {
        this.pendingConfirm.delete(id)
      }
    }

    const byId = new Map(tasks.map((task) => [task.id, task] as const))
    for (const [id, pending] of this.pendingConfirm) {
      const task = byId.get(id)
      if (task && (task.marker !== pending.marker || task.done !== pending.done)) {
        task.marker = pending.marker
        task.done = pending.done
        task.status = resolveTaskStatus(pending.marker)
      }
    }
    for (const [id, item] of this.pendingWrites) {
      const task = byId.get(id)
      if (task && task.marker !== item.marker) {
        task.marker = item.marker
        task.done = isTaskDone(item.marker)
        task.status = resolveTaskStatus(item.marker)
      }
    }
  }
}
