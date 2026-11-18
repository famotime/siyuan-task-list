<template>
  <TlPopover
    :open="open"
    :anchor="anchor"
    :width="160"
    align="left"
    @close="emit('close')"
  >
    <div class="tl-menu">
      <button
        v-for="item in menuItems"
        :key="item.id"
        type="button"
        class="tl-menu__item"
        :class="{ 'tl-menu__item--active': item.active }"
        @click="onSelect(item.marker)"
      >
        <span class="tl-menu__icon">
          <TlIcon :path="item.iconPath" />
        </span>
        <span class="tl-menu__label">{{ item.label }}</span>
        <TlIcon
          v-if="item.active"
          path="M20 6 9 17l-5-5"
          class="tl-menu__check"
        />
      </button>

      <div class="tl-menu__divider" />

      <button
        type="button"
        class="tl-menu__item"
        :class="{ 'tl-menu__item--active': isCustomActive }"
        @click="emit('selectCustom')"
      >
        <span class="tl-menu__icon">
          <TlIcon :path="ICON_CUSTOM" />
        </span>
        <span class="tl-menu__label">{{ i18n.statusCustom }}</span>
        <span
          v-if="isCustomActive && currentMarker"
          class="tl-menu__badge"
        >[{{ currentMarker }}]</span>
        <TlIcon
          v-if="isCustomActive"
          path="M20 6 9 17l-5-5"
          class="tl-menu__check"
        />
      </button>
    </div>
  </TlPopover>
</template>

<script setup lang="ts">
import { computed } from "vue"
import TlIcon from "@/components/_shared/TlIcon.vue"
import TlPopover from "@/components/_shared/TlPopover.vue"
import {
  ICON_CANCELED,
  ICON_CHECK,
  ICON_CUSTOM,
  ICON_IN_PROGRESS,
  ICON_UNCHECK,
} from "@/components/_shared/icons"
import type { TaskStatus } from "@/data/types"
import { usePlugin } from "@/main"

const props = defineProps<{
  open: boolean
  anchor: HTMLElement | null
  status: TaskStatus
  currentMarker: string
}>()

const emit = defineEmits<{
  select: [marker: string]
  selectCustom: []
  close: []
}>()

const i18n = usePlugin().i18n

const menuItems = computed(() => [
  {
    id: "todo",
    marker: " ",
    label: i18n.statusTodo,
    iconPath: ICON_UNCHECK,
    active: props.status === "todo",
  },
  {
    id: "in_progress",
    marker: "/",
    label: i18n.statusInProgress,
    iconPath: ICON_IN_PROGRESS,
    active: props.status === "in_progress",
  },
  {
    id: "done",
    marker: "x",
    label: i18n.statusDone,
    iconPath: ICON_CHECK,
    active: props.status === "done",
  },
  {
    id: "canceled",
    marker: "-",
    label: i18n.statusCanceled,
    iconPath: ICON_CANCELED,
    active: props.status === "canceled",
  },
])

const isCustomActive = computed(() => props.status === "custom")

function onSelect(marker: string) {
  emit("select", marker)
  emit("close")
}
</script>
