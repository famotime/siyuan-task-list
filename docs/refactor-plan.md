# 重构计划：siyuan-task-list 第二轮代码模块分析与重构

## 1. 项目快照

- 生成日期：2026-11-18
- 范围：`siyuan-task-list` 全仓库（`src/` 数据层、状态控制层、组件层、配置层）
- 背景：第一轮重构（2026-11-03，RF-001~RF-007）已全部交付，建立了 Vitest 测试基础设施、拆解了 ScopeBar 超大组件、抽取了 utils 工具库（历史记录见 git）。本轮聚焦第一轮遗留的结构性问题。
- 目标：为最易出缺陷的任务勾选写回状态机（乐观更新/防抖落盘/回滚）建立无 DOM 测试保护；收敛 DocPicker/ExcludeManager 约 120 行同构代码；修复配置防御校验缺陷；把组件层直连的 SQL 下沉到数据层；清理 SQL 转义与图标常量重复。
- 重构前基线（2026-11-18 实测）：
  - `pnpm test`：10 个测试文件、108 个用例全部通过（262ms）
  - `pnpm typecheck`：通过，无错误
- 文档刷新目标：`docs/project-structure.md`、`README.md`（另附带修正 `AGENTS.md` 中过期的测试数量描述）

## 2. 架构与模块分析

| 模块 | 关键文件 | 当前职责 | 主要痛点 | 测试覆盖情况 |
| --- | --- | --- | --- | --- |
| 入口与生命周期 | `src/index.ts`<br>`src/main.ts` | 插件生命周期、Dock 注册、原生设置弹窗（4 个 addItem 样板）、Tooltip 绑定 | 设置项构建 3 处 switch + 1 处 input 完全同构的样板；`bindSettingTooltips` 按数组下标与 addItem 顺序隐式耦合，加项易错位 | 0%（依赖宿主 DOM，无可测性） |
| 内核 API 封装 | `src/api.ts` | API 封装；`request()` 吞错返回 null vs `sqlWithMeta`/`updateTaskListItemMarker` 抛错的差异为设计决策（乐观更新回滚依赖抛错） | 无结构性问题 | 经下游模块 mock 间接覆盖 |
| 领域核心层 | `src/data/tasks.ts`（680 行）<br>`status.ts`<br>`scope.ts`<br>`heading.ts`<br>`order.ts`<br>`types.ts` | 任务汇集编排、搜索/状态过滤、树形分组组装、SQL 转译、标题/源顺序解析 | ① `esc`/`chunk` 在 scope.ts、heading.ts、tasks.ts 三处重复（tasks.ts 还内联手写转义）；② `splitHpath`（tasks.ts）与组件层 `hpathLeaf`×3、`docDepth`/`docParentOf`×2 语义重复；③ `filterTasksByKeyword` 手写 trim+toLowerCase 与 `normalizeKeyword` 重复；④ `buildDocGroup` 嵌套闭包深，但算法经 26 个用例守护，本轮不动其结构 | tasks 26、status 21、scope 13、heading 4 用例 |
| 写回状态机（无测试） | `src/App.vue:232-427` | 勾选乐观更新：`pendingWrites` 防抖落盘队列、`pendingConfirm` 6s 索引延迟保护、失败精准回滚、prevMarker 还原、历史记录生成 | **全插件最易出缺陷的区域（竞态/回滚）却零测试覆盖**；~200 行状态机逻辑与 Vue ref 样板交织在 860 行大文件中，不可单测 | 0%（核心风险点） |
| 主应用编排 | `src/App.vue`（860 行） | 状态持久化 watch、范围校准 `validateAndCalibrateScope`、收藏管理、跳转闪烁 | ① `validateAndCalibrateScope`/`onToggleDocFavorite` 两处内联裸 SQL（手写转义）；② `onToggleFavorite` 内联构造 PathFavorite（id 生成/叶名提取与 `createDefaultDocFavorite` 重复）；③ 收藏切换+saveConfig 样板 5 处 | 0% |
| 范围/过滤组件 | `ScopeBar.vue`（438 行）<br>`FilterBar.vue`<br>`StatusFilterSelect.vue` | chip 摘要、排序/历史/范围浮层、状态过滤 | ① **ScopeBar.vue:319-330 直连 `sql()`** 查活动文档标题（全项目唯一漏出数据层的 SQL，且手写转义）；② `hpathLeaf` 与 FavoriteList、HistoryList 三处重复 | 0% |
| 文档选择组件 | `scope/DocPicker.vue`<br>`scope/ExcludeManager.vue` | 文档下拉选择、排除路径管理 | **约 120 行同构代码**：docsCache 加载缓存、`docDepth`/`docParentOf` 逐字符相同、`filteredDocs`→`VISIBLE_DOC_CAP=300` 截断相同、键盘导航同构、`.tl-doc-item` 模板重复；FILE_TEXT_PATH 常量重复；ExcludeManager 内 `` `/${nbName}${hpath}` `` 拼装规则重复 3 次、绕开 `parseExcludePath` 语义 | 0% |
| 配置层 | `src/config.ts`<br>`src/index.ts` | `TaskListConfig` 定义与 `sanitizeConfig` 防御校验 | **防御校验缺陷**：`VALID_TASK_STATUSES` 含非法值 `"doing"`（缺 `"in_progress"`）；单字符串 `statusFilter` 不做合法性校验（任意非空字符串直通）。脏数据（如 `"doing"`）通过校验后 `normalizeStatusFilter` 视为未知类型 → 永不匹配 → 任务列表静默清空 | 10 用例（未覆盖上述缺陷） |
| 组件共享层 | `_shared/TlIcon.vue`<br>`_shared/TlPopover.vue` | 图标基座、浮层定位 | 组件自身无问题；但 SVG path 常量散落重复：FILE_TEXT_PATH×4（含 TaskTree 内联）、STAR_PATH×2、4 个状态图标 + 编辑笔图标在 TaskStatusMenu 与 StatusFilterSelect 各一份 | — |
| 历史领域 | `src/data/history.ts` | 历史纯函数 | 无结构性问题 | 10 用例 |
| 测试套件 | `tests/`（10 文件 108 用例） | Vitest，node 环境，`@/` 别名 + siyuan mock | 无组件级挂载测试设施（未装 @vue/test-utils）；本轮设计以"纯函数 + 无 DOM 控制器"规避新依赖 | — |

