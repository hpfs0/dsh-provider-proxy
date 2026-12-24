/**
 * Dynamic latency-aware routing and smooth weighted round-robin (N27).
 *
 * Pure TypeScript logic with zero external dependencies so both the Host
 * (`fetch-router.ts`, `index.ts`) and tests share one implementation.
 *
 * - EWMA RTT tracking: RTT_new = alpha * RTT_measured + (1 - alpha) * RTT_prev (alpha = 0.2).
 * - Routing policies:
 *   - `priority`: strict active-standby priority order.
 *   - `lowest-latency`: unmeasured healthy nodes explored once first, then lowest EWMA RTT.
 *   - `round-robin`: smooth weighted round-robin (Nginx SWRR) over healthy nodes.
 */

import type { PoolRoutingPolicy } from './schema-defaults.js'

export const EWMA_ALPHA = 0.2

export interface NodeLatencyStats {
  nodeKey: string
  ewmaMs: number | null
  lastLatencyMs: number | null
  samples: number
  hits: number
  successes: number
  failures: number
  consecutiveFailures: number
  lastUpdatedAt?: number
}

export interface SelectableNode {
  nodeKey: string
  isHealthy: boolean
}

export interface LatencyTracker {
  recordSuccess(nodeKey: string, latencyMs: number, now?: number, countHit?: boolean): NodeLatencyStats
  recordFailure(nodeKey: string, now?: number, countHit?: boolean): NodeLatencyStats
  recordHit(nodeKey: string): void
  resetHits(): void
  deleteStats(nodeKey: string): void
  snapshot(nodeKey: string): NodeLatencyStats | undefined
  allSnapshots(): NodeLatencyStats[]
  selectCandidates<T extends SelectableNode>(
    policy: PoolRoutingPolicy,
    poolKey: string,
    candidates: readonly T[],
  ): T[]
}

/**
 * Compute updated EWMA RTT (alpha = 0.2 by default).
 * First valid measurement seeds the EWMA directly.
 */
export function updateEwmaRtt(
  prevMs: number | null | undefined,
  measuredMs: number,
  alpha = EWMA_ALPHA,
): number {
  if (!Number.isFinite(measuredMs) || measuredMs < 0) {
    return typeof prevMs === 'number' && Number.isFinite(prevMs) && prevMs >= 0 ? prevMs : 0
  }
  if (prevMs === null || prevMs === undefined || !Number.isFinite(prevMs) || prevMs < 0) {
    return measuredMs
  }
  return alpha * measuredMs + (1 - alpha) * prevMs
}

function emptyStats(nodeKey: string): NodeLatencyStats {
  return {
    nodeKey,
    ewmaMs: null,
    lastLatencyMs: null,
    samples: 0,
    hits: 0,
    successes: 0,
    failures: 0,
    consecutiveFailures: 0,
  }
}

/**
 * Derive a small integer weight (1..4) for smooth weighted round-robin from
 * recent reliability and latency tiers so minor localhost jitter stays balanced
 * while degraded/slow nodes receive proportionally less traffic.
 */
function nodeWeight(stats: NodeLatencyStats | undefined): number {
  if (!stats) return 4
  let baseWeight = 4
  if (stats.ewmaMs !== null) {
    if (stats.ewmaMs > 1500) baseWeight = 1
    else if (stats.ewmaMs > 500) baseWeight = 2
  }
  if (stats.consecutiveFailures > 0) {
    return Math.max(1, baseWeight - stats.consecutiveFailures)
  }
  return baseWeight
}

