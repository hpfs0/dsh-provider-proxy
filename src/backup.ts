/**
 * Configuration backup and restore, shared by the settings page and its tests.
 *
 * The document mirrors the settings schema, so a backup can also be pasted back
 * into `cordis.patch.yml` by hand. Export and import are the same set of
 * functions on purpose: an export that wrote a shape the import rejects would
 * only be discovered by a user who had already lost their configuration.
 *
 * VERSION HISTORY (import accepts every one of them):
 * - 0.8.0 files carry `providers` / `defaultProxy` / `localDirect` / `testUrl`
 *   and no `proxyProfiles` at all;
 * - 1.0.0 files are `version: 1` and add `proxyProfiles`, plus `proxyTls` /
 *   `proxyTlsRejectUnauthorized` inside every endpoint;
 * - 1.1.0 files are `version: 2` and add the `heartbeatEnabled` /
 *   `heartbeatInterval` / `heartbeatConsecutiveFails` and
 *   `searchProxyStrategy` / `searchProxyProfileId` top-level fields.
 * - 1.3.0 files are `version: 3` and add the `enableFallbackDirect` top-level
 *   safety switch. Older files are upgraded in memory to the current default.
 * - 1.4.0 files are `version: 4` and add HA active-standby failover fields
 *   (`backupProfileIds`, `enableProxyFailover` per-endpoint) and request
 *   retry policies (`retryAttempts`, `retryBackoffBaseMs` globally).
 * - 1.5.0 files are `version: 5` and add multi-node latency-aware routing
 *   (`poolRoutingPolicy` globally) and circuit breaker thresholds (`breaker`
 *   globally and optionally per-endpoint).
 *
 * A missing section is filled with the CURRENT schema default, because a restore
 * REPLACES the whole configuration: leaving a hidden 1.1.0 setting at whatever
 * the file happened to omit would make the restored state depend on the state
 * that preceded it. A file from a NEWER major version is refused instead, since
 * its keys may have been re-shaped and a half-applied restore is worse than a
 * clear error.
 *
 * SECURITY: the password fields are the ONLY values with a redaction switch.
 * Everything else is address-like, and the plan's promise — a password lives
 * only in memory and `cordis.patch.yml` — is preserved because a redacted
 * export is the default the page offers.
 */

import {
  DEFAULT_TEST_URL,
  POOL_ROUTING_POLICIES,
  PROTOCOLS,
  normalizeBreakerConfig,
  normalizeHeartbeatConfig,
  normalizePartialBreakerConfig,
  normalizePoolRoutingPolicy,
  type BreakerConfig,
  type DefaultProxyValue,
  type PoolRoutingPolicy,
  type Protocol,
  type ProviderProxyRouteValue,
} from './schema-defaults.js'
import {
  DEFAULT_SEARCH_PROXY_STRATEGY,
  SEARCH_PROXY_STRATEGIES,
  normalizeSearchSplitConfig,
  type SearchProxyStrategy,
} from './search-split.js'
import { proxyHostProblem } from './proxy-address.js'
import { uniqueBackupProfileIds } from './backup-profile-ids.js'

/**
 * The document version this build WRITES.
 *
 * A single constant, so `buildBackup` and `parseBackup` cannot disagree about
 * what "current" means — the classic way a round-trip test passes while a real
 * export/import pair silently loses a field.
 */
export const BACKUP_VERSION = 5

/** The newest version this build can WRITE; anything above it is refused. */
const MAX_SUPPORTED_VERSION = BACKUP_VERSION


/**
 * Schema defaults for one endpoint.
 *
 * A local copy rather than `normalizeDefaultProxy` for the bundling reason
 * above. The schema and this function are asserted to agree by
 * `tests/backup.test.ts`, so a drift shows up as a failing test instead of a
 * backup that quietly differs from the settings it describes.
 */
