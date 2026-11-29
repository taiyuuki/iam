<!--
  结果列表。皮肤可以把“一条结果长什么样”整个换掉：
    - #item-calc、#item-command 这样按类型的插槽，只管那一种结果（类型见 LauncherItem.type）
    - #item 管其余所有类型；连它也不写就用引擎自带的
  插槽里能拿到 item（这一条的内容）、index、selected（是不是当前选中的那条）。
  #empty 是没有结果时显示的内容。
-->
<script setup lang="ts">
import { useSlots } from "vue";
import { useLauncher } from "../launcher/context";

const { launcher } = useLauncher();
const slots = useSlots();

/** 这一条结果的类型有专门的插槽就用它，没有就用 #item */
function slotFor(type: string): string {
  return slots[`item-${type}`] ? `item-${type}` : "item";
}
</script>

<template>
  <ul class="result-list" data-part="list" role="listbox">
    <li
      v-for="(item, index) in launcher.items"
      :key="item.id"
      class="result-item"
      :data-type="item.type"
      data-part="item"
      data-hit-always
      role="option"
      :aria-selected="index === launcher.selectedIndex"
      :data-selected="index === launcher.selectedIndex ? '' : undefined"
      @pointerenter="launcher.select(index)"
      @click="launcher.run(item)"
    >
      <slot :name="slotFor(item.type)" :item="item" :index="index" :selected="index === launcher.selectedIndex">
        <span class="result-item-icon" data-part="icon">{{ item.icon ?? "◆" }}</span>
        <span class="result-item-title" data-part="title">{{ item.title }}</span>
        <span v-if="item.subtitle" class="result-item-subtitle" data-part="subtitle">{{ item.subtitle }}</span>
      </slot>
    </li>
    <li v-if="launcher.items.length === 0" class="result-empty" data-part="empty">
      <slot name="empty">没有匹配的结果</slot>
    </li>
  </ul>
</template>
