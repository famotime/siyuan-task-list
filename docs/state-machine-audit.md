# 隐式状态机审计与修复记录

> 审计日期：2026-11-19 · 范围：`src/` 全部 22 个源文件 · 状态标记：⬜ 待修复 / ✅ 已修复 / ⏸ 已知问题（暂缓）

本仓库没有手写的显式状态机（无 XState 类依赖），但核心行为由多个**隐式状态机**支撑：它们由若干散落的 ref / Map / timer / 分支逻辑组合而成，状态迁移与不变量只存在于约定中。本文记录审计发现的全部隐式状态机、隐藏问题与修复方案，作为后续演进的对照基线。

---

## 一、隐式状态机清单

| # | 状态机 | 位置 | 隐含状态与迁移 |
|---|--------|------|----------------|
| 1 | 写回状态机（最核心） | `src/state/markerWrites.ts` | `idle → pendingWrite（乐观前台态）→ flush → pendingConfirm（索引延迟保护，TTL 6s）→ idle`；失败分支 → 回滚 `initialState` |
| 2 | 面板加载状态机 | `App.vue` `refresh()` + 模板 | `collection=null+loading → loading → loaded \| error`；三个 ref 组合隐式编码 4 种画面 |
| 3 | 刷新调度机 | `App.vue` `debounceTimer`(100ms) / `confirmTimer`(2600ms) | 多个独立定时器各自触发 `refresh()`，无请求序号 |
| 4 | 配置持久化机 | `App.vue` `saveTimer`(800ms)/`viewSaveTimer`(600ms)/收藏即时写 + `index.ts` `saveConfig`/`onDataChanged` | 5 条写入路径共享一份 `plugin.config`，跨实例经 `onDataChanged` 回灌 |
| 5 | ScopeSelection 模式机 | `App.vue`/`ScopeBar.vue`/`data/scope.ts` | `mode ∈ {activeDoc,path,notebook,all}` × 字段存在性矩阵，`onModeChange`/`patch`/`onApplyFavorite`/`validateAndCalibrateScope` 各自手工维护形状 |
| 6 | StatusFilter 四形态机 | `data/status.ts` `normalizeStatusFilter` | `"all" \| string \| array \| object` 四种运行时形态，靠单一 normalize 收口（健康，无需改动） |
| 7 | 任务行交互机 | `TaskRow.vue` | `menuOpen` 开合、`prevMarker` 记忆/清除语义、`onToggle` 双态切换 |
| 8 | 文档列表缓存机 | `scope/useDocList.ts` | `boxId → {docs, truncated, loading}`，cache-hit/miss/in-flight 无序号 |
| 9 | 浮层 attach/detach 机 | `_shared/TlPopover.vue` | `open × anchor × isAttached` 组合决定 4 个 document/window 监听的挂载（健康，无需改动） |
| 10 | 历史记录生命周期机 | `data/history.ts` + `App.vue` | 新增（置顶、100 条裁剪）→ `undone` 标记 → 静默落盘 |

## 二、问题清单与修复状态

### P1 高危

- ⬜ **A1. `refresh()` 无请求序号 —— 旧响应覆盖新范围**（`App.vue`）
  并发来源 5 个（scope watch 防抖、手动刷新、`switch-protyle`、落盘确认刷新、启动双查），谁后 resolve 谁覆盖 `collection`；`loading` 由先完成者关闭。同类病灶：`ScopeBar` 的 `fetchDocTitleById` 回填、`useDocList.load`。
  **方案**：自增 `refreshSeq`，await 后校验纪元再写状态；异步回填点统一加同款守卫。

- ⬜ **A2. `flush()` 无 in-flight 守卫 —— 双落盘 + 回滚错乱**（`markerWrites.ts`）
  `await persist` 期间新 `apply` 重新调度 timer，定时器到期或 unmount 判定会发起第二次 flush 与在途 persist 并发；第一批失败回滚会覆盖第二批刚写入的新值。
  **方案**：`isFlushing` 标志 + while 循环串行排水，并发调用直接返回（在途循环接管后续批次）。

- ⬜ **A3. `initialState` 快照可能取到从未落盘成功的乐观态 —— 双失败链**（`markerWrites.ts`）
  链：A→B flush 在途 → await 中再点 C（`initialState=B`，B 未落盘）→ 第一批失败因 id 已有新项被跳过回滚 → 第二批 C 也失败 → 回滚到 B，UI 显示 B 而内核仍是 A；历史 `fromMarker` 记成 B 失真。
  **方案**：维护 `confirmedStates`（服务端最后确认态）：首个 apply 播种、flush 成功更新、回滚以其为准、历史 `fromMarker`/no-op 过滤均按 flush 时刻的确认态解析。

- ⬜ **A4. 跨实例配置只回灌 3 个布尔 —— 本地 flush 静默回滚远端改动**（`App.vue` `onConfigUpdated`）
  双窗口场景：远端改 `docSort/scope/statusFilter/favorites` 后本地 ref 仍为旧值，本地任一 flush 全量 `saveConfig` 覆盖远端改动。
  **方案**：`onConfigUpdated` 全字段同步 + 等值跳过（防广播回显循环）；新增 `scopeEquals` 纯函数。

### P2 中危

