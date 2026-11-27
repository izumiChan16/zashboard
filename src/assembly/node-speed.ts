import {
  createNodeSpeedClient,
  NODE_SPEED_GROUP,
  NODE_SPEED_HOST,
  type NodeSpeedClient,
} from '@/api/node-speed'
import { Core, core } from '@/assembly/backend'
import { configs } from '@/assembly/config'
import { proxyGroupList, proxyMap, proxyProviederList } from '@/assembly/proxies/state'
import { rules } from '@/assembly/rules'
import { useStorage } from '@/composables/use-storage'
import { activeBackend } from '@/store/setup'
import type { Backend, ClashConnectionRawMessage, Proxy } from '@/types'
import { computed, ref, shallowRef, watch } from 'vue'
import { measureNodeDownload, NodeSpeedError, type NodeSpeedFailure } from './node-speed-download'

type NodeSpeedResult = { mbps: number; testedAt: number }
type NodeSpeedBatch = {
  backend: string
  total: number
  completed: number
  failed: number
  activeNode?: string
  cancelled?: boolean
  error?: NodeSpeedFailure
  restoreFailed?: boolean
}

const results = useStorage<Record<string, NodeSpeedResult>>('cache/node-download-speed-results', {})
const failures = ref<Record<string, NodeSpeedFailure>>({})
const verifiedConfig = shallowRef<{ backend: Backend; group: Proxy }>()
let checkRevision = 0
const job = shallowRef<AbortController>()
export const nodeSpeedBatch = shallowRef<NodeSpeedBatch>()
export const nodeSpeedRunning = computed(() => !!job.value)

const builtinTypes = new Set([
  'direct',
  'compatible',
  'reject',
  'rejectdrop',
  'pass',
  'dns',
  'block',
])

const ambiguousNames = computed(() => {
  const seen = new Set<string>()
  const ambiguous = new Set<string>()

  for (const provider of proxyProviederList.value) {
    for (const proxy of provider.proxies) {
      if (seen.has(proxy.name)) ambiguous.add(proxy.name)
      seen.add(proxy.name)
    }
  }

  return ambiguous
})

const isSpeedGroup = (group?: Proxy): group is Proxy =>
  group?.type?.toLowerCase() === 'selector' && group.hidden === true && !!group.all?.length

const eligibleMembers = (group?: Proxy) =>
  [...new Set(group?.all)].filter((name) => {
    const node = proxyMap.value[name]
    return (
      node &&
      !node.all &&
      !builtinTypes.has(node.type.toLowerCase()) &&
      !ambiguousNames.value.has(name)
    )
  })

export const nodeSpeedNodes = computed(() => {
  if (verifiedConfig.value?.backend !== activeBackend.value || core.value !== Core.Mihomo) return []

  const currentGroup = proxyMap.value[NODE_SPEED_GROUP]
  if (!isSpeedGroup(currentGroup)) return []

  const verifiedMembers = new Set(verifiedConfig.value?.group.all)
  return eligibleMembers(currentGroup).filter((name) => verifiedMembers.has(name))
})

export const nodeSpeedAvailable = computed(() => nodeSpeedNodes.value.length > 0)
export const nodeSpeedGroups = computed(() =>
  proxyGroupList.value.filter((name) => name !== NODE_SPEED_GROUP && !proxyMap.value[name]?.hidden),
)

export const getNodeSpeedGroupMembers = (group: string) => {
  const eligible = new Set(nodeSpeedNodes.value)
  const visited = new Set<string>()
  const members: string[] = []

  const visit = (name: string) => {
    if (name === NODE_SPEED_GROUP || visited.has(name)) return
    visited.add(name)

    if (eligible.has(name)) {
      members.push(name)
      return
    }

    proxyMap.value[name]?.all?.forEach(visit)
  }

  visit(group)
  return members
}

const nodeKey = (backend: Backend, name: string) =>
  JSON.stringify([backend.uuid, proxyMap.value[name]?.['provider-name'] ?? '', name])

export const getNodeSpeedResult = (name: string) => {
  const backend = activeBackend.value
  return backend && nodeSpeedAvailable.value ? results.value[nodeKey(backend, name)] : undefined
}

export const getNodeSpeedFailure = (name: string) => {
  const backend = activeBackend.value
  return backend ? failures.value[nodeKey(backend, name)] : undefined
}

const checkConfig = async (client: NodeSpeedClient, signal?: AbortSignal) => {
  const [config, ruleList, group] = await Promise.all([
    client.config(signal),
    client.rules(signal),
    client.group(signal),
  ])
  const firstRule = ruleList.find((rule) => !rule.disabled && !rule.extra?.disabled)

  if (
    config.mode.toLowerCase() === 'rule' &&
    isSpeedGroup(group) &&
    firstRule?.type.toLowerCase() === 'domain' &&
    firstRule.payload.toLowerCase() === NODE_SPEED_HOST &&
    firstRule.proxy === NODE_SPEED_GROUP
  ) {
    return group
  }
}

