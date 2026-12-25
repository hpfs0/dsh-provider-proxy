/**
 * Pure browser-safe helpers, catalog types, and normalization utilities for the
 * settings page (`src/client.ts`).
 *
 * Kept separate from React rendering and DOM event wiring so `src/client.ts`
 * focuses on UI state and presentation while esbuild still bundles both into the
 * single `lib/client.js` CJS factory.
 */

import {
  DEFAULT_BREAKER_CONFIG,
  PROTOCOLS,
  normalizeBreakerConfig,
  normalizePartialBreakerConfig, // re-exported below
  normalizePoolRoutingPolicy,
  type BreakerConfig,
  type DefaultProxyValue as ProfileValue,
  type PoolRoutingPolicy,
  type Protocol,
  type ProviderProxyRouteValue as RouteValue,
} from './schema-defaults.js'
import type { NodeLeaderboardEntry } from './dashboard.js'

export { DEFAULT_BREAKER_CONFIG, normalizeBreakerConfig, normalizePartialBreakerConfig }
export type { BreakerConfig, NodeLeaderboardEntry, PoolRoutingPolicy, ProfileValue, Protocol, RouteValue }

/** The provider rows we know about, and which of them are actually live. */
export type ProviderRow = { id: string; name: string; live: boolean }

/** How one provider's last proxied request ended, as the Host recorded it. */
export type LastUse = {
  /** When the most recent proxied request BEGAN. */
  startedAt?: number
  /** When the last request that FINISHED ended; paired with `ok`/`code`. */
  at?: number
  ok?: boolean
  code?: string
  fallback?: boolean
  failoverProfileId?: string
  /** Selected node profile ID under non-failover load-balancing (N27). */
  selectedProfileId?: string
  /** Retry attempts consumed by the request that produced this outcome (N29). */
  retries?: number
  /** True when the outcome came from a direct (non-proxied) search call. */
  direct?: boolean
  /** Measured latency in milliseconds for the last completed request. */
  ms?: number
}

export type HeartbeatState = {
  status: 'healthy' | 'unreachable'
  lastCheckAt?: number
  lastSuccessAt?: number
  latencyMs?: number | null
  error?: string
  fails?: number
}

/**
 * Search-traffic classification published by the Host (N24).
 */
export type SearchTraffic = {
  strategy?: string
  profileId?: string
  plan?: 'card' | 'dedicated' | 'direct' | 'blocked'
  reason?: string
  endpoint?: string
  problem?: string
  hits?: number
  proxied?: number
  direct?: number
  failed?: number
  lastAt?: number
  ok?: boolean
  code?: string
}

/** One proxy detected in the Host's environment (see `src/proxy-env.ts`). */
export type DetectedProxy = {
  source: string
  protocol: Protocol
  host: string
  port: number
  hadCredentials: boolean
}

export type CircuitBreakerInfo = {
  nodeKey: string
  state: 'closed' | 'open' | 'half-open'
  consecutiveFailures: number
  windowTotal: number
  windowFailures: number
  errorRatePct: number
  cooldownMs: number
  cooldownRemainingMs: number
  lastError?: string
  hasHealthyStandby?: boolean
}

/** What the Host endpoint publishes: provider rows, hit counts, rejected routes. */
export type Catalog = {
  rows: ProviderRow[]
  publishedRows: ProviderRow[]
  hits: Record<string, number>
  problems: Record<string, string>
  lastUse: Record<string, LastUse>
  heartbeat?: Record<string, HeartbeatState>
  circuitBreakers?: Record<string, CircuitBreakerInfo>
  search?: SearchTraffic
  bypassAll?: boolean
  poolRoutingPolicy?: PoolRoutingPolicy
  nodes?: NodeLeaderboardEntry[]
  environmentProxy?: DetectedProxy | null
  error?: string
  llmAvailable?: boolean
}

export type ViewPrefs = {
  viewMode?: 'card' | 'compact'
  statusFilter?: 'all' | 'proxied' | 'direct' | 'rejected'
  /** Which settings tab was open; the page reopens where the user left it. */
  tab?: 'providers' | 'presets' | 'global' | 'backup'
}