## 3. 按优先级排序的重构待办

| ID | 优先级 | 模块/场景 | 涉及文件 | 重构目标 | 风险等级 | 重构前测试清单 | 文档影响 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| RF-101 | **P0** | 写回状态机：乐观更新/防抖落盘/回滚抽取 | `src/App.vue`<br>`src/state/markerWrites.ts`（新建）<br>`tests/state/markerWrites.test.ts`（新建） | 将 `onUpdateMarker`/`flushPendingWrites`/`pendingConfirm`/`scheduleFlushPendingWrites` 抽为无 DOM、依赖可注入的 `MarkerWriteController`：内部持有 pendingWrites/pendingConfirm/防抖计时器，通过注入回调（persist、applyState、recordHistory、onError、notifyReactive）与 App.vue 对接；App.vue 仅保留接线 | 高（核心交互链路，测试先行守护） | - [x] 基线 `pnpm test` 108 用例通过；<br>- [ ] apply 即时更新任务状态并入队 pendingWrite；<br>- [ ] 350ms 防抖合并：单项走单条写回、多项走批量写回；<br>- [ ] 快速反悔（终态=初态）项被过滤，不发起写回；<br>- [ ] 写回成功：回调生成历史记录 + 2600ms 确认刷新；<br>- [ ] 写回失败：按 initialState 精准回滚、清 pendingConfirm、触发 onError；<br>- [ ] pendingWrite 期间的重复 apply 更新 marker 但保留最初 initialState；<br>- [ ] pendingConfirm 6s 过期剪枝，刷新合并保留未过期项 | `docs/project-structure.md`：新增 `src/state/` 模块说明；`README.md`：核对架构描述 | done |
| RF-102 | **P0** | 文档选择：DocPicker/ExcludeManager 同构收敛 | `src/components/task-panel/scope/DocPicker.vue`<br>`src/components/task-panel/scope/ExcludeManager.vue`<br>`src/components/task-panel/scope/useDocList.ts`（新建）<br>`src/data/hpath.ts`（新建）<br>`src/data/tasks.ts`<br>`tests/data/hpath.test.ts`（新建） | ① 新建 `src/data/hpath.ts`：统一 `splitHpath`/`hpathLeaf`/`docDepth`/`docParentOf` 纯函数（tasks.ts 与两组件改用）；② 新建 `useDocList` 组合式函数：docsCache 加载、loading 态、关键字过滤、300 条截断，两组件复用（键盘导航差异保留在各自组件）；③ ExcludeManager 三处 `/${nbName}${hpath}` 拼装收敛为单一纯函数 `excludeFullPath(nbName, hpath)`（收进 `src/data/scope.ts`）。**不改排除路径存储格式语义**（裸路径深层统一记为延后项） | 中 | - [x] 基线 `pnpm test` 119 用例通过；<br>- [ ] splitHpath 对根文档/多级/空值返回正确 parentPath+leaf；<br>- [ ] docDepth 深度正确（根文档 0）；<br>- [ ] excludeFullPath：有笔记本名补前缀、无则原样；<br>- [ ] useDocList：缓存命中不发请求、切换笔记本重载、过滤与 300 截断正确；<br>- [ ] `pnpm typecheck` + `pnpm run build` 通过 | `docs/project-structure.md`：新增 hpath.ts/useDocList 说明 | done |
| RF-103 | **P1** | 配置层：statusFilter 防御校验缺陷修复 | `src/config.ts`<br>`tests/config.test.ts` | ① `VALID_TASK_STATUSES` 修正为 `"all"+ALL_TASK_STATUSES`（`doing`→`in_progress`，直接从 `data/status` 导入避免再漂移）；② 单字符串 `statusFilter` 增加合法性校验，非法值回退 base 值 | 低（仅影响脏配置的防御路径，合法配置行为不变） | - [x] 基线 `pnpm test` 108 用例通过；<br>- [ ] 合法单字符串（all/todo/in_progress/done/canceled/custom）通过；<br>- [ ] `"doing"` 与任意垃圾字符串回退 `"all"`；<br>- [ ] 数组与对象形态中非法项被过滤；<br>- [ ] 现有 10 个 config 用例不回归 | `docs/project-structure.md`：核对配置校验描述 | done |
| RF-104 | **P1** | 分层治理：组件层/App 直连 SQL 下沉数据层 | `src/data/scope.ts`<br>`src/components/task-panel/ScopeBar.vue`<br>`src/App.vue`<br>`tests/data/scope.test.ts` | ① scope.ts 新增 `fetchDocBlockInfo(docId)`（返回 box/path/hpath/content 行或 null，内部 esc 转义），替换 App.vue `validateAndCalibrateScope` 与 `onToggleDocFavorite` 的两处内联 SQL；② 新增 `fetchDocTitleById(docId)`，替换 ScopeBar.vue:319-330 直连 `sql()`，组件不再 import api | 中低（SQL 语义必须逐字符等价） | - [x] 基线 `pnpm test` 108 用例通过；<br>- [ ] fetchDocBlockInfo：命中返回行、未命中/空参返回 null、SQL 含转义与 type='d' 限定；<br>- [ ] fetchDocTitleById：命中返回 content、异常/未命中返回空串；<br>- [ ] ScopeBar 组件不再 import `@/api`；<br>- [ ] `pnpm typecheck` 通过 | `docs/project-structure.md`：更新 scope.ts 职责 | done |
| RF-105 | **P2** | 数据层清理：SQL 转义/分块工具去重 | `src/utils/sql.ts`（新建）<br>`src/data/scope.ts`<br>`src/data/heading.ts`<br>`src/data/tasks.ts`<br>`src/App.vue`<br>`tests/utils/sql.test.ts`（新建） | 新建 `src/utils/sql.ts`（`esc`/`chunk`/`inList`），scope.ts 原样 re-export `esc`（兼容现有引用）、heading.ts 与 tasks.ts（resolveDocMetas 内联手写转义与分块）改用；顺带 `filterTasksByKeyword` 改用 `normalizeKeyword`（语义等价） | 低 | - [x] 基线 `pnpm test` 108 用例通过；<br>- [ ] esc 单引号转义正确；chunk 分块含末尾余块、空数组；inList 生成合法 IN 列表；<br>- [ ] 现有 scope/heading/tasks 测试全部不回归 | `docs/project-structure.md`：utils 清单更新 | pending |
| RF-106 | **P2** | 入口与共享层：图标常量与设置项样板收敛 | `src/components/_shared/icons.ts`（新建）<br>`src/index.ts`<br>`ScopeBar.vue`<br>`DocPicker.vue`<br>`ExcludeManager.vue`<br>`TaskTree.vue`<br>`TaskStatusMenu.vue`<br>`filter/StatusFilterSelect.vue` | ① `_shared/icons.ts` 收编 FILE_TEXT_PATH/STAR_PATH/BOOK_PATH/FILES_PATH/状态图标/编辑笔图标，6 个组件改引；② `initSetting` 改为元数据数组驱动（switch×3 + number×1），`bindSettingTooltips` 同源消费该元数据，消除按下标隐式耦合 | 中低（index.ts 为生命周期入口；纯样板去重，逐 diff 核对） | - [x] 基线 `pnpm test` 108 用例通过；<br>- [ ] icons.ts 导出值与原常量逐字符一致（快照断言）；<br>- [ ] `pnpm typecheck` + `pnpm run build` 通过；<br>- [ ] 设置项顺序、行为与 Tooltip 绑定保持不变（人工核对 diff） | `docs/project-structure.md`：更新共享层清单 | done |

