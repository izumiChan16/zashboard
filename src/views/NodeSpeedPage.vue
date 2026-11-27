<template>
  <VirtualScroller
    v-if="nodeSpeedAvailable"
    :data="rows"
    :get-item-key="getRowKey"
    :size="70"
    data-node-speed-page
  >
    <template #before>
      <CtrlsBar>
        <div class="space-y-2 p-3">
          <div class="flex flex-wrap items-center gap-2">
            <label class="flex min-w-0 flex-1 items-center gap-2 text-sm sm:max-w-md">
              <span class="shrink-0">{{ $t('proxyGroup') }}</span>
              <select
                v-model="selectedGroup"
                class="select select-sm min-w-0 flex-1"
                data-node-speed-group
              >
                <option value="">{{ $t('nodeSpeedAllNodes') }}</option>
                <option
                  v-for="group in nodeSpeedGroups"
                  :key="group"
                  :value="group"
                >
                  {{ group }}
                </option>
              </select>
            </label>

            <select
              v-model="sortBySpeed"
              class="select select-sm w-auto"
              :aria-label="$t('nodeSpeedSort')"
              data-node-speed-sort
            >
              <option :value="false">{{ $t('name') }}</option>
              <option :value="true">{{ $t('downloadSpeed') }}</option>
            </select>

            <button
              v-if="selectedGroup"
              type="button"
              class="btn btn-primary btn-sm"
              data-node-speed-batch
              :disabled="nodeSpeedRunning || !members.length"
              @click="runNodeSpeed(members)"
            >
              {{ $t('nodeSpeedTestGroup') }}
            </button>
          </div>

          <p
            v-if="selectedGroup && members.length"
            class="text-base-content/70 text-xs"
          >
            {{ $t('nodeSpeedBudget', { count: members.length, budget }) }}
          </p>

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
        class="flex items-center gap-2 px-3 py-2 sm:gap-4"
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
          class="btn btn-outline btn-sm shrink-0"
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
    class="base-container m-3 p-4 text-sm"
  >
    {{ $t('nodeSpeedUnavailable') }}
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
import VirtualScroller from '@/components/common/VirtualScroller.vue'
import { prettyBytesHelper } from '@/helper/utils'
import { activeUuid } from '@/store/setup'
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

type Row = {
  name: string
  result: ReturnType<typeof getNodeSpeedResult>
  failure: ReturnType<typeof getNodeSpeedFailure>
}

const { locale } = useI18n()
const selectedGroup = ref('')
const sortBySpeed = ref(false)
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