export const CATALOG_PATH = '/dsh-provider-proxy/providers'
export const TEST_PATH = '/dsh-provider-proxy/test'
export const RESERVED_PROVIDER_IDS = new Set(['web-search'])
export const MAX_TEST_URLS = 5

const LATENCY_FAST_MS = 500
const LATENCY_SLOW_MS = 1500
const VIEW_PREFS_KEY = 'dsh-provider-proxy:view'

export const byName = (a: ProviderRow, b: ProviderRow): number => a.name.localeCompare(b.name)

/**
 * The provider rows, read from the Host AND the saved configuration.
 */
export function knownProviders(
  configured: Record<string, RouteValue>,
  published: ProviderRow[],
  allowSavedOrphans = false,
): ProviderRow[] {
  const rows = new Map<string, ProviderRow>()
  const byId = new Map<string, ProviderRow>()
  for (const row of published) {
    byId.set(row.id, row)
    if (row.live) rows.set(row.id, row)
  }
  for (const id of Object.keys(configured)) {
    if (rows.has(id)) continue
    const known = byId.get(id)
    if (known === undefined && !allowSavedOrphans) continue
    rows.set(id, { id, name: known?.name ?? id, live: known?.live === true })
  }
  return [...rows.values()].sort(byName)
}

/**
 * A saved route entry this page has never actually shaped.
 */
export function isPristineDefaultRoute(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false
  const keys = Object.keys(value)
  if (keys.length === 0) return false
  if (!keys.every(key => key === 'enabled' || key === 'useDefault')) return false
  return (value as { enabled?: unknown }).enabled !== true
}

/**
 * Overlay per-entry drafts onto a stored dictionary, ONE FIELD AT A TIME.
 * A `null` draft entry acts as a tombstone hiding the stored entry until saved.
 */
export function overlayDrafts<T extends object>(
  stored: Readonly<Record<string, T | undefined>> | undefined,
  drafts: Readonly<Record<string, Partial<T> | null | undefined>> | undefined,
): Record<string, T> {
  const merged: Record<string, T> = {}
  for (const [id, value] of Object.entries(stored ?? {})) {
    if (value === undefined || drafts?.[id] === null) continue
    merged[id] = { ...value, ...(drafts?.[id] ?? {}) }
  }
  for (const [id, value] of Object.entries(drafts ?? {})) {
    if (value === undefined || value === null || merged[id] !== undefined) continue
    merged[id] = { ...value } as T
  }
  return merged
}

export function latencyColor(ms: unknown): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return 'var(--dsw-alias-label-secondary)'
  if (ms <= LATENCY_FAST_MS) return 'var(--dsw-alias-state-success-primary, #2ea043)'
  if (ms <= LATENCY_SLOW_MS) return 'var(--dsw-alias-state-warn-primary, #d29922)'
  return 'var(--dsw-alias-state-error-primary, #f85149)'
}

/** Normalize the Host's self-check payload into the shape the card renders. */
export function testResultFrom(body: any, strings: Record<string, string>): Record<string, unknown> {
  const ok = body?.ok === true
  return {
    pending: false,
    ok,
    at: Date.now(),
    ms: typeof body?.ms === 'number' && Number.isFinite(body.ms) ? body.ms : undefined,
    ip: typeof body?.exitIp === 'string' && body.exitIp.length > 0 ? body.exitIp : undefined,
    status:
      typeof body?.status === 'number' && Number.isInteger(body.status) ? body.status : undefined,
    target: typeof body?.target === 'string' && body.target.length > 0 ? body.target : undefined,
    targetSource:
      body?.targetSource === 'route' || body?.targetSource === 'upstream'
        ? body.targetSource
        : body?.targetSource === 'testUrl'
          ? 'testUrl'
          : undefined,
    cached: body?.cached === true,
    direct: body?.viaProxy === false,
    error: ok
      ? undefined
      : typeof body?.error === 'string' && body.error.length > 0
        ? body.error
        : strings.testFailed,
  }
}

/** Split `testUrl` the same way the Host does: commas or whitespace. */
export function splitTestUrls(raw: string): string[] {
  return raw
    .split(/[,\s]+/)
    .map(entry => entry.trim())
    .filter(entry => entry.length > 0)
}

