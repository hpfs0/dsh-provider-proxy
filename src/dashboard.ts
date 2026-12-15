/**
 * Pure calculation functions for the Dashboard header metrics (N19).
 */

export interface LastUseLike {
  startedAt?: number
  at?: number
  ms?: number
  ok?: boolean
  code?: string
  fallback?: boolean
  direct?: boolean
}

export interface TestResultLike {
  at?: number
  pending?: boolean
  ms?: number
  ok?: boolean
}

export interface ProviderRowLike {
  id: string
  name?: string
  live?: boolean
}

export interface HeartbeatStateLike {
  status: 'healthy' | 'unreachable'
  lastCheckAt?: number
  lastSuccessAt?: number
  latencyMs?: number | null
  error?: string
  fails?: number
}
export interface ConfiguredRouteLike {
  enabled?: boolean
}

const OBSERVABILITY_WINDOW_MS = 24 * 60 * 60 * 1000

function inObservabilityWindow(at: number | undefined, now: number): boolean {
  // Host timestamps (`lastUse.at`, `heartbeat.lastCheckAt`) may sit slightly ahead of
  // the browser's `Date.now()` under cross-machine clock skew, so only the trailing
  // 24-hour cutoff is enforced.
  return typeof at === 'number' && Number.isFinite(at) && at >= now - OBSERVABILITY_WINDOW_MS
}

function isPositiveLatency(ms: unknown): ms is number {
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0
}

function formatRate(rate: number, isZh: boolean): string {
  const rateStr = Number.isInteger(rate) ? String(rate) : rate.toFixed(1)
  return isZh ? `${rateStr}% 成功` : `${rateStr}% Success`
}

function formatLatency(averageMs: number | null): string {
  return averageMs === null ? '- ms' : `${averageMs} ms`
}

export interface ObservabilityMetricsInput {
  now?: number
  isZh?: boolean
  lastUse?: Record<string, LastUseLike | undefined>
  tests?: Record<string, TestResultLike | undefined>
  heartbeat?: Record<string, HeartbeatStateLike | undefined>
}

export interface ObservabilityMetrics {
  rate: number
  formatted: string
  successes: number
  total: number
  averageMs: number | null
  latencyFormatted: string
}

/**
 * Calculate the dashboard success rate and average latency from every
 * completed probe inside the same rolling 24-hour window.
 */
export function calculateObservabilityMetrics(
  input: ObservabilityMetricsInput,
): ObservabilityMetrics {
  const now = input.now ?? Date.now()
  let total = 0
  let successes = 0
  let latencyCount = 0
  let latencyTotal = 0

  const addLatency = (ms: unknown): void => {
    if (!isPositiveLatency(ms)) return
    latencyCount += 1
    latencyTotal += ms
  }

  for (const entry of Object.values(input.lastUse ?? {})) {
    if (!entry || entry.direct === true || !inObservabilityWindow(entry.at, now)) continue
    if (typeof entry.ok === 'boolean') {
      total += 1
      if (entry.ok) successes += 1
    }
    addLatency(entry.ms)
  }

  for (const entry of Object.values(input.tests ?? {})) {
    if (!entry || entry.pending === true || !inObservabilityWindow(entry.at, now)) continue
    if (typeof entry.ok === 'boolean') {
      total += 1
      if (entry.ok) successes += 1
    }
    addLatency(entry.ms)
  }

  for (const entry of Object.values(input.heartbeat ?? {})) {
    if (!entry || !inObservabilityWindow(entry.lastCheckAt, now)) continue
    if (entry.status === 'healthy' || entry.status === 'unreachable') {
      total += 1
      if (entry.status === 'healthy') successes += 1
    }
    addLatency(entry.latencyMs)
  }

  const rate = total === 0 ? 100 : Math.round((successes / total) * 1000) / 10
  const averageMs = latencyCount === 0 ? null : Math.round(latencyTotal / latencyCount)
  return {
    rate,
    formatted: formatRate(rate, input.isZh !== false),
    successes,
    total,
    averageMs,
    latencyFormatted: formatLatency(averageMs),
  }
}