function normalizeEndpoint(raw: Partial<DefaultProxyValue> | undefined): DefaultProxyValue {
  const value = raw ?? {}
  const backupProfileIds = uniqueBackupProfileIds(value.backupProfileIds)
  const breaker = normalizePartialBreakerConfig(value.breaker)
  return {
    protocol: PROTOCOLS.includes(value.protocol as Protocol) ? (value.protocol as Protocol) : 'http',
    host: typeof value.host === 'string' ? value.host.trim() : '',
    port: typeof value.port === 'number' && Number.isFinite(value.port) ? value.port : 0,
    username: typeof value.username === 'string' ? value.username.trim() : '',
    password: typeof value.password === 'string' ? value.password : '',
    proxyTls: value.proxyTls === true,
    proxyTlsRejectUnauthorized: value.proxyTlsRejectUnauthorized !== false,
    backupProfileIds,
    enableProxyFailover: value.enableProxyFailover === true,
    ...(breaker !== undefined ? { breaker } : {}),
  }
}

/** The document shape a backup carries. `version` identifies it. */
export interface BackupDocument {
  version: typeof BACKUP_VERSION
  exportedAt: string
  providers: Record<string, ProviderProxyRouteValue>
  proxyProfiles: Record<string, DefaultProxyValue>
  defaultProxy: DefaultProxyValue
  localDirect: boolean
  testUrl: string
  /** 1.1.0 — background heartbeat monitoring (N23). */
  heartbeatEnabled: boolean
  heartbeatInterval: number
  heartbeatConsecutiveFails: number
  /** 1.1.0 — search / reasoning traffic split (N24). */
  searchProxyStrategy: SearchProxyStrategy
  searchProxyProfileId: string
  /** 1.3.0 — last-resort direct dialling on proxy failure (safe default: off). */
  enableFallbackDirect: boolean
  /** 1.4.0 — request retry attempts (N29). */
  retryAttempts: number
  /** 1.4.0 — request retry backoff base in ms (N29). */
  retryBackoffBaseMs: number
  /** 1.5.0 — multi-node routing policy (N27). */
  poolRoutingPolicy: PoolRoutingPolicy
  /** 1.5.0 — per-endpoint circuit breaker thresholds & cooldown (N28). */
  breaker: BreakerConfig
}

/** What the page holds, as far as export is concerned. */
export interface BackupSource {
  providers?: Readonly<Record<string, Partial<ProviderProxyRouteValue> | undefined>>
  proxyProfiles?: Readonly<Record<string, Partial<DefaultProxyValue> | undefined>>
  defaultProxy?: Partial<DefaultProxyValue>
  localDirect?: boolean
  testUrl?: string
  /** 1.1.0 fields; omitted means "the schema default". */
  heartbeatEnabled?: boolean
  heartbeatInterval?: number
  heartbeatConsecutiveFails?: number
  searchProxyStrategy?: unknown
  searchProxyProfileId?: unknown
  /** 1.3.0 field; omitted means "the schema default" (false). */
  enableFallbackDirect?: boolean
  /** 1.4.0 fields; omitted means "the schema default". */
  retryAttempts?: number
  retryBackoffBaseMs?: number
  /** 1.5.0 fields; omitted means "the schema default". */
  poolRoutingPolicy?: unknown
  breaker?: Partial<BreakerConfig>
}

/** Mirrors the schema default, so an empty export is still self-explanatory. */
const FALLBACK_TEST_URL = DEFAULT_TEST_URL

/**
 * Schema defaults for one raw route, WITHOUT enforcing endpoint completeness.
 *
 * A backup of a half-configured card must still round-trip: the Host already
 * reports such a route as rejected, and refusing the whole file would strand
 * every other setting in it.
 */
function fillRoute(raw: Partial<ProviderProxyRouteValue> | undefined): ProviderProxyRouteValue {
  const value = raw ?? {}
  const backupProfileIds = uniqueBackupProfileIds(value.backupProfileIds)
  const breaker = normalizePartialBreakerConfig(value.breaker)
  return {
    enabled: value.enabled === true,
    profileId: typeof value.profileId === 'string' ? value.profileId.trim() : '',
    useDefault: value.useDefault === true,
    protocol: PROTOCOLS.includes(value.protocol as Protocol)
      ? (value.protocol as Protocol)
      : 'http',
    host: typeof value.host === 'string' ? value.host.trim() : '',
    port: typeof value.port === 'number' && Number.isFinite(value.port) ? value.port : 0,
    username: typeof value.username === 'string' ? value.username.trim() : '',
    password: typeof value.password === 'string' ? value.password : '',
    proxyTls: value.proxyTls === true,
    proxyTlsRejectUnauthorized: value.proxyTlsRejectUnauthorized !== false,
    onlyHosts: typeof value.onlyHosts === 'string' ? value.onlyHosts : '',
    bypassHosts: typeof value.bypassHosts === 'string' ? value.bypassHosts : '',
    testTarget: typeof value.testTarget === 'string' ? value.testTarget : '',
    backupProfileIds,
    enableProxyFailover: value.enableProxyFailover === true,
    ...(breaker !== undefined ? { breaker } : {}),
  }
}