export function isAbsoluteHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname.length > 0
  } catch {
    return false
  }
}

/** Hint-only validation for `testUrl`. */
export function testUrlHint(raw: string, t: Record<string, string>): string | undefined {
  const entries = splitTestUrls(raw)
  if (entries.length === 0) return t.testUrlEmptyHint
  const invalid = entries.filter(entry => !isAbsoluteHttpUrl(entry))
  if (invalid.length > 0) return t.testUrlInvalidHint
  if (entries.length > MAX_TEST_URLS) return t.testUrlTooManyHint
  return undefined
}

export function targetSourceSuffix(
  result: { targetSource?: unknown },
  t: Record<string, string>,
): string {
  switch (result.targetSource) {
    case 'route':
      return t.targetSourceRoute
    case 'upstream':
      return t.targetSourceUpstream
    case 'testUrl':
      return t.targetSourceTestUrl
    default:
      return ''
  }
}

/** Remove values and URL credentials from text that will be shown to the user. */
export function redactSensitiveText(text: string, secrets: readonly unknown[] = []): string {
  let safe = text
  for (const secret of secrets) {
    if (typeof secret !== 'string' || secret.length === 0) continue
    safe = safe.split(secret).join('***')
  }
  safe = safe.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, '$1')
  safe = safe.replace(/([?&#])[^\s"'<>]*/g, '$1')
  return safe.length > 500 ? `${safe.slice(0, 500)}…` : safe
}

/** Values that may be echoed by a failed multi-field write (including nested endpoint dictionaries). */
export function secretsFromOps(ops: readonly any[]): string[] {
  const out: string[] = []
  const walk = (value: unknown, key?: string, depth = 0): void => {
    if (depth > 6 || value === null || typeof value !== 'object') {
      if (key === 'password' && typeof value === 'string' && value.length > 0) out.push(value)
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item, undefined, depth + 1)
      return
    }
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'password' && typeof v === 'string' && v.length > 0) out.push(v)
      else if (v !== null && typeof v === 'object') walk(v, k, depth + 1)
    }
  }
  for (const op of ops) {
    const field = op?.path?.[op.path.length - 1]
    if (field === 'password' && typeof op?.value === 'string' && op.value.length > 0) {
      out.push(op.value)
    } else {
      walk(op?.value)
    }
  }
  return out
}

/** A coarse "how long ago", for the last-use line. */
export function relativeTime(at: number, t: Record<string, string>): string {
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000))
  if (seconds < 60) return t.justNow
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}${t.minutesAgo}`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}${t.hoursAgo}`
  return `${Math.floor(hours / 24)}${t.daysAgo}`
}

/** Read the Host's search-traffic classification (N24). */
export function normalizeSearchTraffic(raw: unknown): SearchTraffic | undefined {
  if (raw === null || raw === undefined || typeof raw !== 'object') return undefined
  const value = raw as Record<string, unknown>
  const out: SearchTraffic = {}
  if (typeof value.strategy === 'string' && value.strategy.length > 0) out.strategy = value.strategy
  if (typeof value.profileId === 'string' && value.profileId.length > 0) out.profileId = value.profileId
  if (
    value.plan === 'card' ||
    value.plan === 'dedicated' ||
    value.plan === 'direct' ||
    value.plan === 'blocked'
  ) {
    out.plan = value.plan
  }
  if (typeof value.reason === 'string' && value.reason.length > 0) out.reason = value.reason
  if (typeof value.endpoint === 'string' && value.endpoint.length > 0) out.endpoint = value.endpoint
  if (typeof value.problem === 'string' && value.problem.length > 0) out.problem = value.problem
  for (const key of ['hits', 'proxied', 'direct', 'failed'] as const) {
    const count = value[key]
    if (typeof count === 'number' && Number.isFinite(count) && count >= 0) out[key] = Math.floor(count)
  }
  if (typeof value.lastAt === 'number' && Number.isFinite(value.lastAt)) out.lastAt = value.lastAt
  if (typeof value.ok === 'boolean') out.ok = value.ok
  if (typeof value.code === 'string' && value.code.length > 0) out.code = value.code
  return out
}