/** Format an integer with thousands commas, e.g. 100,000. */
export function formatNumber(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  return Math.floor(n).toLocaleString('en-US')
}

/**
 * Calculate proxy coverage.
 * `active` is the count of live providers (or all providers if none marked live).
 * `proxied` is the count of configured enabled providers without rejecting problems.
 */
export function calculateCoverage(
  rows: readonly ProviderRowLike[],
  configured: Record<string, ConfiguredRouteLike | undefined>,
  problems: Record<string, string | undefined> = {},
  isZh = true,
): { proxied: number; active: number; formatted: string } {
  const activeCount = rows.filter(r => r.live === true).length || rows.length
  let proxiedCount = 0

  for (const row of rows) {
    const config = configured[row.id]
    const hasProblem = Boolean(problems[row.id])
    if (config?.enabled === true && !hasProblem) {
      proxiedCount += 1
    }
  }

  const formatted = isZh
    ? `${proxiedCount} / ${activeCount} 活跃`
    : `${proxiedCount} / ${activeCount} Active`

  return {
    proxied: proxiedCount,
    active: activeCount,
    formatted,
  }
}

/**
 * Calculate connection success rate based on finished requests in lastUse.
 * If no requests have completed yet, returns 100% idle success rate.
 */
export function calculateSuccessRate(
  lastUse: Record<string, LastUseLike | undefined>,
  isZh = true,
): { rate: number; formatted: string } {
  let total = 0
  let successes = 0

  for (const entry of Object.values(lastUse)) {
    if (!entry) continue
    if (typeof entry.ok === 'boolean') {
      total += 1
      if (entry.ok) successes += 1
    }
  }

  if (total === 0) {
    return {
      rate: 100,
      formatted: isZh ? '100% 成功' : '100% Success',
    }
  }

  const rate = Math.round((successes / total) * 1000) / 10
  return {
    rate,
    formatted: formatRate(rate, isZh),
  }
}

/**
 * Calculate recent average latency across all tested providers.
 */
export function calculateAverageLatency(
  testResults: Record<string, TestResultLike | undefined>,
): { averageMs: number | null; formatted: string } {
  let count = 0
  let totalMs = 0

  for (const result of Object.values(testResults)) {
    if (result && typeof result.ms === 'number' && Number.isFinite(result.ms) && result.ms > 0) {
      count += 1
      totalMs += result.ms
    }
  }

  if (count === 0) {
    return {
      averageMs: null,
      formatted: formatLatency(null),
    }
  }

  const averageMs = Math.round(totalMs / count)
  return {
    averageMs,
    formatted: formatLatency(averageMs),
  }
}

/**
 * Calculate total routed hits across all providers.
 */
export function calculateTotalHits(
  hits: Record<string, number | undefined>,
): { total: number; formatted: string } {
  let total = 0
  for (const count of Object.values(hits)) {
    if (typeof count === 'number' && Number.isFinite(count) && count > 0) {
      total += count
    }
  }
  return {
    total,
    formatted: formatNumber(total),
  }
}

/**
 * Count how many enabled providers are currently marked unreachable by heartbeat monitoring.
 * Returns the count and the unique list of unreachable provider IDs.
 */
export function countUnreachableProviders(
  rows: readonly ProviderRowLike[],
  configured: Record<string, ConfiguredRouteLike | undefined>,
  heartbeat: Record<string, HeartbeatStateLike | undefined> = {},
): { count: number; unreachableIds: string[] } {
  const seen = new Set<string>()
  const unreachableIds: string[] = []
  for (const row of rows) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    const config = configured[row.id]
    if (config?.enabled === true && heartbeat[row.id]?.status === 'unreachable') {
      unreachableIds.push(row.id)
    }
  }
  return {
    count: unreachableIds.length,
    unreachableIds,
  }
}

/** The search half of the split, as the Host publishes it (N24). */
export interface SearchTrafficLike {
  hits?: number
  proxied?: number
  direct?: number
  failed?: number
}

