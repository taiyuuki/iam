<!--
  结果列表。皮肤可以用 #item 插槽把“一条结果长什么样”整个换掉，
  插槽里能拿到 item（这一条的内容）、index、selected（是不是当前选中的那条）；不写就用引擎自带的。
  #empty 是没有结果时显示的内容。
-->
<script setup lang="ts">
import { launcher } from "../launcher/state";
</script>

<template>
  <ul class="result-list" data-part="list" role="listbox">
    <li
      v-for="(item, index) in launcher.items"
      :key="item.id"
      class="result-item"
      data-part="item"
      data-hit-always
      role="option"
      :aria-selected="index === launcher.selectedIndex"
      :data-selected="index === launcher.selectedIndex ? '' : undefined"
      @pointerenter="launcher.select(index)"
      @click="launcher.run(item)"
    >
      <slot name="item" :item="item" :index="index" :selected="index === launcher.selectedIndex">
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
