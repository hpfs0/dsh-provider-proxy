/**
 * Per-endpoint Circuit Breaker state machine for avalanche protection (N28).
 *
 * Pure TypeScript logic with zero external dependencies and injectable clock
 * (`now`) for deterministic cooldown testing.
 *
 * States:
 * - `closed`: normal forwarding; tracks consecutive failures and sliding window error rate.
 * - `open`: trips when consecutive failures >= threshold (default 5) OR
 *   sliding window samples >= sampleSize (default 6) with error rate > errorRatePct (default 50%).
 *   Fast-fails without issuing outbound TCP/TLS requests until cooldownMs (default 30s) elapses.
 * - `half-open`: after cooldownMs, admits 1 single probe request; success resets to `closed`,
 *   failure resets cooldown and returns to `open`.
 */

import { normalizeBreakerConfig, type BreakerConfig } from './schema-defaults.js'

export type CircuitBreakerState = 'closed' | 'open' | 'half-open'

export interface CircuitBreakerSnapshot {
  nodeKey: string
  state: CircuitBreakerState
  consecutiveFailures: number
  windowTotal: number
  windowFailures: number
  errorRatePct: number
  openedAt?: number
  cooldownMs: number
  cooldownRemainingMs: number
  lastError?: string
  hasHealthyStandby?: boolean
}

export interface CircuitBreakerEvent {
  nodeKey: string
  previousState: CircuitBreakerState
  state: CircuitBreakerState
  at: number
  cooldownMs: number
  consecutiveFailures: number
  errorRatePct: number
  lastError?: string
}

export class CircuitBreakerOpenError extends Error {
  readonly code = 'CIRCUIT_OPEN'
  readonly nodeKey: string
  readonly cooldownRemainingMs: number

  constructor(nodeKey: string, cooldownRemainingMs: number) {
    const seconds = Math.max(1, Math.ceil(cooldownRemainingMs / 1000))
    super(
      cooldownRemainingMs > 0
        ? `dsh-provider-proxy: 代理节点已熔断（冷却中 ${seconds}s）`
        : 'dsh-provider-proxy: 代理节点已熔断（半开探测占用中）',
    )
    this.name = 'CircuitBreakerOpenError'
    this.nodeKey = nodeKey
    this.cooldownRemainingMs = cooldownRemainingMs
  }
}

export function isCircuitBreakerOpenError(error: unknown): error is CircuitBreakerOpenError {
  return (
    error instanceof CircuitBreakerOpenError ||
    (error !== null &&
      typeof error === 'object' &&
      (error as { code?: unknown }).code === 'CIRCUIT_OPEN')
  )
}

interface BreakerRecord {
  state: CircuitBreakerState
  consecutiveFailures: number
  /** Recent outcomes (`true` = ok, `false` = fail) in chronological order. */
  window: boolean[]
  openedAt?: number
  probeInFlight: boolean
  lastError?: string
}

export interface CircuitBreakerRegistry {
  peekState(nodeKey: string, config?: Partial<BreakerConfig>): CircuitBreakerState
  allowRequest(
    nodeKey: string,
    config?: Partial<BreakerConfig>,
  ): {
    allowed: boolean
    isProbe: boolean
    state: CircuitBreakerState
    cooldownRemainingMs: number
  }
  recordSuccess(nodeKey: string, config?: Partial<BreakerConfig>): CircuitBreakerSnapshot
  recordFailure(
    nodeKey: string,
    config?: Partial<BreakerConfig>,
    errorCode?: string,
  ): CircuitBreakerSnapshot
  releaseProbe(nodeKey: string): void
  snapshot(nodeKey: string, config?: Partial<BreakerConfig>): CircuitBreakerSnapshot
  allSnapshots(config?: Partial<BreakerConfig>): CircuitBreakerSnapshot[]
  reset(nodeKey?: string): void
}

export interface CircuitBreakerOptions {
  now?: () => number
  onStateChange?: (event: CircuitBreakerEvent) => void
}

