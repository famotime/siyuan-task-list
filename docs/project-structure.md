# 项目架构与模块结构指南 (Project Structure)

## 1. 架构概览

`siyuan-task-list`（拾事）是专为思源笔记打造的任务聚合插件。其核心设计遵循**“安全只读投影 (Read-Only Projection)”**与**“分层解耦”**原则：
- **数据层与算法纯粹性**：所有的树形拓扑计算、文档序排列、标题归属链路回溯、SQL 谓词拼装以及排除路径解析均与 UI 解耦，并剥离任何 DOM 浏览器强依赖。
- **UI 模块化组件树**：UI 层拆解为状态控制栏（ScopeBar）、过滤搜索栏（FilterBar）、树形展示容器（TaskTree）与任务单行渲染（TaskRow），各面板内部职责单一独立。

```mermaid
graph TD
    Kernel[思源笔记内核 API / SQL] --> API[src/api.ts]
    Config[配置中心 src/config.ts] --> Plugin[插件生命周期 src/index.ts]

    API --> Scope[范围与查询转译 src/data/scope.ts]
    API --> Heading[标题祖先解析 src/data/heading.ts]
    API --> Order[源顺序解析 src/data/order.ts]

    Scope --> Tasks[任务汇集与树形编排 src/data/tasks.ts]
    Heading --> Tasks
    Order --> Tasks
    Status[标记解析 src/data/status.ts] --> Tasks
    Hpath[hpath 解析 src/data/hpath.ts] --> Tasks

    Utils[通用工具 src/utils/ text / html / favorite / tree / sql] -.-> Scope
    Utils -.-> Heading
    Utils -.-> Tasks

    Tasks --> App[主应用协调器 src/App.vue]
    State[写回状态机 src/state/markerWrites.ts] --> App
    Plugin --> Main[Vue 挂载入口 src/main.ts] --> App

    App --> ScopeBar[范围控制栏 src/components/task-panel/ScopeBar.vue]
    ScopeBar --> FavoriteList[收藏列表 scope/FavoriteList.vue]
    ScopeBar --> DocPicker[文档选择器 scope/DocPicker.vue]
    ScopeBar --> ExcludeManager[排除管理 scope/ExcludeManager.vue]
    ScopeBar --> HistoryList[历史面板 history/HistoryList.vue]
    DocPicker -.复用.-> UseDocList[文档列表逻辑 scope/useDocList.ts]
    ExcludeManager -.复用.-> UseDocList

    App --> FilterBar[筛选栏 src/components/task-panel/FilterBar.vue]
    App --> TaskTree[树形视图 src/components/task-panel/TaskTree.vue]
    TaskTree --> TaskRow[任务单行 src/components/task-panel/TaskRow.vue]
    Icons[共享图标 _shared/icons.ts] -.-> ScopeBar
    Icons -.-> TaskTree
    Icons -.-> TaskStatusMenu[状态菜单 TaskStatusMenu.vue]
    Icons -.-> StatusFilterSelect[状态过滤 filter/StatusFilterSelect.vue]
```

---

## 2. 目录与模块清单

### 2.1 根目录核心文件

- `src/index.ts`：插件生命周期类 `TaskListPlugin`。负责图标注册、Dock 面板同步注册、存储变更监听（`onDataChanged`）与原生设置项弹窗（设置项由 `SETTING_ITEMS` 元数据数组驱动构建，Tooltip 绑定同源消费，消除按下标隐式耦合）。
- `src/main.ts`：Vue 应用实例化与 Dock 挂载/卸载桥梁（`mountPanel`, `unmountPanel`, `usePlugin`）。
- `src/config.ts`：插件配置模型与数据校验模块。定义 `TaskListConfig`、`DEFAULT_CONFIG`，并提供无副作用的 `sanitizeConfig` 边界校验纯函数（状态筛选合法集与 `data/status.ts` 的五类状态同源派生，拒绝 `"doing"` 等非法值）。
- `src/api.ts`：思源笔记内核 HTTP API 封装（Notebook、Block、Outline、SQL、Notification）。
- `src/index.scss`：插件主题样式与各组件样式定义。

### 2.2 领域与数据层 (`src/data/`)

