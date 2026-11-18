/**
 * SQL 语句构造纯工具：标识值转义、数组分块与 IN 列表拼装。
 * 思源 blocks/refs 表查询以单引号字面量拼接，esc 将值内单引号翻倍防注入与断句。
 * 无 DOM 依赖。
 */

/** 单引号转义（翻倍），用于字面量拼接进 SQL 语句 */
export function esc(value: string): string {
  return value.replace(/'/g, "''")
}

/** 数组按固定大小分块（末块可不足），默认 400，用于绕开 IN 子句/请求体规模上限 */
export function chunk<T>(arr: T[], size = 400): T[][] {
  const ret: T[][] = []
  for (let i = 0; i < arr.length; i += size) {
    ret.push(arr.slice(i, i + size))
  }
  return ret
}

/** 拼装 IN 列表：`'a','b','c'`（值经 esc 转义） */
export function inList(ids: string[]): string {
  return ids.map((id) => `'${esc(id)}'`).join(",")
}