/** Read the Host's provider catalogue. Same-origin, so no token is needed. */
export async function fetchCatalog(): Promise<Catalog> {
  const response = await globalThis.fetch(CATALOG_PATH, { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`Host answered ${response.status}`)
  const body = await response.json()
  const list = Array.isArray(body?.providers) ? body.providers : []
  const rows = list
    .filter((row: any) => typeof row?.id === 'string' && row.id.length > 0)
    .map((row: any) => ({
      id: row.id,
      name: typeof row.name === 'string' && row.name.length > 0 ? row.name : row.id,
      live: row.live === true,
    }))
  const hits: Record<string, number> = {}
  const published = body?.hits
  if (published !== null && typeof published === 'object') {
    for (const [id, count] of Object.entries(published)) {
      if (typeof count === 'number' && Number.isFinite(count)) hits[id] = count
    }
  }
  const problems: Record<string, string> = {}
  const rejected = body?.problems
  if (rejected !== null && typeof rejected === 'object') {
    for (const [id, message] of Object.entries(rejected)) {
      if (typeof message === 'string' && message.length > 0) problems[id] = message
    }
  }
  const lastUse: Record<string, LastUse> = {}
  const publishedLastUse = body?.lastUse
  if (publishedLastUse !== null && typeof publishedLastUse === 'object') {
    for (const [id, raw] of Object.entries(publishedLastUse)) {
      const entry = raw as LastUse | undefined
      if (entry === null || typeof entry !== 'object') continue
      const at = typeof entry.at === 'number' && Number.isFinite(entry.at) ? entry.at : undefined
      const startedAt =
        typeof entry.startedAt === 'number' && Number.isFinite(entry.startedAt)
          ? entry.startedAt
          : undefined
      if (at === undefined && startedAt === undefined) continue
      lastUse[id] = {
        ...(startedAt === undefined ? {} : { startedAt }),
        ...(at === undefined ? {} : { at }),
        ...(typeof entry.ok === 'boolean' ? { ok: entry.ok } : {}),
        ...(typeof entry.code === 'string' && entry.code.length > 0 ? { code: entry.code } : {}),
        ...(entry.fallback === true ? { fallback: true } : {}),
        ...(typeof entry.failoverProfileId === 'string' && entry.failoverProfileId.length > 0
          ? { failoverProfileId: entry.failoverProfileId }
          : {}),
        ...(typeof entry.selectedProfileId === 'string' && entry.selectedProfileId.length > 0
          ? { selectedProfileId: entry.selectedProfileId }
          : {}),
        ...(typeof entry.retries === 'number' && Number.isFinite(entry.retries) && entry.retries > 0
          ? { retries: Math.floor(entry.retries) }
          : {}),
        ...(entry.direct === true ? { direct: true } : {}),
        ...(typeof entry.ms === 'number' && Number.isFinite(entry.ms) && entry.ms > 0
          ? { ms: Math.round(entry.ms) }
          : {}),
      }
    }
  }
  const environmentProxy = ((): DetectedProxy | null => {
    const raw = (body?.environment as { proxy?: unknown } | undefined)?.proxy
    if (raw === null || typeof raw !== 'object') return null
    const candidate = raw as Record<string, unknown>
    const protocol = candidate.protocol
    if (protocol !== 'http' && protocol !== 'https' && protocol !== 'socks5') return null
    if (typeof candidate.host !== 'string' || candidate.host.length === 0) return null
    const port = candidate.port
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return null
    return {
      source: typeof candidate.source === 'string' ? candidate.source : 'environment',
      protocol,
      host: candidate.host,
      port,
      hadCredentials: candidate.hadCredentials === true,
    }
  })()
  const heartbeat: Record<string, HeartbeatState> = {}
  const publishedHeartbeat = body?.heartbeat
  if (publishedHeartbeat !== null && typeof publishedHeartbeat === 'object') {
    for (const [id, raw] of Object.entries(publishedHeartbeat)) {
      const entry = raw as any
      if (entry && (entry.status === 'healthy' || entry.status === 'unreachable')) {
        heartbeat[id] = {
          status: entry.status,
          lastCheckAt: typeof entry.lastCheckAt === 'number' ? entry.lastCheckAt : undefined,
          lastSuccessAt: typeof entry.lastSuccessAt === 'number' ? entry.lastSuccessAt : undefined,
          latencyMs: typeof entry.latencyMs === 'number' ? entry.latencyMs : null,
          error: typeof entry.error === 'string' ? entry.error : undefined,
          fails: typeof entry.fails === 'number' ? entry.fails : 0,
        }
      }
    }
  }
  const circuitBreakers: Record<string, CircuitBreakerInfo> = {}
  const publishedBreakers = body?.circuitBreakers
  if (publishedBreakers !== null && typeof publishedBreakers === 'object') {
    for (const [id, raw] of Object.entries(publishedBreakers)) {
      const entry = raw as any
      if (
        entry &&
        (entry.state === 'closed' || entry.state === 'open' || entry.state === 'half-open')
      ) {
        circuitBreakers[id] = {
          nodeKey: typeof entry.nodeKey === 'string' ? entry.nodeKey : id,
          state: entry.state,
          consecutiveFailures: typeof entry.consecutiveFailures === 'number' ? entry.consecutiveFailures : 0,
          windowTotal: typeof entry.windowTotal === 'number' ? entry.windowTotal : 0,
          windowFailures: typeof entry.windowFailures === 'number' ? entry.windowFailures : 0,
          errorRatePct: typeof entry.errorRatePct === 'number' ? entry.errorRatePct : 0,
          cooldownMs: typeof entry.cooldownMs === 'number' ? entry.cooldownMs : 30_000,
          cooldownRemainingMs: typeof entry.cooldownRemainingMs === 'number' ? entry.cooldownRemainingMs : 0,
          ...(typeof entry.lastError === 'string' ? { lastError: entry.lastError } : {}),
          ...(entry.hasHealthyStandby === true ? { hasHealthyStandby: true } : {}),
        }
      }
    }
  }
  const bypassAll = body?.bypassAll === true
  const poolRoutingPolicy = normalizePoolRoutingPolicy(body?.poolRoutingPolicy)
  const nodes: NodeLeaderboardEntry[] = Array.isArray(body?.nodes)
    ? body.nodes.filter((n: any) => n && typeof n.id === 'string' && typeof n.proxyOrigin === 'string')
    : []
  const llmAvailable = body?.llmAvailable === true
  const search = normalizeSearchTraffic(body?.search)
  return {
    rows,
    publishedRows: rows,
    hits,
    problems,
    lastUse,
    heartbeat,
    circuitBreakers,
    ...(search === undefined ? {} : { search }),
    environmentProxy,
    bypassAll,
    poolRoutingPolicy,
    nodes,
    llmAvailable,
  }
}

export function view(route: Partial<RouteValue> | undefined): RouteValue {
  const breaker = normalizePartialBreakerConfig(route?.breaker)
  return {
    enabled: route?.enabled === true,
    profileId: typeof route?.profileId === 'string' ? route.profileId : '',
    useDefault: route?.useDefault === true,
    protocol: PROTOCOLS.includes(route?.protocol as Protocol) ? (route!.protocol as Protocol) : 'http',
    host: route?.host ?? '',
    port: route?.port ?? 0,
    username: route?.username ?? '',
    password: route?.password ?? '',
    proxyTls: route?.proxyTls === true,
    proxyTlsRejectUnauthorized: route?.proxyTlsRejectUnauthorized !== false,
    onlyHosts: route?.onlyHosts ?? '',
    bypassHosts: route?.bypassHosts ?? '',
    testTarget: route?.testTarget ?? '',
    backupProfileIds: Array.isArray(route?.backupProfileIds) ? [...route!.backupProfileIds] : [],
    enableProxyFailover: route?.enableProxyFailover === true,
    ...(breaker !== undefined ? { breaker } : {}),
  }
}

/** Schema defaults for one preset, so a half-filled one still renders. */
export function profileView(profile: Partial<ProfileValue> | undefined): ProfileValue {
  const breaker = normalizePartialBreakerConfig(profile?.breaker)
  const result: ProfileValue = {
    protocol: PROTOCOLS.includes(profile?.protocol as Protocol)
      ? (profile!.protocol as Protocol)
      : 'http',
    host: typeof profile?.host === 'string' ? profile.host : '',
    port: typeof profile?.port === 'number' ? profile.port : 0,
    username: typeof profile?.username === 'string' ? profile.username : '',
    password: typeof profile?.password === 'string' ? profile.password : '',
    proxyTls: profile?.proxyTls === true,
    proxyTlsRejectUnauthorized: profile?.proxyTlsRejectUnauthorized !== false,
    backupProfileIds: Array.isArray(profile?.backupProfileIds) ? [...profile!.backupProfileIds] : [],
    enableProxyFailover: profile?.enableProxyFailover === true,
    ...(breaker !== undefined ? { breaker } : {}),
  }
  if (!result.backupProfileIds.length) {
    delete (result as any).backupProfileIds
  }
  if (!result.enableProxyFailover) {
    delete (result as any).enableProxyFailover
  }
  return result
}

function unbracket(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
}

function explicitPortOf(text: string): number {
  const authority = text.slice(text.indexOf('://') + 3).split(/[/?#]/, 1)[0]
  const hostPort = authority.slice(authority.lastIndexOf('@') + 1)
  const match = /^\[[^\]]+\]:(\d+)$/.exec(hostPort) ?? /^[^:]+:(\d+)$/.exec(hostPort)
  if (match === null) return 0
  const port = Number.parseInt(match[1], 10)
  return Number.isNaN(port) ? 0 : port
}

/** Split a pasted full proxy URL into route fields, or `undefined` when not one. */
export function splitProxyUrl(text: string): Partial<RouteValue> | undefined {
  const trimmed = text.trim()
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return undefined
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return undefined
  }
  const scheme = url.protocol.slice(0, -1).toLowerCase()
  let protocol: Protocol | undefined
  let proxyTls = false
  if (scheme === 'socks' || scheme === 'socks5') {
    protocol = 'socks5'
  } else if (scheme === 'socks5s' || scheme === 'socks5+tls') {
    protocol = 'socks5'
    proxyTls = true
  } else if (scheme === 'http' || scheme === 'https') {
    protocol = scheme
  }
  if (protocol === undefined || !PROTOCOLS.includes(protocol)) return undefined
  if (url.hostname.length === 0) return undefined
  const decode = (value: string): string => {
    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }
  const parsedPort = url.port.length > 0
    ? Number.parseInt(url.port, 10)
    : explicitPortOf(trimmed)
  return {
    protocol,
    host: unbracket(url.hostname),
    port: Number.isNaN(parsedPort) ? 0 : parsedPort,
    username: decode(url.username),
    password: decode(url.password),
    proxyTls,
  }
}

/** Stored preferences, or `{}` when storage is missing or unreadable. */
export function readViewPrefs(): ViewPrefs {
  try {
    const raw = globalThis.localStorage?.getItem(VIEW_PREFS_KEY)
    if (typeof raw !== 'string' || raw.length === 0) return {}
    const parsed = JSON.parse(raw) as ViewPrefs
    if (parsed === null || typeof parsed !== 'object') return {}
    const out: ViewPrefs = {}
    if (parsed.viewMode === 'card' || parsed.viewMode === 'compact') out.viewMode = parsed.viewMode
    if (
      parsed.statusFilter === 'all' ||
      parsed.statusFilter === 'proxied' ||
      parsed.statusFilter === 'direct' ||
      parsed.statusFilter === 'rejected'
    ) {
      out.statusFilter = parsed.statusFilter
    }
    if (
      parsed.tab === 'providers' ||
      parsed.tab === 'presets' ||
      parsed.tab === 'global' ||
      parsed.tab === 'backup'
    ) {
      out.tab = parsed.tab
    }
    return out
  } catch {
    return {}
  }
}

/** Persist one preference, merging with what is already stored. */
export function writeViewPrefs(patch: ViewPrefs): void {
  try {
    const next = { ...readViewPrefs(), ...patch }
    globalThis.localStorage?.setItem(VIEW_PREFS_KEY, JSON.stringify(next))
  } catch {
    // A view preference that cannot be saved must never break the page.
  }
}