/**
 * Classify forwarded requests as reasoning vs search (N24).
 *
 * The metric it feeds is "requests that crossed a proxy", so the two halves must
 * ADD UP to that total: a search call that went direct is reported separately as
 * `directSearch` instead of being folded into a proxied count it never earned.
 *
 * `proxiedSearch` comes from the reserved route's hit counter rather than from
 * the search payload, because that counter is the same one every other metric
 * already reads; the payload's `direct`/`failed` counts are additive detail.
 */
export function calculateTrafficSplit(
  hits: Record<string, number | undefined>,
  search: SearchTrafficLike | undefined,
  isZh = true,
  searchRowId = 'web-search',
): { total: number; reasoning: number; search: number; directSearch: number; formatted: string } {
  const total = calculateTotalHits(hits).total
  const raw = hits[searchRowId]
  const searchProxied =
    typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0
  const reasoning = Math.max(0, total - searchProxied)
  const rawDirect = search?.direct
  const directSearch =
    typeof rawDirect === 'number' && Number.isFinite(rawDirect) && rawDirect > 0
      ? Math.floor(rawDirect)
      : 0

  const reasoningText = formatNumber(reasoning)
  const searchText = formatNumber(searchProxied)
  const directText = isZh ? `（直连 ${formatNumber(directSearch)}）` : ` (direct ${formatNumber(directSearch)})`
  const formatted = isZh
    ? `推理 ${reasoningText} · 搜索 ${searchText}${directSearch > 0 ? directText : ''}`
    : `Reasoning ${reasoningText} · Search ${searchText}${directSearch > 0 ? directText : ''}`

  return { total, reasoning, search: searchProxied, directSearch, formatted }
}

export type NodeHealthStatus = 'healthy' | 'degraded' | 'unreachable' | 'open' | 'half-open' | 'idle'
export type NodeRecommendation = 'recommended' | 'good' | 'fair' | 'poor' | 'idle'

export interface NodeHealthInput {
  id: string
  label: string
  proxyOrigin: string
  ewmaMs: number | null
  lastLatencyMs?: number | null
  samples?: number
  hits?: number
  successes?: number
  failures?: number
  consecutiveFailures?: number
  status?: NodeHealthStatus
  breakerState?: 'closed' | 'open' | 'half-open'
  cooldownRemainingMs?: number
}

export interface NodeLeaderboardEntry {
  id: string
  label: string
  proxyOrigin: string
  ewmaMs: number | null
  ewmaFormatted: string
  hits: number
  trafficSharePct: number
  trafficShareFormatted: string
  healthScore: number
  recommendation: NodeRecommendation
  status: NodeHealthStatus
  breakerState: 'closed' | 'open' | 'half-open'
  cooldownRemainingMs?: number
}

/**
 * Compute a 0..100 health score and recommendation tier for one proxy node (N27).
 * Combines EWMA latency, error rate, consecutive failures, and breaker/heartbeat state.
 */
export function calculateNodeHealthScore(input: NodeHealthInput): {
  score: number
  recommendation: NodeRecommendation
  status: NodeHealthStatus
} {
  const samples = Math.max(0, Math.floor(input.samples ?? 0))
  const hits = Math.max(0, Math.floor(input.hits ?? 0))
  const successes = Math.max(0, Math.floor(input.successes ?? 0))
  const failures = Math.max(0, Math.floor(input.failures ?? 0))
  const consecutiveFailures = Math.max(0, Math.floor(input.consecutiveFailures ?? 0))
  const breakerState = input.breakerState ?? 'closed'

  if (breakerState === 'open' || input.status === 'open') {
    return { score: 0, recommendation: 'poor', status: 'open' }
  }
  if (input.status === 'unreachable') {
    return { score: 0, recommendation: 'poor', status: 'unreachable' }
  }
  if (breakerState === 'half-open' || input.status === 'half-open') {
    return { score: 45, recommendation: 'fair', status: 'half-open' }
  }
  if (samples === 0 && failures === 0 && hits === 0 && input.ewmaMs === null) {
    return { score: 100, recommendation: 'idle', status: 'idle' }
  }

  let score = 100
  const ewma = input.ewmaMs
  if (typeof ewma === 'number' && Number.isFinite(ewma) && ewma >= 0) {
    if (ewma > 1500) {
      const extra = Math.min(20, ((ewma - 1500) / 1500) * 20)
      score -= 40 + extra
    } else if (ewma > 500) {
      score -= 15 + ((ewma - 500) / 1000) * 25
    } else if (ewma > 200) {
      score -= ((ewma - 200) / 300) * 15
    }
  }

  const totalOutcomes = successes + failures
  if (totalOutcomes > 0) {
    score -= (failures / totalOutcomes) * 35
  }
  score -= Math.min(30, consecutiveFailures * 10)

  const clamped = Math.max(0, Math.min(100, Math.round(score)))
  const degraded =
    input.status === 'degraded' ||
    consecutiveFailures > 0 ||
    (typeof ewma === 'number' && ewma > 1500) ||
    clamped < 65
  const status: NodeHealthStatus = degraded ? 'degraded' : 'healthy'
  const recommendation: NodeRecommendation =
    clamped >= 85 ? 'recommended' : clamped >= 65 ? 'good' : clamped >= 40 ? 'fair' : 'poor'

  return { score: clamped, recommendation, status }
}

