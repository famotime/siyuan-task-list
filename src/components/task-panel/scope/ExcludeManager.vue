<template>
  <div class="tl-scope-pop__sec">
    <div class="tl-scope-pop__label">
      {{ i18n.excludePathsLabel }}
    </div>
    <div
      v-if="displayExcludeList.length"
      class="tl-exclude-list"
    >
      <div
        v-for="item in displayExcludeList"
        :key="item.raw"
        class="tl-exclude-row"
      >
        <span
          class="tl-exclude-row__text"
          :title="item.display"
        >{{ item.display }}</span>
        <button
          type="button"
          class="tl-icon-btn tl-exclude-row__remove ariaLabel"
          :aria-label="i18n.removeExclude"
          @click="removeExclude(item.raw)"
        >
          <TlIcon path="M18 6 6 18M6 6l12 12" />
        </button>
      </div>
    </div>

    <div class="tl-scope-pop__sec tl-exclude-picker">
      <select
        v-if="mode === 'all'"
        class="b3-select tl-scope-pop__select"
        :value="excludePickBox"
        @change="onExcludePickBoxChange"
      >
        <option
          v-for="nb in notebooks"
          :key="nb.id"
          :value="nb.id"
        >
          {{ nb.name }}
        </option>
      </select>
      <div class="tl-exclude-add">
        <input
          ref="excludeFilterRef"
          v-model="excludeDocFilter"
          class="b3-text-field tl-scope-pop__filter"
          type="text"
          :placeholder="i18n.excludePathPlaceholder"
          @keydown.down.prevent="moveExcludeKb(1)"
          @keydown.up.prevent="moveExcludeKb(-1)"
          @keydown.enter.prevent="confirmExcludeKb"
        >
        <button
          type="button"
          class="tl-icon-btn ariaLabel"
          :aria-label="i18n.addExclude"
          @click="confirmExcludeKb"
        >
          <TlIcon path="M12 5v14M5 12h14" />
        </button>
      </div>
      <div
        v-if="visibleExcludeDocs.length > 0 || (excludeDocFilter.trim() && !loadingExcludeDocs)"
        ref="excludeListRef"
        class="tl-scope-pop__list tl-exclude-doc-list"
      >
        <button
          v-for="(doc, i) in visibleExcludeDocs"
          :key="doc.id"
          type="button"
          class="tl-doc-item"
          :class="{
            'tl-doc-item--kb': i === excludeKbIndex,
            'tl-doc-item--excluded': isDocExcluded(doc),
          }"
          :style="{ paddingLeft: `${8 + docDepth(doc) * 14}px` }"
          @click="pickExcludeDoc(doc)"
          @mousemove="excludeKbIndex = -1"
        >
          <TlIcon
            :path="FILE_TEXT_PATH"
            class="tl-doc-item__icon"
          />
          <span
            class="tl-doc-item__name"
            v-html="highlightExclude(doc.title)"
          ></span>
          <span
            v-if="docParentOf(doc)"
            class="tl-doc-item__parent"
          >{{ docParentOf(doc) }}</span>
          <span
            v-if="isDocExcluded(doc)"
            class="tl-doc-item__badge"
          >{{ i18n.docAlreadyExcluded || "已排除" }}</span>
        </button>
        <div
          v-if="visibleExcludeDocs.length === 0 && !loadingExcludeDocs"
          class="tl-scope-pop__empty"
        >
          {{ i18n.noMatchedDoc }}
        </div>
        <div
          v-if="excludeListHint"
          class="tl-scope-pop__empty"
        >
          {{ excludeListHint }}
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue"
import TlIcon from "@/components/_shared/TlIcon.vue"
import { FILE_TEXT_PATH } from "@/components/_shared/icons"
import { useDocList } from "@/components/task-panel/scope/useDocList"
import {
  appendExcludeInput,
  excludeFullPath,
  normalizeExcludePaths,
  parseExcludePath,
} from "@/data/scope"
import { docDepth, docParentOf } from "@/data/hpath"
import type { DocEntry, ScopeMode } from "@/data/types"
import { highlightText } from "@/utils/text"
import { usePlugin } from "@/main"

const props = defineProps<{
  notebooks: { id: string, name: string }[]
  mode: ScopeMode
  excludePaths?: string[]
  currentBox?: string
}>()

const emit = defineEmits<{
  'update:excludePaths': [paths: string[]]
}>()

const i18n = usePlugin().i18n

