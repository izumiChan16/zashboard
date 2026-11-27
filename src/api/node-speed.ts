import { getUrlFromBackend } from '@/helper/utils'
import type { Backend, ClashConnectionRawMessage, Config, Proxy, Rule } from '@/types'
import axios from 'axios'

export const NODE_SPEED_GROUP = 'Zashboard-Download-Test'
export const NODE_SPEED_HOST = 'speed.cloudflare.com'

export const createNodeSpeedClient = (backend: Backend) => {
  // Keep cleanup on the original controller even if the active backend changes.
  const http = axios.create({
    baseURL: getUrlFromBackend(backend),
    headers: backend.password ? { Authorization: `Bearer ${backend.password}` } : undefined,
    timeout: 4000,
  })
  const groupPath = `/proxies/${encodeURIComponent(NODE_SPEED_GROUP)}`

  return {
    config: async (signal?: AbortSignal) => (await http.get<Config>('/configs', { signal })).data,
    rules: async (signal?: AbortSignal) =>
      (await http.get<{ rules: Rule[] }>('/rules', { signal })).data.rules,
    group: async (signal?: AbortSignal) => (await http.get<Proxy>(groupPath, { signal })).data,
    select: async (name: string, signal?: AbortSignal) => {
      await http.put(groupPath, { name }, { signal })
    },
    connections: async (signal?: AbortSignal) =>
      (
        await http.get<{ connections: ClashConnectionRawMessage[] | null }>('/connections', {
          signal,
        })
      ).data.connections ?? [],
    closeConnection: async (id: string) => {
      await http.delete(`/connections/${encodeURIComponent(id)}`)
    },
  }
}

export type NodeSpeedClient = ReturnType<typeof createNodeSpeedClient>