- ⬜ **B1. `onUndoHistory` 乐观提交「已撤销」标记，无回滚路径**（`App.vue`）
  点击即 `markHistoryUndone` + 成功提示，落盘在 350ms 后；persist 失败时任务回滚但历史停留 `undone=true`，两条 toast 矛盾；函数 try/catch 捕不到 persist 错误（死代码）。
  **方案**：`PendingWriteItem` 增加 `undoRecordIds`，新增 `attachUndoRecords`；flush 成功回调 `onUndoCommitted` 中才标记 + 提示。

- ⬜ **B2. 启动阶段 2~3 个并发 `collectTasks`**（`App.vue`）
  `scope.value` 重赋值触发 watch 防抖刷新 + `validateAndCalibrateScope` 再触发 + 末尾显式 `refresh()`。
  **方案**：删除显式 `refresh()`，统一交给 watch 防抖。

- ⬜ **B3. `useDocList.load()` 切换笔记本竞态**（`useDocList.ts`）
  旧笔记本请求晚返回覆盖 `docs.value`，列表停在错误笔记本上。
  **方案**：捕获 boxId + 加载序号，await 后校验再写状态；顺带修正「实例级缓存」注释（TlPopover `v-if` 卸载内容组件，缓存实际只在单次打开会话内生效）。

- ⬜ **B4. 已有数据时刷新失败整版被错误占位替换**（`App.vue` 模板）
  `v-else-if="errorMessage"` 优先于内容分支，一次后台刷新失败即隐藏仍有效的旧列表。
  **方案**：错误分层——无数据全屏占位；有数据顶部横幅 + 保留旧列表。

- ⬜ **B5. `retainOnRefresh` 不恢复 `prevMarker`**（`markerWrites.ts`）
  `PendingConfirmEntry` 只存 `marker/done`，刷新重建任务对象后取消完成无法还原自定义标记。
  **方案**：条目增加 `prevMarker` 并在恢复时一并写回。

### P3 低危

- ⬜ **C1. `pendingConfirm` 过期清理只在 `retainOnRefresh`**：flush 入口统一清理，过期时同步清理 `confirmedStates`。
- ⬜ **C2. `foldedKeys` 只增不减**：文档删除后 key 永久残留 config.json。方案：refresh 后按全量分组树（忽略关键字/状态筛选、标题全级别）修剪。
- ⬜ **C3. `plugin.config` 非响应式**：`truncatedText` 读 `plugin.config.limit` 不更新；limit 变更不触发刷新。方案：镜像进 ref + watch 重刷。
- ⬜ **C4. `main.ts` 单例无防御**：重复 `mountPanel` 泄漏旧 app 实例。
- ⬜ **C5. `flashBlock` interval 无卸载清理**：面板卸载后最多再跑 3s。
- ⬜ **C6. DocPicker 键盘导航串扰**：`document.querySelector(".tl-doc-item--kb")` 全局查询命中另一列表（ExcludeManager 同 class）；过滤后 `kbIndex` 不重置；ExcludeManager 无 scrollIntoView 不对称。
- ⬜ **C7. keyword 输入无防抖**：每次按键全量重跑 `buildTaskGroups`。
- ⏸ **C8. `validateAndCalibrateScope` 仅启动执行一次**：会话中文档删除后范围失效只表现为空列表。暂缓：自动降级可能造成意外跳变，观察反馈再定。
- ⏸ **C9. activeDoc 无活动编辑器时静默空列表**：`buildTaskQuery` 走 `1=0` 兜底，缺「未找到活动文档」提示码。暂缓：涉及新增 i18n 键与内核提示通道，单独排期。

### 做得好的部分（不动）

- `StatusFilter` 四形态靠 `normalizeStatusFilter` 单点收口；
- `esc()` 单引号转义 + 显式 LIMIT 的 SQL 纪律；
- `applyTaskState` 分离「渲染树副本」与「底层集合」，回滚命中脱管对象也不破坏 UI；
- `updateTaskListItemMarker` 失败必抛（区别于 `request` 静默 null）的写回契约。

## 三、修复方案要点

1. **异步回填统一纪元守卫**：`refresh()` / `fetchDocTitleById` / `useDocList.load` 各自捕获序号，await 后比对即弃。
2. **写回状态机闭环**：`isFlushing` 串行排水 + `confirmedStates` 快照作为 `initialState`、回滚与历史 `fromMarker` 的唯一真源。
3. **配置同步通道单一化**：`onConfigUpdated` 全字段等值同步，杜绝回显循环与远端改动被覆盖。
4. **ScopeSelection 形状矩阵显式化**：新增 `normalizeScope`/`scopeEquals` 纯函数（`data/scope.ts`），`sanitizeConfig`/`onModeChange`/`patch`/`onApplyFavorite`/`validateAndCalibrateScope` 全部经它产出。
5. **错误态分层** + **撤销标记移至落盘成功** + **UI 小修包**（键盘导航 scoped 查询、定时器清理、折叠键修剪、关键字防抖）。

## 四、验证记录

- ⬜ `pnpm test`（Vitest 全量）
- ⬜ `pnpm lint`
- ⬜ `pnpm typecheck`
- ⬜ `pnpm run build`

## 五、提交记录

| 提交 | 内容 |
|------|------|
| ⬜ 待填写 | |