export const refreshNodeSpeedAvailability = async () => {
  const revision = ++checkRevision
  const backend = activeBackend.value
  const group = proxyMap.value[NODE_SPEED_GROUP]

  if (!backend || core.value !== Core.Mihomo || !isSpeedGroup(group)) {
    verifiedConfig.value = undefined
    return
  }

  const verified = await checkConfig(createNodeSpeedClient(backend)).catch(() => undefined)

  if (revision === checkRevision && activeBackend.value === backend) {
    verifiedConfig.value = verified ? { backend, group: verified } : undefined
  }
}

export const watchNodeSpeedAvailability = () => {
  watch(activeBackend, () => job.value?.abort(), { flush: 'sync' })
  watch([activeBackend, core, proxyMap, configs, rules], refreshNodeSpeedAvailability, {
    immediate: true,
  })
}

const isDownloadConnection = ({ metadata }: ClashConnectionRawMessage) =>
  (metadata.host || metadata.sniffHost)?.toLowerCase() === NODE_SPEED_HOST &&
  String(metadata.destinationPort) === '443'

const measureVerifiedDownload = async (
  client: NodeSpeedClient,
  name: string,
  signal: AbortSignal,
) => {
  const scope = new AbortController()
  const sampleSignal = AbortSignal.any([signal, scope.signal])
  const observed = new Set<string>()
  let browserSource: string | undefined

  const observeRoute = async () => {
    try {
      while (!sampleSignal.aborted) {
        const connections = (await client.connections(sampleSignal)).filter(isDownloadConnection)
        if (sampleSignal.aborted) return

        for (const connection of connections) {
          if (
            connection.chains[0] !== name ||
            !connection.chains.includes(NODE_SPEED_GROUP) ||
            (browserSource && browserSource !== connection.metadata.sourceIP)
          ) {
            throw new NodeSpeedError('nodeSpeedRouteUnverified')
          }

          browserSource ||= connection.metadata.sourceIP
          if (connection.download > 0) observed.add(connection.id)
        }

        await new Promise((resolve) => setTimeout(resolve, 450))
      }
    } catch (error) {
      if (!sampleSignal.aborted) {
        scope.abort()
        throw error
      }
    }
  }

  const [sample, route] = await Promise.allSettled([
    measureNodeDownload(sampleSignal).finally(() => scope.abort()),
    observeRoute(),
  ])

  // Only close connections observed on the dedicated route after this test started.
  await Promise.allSettled([...observed].map((id) => client.closeConnection(id)))
  signal.throwIfAborted()
  if (route.status === 'rejected') throw route.reason
  if (sample.status === 'rejected') throw sample.reason
  if (!observed.size || (await client.group(signal)).now !== name) {
    throw new NodeSpeedError('nodeSpeedRouteUnverified')
  }

  return sample.value
}

const failureOf = (error: unknown): NodeSpeedFailure =>
  error instanceof NodeSpeedError ? error.reason : 'nodeSpeedRequestFailed'

export const cancelNodeSpeed = () => job.value?.abort()

export const runNodeSpeed = async (names: string[]) => {
  const backend = activeBackend.value
  if (job.value || !backend) return

  const eligible = new Set(nodeSpeedNodes.value)
  const nodes = [...new Set(names)]
    .filter((name) => eligible.has(name))
    .map((name) => ({ name, key: nodeKey(backend, name) }))

  if (!nodes.length) return

  const controller = new AbortController()
  const { signal } = controller
  const client = createNodeSpeedClient(backend)
  const batch: NodeSpeedBatch = {
    backend: backend.uuid,
    total: nodes.length,
    completed: 0,
    failed: 0,
  }
  const update = () => (nodeSpeedBatch.value = { ...batch })
  let original: string | undefined
  let selected: string | undefined
  let selecting: string | undefined
  job.value = controller
  update()

  try {
    const group = await checkConfig(client, signal)
    signal.throwIfAborted()

    if (!group?.now) {
      void refreshNodeSpeedAvailability()
      throw new NodeSpeedError('nodeSpeedUnavailable')
    }
    original = group.now

    for (const { name, key } of nodes) {
      signal.throwIfAborted()
      batch.activeNode = name
      delete failures.value[key]
      update()

      try {
        if (!group.all?.includes(name)) throw new NodeSpeedError('nodeSpeedUnavailable')
        if ((await client.connections(signal)).some(isDownloadConnection)) {
          throw new NodeSpeedError('nodeSpeedBusy')
        }
        selecting = name
        await client.select(name, signal)
        selected = name
        selecting = undefined
        const mbps = await measureVerifiedDownload(client, name, signal)
        signal.throwIfAborted()
        results.value[key] = { mbps, testedAt: Date.now() }
      } catch (error) {
        if (signal.aborted) break
        if (selecting) throw error
        failures.value[key] = failureOf(error)
        batch.failed++
      }

      batch.completed++
      update()
    }
  } catch (error) {
    if (!signal.aborted) batch.error = failureOf(error)
  } finally {
    if (original && (selected || selecting)) {
      try {
        const current = (await client.group()).now
        if (current !== original && (current === selected || current === selecting)) {
          await client.select(original)
        }
      } catch {
        batch.restoreFailed = true
      }
    }

    batch.activeNode = undefined
    batch.cancelled = signal.aborted
    update()
    job.value = undefined
  }
}