优先级说明：
- `P0`：价值高且风险高（写回状态机是全插件最易出缺陷的零测试区域；文档选择重复最大），优先做并强化测试
- `P1`：中等风险或中等价值（防御校验缺陷修复、分层治理）
- `P2`：低风险清理项，最后执行

状态说明：`pending` / `in_progress` / `done` / `blocked`

## 4. 执行日志

| ID | 开始日期 | 结束日期 | 验证命令 | 结果 | 已刷新文档 | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| RF-101 | 2026-11-18 | 2026-11-18 | `pnpm test -- tests/state/markerWrites.test.ts`（11 用例）→ `pnpm test`（119 用例）→ `pnpm typecheck` → `pnpm run build` | pass | `docs/project-structure.md`、`README.md`（随最终刷新统一更新） | App.vue 860→约 660 行；写回状态机 11 场景用例守护（防抖合并/批量写回/快速反悔/失败回滚/在途变更/乐观保护过期/卸载冲刷）；行为等价性逐 diff 核对，历史记录 toStatus 改为 resolveTaskStatus(item.marker)（与原 item.task.status 恒等，见计划备注） |
| RF-102 | 2026-11-18 | 2026-11-18 | `pnpm test -- tests/data/hpath.test.ts tests/data/scope.test.ts tests/components/useDocList.test.ts`（+28 用例）→ `pnpm test`（147 用例）→ `pnpm typecheck` → `pnpm run build` | pass | `docs/project-structure.md`（随最终刷新统一更新） | 新增 `src/data/hpath.ts`（splitHpath/hpathLeaf/docDepth/docParentOf，tasks.ts/ScopeBar/FavoriteList/DocPicker/ExcludeManager 改用）；新增 `useDocList` 组合式函数收编两组件的缓存/过滤/截断（7 用例）；`excludeFullPath`/`appendExcludeInput` 收进 scope.ts（8 用例，appendExcludeInput 与原 confirmExcludeKb 手动输入语义逐字符等价，含近似前缀二次补全边界）。HistoryList.leafDocTitle 语义不同（无段回退原串），保持不动 |
| RF-103 | 2026-11-18 | 2026-11-18 | `pnpm test -- tests/config.test.ts` → `pnpm test`（147 用例）→ `pnpm typecheck` | pass | `docs/project-structure.md`（随最终刷新统一更新） | VALID_TASK_STATUSES 改为 `"all" + ALL_TASK_STATUSES` 同源派生（消除 "doing"/缺 in_progress 漂移）；单字符串 statusFilter 增加合法性校验。修复顺带修复了数组/对象形态下合法值 "in_progress" 被误剔除导致的选中态丢失；原测试第 91 行编码的缺陷行为已随修复更正 |
| RF-104 | 2026-11-18 | 2026-11-18 | `pnpm test -- tests/data/scope.test.ts`（+8 用例）→ `pnpm test`（155 用例）→ `pnpm typecheck` → grep 验证组件层无 `@/api` 引用 | pass | `docs/project-structure.md`（随最终刷新统一更新） | scope.ts 新增 `fetchDocBlockInfo`/`fetchDocTitleById`；App.vue 两处内联 SQL、ScopeBar 直连 sql() 全部替换；ScopeBar 不再 import `@/api`；SQL 语义逐字符等价（含 esc 转义与 type='d' 限定） |
| RF-105 | 2026-11-18 | 2026-11-18 | `pnpm test -- tests/utils/sql.test.ts`（+9 用例）→ `pnpm test`（164 用例）→ `pnpm typecheck` | pass | `docs/project-structure.md`（随最终刷新统一更新） | 新增 `src/utils/sql.ts`（esc/chunk/inList）；scope.ts/heading.ts 私有重复实现删除、tasks.ts 内联手写转义与分块替换；esc 无外部引用者故未做 re-export（与计划差异已记录）；`filterTasksByKeyword` 改用 normalizeKeyword（语义等价） |
| RF-106 | 2026-11-18 | 2026-11-18 | `pnpm test -- tests/components/icons.test.ts`（+6 用例）→ `pnpm test`（170 用例）→ `pnpm typecheck` → `pnpm run build` | pass | `docs/project-structure.md`、`README.md`（随最终刷新统一更新） | 新增 `_shared/icons.ts` 收编 9 个共享图标常量（6 组件改引，快照测试锁定取值）；`initSetting` 改为 SETTING_ITEMS 元数据驱动（可判别联合类型区分开关/数值控件），`bindSettingTooltips` 同源消费；设置项顺序、行为与 Tooltip 绑定逐 diff 核对保持不变 |