export function createCircuitBreakerRegistry(
  options: CircuitBreakerOptions = {},
): CircuitBreakerRegistry {
  const nowFn = options.now ?? (() => Date.now())
  const records = new Map<string, BreakerRecord>()

  const ensure = (nodeKey: string): BreakerRecord => {
    let rec = records.get(nodeKey)
    if (!rec) {
      rec = {
        state: 'closed',
        consecutiveFailures: 0,
        window: [],
        probeInFlight: false,
      }
      records.set(nodeKey, rec)
    }
    return rec
  }

  const toSnapshot = (
    nodeKey: string,
    rec: BreakerRecord,
    config?: Partial<BreakerConfig>,
  ): CircuitBreakerSnapshot => {
    const cfg = normalizeBreakerConfig(config)
    const now = nowFn()
    let effectiveState = rec.state
    let remaining = 0
    if (rec.state === 'open' && typeof rec.openedAt === 'number') {
      const elapsed = Math.max(0, now - rec.openedAt)
      if (elapsed < cfg.cooldownMs) {
        remaining = cfg.cooldownMs - elapsed
      } else {
        effectiveState = 'half-open'
      }
    }
    const windowTotal = rec.window.length
    const windowFailures = rec.window.reduce((acc, ok) => (ok ? acc : acc + 1), 0)
    const errorRatePct =
      windowTotal > 0 ? Math.round((windowFailures / windowTotal) * 1000) / 10 : 0
    return {
      nodeKey,
      state: effectiveState,
      consecutiveFailures: rec.consecutiveFailures,
      windowTotal,
      windowFailures,
      errorRatePct,
      ...(typeof rec.openedAt === 'number' ? { openedAt: rec.openedAt } : {}),
      cooldownMs: cfg.cooldownMs,
      cooldownRemainingMs: remaining,
      ...(rec.lastError !== undefined ? { lastError: rec.lastError } : {}),
    }
  }

  const emitTransition = (
    nodeKey: string,
    previousState: CircuitBreakerState,
    rec: BreakerRecord,
    cfg: BreakerConfig,
    at: number,
  ): void => {
    if (previousState === rec.state || !options.onStateChange) return
    const windowTotal = rec.window.length
    const windowFailures = rec.window.reduce((acc, ok) => (ok ? acc : acc + 1), 0)
    const errorRatePct =
      windowTotal > 0 ? Math.round((windowFailures / windowTotal) * 1000) / 10 : 0
    try {
      options.onStateChange({
        nodeKey,
        previousState,
        state: rec.state,
        at,
        cooldownMs: cfg.cooldownMs,
        consecutiveFailures: rec.consecutiveFailures,
        errorRatePct,
        ...(rec.lastError !== undefined ? { lastError: rec.lastError } : {}),
      })
    } catch {
      // Listener errors must never crash routing.
    }
  }

  return {
    peekState(nodeKey, config) {
      const rec = records.get(nodeKey)
      if (!rec) return 'closed'
      return toSnapshot(nodeKey, rec, config).state
    },

    allowRequest(nodeKey, config) {
      const cfg = normalizeBreakerConfig(config)
      const rec = ensure(nodeKey)
      const now = nowFn()

      if (rec.state === 'closed') {
        return { allowed: true, isProbe: false, state: 'closed', cooldownRemainingMs: 0 }
      }

      if (rec.state === 'open') {
        const openedAt = rec.openedAt ?? now
        const elapsed = Math.max(0, now - openedAt)
        if (elapsed < cfg.cooldownMs) {
          return {
            allowed: false,
            isProbe: false,
            state: 'open',
            cooldownRemainingMs: cfg.cooldownMs - elapsed,
          }
        }
        const prev = rec.state
        rec.state = 'half-open'
        rec.probeInFlight = true
        emitTransition(nodeKey, prev, rec, cfg, now)
        return { allowed: true, isProbe: true, state: 'half-open', cooldownRemainingMs: 0 }
      }

      // half-open: only 1 concurrent probe request is admitted
      if (rec.probeInFlight) {
        return { allowed: false, isProbe: false, state: 'half-open', cooldownRemainingMs: 0 }
      }
      rec.probeInFlight = true
      return { allowed: true, isProbe: true, state: 'half-open', cooldownRemainingMs: 0 }
    },

    recordSuccess(nodeKey, config) {
      const cfg = normalizeBreakerConfig(config)
      const rec = ensure(nodeKey)
      const now = nowFn()
      const prev = rec.state

      if (rec.state === 'half-open' || rec.state === 'open') {
        rec.state = 'closed'
        rec.consecutiveFailures = 0
        rec.window = []
        rec.openedAt = undefined
        rec.probeInFlight = false
        rec.lastError = undefined
        emitTransition(nodeKey, prev, rec, cfg, now)
        return toSnapshot(nodeKey, rec, cfg)
      }

      rec.consecutiveFailures = 0
      rec.probeInFlight = false
      rec.window.push(true)
      while (rec.window.length > cfg.sampleSize) rec.window.shift()
      return toSnapshot(nodeKey, rec, cfg)
    },

    recordFailure(nodeKey, config, errorCode) {
      const cfg = normalizeBreakerConfig(config)
      const rec = ensure(nodeKey)
      const now = nowFn()
      const prev = rec.state

      if (errorCode !== undefined) rec.lastError = errorCode

      if (rec.state === 'half-open') {
        rec.state = 'open'
        rec.openedAt = now
        rec.probeInFlight = false
        rec.consecutiveFailures += 1
        emitTransition(nodeKey, prev, rec, cfg, now)
        return toSnapshot(nodeKey, rec, cfg)
      }

      if (rec.state === 'open') {
        rec.probeInFlight = false
        return toSnapshot(nodeKey, rec, cfg)
      }

      rec.consecutiveFailures += 1
      rec.window.push(false)
      while (rec.window.length > cfg.sampleSize) rec.window.shift()

      const windowFailures = rec.window.reduce((acc, ok) => (ok ? acc : acc + 1), 0)
      const errorRate = rec.window.length > 0 ? (windowFailures / rec.window.length) * 100 : 0
      const trippedByConsecutive = rec.consecutiveFailures >= cfg.threshold
      const trippedByErrorRate =
        rec.window.length >= cfg.sampleSize && errorRate > cfg.errorRatePct

      if (trippedByConsecutive || trippedByErrorRate) {
        rec.state = 'open'
        rec.openedAt = now
        rec.probeInFlight = false
        emitTransition(nodeKey, prev, rec, cfg, now)
      }
      return toSnapshot(nodeKey, rec, cfg)
    },

    releaseProbe(nodeKey) {
      const rec = records.get(nodeKey)
      if (rec && rec.state === 'half-open') {
        rec.probeInFlight = false
      }
    },

    snapshot(nodeKey, config) {
      const rec = records.get(nodeKey)
      if (!rec) {
        const cfg = normalizeBreakerConfig(config)
        return {
          nodeKey,
          state: 'closed',
          consecutiveFailures: 0,
          windowTotal: 0,
          windowFailures: 0,
          errorRatePct: 0,
          cooldownMs: cfg.cooldownMs,
          cooldownRemainingMs: 0,
        }
      }
      return toSnapshot(nodeKey, rec, config)
    },

    allSnapshots(config) {
      return [...records.entries()].map(([key, rec]) => toSnapshot(key, rec, config))
    },

    reset(nodeKey) {
      if (nodeKey === undefined) records.clear()
      else records.delete(nodeKey)
    },
  }
}
