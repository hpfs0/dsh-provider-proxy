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
