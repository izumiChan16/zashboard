<template>
  <VirtualScroller
    v-if="nodeSpeedAvailable"
    :class="!isMiddleScreen && 'node-speed-desktop'"
    :data="rows"
    content-class="node-speed-rows"
    :get-item-key="getRowKey"
    :size="70"
    data-node-speed-page
  >
    <template #before>
      <CtrlsBar
        class="node-speed-toolbar"
        :class="!isMiddleScreen && 'mt-6 rounded-xl'"
        data-node-speed-toolbar
      >
        <div
          class="space-y-2 p-3"
          :class="!isMiddleScreen && 'px-4'"
        >
          <div class="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
            <SelectInput
              v-model="selectedGroup"
              class="select-sm w-full min-w-0 sm:w-60"
              :aria-label="$t('proxyGroup')"
              :options="groupOptions"
              data-node-speed-group
            />
            <SelectInput
              v-model="sortBySpeed"
              class="select-sm w-full min-w-0 sm:w-40"
              :aria-label="$t('nodeSpeedSort')"
              :options="sortOptions"
              data-node-speed-sort
            />

            <div
              v-if="selectedGroup"
              class="col-span-full flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1"
            >
              <button
                type="button"
                class="btn btn-primary btn-sm"
                data-node-speed-batch
                :disabled="nodeSpeedRunning || !members.length"
                @click="runNodeSpeed(members)"
              >
                {{ $t('nodeSpeedTestGroup') }}
              </button>
              <p
                v-if="members.length"
                class="text-base-content/60 text-xs"
              >
                {{ $t('nodeSpeedBudget', { count: members.length, budget }) }}
              </p>
            </div>
          </div>

          <div
            v-if="batch"
            role="status"
            class="flex min-w-0 items-center gap-3 text-sm"
            data-node-speed-progress
          >
            <div class="min-w-0 flex-1">
              <p class="truncate">
                {{ $t('nodeSpeedProgress', batch) }}
                <span v-if="batch.activeNode">· {{ batch.activeNode }}</span>
                <span v-if="batch.cancelled">· {{ $t('nodeSpeedCancelled') }}</span>
              </p>
              <p
                v-if="batch.restoreFailed || batch.error"
                class="text-error mt-1 text-xs"
              >
                {{ $t(batch.restoreFailed ? 'nodeSpeedRestoreFailed' : batch.error!) }}
              </p>
            </div>

            <progress
              v-if="nodeSpeedRunning"
              class="progress progress-primary w-14 sm:w-28"
              :aria-label="$t('nodeSpeed')"
              :value="batch.completed"
              :max="batch.total"
            ></progress>
            <button
              v-if="nodeSpeedRunning"
              type="button"
              class="btn btn-ghost btn-sm"
              data-node-speed-cancel
              @click="cancelNodeSpeed"
            >
              {{ $t('cancel') }}
            </button>
          </div>
        </div>
      </CtrlsBar>
    </template>

    <template #default="{ item }: { item: Row }">
      <div
        class="flex items-center gap-2 p-3 sm:gap-4 sm:px-4"
        :data-node-speed-row="item.name"
      >
        <div class="min-w-0 flex-1">
          <p
            class="truncate text-sm font-medium"
            :title="item.name"
          >
            {{ item.name }}
          </p>
          <p
            v-if="item.failure"
            class="text-error text-xs"
          >
            {{ $t(item.failure) }}
          </p>
        </div>

        <div class="shrink-0 text-right">
          <template v-if="item.result">
            <p
              class="text-sm font-semibold tabular-nums"
              data-node-speed-result
            >
              {{ speedFormat.format(item.result.mbps) }} Mbps
            </p>
            <time
              class="text-base-content/65 block text-xs"
              :datetime="new Date(item.result.testedAt).toISOString()"
              >{{ dateFormat.format(item.result.testedAt) }}</time
            >
          </template>
          <span
            v-else
            class="text-base-content/60 text-xs"
            >{{ $t('nodeSpeedUntested') }}</span
          >
        </div>

        <button
          type="button"
          class="btn btn-sm shrink-0"
          data-node-speed-single
          :disabled="nodeSpeedRunning"
          @click="runNodeSpeed([item.name])"
        >
          {{ $t(batch?.activeNode === item.name ? 'nodeSpeedTesting' : 'nodeSpeedTestSingle') }}
        </button>
      </div>
    </template>
  </VirtualScroller>

  <div
    v-else
    class="mx-auto w-full max-w-3xl p-3 md:p-6"
  >
    <div class="base-container p-4 text-sm">
      {{ $t('nodeSpeedUnavailable') }}
    </div>
  </div>