- `src/data/types.ts`：领域核心类型定义（`TaskItem`, `HeadingNode`, `TaskGroup`, `ScopeSelection`, `PathFavorite`, `StatusFilter` 等）。
- `src/data/status.ts`：任务标记解析纯函数（`parseTaskLine`, `parseTaskMarker`, `isTaskDone`）与状态筛选规范化/匹配（`normalizeStatusFilter`, `matchTaskStatus`）。
- `src/data/hpath.ts`：文档可读路径（hpath）解析纯函数（`splitHpath`, `hpathLeaf`, `docDepth`, `docParentOf`），供数据层与组件层共用。
- `src/data/heading.ts`：沿 `parent_id` 祖先链回溯并结合文档大纲计算层级顺序（`resolveHeadingPaths`, `levelOf`）。
- `src/data/order.ts`：获取块在文档中的 AST 绝对文档序（`resolveDocBlockOrders`），支持 Kramdown 降级兜底。
- `src/data/scope.ts`：汇总范围转译为 SQL 查询（`buildTaskQuery`）、排除路径解析与规范化（`parseExcludePath`, `normalizeExcludePaths`, `excludeFullPath`, `appendExcludeInput`）、文档根块信息与标题下沉查询（`fetchDocBlockInfo`, `fetchDocTitleById`）以及笔记本文档列表（`listDocsOfNotebook`）。
- `src/data/tasks.ts`：任务生命周期取数编排（`collectTasks`）、局部任务树嵌套排序（`buildAndSortTaskTree`）、分组树组装与空组剪枝（`buildTaskGroups`）。
- `src/data/history.ts`：任务状态变更历史的清洗防御、追加裁剪、撤销标记与相对时间格式化（`sanitizeHistory`, `addHistoryRecord`, `formatRelativeTime`）。

### 2.3 状态控制层 (`src/state/`)

- `src/state/markerWrites.ts`：任务勾选写回状态机 `MarkerWriteController`（无 DOM / 无 Vue 依赖，依赖注入便于 Vitest 覆盖）。持有防抖落盘队列 `pendingWrites`、乐观保护 `pendingConfirm` 与计时器，负责：前台即时切换（0ms 视觉响应）、快速反悔过滤、失败按初始状态精准回滚、6 秒索引延迟窗口的刷新合并、按落盘顺序生成操作历史。App.vue 仅保留内核写回 API 与集合对象应用的接线。

### 2.4 工具库 (`src/utils/`)

- `src/utils/html.ts`：环境无关的 HTML 标签剥除与实体解码工具（`stripHtml`, `decodeHtmlEntities`），无需任何浏览器 DOM。
- `src/utils/text.ts`：安全 HTML 转义、搜索关键词规范化与多处匹配高亮工具（`escapeHtml`, `normalizeKeyword`, `highlightText`）。
- `src/utils/favorite.ts`：收藏项匹配检查与数组无序相等比较（`isFavoriteMatching`, `arraysEqual`）。
- `src/utils/tree.ts`：树形分组递归遍历与键收集工具（`collectGroupKeys`）。
- `src/utils/sql.ts`：SQL 语句构造纯工具（`esc` 单引号转义、`chunk` 数组分块、`inList` IN 列表拼装），数据层各查询模块共用。

### 2.5 UI 组件层 (`src/components/`)

- `src/App.vue`：主状态协调器。管理全局响应式状态、`switch-protyle` 文档切换监听、范围校准、收藏与历史管理；任务勾选的乐观更新/防抖落盘/回滚机制委托给 `src/state/markerWrites.ts` 状态机，本层仅保留接线。
- `src/components/_shared/`：
  - `TlIcon.vue`：SVG 矢量图标渲染。
  - `TlPopover.vue`：基于 Teleport 的轻量浮层定位与边界自适应弹窗。
  - `icons.ts`：共享 SVG path 图标常量单一来源（文档、收藏星、笔记本、任务状态、编辑笔等），由 `tests/components/icons.test.ts` 快照锁定。
- `src/components/task-panel/`：
  - `ScopeBar.vue`：范围控制栏顶层容器与 Chip 摘要展示。
  - `FilterBar.vue`：状态筛选下拉（`filter/StatusFilterSelect.vue`，支持预设与多状态/自定义标记组合）、搜索输入框与标题层级选择器。
  - `TaskTree.vue`：递归树形视图容器，支持多级折叠与展开全部。
  - `TaskRow.vue`：任务项单行组件，呈现自定义标记与实时关键词高亮。
  - `TaskStatusMenu.vue`：任务状态轻量切换菜单（左键/右键呼出，含自定义单字符输入入口）。
  - `history/HistoryList.vue`：操作历史面板（跳转高亮定位、一键撤销、确认清空）。
- `src/components/task-panel/scope/`：
  - `useDocList.ts`：文档选择列表组合式逻辑（按笔记本加载缓存、关键字过滤、300 条展示截断），DocPicker 与 ExcludeManager 共用。
  - `DocPicker.vue`：可复用的笔记本内文档搜索选择器（支持上下键无障碍导航）。
  - `FavoriteList.vue`：常用路径与筛选条件收藏项列表及管理。
  - `ExcludeManager.vue`：文档排除路径清单管理与排除文档选择器（手动输入规则收编于 `data/scope.ts` 的 `appendExcludeInput`）。