/**
 * Empty ONE password field, whatever endpoint shape it belongs to.
 *
 * Redaction used to be spelled out at each of the three call sites (route,
 * preset, default). That is exactly how a fourth site — the SOCKS5-over-TLS
 * endpoints added in 1.1.0 — ends up shipping an unredacted secret. The
 * endpoint types all carry `password`, so one generic helper covers every one
 * of them by construction, and the compiler refuses any shape that does not.
 */
function redactPassword<T extends { password: string }>(endpoint: T): T {
  // Emptied rather than deleted: a missing field would be re-defaulted to `''`
  // on import anyway, and keeping the key makes the redaction visible to anyone
  // who opens the file.
  return { ...endpoint, password: '' }
}

/**
 * Build the document to write to disk.
 *
 * Redaction EMPTIES both password fields rather than deleting them: a missing
 * field would be re-defaulted to `''` on import anyway, and keeping the key
 * makes the redaction visible to anyone who opens the file.
 */
const RESERVED_DICT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export function buildBackup(
  source: BackupSource,
  options: { includePasswords: boolean; now?: Date } = { includePasswords: false },
): BackupDocument {
  const include = options.includePasswords === true
  const hide = <T extends { password: string }>(endpoint: T): T =>
    include ? endpoint : redactPassword(endpoint)

  const providers: Record<string, ProviderProxyRouteValue> = {}
  for (const [id, raw] of Object.entries(source.providers ?? {})) {
    if (RESERVED_DICT_KEYS.has(id)) continue
    providers[id] = hide(fillRoute(raw))
  }

  const proxyProfiles: Record<string, DefaultProxyValue> = {}
  for (const [name, raw] of Object.entries(source.proxyProfiles ?? {})) {
    if (RESERVED_DICT_KEYS.has(name)) continue
    proxyProfiles[name] = hide(normalizeEndpoint(raw))
  }

  const defaultProxy = hide(normalizeEndpoint(source.defaultProxy))
  const split = normalizeSearchSplitConfig({
    searchProxyStrategy: source.searchProxyStrategy,
    searchProxyProfileId: source.searchProxyProfileId,
  })
  const retryAttemptsRaw = Number(source.retryAttempts)
  const retryAttempts =
    Number.isInteger(retryAttemptsRaw) && retryAttemptsRaw >= 0 && retryAttemptsRaw <= 3
      ? retryAttemptsRaw
      : 0
  const retryBackoffRaw = Number(source.retryBackoffBaseMs)
  const retryBackoffBaseMs =
    Number.isFinite(retryBackoffRaw) && retryBackoffRaw >= 0
      ? retryBackoffRaw
      : 200

  return {
    version: BACKUP_VERSION,
    exportedAt: (options.now ?? new Date()).toISOString(),
    providers,
    proxyProfiles,
    defaultProxy,
    localDirect: source.localDirect !== false,
    testUrl:
      typeof source.testUrl === 'string' && source.testUrl.trim().length > 0
        ? source.testUrl
        : FALLBACK_TEST_URL,
    ...normalizeHeartbeatConfig(source),
    searchProxyStrategy: split.searchProxyStrategy,
    searchProxyProfileId: split.searchProxyProfileId,
    enableFallbackDirect: source.enableFallbackDirect === true,
    retryAttempts,
    retryBackoffBaseMs,
    poolRoutingPolicy: normalizePoolRoutingPolicy(source.poolRoutingPolicy),
    breaker: normalizeBreakerConfig(source.breaker),
  }
}

/** The file name the page offers, e.g. `dsh-proxy-backup-2026-10-27.json`. */
export function backupFileName(now: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `dsh-proxy-backup-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`
}