function statusSortRank(status: NodeHealthStatus): number {
  switch (status) {
    case 'healthy':
      return 0
    case 'degraded':
      return 1
    case 'half-open':
      return 2
    case 'idle':
      return 3
    case 'unreachable':
      return 4
    case 'open':
      return 5
  }
}

/**
 * Build the sorted Node Health & Latency Leaderboard for the Dashboard (N27).
 */
export function buildNodeLeaderboard(
  nodes: readonly NodeHealthInput[],
  _isZh = true,
): NodeLeaderboardEntry[] {
  let totalHits = 0
  for (const node of nodes) {
    if (typeof node.hits === 'number' && Number.isFinite(node.hits) && node.hits > 0) {
      totalHits += Math.floor(node.hits)
    }
  }

  const entries: NodeLeaderboardEntry[] = nodes.map(node => {
    const hits = typeof node.hits === 'number' && Number.isFinite(node.hits) && node.hits > 0
      ? Math.floor(node.hits)
      : 0
    const trafficSharePct = totalHits > 0 ? Math.round((hits / totalHits) * 1000) / 10 : 0
    const ewmaMs =
      typeof node.ewmaMs === 'number' && Number.isFinite(node.ewmaMs) && node.ewmaMs >= 0
        ? Math.round(node.ewmaMs * 10) / 10
        : null
    const health = calculateNodeHealthScore(node)
    return {
      id: node.id,
      label: node.label,
      proxyOrigin: node.proxyOrigin,
      ewmaMs,
      ewmaFormatted: ewmaMs === null ? '- ms' : `${Math.round(ewmaMs)} ms`,
      hits,
      trafficSharePct,
      trafficShareFormatted: `${Number.isInteger(trafficSharePct) ? String(trafficSharePct) : trafficSharePct.toFixed(1)}%`,
      healthScore: health.score,
      recommendation: health.recommendation,
      status: health.status,
      breakerState: node.breakerState ?? 'closed',
      ...(typeof node.cooldownRemainingMs === 'number' && node.cooldownRemainingMs > 0
        ? { cooldownRemainingMs: Math.ceil(node.cooldownRemainingMs) }
        : {}),
    }
  })

  entries.sort((a, b) => {
    const rankDiff = statusSortRank(a.status) - statusSortRank(b.status)
    if (rankDiff !== 0) return rankDiff
    if (a.healthScore !== b.healthScore) return b.healthScore - a.healthScore
    if (a.ewmaMs !== null && b.ewmaMs !== null && a.ewmaMs !== b.ewmaMs) return a.ewmaMs - b.ewmaMs
    if (a.ewmaMs !== null && b.ewmaMs === null) return -1
    if (a.ewmaMs === null && b.ewmaMs !== null) return 1
    if (a.hits !== b.hits) return b.hits - a.hits
    return a.label.localeCompare(b.label)
  })

  return entries
}
