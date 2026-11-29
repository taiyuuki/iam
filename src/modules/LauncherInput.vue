<!-- 搜索框。皮肤只管把它放在哪、长什么样（通过 .launcher-input 选择器），内容跟着启动器的状态走 -->
<script setup lang="ts">
import { useLauncher } from "../launcher/context";

defineProps<{
  placeholder?: string;
}>();

const { launcher, setQuery } = useLauncher();
</script>

<template>
  <input
    class="launcher-input"
    data-part="input"
    data-hit-always
    type="text"
    :value="launcher.query"
    :placeholder="placeholder ?? '输入要搜索的内容…'"
    autocomplete="off"
    spellcheck="false"
    @input="setQuery(($event.target as HTMLInputElement).value)"
  />
</template>