/** Create a mutable latency and SWRR routing tracker. */
export function createLatencyTracker(): LatencyTracker {
  const statsMap = new Map<string, NodeLatencyStats>()
  const swrrWeights = new Map<string, Map<string, number>>()

  const ensure = (nodeKey: string): NodeLatencyStats => {
    let entry = statsMap.get(nodeKey)
    if (!entry) {
      entry = emptyStats(nodeKey)
      statsMap.set(nodeKey, entry)
    }
    return entry
  }

  return {
    recordSuccess(nodeKey, latencyMs, now = Date.now(), countHit = true) {
      const entry = ensure(nodeKey)
      const validMs = Number.isFinite(latencyMs) && latencyMs >= 0 ? latencyMs : 0
      entry.ewmaMs = updateEwmaRtt(entry.ewmaMs, validMs)
      entry.lastLatencyMs = Math.round(validMs)
      entry.samples += 1
      entry.successes += 1
      entry.consecutiveFailures = 0
      entry.lastUpdatedAt = now
      if (countHit) entry.hits += 1
      return { ...entry }
    },

    recordFailure(nodeKey, now = Date.now(), countHit = true) {
      const entry = ensure(nodeKey)
      entry.failures += 1
      entry.consecutiveFailures += 1
      entry.lastUpdatedAt = now
      if (countHit) entry.hits += 1
      return { ...entry }
    },

    recordHit(nodeKey) {
      const entry = ensure(nodeKey)
      entry.hits += 1
    },

    resetHits() {
      for (const entry of statsMap.values()) {
        entry.hits = 0
      }
    },

    deleteStats(nodeKey) {
      statsMap.delete(nodeKey)
      // Also drop orphan SWRR pool states that reference this node and have no
      // healthy members left (or clean the member from every pool state).
      for (const [poolKey, poolState] of swrrWeights) {
        poolState.delete(nodeKey)
        if (poolState.size === 0) swrrWeights.delete(poolKey)
      }
    },

    snapshot(nodeKey) {
      const entry = statsMap.get(nodeKey)
      return entry ? { ...entry } : undefined
    },

    allSnapshots() {
      return [...statsMap.values()].map(entry => ({ ...entry }))
    },

    selectCandidates<T extends SelectableNode>(
      policy: PoolRoutingPolicy,
      poolKey: string,
      candidates: readonly T[],
    ): T[] {
      const healthy: T[] = []
      const unhealthy: T[] = []
      for (const candidate of candidates) {
        if (candidate.isHealthy) healthy.push(candidate)
        else unhealthy.push(candidate)
      }
      if (healthy.length <= 1 || policy === 'priority') {
        return [...healthy, ...unhealthy]
      }

      if (policy === 'lowest-latency') {
        const indexed = healthy.map((item, idx) => {
          const stats = statsMap.get(item.nodeKey)
          return {
            item,
            idx,
            ewmaMs: stats?.ewmaMs ?? null,
            consecutiveFailures: stats?.consecutiveFailures ?? 0,
          }
        })
        indexed.sort((a, b) => {
          const aUnmeasuredClean = a.ewmaMs === null && a.consecutiveFailures === 0
          const bUnmeasuredClean = b.ewmaMs === null && b.consecutiveFailures === 0
          // Explore unmeasured clean nodes once so every node gets an initial RTT sample,
          // but do not let an unmeasured node that is already failing steal traffic from measured nodes.
          if (aUnmeasuredClean && bUnmeasuredClean) return a.idx - b.idx
          if (aUnmeasuredClean) return -1
          if (bUnmeasuredClean) return 1
          if (a.ewmaMs !== null && b.ewmaMs === null) return -1
          if (a.ewmaMs === null && b.ewmaMs !== null) return 1
          if (a.ewmaMs === null && b.ewmaMs === null) {
            if (a.consecutiveFailures !== b.consecutiveFailures) {
              return a.consecutiveFailures - b.consecutiveFailures
            }
            return a.idx - b.idx
          }
          const aScore = a.ewmaMs! + a.consecutiveFailures * 500
          const bScore = b.ewmaMs! + b.consecutiveFailures * 500
          if (aScore !== bScore) return aScore - bScore
          if (a.ewmaMs !== b.ewmaMs) return a.ewmaMs! - b.ewmaMs!
          return a.idx - b.idx
        })
        return [...indexed.map(x => x.item), ...unhealthy]
      }

      // Smooth Weighted Round-Robin (Nginx SWRR)
      let poolState = swrrWeights.get(poolKey)
      if (!poolState) {
        poolState = new Map<string, number>()
        swrrWeights.set(poolKey, poolState)
      }
      const activeKeys = new Set(healthy.map(node => node.nodeKey))
      for (const staleKey of poolState.keys()) {
        if (!activeKeys.has(staleKey)) poolState.delete(staleKey)
      }
      let totalWeight = 0
      let bestIndex = 0
      let bestWeight = -Infinity
      for (let i = 0; i < healthy.length; i++) {
        const node = healthy[i]
        const w = nodeWeight(statsMap.get(node.nodeKey))
        totalWeight += w
        const nextCurrent = (poolState.get(node.nodeKey) ?? 0) + w
        poolState.set(node.nodeKey, nextCurrent)
        if (nextCurrent > bestWeight) {
          bestWeight = nextCurrent
          bestIndex = i
        }
      }
      const bestNode = healthy[bestIndex]
      poolState.set(bestNode.nodeKey, (poolState.get(bestNode.nodeKey) ?? 0) - totalWeight)
      const restHealthy = healthy.filter((_, i) => i !== bestIndex)
      return [bestNode, ...restHealthy, ...unhealthy]
    },
  }
}
