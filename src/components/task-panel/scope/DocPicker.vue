<template>
  <div class="tl-scope-pop__sec">
    <select
      class="b3-select tl-scope-pop__select"
      :value="pickBox"
      @change="onPickBoxChange"
    >
      <option
        v-for="nb in notebooks"
        :key="nb.id"
        :value="nb.id"
      >
        {{ nb.name }}
      </option>
    </select>
    <input
      ref="filterRef"
      v-model="docFilter"
      class="b3-text-field tl-scope-pop__filter"
      type="text"
      :placeholder="i18n.filterDocPlaceholder"
      @keydown.down.prevent="moveKb(1)"
      @keydown.up.prevent="moveKb(-1)"
      @keydown.enter.prevent="confirmKb"
    >
    <div
      ref="listRef"
      class="tl-scope-pop__list"
    >
      <button
        v-for="(doc, i) in visibleDocs"
        :key="doc.id"
        type="button"
        class="tl-doc-item"
        :class="{
          'tl-doc-item--active': doc.id === selectedDocId,
          'tl-doc-item--kb': i === kbIndex,
        }"
        :style="{ paddingLeft: `${8 + docDepth(doc) * 14}px` }"
        @click="pickDoc(doc)"
        @mousemove="kbIndex = -1"
      >
        <TlIcon
          :path="FILE_TEXT_PATH"
          class="tl-doc-item__icon"
        />
        <span
          class="tl-doc-item__name"
          v-html="highlight(doc.title)"
        ></span>
        <span
          v-if="docParentOf(doc)"
          class="tl-doc-item__parent"
        >{{ docParentOf(doc) }}</span>
      </button>
      <div
        v-if="visibleDocs.length === 0 && !loadingDocs"
        class="tl-scope-pop__empty"
      >
        {{ i18n.noMatchedDoc }}
      </div>
      <div
        v-if="docListHint"
        class="tl-scope-pop__empty"
      >
        {{ docListHint }}
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue"
import TlIcon from "@/components/_shared/TlIcon.vue"
import { FILE_TEXT_PATH } from "@/components/_shared/icons"
import { useDocList } from "@/components/task-panel/scope/useDocList"
import { docDepth, docParentOf } from "@/data/hpath"
import type { DocEntry } from "@/data/types"
import { highlightText } from "@/utils/text"
import { usePlugin } from "@/main"

const props = defineProps<{
  notebooks: { id: string, name: string }[]
  selectedDocId?: string
  initialBoxId?: string
}>()

const emit = defineEmits<{
  "pick": [doc: DocEntry]
  'change-box': [boxId: string]
}>()

const i18n = usePlugin().i18n

const filterRef = ref<HTMLInputElement | null>(null)
const listRef = ref<HTMLElement | null>(null)
const pickBox = ref(props.initialBoxId || props.notebooks[0]?.id || "")
const docFilter = ref("")
const kbIndex = ref(-1)

const {
  loading: loadingDocs,
  load: loadDocs,
  filteredDocs,
  visibleDocs,
  sourceTruncated,
} = useDocList(() => pickBox.value, docFilter)

/** 截断提示：笔记本文档数命中查询上限 > 展示层 300 条截断 */
const docListHint = computed(() => {
  if (sourceTruncated.value) {
    return i18n.docSourceTruncated || "笔记本文档数已达 2000 上限，结果可能不完整"
  }
  if (filteredDocs.value.length > visibleDocs.value.length) {
    return i18n.docListTruncated || "仅显示前 300 条，请输入关键词缩小范围"
  }
  return ""
})

function onPickBoxChange(event: Event) {
  const box = (event.target as HTMLSelectElement).value
  pickBox.value = box
  emit("change-box", box)
}

watch(pickBox, () => {
  kbIndex.value = -1
  loadDocs()
}, { immediate: true })

// 关键字过滤后列表收缩：重置键盘焦点，避免高亮行错位或越界
watch(docFilter, () => {
  kbIndex.value = -1
})

watch(() => props.initialBoxId, (newBox) => {
  if (newBox && newBox !== pickBox.value) {
    pickBox.value = newBox
  }
})

watch(() => props.notebooks.length, () => {
  if (!pickBox.value) {
    pickBox.value = props.initialBoxId || props.notebooks[0]?.id || ""
  }
})

function highlight(text: string): string {
  return highlightText(text, docFilter.value, "")
}

function moveKb(delta: number) {
  if (visibleDocs.value.length === 0) {
    return
  }
  const next = kbIndex.value + delta
  kbIndex.value = Math.max(0, Math.min(next, visibleDocs.value.length - 1))
  nextTick(() => {
    // 组件内 scoped 查询：范围浮层同时存在 DocPicker 与 ExcludeManager 两个列表，
    // 全局 querySelector 会命中另一列表的高亮行导致滚动错位
    const el = listRef.value?.querySelector(".tl-doc-item--kb")
    el?.scrollIntoView({ block: "nearest" })
  })
}

function confirmKb() {
  const doc = visibleDocs.value[kbIndex.value]
  if (doc) {
    pickDoc(doc)
  }
}

function pickDoc(doc: DocEntry) {
  emit("pick", doc)
}

function focus() {
  nextTick(() => {
    filterRef.value?.focus()
  })
}

defineExpose({
  focus,
  reload: loadDocs,
})
</script>