const excludeFilterRef = ref<HTMLInputElement | null>(null)
const excludeListRef = ref<HTMLElement | null>(null)
const excludeDocFilter = ref("")
const excludeKbIndex = ref(-1)
const excludePickBox = ref(props.notebooks[0]?.id ?? "")

const activeExcludeBox = computed(() => {
  if (props.mode === "notebook") {
    return props.currentBox ?? props.notebooks[0]?.id ?? ""
  }
  return excludePickBox.value || props.notebooks[0]?.id || ""
})

const {
  loading: loadingExcludeDocs,
  load: loadExcludeDocs,
  filteredDocs: filteredExcludeDocs,
  visibleDocs: visibleExcludeDocs,
  sourceTruncated: excludeSourceTruncated,
} = useDocList(() => activeExcludeBox.value, excludeDocFilter)

/** 截断提示：笔记本文档数命中查询上限 > 展示层 300 条截断 */
const excludeListHint = computed(() => {
  if (excludeSourceTruncated.value) {
    return i18n.docSourceTruncated || "笔记本文档数已达 2000 上限，结果可能不完整"
  }
  if (filteredExcludeDocs.value.length > visibleExcludeDocs.value.length) {
    return i18n.docListTruncated || "仅显示前 300 条，请输入关键词缩小范围"
  }
  return ""
})

function onExcludePickBoxChange(event: Event) {
  excludePickBox.value = (event.target as HTMLSelectElement).value
}

watch(activeExcludeBox, () => {
  excludeKbIndex.value = -1
  loadExcludeDocs()
}, { immediate: true })

// 关键字过滤后列表收缩：重置键盘焦点，避免高亮行错位或越界
watch(excludeDocFilter, () => {
  excludeKbIndex.value = -1
})

watch(() => props.notebooks.length, () => {
  if (!excludePickBox.value) {
    excludePickBox.value = props.currentBox ?? props.notebooks[0]?.id ?? ""
  }
})

const displayExcludeList = computed(() => {
  return (props.excludePaths ?? []).map((raw) => {
    const parsed = parseExcludePath(
      raw,
      props.notebooks,
      props.mode === "notebook" ? props.currentBox : undefined,
    )
    return {
      raw,
      display: parsed.displayPath,
    }
  })
})

function removeExclude(path: string) {
  emit(
    "update:excludePaths",
    (props.excludePaths ?? []).filter((p) => p !== path),
  )
}

function highlightExclude(text: string): string {
  return highlightText(text, excludeDocFilter.value, "")
}

function isDocExcluded(doc: DocEntry): boolean {
  const nbName = props.notebooks.find((nb) => nb.id === doc.box)?.name || ""
  const fullPath = excludeFullPath(nbName, doc.hpath)
  const current = props.excludePaths ?? []
  return current.includes(fullPath) || current.includes(doc.hpath)
}

function pickExcludeDoc(doc: DocEntry) {
  const nbName = props.notebooks.find((nb) => nb.id === doc.box)?.name || ""
  const fullPath = excludeFullPath(nbName, doc.hpath)
  const current = props.excludePaths ?? []
  if (current.includes(fullPath) || current.includes(doc.hpath)) {
    return
  }
  const merged = normalizeExcludePaths([...current, fullPath])
  emit("update:excludePaths", merged)
  excludeDocFilter.value = ""
}

function moveExcludeKb(delta: number) {
  if (visibleExcludeDocs.value.length === 0) {
    return
  }
  const next = excludeKbIndex.value + delta
  excludeKbIndex.value = Math.max(0, Math.min(next, visibleExcludeDocs.value.length - 1))
  // 与 DocPicker 对称：键盘导航后滚动定位高亮行（组件内 scoped 查询）
  nextTick(() => {
    const el = excludeListRef.value?.querySelector(".tl-doc-item--kb")
    el?.scrollIntoView({ block: "nearest" })
  })
}

function confirmExcludeKb() {
  if (excludeKbIndex.value >= 0 && visibleExcludeDocs.value[excludeKbIndex.value]) {
    pickExcludeDoc(visibleExcludeDocs.value[excludeKbIndex.value])
    return
  }
  const raw = excludeDocFilter.value.trim()
  if (!raw) {
    return
  }
  const nbName = props.notebooks.find((nb) => nb.id === activeExcludeBox.value)?.name || ""
  const merged = appendExcludeInput(props.excludePaths ?? [], raw, nbName)
  emit("update:excludePaths", merged)
  excludeDocFilter.value = ""
}

defineExpose({
  reload: loadExcludeDocs,
})
</script>