/** A validated restore, ready to be written. */
export type BackupParseResult =
  | { ok: true; document: BackupDocument }
  | { ok: false; error: string }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Parse and validate a backup file.
 *
 * The point is to refuse BEFORE anything is written: an import that half applied
 * would leave the user with a configuration assembled from two different files.
 * Unknown keys are ignored (a newer export must not break an older page), but a
 * KNOWN key carrying the wrong type is an error — silently coercing it is how a
 * broken restore looks successful.
 */
export function parseBackup(text: string): BackupParseResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return {
      ok: false,
      error: `不是合法的 JSON：${error instanceof Error ? error.message : String(error)}`,
    }
  }
  if (!isPlainObject(parsed)) return { ok: false, error: '备份文件的顶层必须是一个对象' }

  const root = parsed
  // A file from a NEWER major version may have re-shaped the keys this build
  // reads, so it is refused instead of half-applied. A missing `version` is a
  // 0.8.0 file, which is still readable field by field.
  if (root.version !== undefined) {
    if (
      typeof root.version !== 'number' ||
      !Number.isFinite(root.version) ||
      !Number.isInteger(root.version) ||
      root.version < 1
    ) {
      return { ok: false, error: 'version 必须是正整数' }
    }
    if (root.version > MAX_SUPPORTED_VERSION) {
      return {
        ok: false,
        error: `该备份来自更新版本的插件（version ${root.version}），本版本最高支持 ${MAX_SUPPORTED_VERSION}；请升级插件后再导入`,
      }
    }
  }
  if (
    root.providers === undefined &&
    root.defaultProxy === undefined &&
    root.proxyProfiles === undefined
  ) {
    return {
      ok: false,
      error: '备份文件缺少 providers / proxyProfiles / defaultProxy，无法识别为代理配置',
    }
  }

  if (root.providers !== undefined && !isPlainObject(root.providers)) {
    return { ok: false, error: 'providers 必须是一个对象' }
  }
  if (root.proxyProfiles !== undefined && !isPlainObject(root.proxyProfiles)) {
    return { ok: false, error: 'proxyProfiles 必须是一个对象' }
  }
  if (root.defaultProxy !== undefined && !isPlainObject(root.defaultProxy)) {
    return { ok: false, error: 'defaultProxy 必须是一个对象' }
  }
  if (root.localDirect !== undefined && typeof root.localDirect !== 'boolean') {
    return { ok: false, error: 'localDirect 必须是布尔值' }
  }
  if (root.testUrl !== undefined && typeof root.testUrl !== 'string') {
    return { ok: false, error: 'testUrl 必须是字符串' }
  }
  // 1.1.0 sections. A wrong TYPE is an error (the restore would otherwise
  // silently substitute the default); an ABSENT section is not — that is simply
  // a pre-1.1.0 file, and it takes today's defaults.
  if (root.heartbeatEnabled !== undefined && typeof root.heartbeatEnabled !== 'boolean') {
    return { ok: false, error: 'heartbeatEnabled 必须是布尔值' }
  }
  for (const key of ['heartbeatInterval', 'heartbeatConsecutiveFails'] as const) {
    if (root[key] !== undefined && (typeof root[key] !== 'number' || !Number.isFinite(root[key]))) {
      return { ok: false, error: `${key} 必须是数字` }
    }
  }
  if (
    root.searchProxyStrategy !== undefined &&
    !SEARCH_PROXY_STRATEGIES.includes(root.searchProxyStrategy as SearchProxyStrategy)
  ) {
    // Refused rather than degraded to `inherit` like the settings file does: the
    // settings loader must survive a value written by a newer build, but a
    // restore is an explicit, confirmed overwrite — an unknown strategy means
    // the file and this build disagree about what will happen.
    return {
      ok: false,
      error: `searchProxyStrategy 必须是 ${SEARCH_PROXY_STRATEGIES.join(' / ')}`,
    }
  }
  if (root.searchProxyProfileId !== undefined && typeof root.searchProxyProfileId !== 'string') {
    return { ok: false, error: 'searchProxyProfileId 必须是字符串' }
  }
  // 1.3.0 section. A wrong TYPE is an error (it would otherwise be silently
  // coerced to `false`); an ABSENT field is an older file taking the safe
  // default. Restoring is a confirmed overwrite, so a hand-edited string
  // "true" must never silently arm automatic direct dialling.
  if (root.enableFallbackDirect !== undefined && typeof root.enableFallbackDirect !== 'boolean') {
    return { ok: false, error: 'enableFallbackDirect 必须是布尔值' }
  }
  // 1.4.0 retry sections.
  if (root.retryAttempts !== undefined) {
    if (
      typeof root.retryAttempts !== 'number' ||
      !Number.isInteger(root.retryAttempts) ||
      root.retryAttempts < 0 ||
      root.retryAttempts > 3
    ) {
      return { ok: false, error: 'retryAttempts 必须是 0 到 3 之间的整数' }
    }
  }
  if (root.retryBackoffBaseMs !== undefined) {
    if (
      typeof root.retryBackoffBaseMs !== 'number' ||
      !Number.isFinite(root.retryBackoffBaseMs) ||
      root.retryBackoffBaseMs < 0
    ) {
      return { ok: false, error: 'retryBackoffBaseMs 必须是非负数字' }
    }
  }
  // 1.5.0 routing policy & circuit breaker sections.
  if (
    root.poolRoutingPolicy !== undefined &&
    !POOL_ROUTING_POLICIES.includes(root.poolRoutingPolicy as PoolRoutingPolicy)
  ) {
    return {
      ok: false,
      error: `poolRoutingPolicy 必须是 ${POOL_ROUTING_POLICIES.join(' / ')}`,
    }
  }
  const validateBreaker = (raw: unknown, label: string): string | undefined => {
    if (!isPlainObject(raw)) return `${label} 必须是一个对象`
    if (
      raw.threshold !== undefined &&
      (typeof raw.threshold !== 'number' || !Number.isInteger(raw.threshold) || raw.threshold < 1)
    ) {
      return `${label}.threshold 必须是大于等于 1 的整数`
    }
    if (
      raw.cooldownMs !== undefined &&
      (typeof raw.cooldownMs !== 'number' || !Number.isFinite(raw.cooldownMs) || raw.cooldownMs < 0)
    ) {
      return `${label}.cooldownMs 必须是非负数字`
    }
    if (
      raw.sampleSize !== undefined &&
      (typeof raw.sampleSize !== 'number' || !Number.isInteger(raw.sampleSize) || raw.sampleSize < 1)
    ) {
      return `${label}.sampleSize 必须是大于等于 1 的整数`
    }
    if (
      raw.errorRatePct !== undefined &&
      (typeof raw.errorRatePct !== 'number' ||
        !Number.isFinite(raw.errorRatePct) ||
        raw.errorRatePct < 0 ||
        raw.errorRatePct > 100)
    ) {
      return `${label}.errorRatePct 必须是 0 到 100 之间的数字`
    }
    return undefined
  }
  if (root.breaker !== undefined) {
    const why = validateBreaker(root.breaker, 'breaker')
    if (why !== undefined) return { ok: false, error: why }
  }

  /** Field-type check shared by every endpoint-shaped object. */
  const endpoint = (value: Record<string, unknown>, label: string): string | undefined => {
    if (value.protocol !== undefined && !PROTOCOLS.includes(value.protocol as Protocol)) {
      return `${label}.protocol 必须是 ${PROTOCOLS.join(' / ')}`
    }
    for (const key of ['host', 'username', 'password'] as const) {
      if (value[key] !== undefined && typeof value[key] !== 'string') {
        return `${label}.${key} 必须是字符串`
      }
    }
    if (
      value.port !== undefined &&
      (typeof value.port !== 'number' || !Number.isFinite(value.port))
    ) {
      return `${label}.port 必须是数字`
    }
    if (value.proxyTls !== undefined && typeof value.proxyTls !== 'boolean') {
      return `${label}.proxyTls 必须是布尔值`
    }
    if (
      value.proxyTlsRejectUnauthorized !== undefined &&
      typeof value.proxyTlsRejectUnauthorized !== 'boolean'
    ) {
      return `${label}.proxyTlsRejectUnauthorized 必须是布尔值`
    }
    if (value.enableProxyFailover !== undefined && typeof value.enableProxyFailover !== 'boolean') {
      return `${label}.enableProxyFailover 必须是布尔值`
    }
    if (value.backupProfileIds !== undefined) {
      if (!Array.isArray(value.backupProfileIds)) {
        return `${label}.backupProfileIds 必须是数组`
      }
      if (value.backupProfileIds.some(id => typeof id !== 'string')) {
        return `${label}.backupProfileIds 的每项必须是字符串`
      }
    }
    if (value.breaker !== undefined) {
      const why = validateBreaker(value.breaker, `${label}.breaker`)
      if (why !== undefined) return why
    }
    return undefined
  }

  const providers: Record<string, ProviderProxyRouteValue> = {}
  for (const [id, value] of Object.entries((root.providers ?? {}) as Record<string, unknown>)) {
    if (RESERVED_DICT_KEYS.has(id)) {
      return { ok: false, error: `providers 包含非法键名 "${id}"` }
    }
    if (!isPlainObject(value)) return { ok: false, error: `providers.${id} 必须是一个对象` }
    const why = endpoint(value, `providers.${id}`)
    if (why !== undefined) return { ok: false, error: why }
    for (const key of ['enabled', 'useDefault'] as const) {
      if (value[key] !== undefined && typeof value[key] !== 'boolean') {
        return { ok: false, error: `providers.${id}.${key} 必须是布尔值` }
      }
    }
    for (const key of ['profileId', 'onlyHosts', 'bypassHosts', 'testTarget'] as const) {
      if (value[key] !== undefined && typeof value[key] !== 'string') {
        return { ok: false, error: `providers.${id}.${key} 必须是字符串` }
      }
    }
    providers[id] = fillRoute(value as Partial<ProviderProxyRouteValue>)
  }

  const proxyProfiles: Record<string, DefaultProxyValue> = {}
  for (const [name, value] of Object.entries(
    (root.proxyProfiles ?? {}) as Record<string, unknown>,
  )) {
    if (RESERVED_DICT_KEYS.has(name)) {
      return { ok: false, error: `proxyProfiles 包含非法键名 "${name}"` }
    }
    if (!isPlainObject(value)) return { ok: false, error: `proxyProfiles.${name} 必须是一个对象` }
    const why = endpoint(value, `proxyProfiles.${name}`)
    if (why !== undefined) return { ok: false, error: why }
    proxyProfiles[name] = normalizeEndpoint(value as Partial<DefaultProxyValue>)
  }

  if (root.defaultProxy !== undefined) {
    const why = endpoint(root.defaultProxy as Record<string, unknown>, 'defaultProxy')
    if (why !== undefined) return { ok: false, error: why }
  }

  const split = normalizeSearchSplitConfig({
    searchProxyStrategy: root.searchProxyStrategy,
    searchProxyProfileId: root.searchProxyProfileId,
  })
  const heartbeat = normalizeHeartbeatConfig({
    heartbeatEnabled: root.heartbeatEnabled as boolean | undefined,
    heartbeatInterval: root.heartbeatInterval as number | undefined,
    heartbeatConsecutiveFails: root.heartbeatConsecutiveFails as number | undefined,
  })
  const document: BackupDocument = {
    // Always the CURRENT version: the in-memory document is the upgraded form,
    // so a 0.8.0 file that is exported again immediately becomes a 1.1.0 one.
    version: BACKUP_VERSION,
    exportedAt: typeof root.exportedAt === 'string' ? root.exportedAt : '',
    providers,
    proxyProfiles,
    defaultProxy: normalizeEndpoint((root.defaultProxy ?? {}) as Partial<DefaultProxyValue>),
    localDirect: root.localDirect !== false,
    testUrl:
      typeof root.testUrl === 'string' && root.testUrl.trim().length > 0
        ? root.testUrl
        : FALLBACK_TEST_URL,
    ...heartbeat,
    searchProxyStrategy: split.searchProxyStrategy,
    searchProxyProfileId: split.searchProxyProfileId,
    enableFallbackDirect: root.enableFallbackDirect === true,
    retryAttempts:
      typeof root.retryAttempts === 'number' && Number.isInteger(root.retryAttempts) && root.retryAttempts >= 0 && root.retryAttempts <= 3
        ? root.retryAttempts
        : 0,
    retryBackoffBaseMs:
      typeof root.retryBackoffBaseMs === 'number' && Number.isFinite(root.retryBackoffBaseMs) && root.retryBackoffBaseMs >= 0
        ? root.retryBackoffBaseMs
        : 200,
    poolRoutingPolicy: normalizePoolRoutingPolicy(root.poolRoutingPolicy),
    breaker: normalizeBreakerConfig(root.breaker as Partial<BreakerConfig> | undefined),
  }
  return { ok: true, document }
}

