/**
 * Shared schema constants, endpoint types, and pure normalizers.
 *
 * Deliberately free of Node.js and `schemastery` imports so both the Host
 * (`src/config.ts`, `src/index.ts`) and browser-bundled modules
 * (`src/backup.ts`, `src/client.ts`) share one source of truth instead of
 * drifting apart through duplicated copies.
 */

/** Supported forward-proxy transports. */
export const PROTOCOLS = ['http', 'https', 'socks5'] as const
export type Protocol = (typeof PROTOCOLS)[number]

/** Built-in self-check echo URL when `testUrl` is empty or omitted. */
export const DEFAULT_TEST_URL = 'https://api.ipify.org?format=json'

export interface ProviderProxyRouteValue {
  enabled: boolean
  profileId: string
  useDefault: boolean
  protocol: Protocol
  host: string
  port: number
  username: string
  password: string
  proxyTls: boolean
  proxyTlsRejectUnauthorized: boolean
  onlyHosts: string
  bypassHosts: string
  testTarget: string
  backupProfileIds: string[]
  enableProxyFailover: boolean
  breaker?: Partial<BreakerConfig>
}

export interface BreakerConfig {
  threshold: number
  cooldownMs: number
  sampleSize: number
  errorRatePct: number
}

export const DEFAULT_BREAKER_CONFIG: BreakerConfig = {
  threshold: 5,
  cooldownMs: 30_000,
  sampleSize: 6,
  errorRatePct: 50,
}

/** Normalize circuit breaker settings with safe bounds (N28). */
export function normalizeBreakerConfig(raw?: Partial<BreakerConfig> | null): BreakerConfig {
  const thresholdRaw = Number(raw?.threshold)
  const threshold =
    Number.isFinite(thresholdRaw) && thresholdRaw >= 1
      ? Math.floor(thresholdRaw)
      : DEFAULT_BREAKER_CONFIG.threshold
  const cooldownRaw = Number(raw?.cooldownMs)
  const cooldownMs =
    Number.isFinite(cooldownRaw) && cooldownRaw >= 0
      ? Math.floor(cooldownRaw)
      : DEFAULT_BREAKER_CONFIG.cooldownMs
  const sampleRaw = Number(raw?.sampleSize)
  const sampleSize =
    Number.isFinite(sampleRaw) && sampleRaw >= 1
      ? Math.floor(sampleRaw)
      : DEFAULT_BREAKER_CONFIG.sampleSize
  const errorRateRaw = Number(raw?.errorRatePct)
  const errorRatePct =
    Number.isFinite(errorRateRaw) && errorRateRaw >= 0 && errorRateRaw <= 100
      ? errorRateRaw
      : DEFAULT_BREAKER_CONFIG.errorRatePct
  return {
    threshold,
    cooldownMs,
    sampleSize,
    errorRatePct,
  }
}

/**
 * Normalize a per-endpoint partial breaker override without filling omitted fields
 * from defaults, so unset fields still inherit from the global `breaker` config.
 */
export function normalizePartialBreakerConfig(
  raw?: Partial<BreakerConfig> | null,
): Partial<BreakerConfig> | undefined {
  if (raw === null || raw === undefined || typeof raw !== 'object') return undefined
  const out: Partial<BreakerConfig> = {}
  if (raw.threshold !== undefined) {
    const thresholdRaw = Number(raw.threshold)
    if (Number.isFinite(thresholdRaw) && thresholdRaw >= 1) {
      out.threshold = Math.floor(thresholdRaw)
    }
  }
  if (raw.cooldownMs !== undefined) {
    const cooldownRaw = Number(raw.cooldownMs)
    if (Number.isFinite(cooldownRaw) && cooldownRaw >= 0) {
      out.cooldownMs = Math.floor(cooldownRaw)
    }
  }
  if (raw.sampleSize !== undefined) {
    const sampleRaw = Number(raw.sampleSize)
    if (Number.isFinite(sampleRaw) && sampleRaw >= 1) {
      out.sampleSize = Math.floor(sampleRaw)
    }
  }
  if (raw.errorRatePct !== undefined) {
    const errorRateRaw = Number(raw.errorRatePct)
    if (Number.isFinite(errorRateRaw) && errorRateRaw >= 0 && errorRateRaw <= 100) {
      out.errorRatePct = errorRateRaw
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** Merge global breaker defaults with an optional per-endpoint partial override. */
export function mergeBreakerConfig(
  base?: Partial<BreakerConfig> | null,
  override?: Partial<BreakerConfig> | null,
): BreakerConfig {
  return normalizeBreakerConfig({ ...(base ?? {}), ...(override ?? {}) })
}

/** The normalized shared endpoint / named preset value. */
export interface DefaultProxyValue {
  protocol: Protocol
  host: string
  port: number
  username: string
  password: string
  proxyTls: boolean
  proxyTlsRejectUnauthorized: boolean
  backupProfileIds: string[]
  enableProxyFailover: boolean
  breaker?: Partial<BreakerConfig>
}

export interface HeartbeatConfig {
  heartbeatEnabled: boolean
  heartbeatInterval: number
  heartbeatConsecutiveFails: number
}

/**
 * Normalize heartbeat configuration.
 * Bounds interval to minimum 10s (default 300s) and consecutive fails to minimum 1 (default 2).
 */
export function normalizeHeartbeatConfig(raw?: Partial<HeartbeatConfig>): HeartbeatConfig {
  const enabled = raw?.heartbeatEnabled === true
  const intervalRaw = Number(raw?.heartbeatInterval)
  const interval = Number.isFinite(intervalRaw) && intervalRaw >= 10 ? Math.floor(intervalRaw) : 300
  const failsRaw = Number(raw?.heartbeatConsecutiveFails)
  const fails = Number.isFinite(failsRaw) && failsRaw >= 1 ? Math.floor(failsRaw) : 2
  return {
    heartbeatEnabled: enabled,
    heartbeatInterval: interval,
    heartbeatConsecutiveFails: fails,
  }
}

/** Normalize `retryAttempts` to an integer in `[0, 3]` (default `0`). */
export function normalizeRetryAttempts(raw: unknown): number {
  const value = Number(raw)
  if (!Number.isInteger(value)) {
    return Number.isFinite(value) ? Math.max(0, Math.min(3, Math.floor(value))) : 0
  }
  return Math.max(0, Math.min(3, value))
}

/** Normalize `retryBackoffBaseMs` to a non-negative integer (default `200`). */
export function normalizeRetryBackoffBaseMs(raw: unknown): number {
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0) return 200
  return Math.floor(value)
}

/** Multi-node proxy pool routing policies (N27). */
export const POOL_ROUTING_POLICIES = ['priority', 'lowest-latency', 'round-robin'] as const
export type PoolRoutingPolicy = (typeof POOL_ROUTING_POLICIES)[number]
export const DEFAULT_POOL_ROUTING_POLICY: PoolRoutingPolicy = 'priority'

/** Normalize `poolRoutingPolicy` to a valid policy (default `'priority'`). */
export function normalizePoolRoutingPolicy(raw: unknown): PoolRoutingPolicy {
  return POOL_ROUTING_POLICIES.includes(raw as PoolRoutingPolicy)
    ? (raw as PoolRoutingPolicy)
    : DEFAULT_POOL_ROUTING_POLICY
}
