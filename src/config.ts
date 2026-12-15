/**
 * Plugin Config.
 *
 * Shape notes, all verified against DeepSeek Harness 0.2.0-rc.2:
 *
 * - `schemastery` is NOT guaranteed to be resolvable from a profile-hoisted
 *   install, so the real package is preferred at runtime when `createRequire`
 *   can see it and a bundled fallback is used otherwise. The reference plugin
 *   `dsh-llm-retry-settings` does exactly this.
 * - Every editable field is `.volatile()` so a settings write is committed
 *   into the running fiber WITHOUT remounting the plugin; the Host then
 *   rebuilds its proxy table. Ordinary (non-volatile) fields would restart the
 *   plugin instead, which is not what a settings page wants.
 * - The SOCKS5 proxy password lives directly on the route as `password`, so the
 *   settings page writes it into cordis.patch.yml in the clear. It is only ever
 *   handed to `Socks5ProxyAgent` as an option, never embedded in the proxy URL
 *   that is logged or shown in the diagnostics.
 */

import { createRequire } from 'node:module'

import {
  DEFAULT_TEST_URL,
  POOL_ROUTING_POLICIES,
  PROTOCOLS,
  mergeBreakerConfig,
  normalizeBreakerConfig,
  normalizeHeartbeatConfig,
  normalizePartialBreakerConfig,
  normalizePoolRoutingPolicy,
  type BreakerConfig,
  type DefaultProxyValue,
  type HeartbeatConfig,
  type PoolRoutingPolicy,
  type Protocol,
  type ProviderProxyRouteValue,
} from './schema-defaults.js'
import { proxyHostProblem } from './proxy-address.js'
import { uniqueBackupProfileIds } from './backup-profile-ids.js'
import { normalizeHostRulesText } from './host-rules.js'
import {
  SEARCH_PROXY_STRATEGIES,
  normalizeSearchSplitConfig,
  type SearchProxyStrategy,
} from './search-split.js'

// Imported statically so the bundler inlines it, making the package
// self-contained. `loadSchemastery` below still PREFERS the profile's own copy
// when one is reachable, so a DSH-provided instance stays authoritative; this
// bundled copy is only the fallback that lets the plugin load at all.
import * as BundledSchema from '@deepseek-ai/schemastery'

type SchemaLike = {
  object: (...args: any[]) => any
  string: (...args: any[]) => any
  boolean: (...args: any[]) => any
  number: (...args: any[]) => any
  dict: (...args: any[]) => any
  union: (...args: any[]) => any
  array: (...args: any[]) => any
}

/**
 * Resolve the schemastery module for this fiber.
 *
 * A profile installation hoists dependencies next to the profile rather than
 * under this package, so a bare `import` can fail even when the Host itself
 * uses schemastery. `createRequire` resolves against this file's real
 * location, which is the best available view of the installation tree.
 *
 * When that finds nothing — a plain `npm install` of this package, which pulls
 * no schemastery — the BUNDLED copy is used, so the plugin still loads instead
 * of throwing at require time.
 */
function loadSchemastery(): SchemaLike {
  try {
    const require = createRequire(import.meta.url)
    const candidate = require('@deepseek-ai/schemastery')
    const live = (candidate as { default?: SchemaLike })?.default ?? (candidate as SchemaLike)
    if (live && typeof live.object === 'function') return live
  } catch {
    // Fall through to the bundled copy below.
  }
  // The static import is only a fallback; what it actually exposes is decided at
  // runtime, which this structural type deliberately does not pin.
  const bundled = (BundledSchema as { default?: unknown }).default ?? BundledSchema
  if (typeof (bundled as SchemaLike).object === 'function') return bundled as SchemaLike
  throw new Error('dsh-provider-proxy: no usable @deepseek-ai/schemastery in this installation')
}

const z = loadSchemastery()

/** Apply `.volatile()` when the resolved schemastery supports it. */
function vol<T>(field: T): T {
  const volatile = (field as { volatile?: () => unknown }).volatile
  return typeof volatile === 'function' ? (volatile.call(field) as T) : field
}