/**
 * Apply the operations that replace the running settings with `document`.
 *
 * Dictionaries are written WHOLE rather than per key: a restore must also
 * REMOVE entries the backup does not contain, and one `op: set` per key can only
 * add. Keeping every write in ONE array means a revision mismatch fails the
 * whole restore instead of leaving it half applied.
 */
export function backupOps(document: BackupDocument): unknown[] {
  return [
    { op: 'set', path: ['providers'], value: document.providers },
    { op: 'set', path: ['proxyProfiles'], value: document.proxyProfiles },
    { op: 'set', path: ['defaultProxy'], value: document.defaultProxy },
    { op: 'set', path: ['localDirect'], value: document.localDirect },
    { op: 'set', path: ['testUrl'], value: document.testUrl },
    // 1.1.0: a restore replaces the WHOLE configuration, so the global switches
    // travel with it. Omitting them would leave the previous machine's heartbeat
    // and split strategy silently in force after "restoring" a file that says
    // nothing about them.
    { op: 'set', path: ['heartbeatEnabled'], value: document.heartbeatEnabled },
    { op: 'set', path: ['heartbeatInterval'], value: document.heartbeatInterval },
    { op: 'set', path: ['heartbeatConsecutiveFails'], value: document.heartbeatConsecutiveFails },
    { op: 'set', path: ['searchProxyStrategy'], value: document.searchProxyStrategy },
    { op: 'set', path: ['searchProxyProfileId'], value: document.searchProxyProfileId },
    { op: 'set', path: ['enableFallbackDirect'], value: document.enableFallbackDirect },
    { op: 'set', path: ['retryAttempts'], value: document.retryAttempts },
    { op: 'set', path: ['retryBackoffBaseMs'], value: document.retryBackoffBaseMs },
    { op: 'set', path: ['poolRoutingPolicy'], value: document.poolRoutingPolicy },
    { op: 'set', path: ['breaker'], value: document.breaker },
  ]
}