</template>

<script setup lang="ts">
import {
  cancelNodeSpeed,
  getNodeSpeedFailure,
  getNodeSpeedGroupMembers,
  getNodeSpeedResult,
  nodeSpeedAvailable,
  nodeSpeedBatch,
  nodeSpeedGroups,
  nodeSpeedNodes,
  nodeSpeedRunning,
  refreshNodeSpeedAvailability,
  runNodeSpeed,
} from '@/assembly/node-speed'
import { NODE_SPEED_BYTE_LIMIT } from '@/assembly/node-speed-download'
import CtrlsBar from '@/components/common/CtrlsBar.vue'
import SelectInput from '@/components/common/SelectInput.vue'
import VirtualScroller from '@/components/common/VirtualScroller.vue'
import { isMiddleScreen, prettyBytesHelper } from '@/helper/utils'
import { activeUuid } from '@/store/setup'
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

type Row = {
  name: string
  result: ReturnType<typeof getNodeSpeedResult>
  failure: ReturnType<typeof getNodeSpeedFailure>
}

const { locale, t } = useI18n()
const selectedGroup = ref('')
const sortBySpeed = ref(false)
const groupOptions = computed(() => [
  { value: '', label: t('nodeSpeedAllNodes') },
  ...nodeSpeedGroups.value.map((name) => ({ value: name, label: name })),
])
const sortOptions = computed(() => [
  { value: false, label: t('nameasc') },
  { value: true, label: t('downloadSpeed') },
])
const speedFormat = computed(
  () => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }),
)
const dateFormat = computed(
  () => new Intl.DateTimeFormat(locale.value, { dateStyle: 'short', timeStyle: 'short' }),
)
const batch = computed(() =>
  nodeSpeedBatch.value?.backend === activeUuid.value ? nodeSpeedBatch.value : undefined,
)
const members = computed(() =>
  selectedGroup.value ? getNodeSpeedGroupMembers(selectedGroup.value) : nodeSpeedNodes.value,
)
const budget = computed(() => prettyBytesHelper(members.value.length * NODE_SPEED_BYTE_LIMIT))

const rows = computed<Row[]>(() =>
  members.value
    .map((name) => ({ name, result: getNodeSpeedResult(name), failure: getNodeSpeedFailure(name) }))
    .sort((a, b) => {
      const bySpeed = sortBySpeed.value ? (b.result?.mbps ?? -1) - (a.result?.mbps ?? -1) : 0
      return bySpeed || a.name.localeCompare(b.name, locale.value)
    }),
)

const getRowKey = (item: unknown) => (item as Row).name

watch([activeUuid, nodeSpeedGroups], () => {
  if (!nodeSpeedGroups.value.includes(selectedGroup.value)) selectedGroup.value = ''
})

onMounted(refreshNodeSpeedAvailability)
</script>

<style scoped>
.node-speed-desktop {
  --node-speed-column-width: min(calc(100% - 3rem), calc(var(--container-3xl) - 3rem));
}

.node-speed-desktop .node-speed-toolbar,
.node-speed-desktop > :deep(.base-container),
.node-speed-desktop :deep(.node-speed-rows) {
  width: var(--node-speed-column-width);
  margin-inline: auto;
}

.node-speed-desktop :deep(.node-speed-rows) {
  inset-inline: 0;
}
</style>