/** Forward-compatible passthrough for schemastery extensions used below. */
function stepMin<T extends { step?: (n: number) => T; min?: (n: number) => T }>(field: T, step?: number): T {
  let out = field
  if (step !== undefined && typeof out.step === 'function') out = out.step(step)
  return out
}

/** Supported forward-proxy transports (re-exported from schema-defaults). */
export { PROTOCOLS, type Protocol } from './schema-defaults.js'

/**
 * The shared endpoint a route may opt into with `useDefault`.
 *
 * There is deliberately NO `enabled` flag here: a default is "configured" when
 * it has a host and an in-range port, and nothing else. A second switch would
 * create the state "default configured but switched off", from which every route
 * that opted in would silently lose its proxy — a failure mode with no upside,
 * because a route opts in individually with `useDefault` and can be switched off
 * on its own card.
 */
export const DefaultProxy = z.object({
  protocol: z.union(PROTOCOLS).default('http'),
  /** Proxy host or IP, without scheme, port, or path. */
  host: z.string().default(''),
  /** Proxy port. 0 means "not configured". */
  port: z.number().default(0),
  username: z.string().default(''),
  password: z.string().default(''),
  /** Whether to use TLS encryption tunnel to SOCKS5 proxy server (socks5s / Proxy TLS). */
  proxyTls: z.boolean().default(false),
  /** Whether to verify TLS certificate for SOCKS5 proxy server. */
  proxyTlsRejectUnauthorized: z.boolean().default(true),
  /** Standby proxy preset IDs, tried in order, up to 3 (N26). */
  backupProfileIds: z.array(z.string()).default([]),
  /** Whether active-standby failover across proxies is enabled (N26). */
  enableProxyFailover: z.boolean().default(false),
  /** Optional per-endpoint circuit breaker override (N28). */
  breaker: z
    .object({
      threshold: z.number().min(1),
      cooldownMs: z.number().min(0),
      sampleSize: z.number().min(1),
      errorRatePct: z.number().min(0).max(100),
    })
    .default(undefined),
})

/**
 * One provider's proxy settings. Keyed by provider route id.
 *
 * `port` is deliberately NOT constrained by schemastery's min/max: an unset
 * proxy is `0` (meaning "no port chosen yet"), and a bound of 1 here would make
 * that default fail to parse. The real range check lives in `normalizeRoute`,
 * which runs only when a route is actually enabled, so the error can name the
 * provider instead of surfacing a bare schema path.
 */
