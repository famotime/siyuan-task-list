/**
 * 共享 SVG path 图标常量（TlIcon 的 path 入参）。
 * 原先散落在 ScopeBar/DocPicker/ExcludeManager/TaskTree/TaskStatusMenu/
 * StatusFilterSelect 各自内联，收敛至此单一来源；取值与历史字面量逐字符一致
 * （tests/components/icons.test.ts 快照断言锁定）。
 */

/** 文档（文本文件线框）图标 */
export const FILE_TEXT_PATH = "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z M14 2v4a2 2 0 0 0 2 2h4 M16 13H8 M16 17H8 M10 9H8"

/** 收藏星形图标 */
export const STAR_PATH = "M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"

/** 笔记本图标 */
export const BOOK_PATH = "M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"

/** 多笔记本图标 */
export const FILES_PATH = "M20 7h-3a2 2 0 0 1-2-2V2 M9 18a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h7l5 5v9a2 2 0 0 1-2 2Z M3 7.6v12.8A1.6 1.6 0 0 0 4.6 22h9.8"

/** 任务状态图标：待办（空框） */
export const ICON_UNCHECK = "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"

/** 任务状态图标：进行中（斜杠） */
export const ICON_IN_PROGRESS = "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 15l6-6"

/** 任务状态图标：完成（对勾） */
export const ICON_CHECK = "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 12l2 2 4-4"

/** 任务状态图标：放弃（横线） */
export const ICON_CANCELED = "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM8 12h8"

/** 任务状态图标：自定义（编辑笔） */
export const ICON_CUSTOM = "M12 20h9M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"