/** Counts for the confirmation dialog, so the user knows what they are replacing. */
export function backupCounts(document: BackupDocument): {
  providers: number
  profiles: number
  enabled: number
} {
  return {
    providers: Object.keys(document.providers).length,
    profiles: Object.keys(document.proxyProfiles).length,
    enabled: Object.values(document.providers).filter(route => route.enabled).length,
  }
}

/**
 * Endpoint validation for routes that are ENABLED and bound to nothing.
 *
 * Only those routes need complete fields of their own; a route bound to a preset
 * or to the default is checked by the Host against that endpoint. Kept separate
 * from `parseBackup` so a file with one broken card still restores the rest —
 * the Host reports that card as rejected, which is where it already belongs.
 */
export function validateEnabledRoutes(
  document: BackupDocument,
): { provider: string; problem: string } | undefined {
  for (const [id, route] of Object.entries(document.providers)) {
    if (!route.enabled) continue
    if (route.profileId.length > 0 || route.useDefault) continue
    // The same two checks `normalizeRoute` applies to an enabled route, in the
    // same order and with the same wording.
    const hostProblem = proxyHostProblem(route.host)
    if (hostProblem !== undefined) {
      return {
        provider: id,
        problem:
          hostProblem === '未填写代理地址'
            ? `provider "${id}" 启用了代理，但未填写代理地址`
            : `provider "${id}" 的${hostProblem}`,
      }
    }
    if (!Number.isInteger(route.port) || route.port < 1 || route.port > 65535) {
      return { provider: id, problem: `provider "${id}" 的代理端口无效（需为 1-65535 的整数）` }
    }
  }
  return undefined
}