export const ProviderProxyRoute = z.object({
  /** Whether this provider's calls are routed through the proxy below. */
  enabled: z.boolean().default(false),
  /**
   * A named preset from the top-level `proxyProfiles` dictionary.
   *
   * Non-empty wins over `useDefault`: the route's TRANSPORT fields come from
   * that preset. Empty (the default) keeps the 0.8.0 behaviour, where
   * `useDefault` may borrow the top-level `defaultProxy`. Target-host rules and
   * the self-check target are always the route's own.
   */
  profileId: z.string().default(''),
  /**
   * When true, this route's TRANSPORT fields (protocol/host/port/username/
   * password) come from the top-level `defaultProxy` instead of its own, so the
   * same endpoint is configured once for every provider that shares it. The
   * target-host rules and the self-check target stay the route's own. There is
   * no partial inheritance: to use a different endpoint, turn this off and fill
   * the fields in.
   */
  useDefault: z.boolean().default(false),
  /** Proxy transport. `socks5` is accepted but only honoured when the socks helper loaded. */
  protocol: z.union(PROTOCOLS).default('http'),
  /** Proxy host or IP, without scheme, port, or path. */
  host: z.string().default(''),
  /** Proxy port. 0 means "not configured"; enabled routes require 1-65535. */
  port: z.number().default(0),
  /** Optional proxy username. */
  username: z.string().default(''),
  /** SOCKS5 proxy password. Only used when `protocol` is `socks5`. */
  password: z.string().default(''),
  /** Whether to use TLS encryption tunnel to SOCKS5 proxy server (socks5s / Proxy TLS). */
  proxyTls: z.boolean().default(false),
  /** Whether to verify TLS certificate for SOCKS5 proxy server. */
  proxyTlsRejectUnauthorized: z.boolean().default(true),
  /**
   * Comma/space-separated TARGET hosts that must go through the proxy. Empty
   * means "no restriction" (every target is proxied). Suffix match.
   */
  onlyHosts: z.string().default(''),
  /** Comma/space-separated TARGET hosts that bypass the proxy; takes priority over `onlyHosts`. */
  bypassHosts: z.string().default(''),
  /**
   * Optional self-check target for THIS provider's 测试 button. Empty falls back
   * to the top-level `testUrl`. Only the self-check reads it; routing never
   * touches it, so a bad value costs a failed check, never a broken route.
   */
  testTarget: z.string().default(''),
  /** Standby proxy preset IDs, tried in order, up to 3 (N26). */
  backupProfileIds: z.array(z.string()).default([]),
  /** Whether active-standby failover across proxies is enabled (N26). */
  enableProxyFailover: z.boolean().default(false),
  /** Optional per-endpoint circuit breaker override (N28). */
  breaker: z
    .object({
      threshold: z.number().min(1),
      cooldownMs: z.number().min(0),
      sampleSize: z.number().min(1),
      errorRatePct: z.number().min(0).max(100),
    })
    .default(undefined),
})

export const Config = z.object({
  /** Per-provider proxy routes, keyed by provider route id (e.g. `sensenova`). */
  providers: vol(z.dict(ProviderProxyRoute).default({})),
  /**
   * Named proxy endpoints, keyed by a user-chosen name. A route opts into one
   * with `profileId`; the top-level `defaultProxy` remains the implicit
   * "default preset" so an old configuration keeps working unchanged.
   */
  proxyProfiles: vol(z.dict(DefaultProxy).default({})),
  /**
   * Shared endpoint for every route that sets `useDefault`. Volatile for the
   * same reason as `providers`: a settings write is committed into the running
   * fiber instead of remounting the plugin.
   */
  defaultProxy: vol(DefaultProxy.default({})),
  /**
   * Whether a loopback/private-address target is sent DIRECT instead of through
   * the proxy. On by default: such a target is normally a relay on this very
   * machine (LiteLLM, Ollama, a local mock), which a forward proxy cannot reach
   * at all — forcing it through one fails, and the failure reads as "the proxy
   * is broken". Turn this off only when the proxy itself is the target.
   */
  localDirect: vol(z.boolean().default(true)),
  /**
   * Whether to automatically fallback to direct connection when the proxy is unreachable.
   * Disabled by default (strict fail-closed).
   */
  enableFallbackDirect: vol(z.boolean().default(false)),
  /**
   * Emergency global bypass mode. When true, all requests bypass proxies and go direct.
   * Individual route configurations are completely preserved.
   */
  bypassAll: vol(z.boolean().default(false)),
  /**
   * URL the per-provider connection self-check requests THROUGH the proxy.
   * Volatile, so a settings write does not remount the plugin; the default is an
   * IP echo service, which lets the check report the exit address.
   */
  testUrl: vol(z.string().default(DEFAULT_TEST_URL)),
  /**
   * Whether periodic background heartbeat monitoring is enabled.
   * Off by default to respect zero unsolicited traffic principle.
   */
  heartbeatEnabled: vol(z.boolean().default(false)),
  /**
   * Heartbeat probing interval in seconds.
   * Supported preset cycles: 60s, 300s, 900s, 1800s. Default is 300s.
   */
  heartbeatInterval: vol(z.number().default(300)),
  /**
   * Number of consecutive probe failures required before alerting that a route is unreachable.
   * Default is 2.
   */
  heartbeatConsecutiveFails: vol(z.number().default(2)),
  /**
   * Which chain carries `web_search` traffic (N24):
   * `inherit` (default) uses the reserved `web-search` card exactly as 1.0.0
   * did, `dedicated` uses `searchProxyProfileId`, `direct` forces a native
   * direct fetch, and `custom` hands the card complete control.
   *
   * Volatile like every other setting: switching it must affect the very next
   * search without remounting the plugin.
   */
  searchProxyStrategy: vol(z.union(SEARCH_PROXY_STRATEGIES).default('inherit')),
  /**
   * The named preset a `dedicated` search strategy routes through. Empty means
   * "use the web-search card's own endpoint", which is how a search-only
   * endpoint is configured without inventing a second transport editor.
   */
  searchProxyProfileId: vol(z.string().default('')),
  /**
   * Request retry attempts on connect failure (0 to 3, default 0: off) (N29).
   */
  retryAttempts: vol(z.number().min(0).max(3).default(0)),
  /**
   * Request retry backoff base in milliseconds (default 200ms) (N29).
   */
  retryBackoffBaseMs: vol(z.number().default(200)),
  /**
   * Multi-node proxy pool routing policy (N27):
   * `priority` (default) follows primary then standbys in order;
   * `lowest-latency` routes to the healthy node with the lowest EWMA RTT;
   * `round-robin` distributes across healthy nodes via smooth weighted round-robin.
   */
  poolRoutingPolicy: vol(z.union(POOL_ROUTING_POLICIES).default('priority')),
  /**
   * Per-endpoint circuit breaker thresholds & cooldown (N28).
   */
  breaker: vol(
    z.object({
      threshold: z.number().min(1).default(5),
      cooldownMs: z.number().min(0).default(30_000),
      sampleSize: z.number().min(1).default(6),
      errorRatePct: z.number().min(0).max(100).default(50),
    }).default({}),
  ),
})

