/**
 * 分组树操作工具：递归收集节点标识等。
 */
import type { TaskGroup } from "@/data/types"

/**
 * 递归收集分组自身及其所有后代分组的 key。
 */
export function collectGroupKeys(group: TaskGroup): string[] {
  const keys: string[] = [group.key]
  function walk(g: TaskGroup) {
    for (const child of g.children) {
      keys.push(child.key)
      walk(child)
    }
  }
  walk(group)
  return keys
}

/**
 * 收集分组森林中全部节点的 key（含各级后代）。
 * 用于折叠键修剪：全量分组树中出现的 key 才是仍有效的折叠键。
 */
export function collectGroupKeySet(groups: TaskGroup[]): Set<string> {
  const keys = new Set<string>()
  for (const group of groups) {
    for (const key of collectGroupKeys(group)) {
      keys.add(key)
    }
  }
  return keys
}