---

## 3. 测试架构与测试套件 (`tests/`)

项目采用 [Vitest](https://vitest.dev/) 构建全量自动化单元测试体系，测试套件位于 `tests/`（15 个测试文件，173 个测试用例）：

| 测试文件 | 覆盖模块 | 测试要点 |
| :--- | :--- | :--- |
| `tests/status.test.ts` | `src/data/status.ts` | 标准与自定义标记匹配、完成状态判定与标记字符映射。 |
| `tests/config.test.ts` | `src/config.ts` | 边界值截断（100~100000）、标题层级合法化、收藏项数量限制、statusFilter 各形态合法值放行与非法值（如 `"doing"`、垃圾字符串）拒绝回退。 |
| `tests/state/markerWrites.test.ts` | `src/state/markerWrites.ts` | 写回状态机：防抖合并、单项/批量写回、快速反悔过滤、失败精准回滚、在途变更保护、乐观保护 6s 过期、卸载前冲刷与历史记录生成。 |
| `tests/components/useDocList.test.ts` | `scope/useDocList.ts` | 实例级缓存命中、切换笔记本重载、loading 态、关键字过滤与 300 条截断。 |
| `tests/components/icons.test.ts` | `_shared/icons.ts` | 共享图标常量快照断言（与历史内联字面量逐字符一致）。 |
| `tests/utils/html.test.ts` | `src/utils/html.ts` | 嵌套标签剥除、HTML 实体解码、空边界防御。 |
| `tests/utils/text.test.ts` | `src/utils/text.ts` | 特殊字符转义、关键字高亮、首尾空格与大小写不敏感匹配。 |
| `tests/utils/favorite.test.ts` | `src/utils/favorite.ts` | 收藏状态比对、数组无序相等判定。 |
| `tests/utils/tree.test.ts` | `src/utils/tree.ts` | 分组树 DFS 深度优先遍历与 key 收集。 |
| `tests/utils/sql.test.ts` | `src/utils/sql.ts` | 单引号转义、数组分块（含余块与默认 400）、IN 列表拼装。 |
| `tests/data/history.test.ts` | `src/data/history.ts` | 历史条目清洗防御、追加裁剪、撤销标记、相对时间格式化。 |
| `tests/data/hpath.test.ts` | `src/data/hpath.ts` | hpath 父路径/叶名拆分、文档树深度与父级提示。 |
| `tests/data/heading.test.ts` | `src/data/heading.ts` | 标题层级推导、多级标题祖先链回溯与树形结构构建。 |
| `tests/data/scope.test.ts` | `src/data/scope.ts` | 排除路径格式化、单/多笔记本路径推导、手动输入合并规则、文档块信息/标题下沉查询、各模式 SQL 语句生成。 |
| `tests/data/tasks.test.ts` | `src/data/tasks.ts` | 嵌套任务树深度与排序、未完成任务优先、跨级标题上浮、计数汇总与空组剪枝。 |
| `tests/__mocks__/siyuan.ts` | `siyuan` 类型包 Mock | 模拟思源环境运行时基础类与方法，保障 Node 测试无缝执行。 |

---

## 4. 关键设计决策与不变式约束

1. **只读投影保障**：除用户显式点击复选框调用 `updateTaskListItemMarker` 外，插件不进行任何写库操作，绝不修改用户源文档结构与顺序。
2. **显式 LIMIT 防截断**：内核 SQL 查询默认按 64 条截断；汇总查询必须显式指定外层 `LIMIT`，并依据返回元信息展示友好截断提示。
3. **写回状态机与 6 秒索引延迟保护**：任务勾选后即时响应视图重排；乐观更新、防抖落盘（350ms）、失败精准回滚与 6 秒索引延迟窗口的刷新合并统一收敛在 `src/state/markerWrites.ts`（依赖可注入，Vitest 全场景单测守护），App.vue 只做接线。
4. **无 DOM 数据依赖**：`src/data/`、`src/utils/` 与 `src/state/` 下所有逻辑禁止调用浏览器宿主专属 API（如 `document.createElement`），确保纯算法层可在任何环境直接单测。
5. **组件层禁止直连 SQL/API**：组件只负责展示与交互编排，内核查询统一收口在 `src/data/`（如 ScopeBar 的活动文档标题回显走 `fetchDocTitleById`），保证转义与查询语义单一来源。