export {
  DEFAULT_BREAKER_CONFIG,
  DEFAULT_POOL_ROUTING_POLICY,
  DEFAULT_TEST_URL,
  POOL_ROUTING_POLICIES,
  mergeBreakerConfig,
  normalizeBreakerConfig,
  normalizeHeartbeatConfig,
  normalizePartialBreakerConfig,
  normalizePoolRoutingPolicy,
  type BreakerConfig,
  type DefaultProxyValue,
  type HeartbeatConfig,
  type PoolRoutingPolicy,
  type ProviderProxyRouteValue,
} from './schema-defaults.js'

export interface ConfigShape {
  providers: { readonly [provider: string]: ProviderProxyRouteValue }
  proxyProfiles: { readonly [profile: string]: DefaultProxyValue }
  defaultProxy: DefaultProxyValue
  localDirect: boolean
  enableFallbackDirect: boolean
  bypassAll: boolean
  testUrl: string
  heartbeatEnabled: boolean
  heartbeatInterval: number
  heartbeatConsecutiveFails: number
  searchProxyStrategy: SearchProxyStrategy
  searchProxyProfileId: string
  retryAttempts: number
  retryBackoffBaseMs: number
  poolRoutingPolicy: PoolRoutingPolicy
  breaker: BreakerConfig
}

/** Read a schemastery-parsed object's plain value, whichever shape it takes. */
function plain<T>(parsed: unknown): T {
  const get = (parsed as { get?: () => unknown }).get
  return (typeof get === 'function' ? get.call(parsed) : parsed) as T
}

/**
 * Normalize the shared default endpoint. Mirrors {@link normalizeRoute} so both
 * the Host and a test can hand `createProxyTable` a raw object.
 *
 * Format is validated lazily, exactly like a route: a malformed default costs a
 * `problems` entry naming each route that opted into it, never a crash.
 */
