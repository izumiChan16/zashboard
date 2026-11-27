import { NODE_SPEED_HOST } from '@/api/node-speed'

export const NODE_SPEED_BYTE_LIMIT = 1_000_000_000
const SEGMENT_LIMIT = 50_000_000
const STREAM_COUNT = 4
const WARMUP_MS = 2000
const SAMPLE_MS = 6000
const TIMEOUT_MS = 15_000

export type NodeSpeedFailure =
  | 'nodeSpeedRequestFailed'
  | 'nodeSpeedTimeout'
  | 'nodeSpeedLimitReached'
  | 'nodeSpeedRouteUnverified'
  | 'nodeSpeedBusy'
  | 'nodeSpeedUnavailable'
  | 'nodeSpeedRestoreFailed'

export class NodeSpeedError extends Error {
  constructor(readonly reason: NodeSpeedFailure) {
    super(reason)
  }
}

export const measureNodeDownload = async (signal: AbortSignal) => {
  const measurement = new AbortController()
  const downloadSignal = AbortSignal.any([signal, measurement.signal])
  let unrequestedBytes = NODE_SPEED_BYTE_LIMIT
  let sampleStart = Infinity
  let sampleEnd = Infinity
  let sampleTimer: ReturnType<typeof setTimeout> | undefined
  let sampledBytes = 0
  let sampleComplete = false
  let timedOut = false

  const finishSample = () => {
    sampleComplete = true
    measurement.abort()
  }

  const timeout = setTimeout(() => {
    timedOut = true
    measurement.abort()
  }, TIMEOUT_MS)

  const readStream = async () => {
    while (unrequestedBytes > 0 && !downloadSignal.aborted) {
      // Reserve the full response before fetching. Buffered data and warmup share this budget.
      const size = Math.min(SEGMENT_LIMIT, unrequestedBytes)
      unrequestedBytes -= size
      const response = await fetch(`https://${NODE_SPEED_HOST}/__down?bytes=${size}`, {
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal: downloadSignal,
      })

      if (
        !response.ok ||
        !response.body ||
        Number(response.headers.get('content-length')) !== size
      ) {
        throw new NodeSpeedError('nodeSpeedRequestFailed')
      }

      const reader = response.body.getReader()
      let received = 0

      try {
        while (!downloadSignal.aborted) {
          const { done, value } = await reader.read()
          if (done) break
          received += value.byteLength
          const now = performance.now()

          if (!sampleTimer) {
            sampleStart = now + WARMUP_MS
            sampleEnd = sampleStart + SAMPLE_MS
            sampleTimer = setTimeout(finishSample, WARMUP_MS + SAMPLE_MS)
          }

          if (now >= sampleEnd) {
            finishSample()
            break
          }
          if (now >= sampleStart) sampledBytes += value.byteLength
        }
      } finally {
        reader.releaseLock()
      }

      if (!downloadSignal.aborted && received !== size) {
        throw new NodeSpeedError('nodeSpeedRequestFailed')
      }
    }
  }

  const streams = Array.from({ length: STREAM_COUNT }, () => readStream())

  try {
    await Promise.all(streams)
  } catch (error) {
    if (!downloadSignal.aborted) throw error
  } finally {
    clearTimeout(timeout)
    clearTimeout(sampleTimer)
    measurement.abort()
    await Promise.allSettled(streams)
  }

  signal.throwIfAborted()
  if (timedOut) throw new NodeSpeedError('nodeSpeedTimeout')
  if (!sampleComplete) throw new NodeSpeedError('nodeSpeedLimitReached')
  if (!sampledBytes) throw new NodeSpeedError('nodeSpeedRequestFailed')

  return (sampledBytes * 8) / SAMPLE_MS / 1000
}