## 5. 决策与确认

- 用户批准的条目：RF-101 ~ RF-106 全量批准（2026-11-18，AskUserQuestion 确认），全部执行完毕
- 延后的条目：排除路径"裸路径存储"深层语义统一（涉及存储格式变更，本轮只做等价去重）；App.vue 收藏管理抽取独立 composable（本轮不动）；TaskRow 输入对话框流程上移（低价值）；HistoryList.leafDocTitle 未并入 hpath.ts（其"无段回退原串"语义与 hpathLeaf 不同，保持不动）
- 阻塞条目及原因：无

## 6. 文档刷新

- `docs/project-structure.md`：[已完成] 架构图补入 `src/state/markerWrites.ts`、`src/data/hpath.ts`、`src/utils/sql.ts`、`_shared/icons.ts`、`scope/useDocList.ts` 及依赖关系；目录清单按新模块重写（含 scope.ts 下沉查询职责、config.ts 校验同源化、index.ts 元数据驱动设置项）；测试套件表更新为 15 文件 170 用例（补齐此前缺失的 history.test.ts）；设计决策新增"组件层禁直连 SQL"与"写回状态机收敛"两条不变式
- `README.md`：[已完成] 新增"Development & Testing"章节（开发命令 + 测试规模 + 架构文档指引）；版本徽标 v0.8.0 → v0.9.0 对齐 package.json；用户可见能力无变化，功能章节未动
- `AGENTS.md`（附带）：[已完成] 修正过期测试数量（9 文件 65 用例 → 15 文件 170 用例）；架构速览补入 `src/state/`、`hpath.ts`、`sql.ts`、`icons.ts`；核心约束新增"组件层禁直连 SQL"
- 最终同步检查：
  - `pnpm test`：15 个测试文件，170 个测试用例全部通过（本轮净增 5 个测试文件、62 个用例）
  - `pnpm typecheck`：通过，无错误
  - `pnpm run build`：生产构建与 package.zip 集市规范校验全部通过
  - 计划状态与仓库状态一致性：RF-101 ~ RF-106 均为 done，无 in_progress/blocked 遗留

## 7. 下一步

1. 建议人工冒烟：设置弹窗四项的展示/保存/Tooltip、勾选任务的乐观切换与失败回滚、范围浮层文档选择/排除路径手动输入
2. 延后项可纳入后续轮次评估：排除路径裸路径存储统一、收藏管理 composable 化
3. 若后续新增状态类字段或图标，优先扩展 `SETTING_ITEMS` 元数据与 `_shared/icons.ts`，避免回到按下标/内联字面量的旧模式