export function normalizeDefaultProxy(raw: Partial<DefaultProxyValue> | undefined): DefaultProxyValue {
  const value = plain<DefaultProxyValue>(DefaultProxy(raw ?? {}))
  const backupProfileIds = uniqueBackupProfileIds(value.backupProfileIds)
  const breaker = normalizePartialBreakerConfig(raw?.breaker)
  return {
    protocol: value.protocol,
    host: value.host.trim(),
    port: value.port,
    username: value.username.trim(),
    password: value.password,
    proxyTls: value.proxyTls === true,
    proxyTlsRejectUnauthorized: value.proxyTlsRejectUnauthorized !== false,
    backupProfileIds,
    enableProxyFailover: value.enableProxyFailover === true,
    ...(breaker !== undefined ? { breaker } : {}),
  }
}

/**
 * Validate one route and return the normalized value, or throw with a
 * field-scoped message. Used by both the Host (before opening a dispatcher)
 * and the settings form (before writing), so an invalid value never reaches
 * disk or the network.
 */
export function normalizeRoute(
  provider: string,
  raw: Partial<ProviderProxyRouteValue> | undefined,
  options?: { requireEnabled?: boolean },
): ProviderProxyRouteValue {
  const value = plain<ProviderProxyRouteValue>(ProviderProxyRoute(raw ?? {}))

  // Host rules are stored normalized: trimmed, lower-cased, split on ASCII AND
  // full-width commas, and with a dead spelling (`..foo`, `example.com.`, `*.*`)
  // rewritten to the rule the matcher will actually compare. Storing the raw text
  // is what let one entry mean two different things on the two sides — the page
  // reported "never matches" while the matcher normalized it into `*` and sent
  // every request straight, bypassing the proxy the user asked for.
  const onlyHosts = normalizeHostRulesText(value.onlyHosts)
  const bypassHosts = normalizeHostRulesText(value.bypassHosts)
  const testTarget = value.testTarget.trim()
  // A preset name is a dictionary key, so only surrounding whitespace is
  // removed; case is preserved because the key is shown to the user.
  const profileId = value.profileId.trim()
  const proxyTls = value.proxyTls === true
  const proxyTlsRejectUnauthorized = value.proxyTlsRejectUnauthorized !== false
  const backupProfileIds = uniqueBackupProfileIds(value.backupProfileIds)
  const enableProxyFailover = value.enableProxyFailover === true
  const breaker = normalizePartialBreakerConfig(raw?.breaker ?? value.breaker)

  // A disabled route is normally returned untouched: nothing has been asked of
  // it, so a half-typed endpoint must not be reported as a problem. The
  // self-check DOES ask — it builds a dispatcher for a route the user has not
  // switched on yet — so it passes `requireEnabled: false` to get exactly the
  // validation routing would apply once the route is on.
  if (!value.enabled && options?.requireEnabled !== false) {
    const out: ProviderProxyRouteValue = {
      ...value,
      profileId,
      port: value.port || 0,
      onlyHosts,
      bypassHosts,
      testTarget,
      proxyTls,
      proxyTlsRejectUnauthorized,
      backupProfileIds,
      enableProxyFailover,
    }
    if (breaker !== undefined) out.breaker = breaker
    else delete out.breaker
    return out
  }

  const host = value.host.trim()
  const hostProblem = proxyHostProblem(host)
  if (hostProblem !== undefined) {
    throw new TypeError(
      hostProblem === '未填写代理地址'
        ? `dsh-provider-proxy: provider "${provider}" 启用了代理，但未填写代理地址`
        : `dsh-provider-proxy: provider "${provider}" 的${hostProblem}`,
    )
  }
  if (!Number.isInteger(value.port) || value.port < 1 || value.port > 65535) {
    throw new TypeError(
      `dsh-provider-proxy: provider "${provider}" 的代理端口无效（需为 1-65535 的整数）`,
    )
  }
  const out: ProviderProxyRouteValue = {
    ...value,
    profileId,
    host,
    username: value.username.trim(),
    onlyHosts,
    bypassHosts,
    testTarget,
    proxyTls,
    proxyTlsRejectUnauthorized,
    backupProfileIds,
    enableProxyFailover,
  }
  if (breaker !== undefined) out.breaker = breaker
  else delete out.breaker
  return out
}
