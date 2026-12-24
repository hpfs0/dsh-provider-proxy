/**
 * The proxy table: one dispatcher per enabled provider.
 *
 * A dispatcher is created per provider rather than shared, so a proxied
 * provider can never leak its transport into another provider's call even when
 * both resolve to the same upstream host.
 *
 * Two transports are supported, and they come from the SAME npm undici instance
 * (the build leaves `undici` external), which is what lets both be handed to
 * `undiciFetch` by the router:
 *
 * - `http`/`https` → `ProxyAgent`, which speaks HTTP CONNECT to an HTTP proxy;
 * - `socks5`      → `Socks5ProxyAgent`, undici's built-in RFC 1928/1929 client,
 *                   which tunnels the target instead of forwarding to it.
 */

import { ProxyAgent, Socks5ProxyAgent } from 'undici'

import {
  normalizeDefaultProxy,
  normalizeRoute,
  type DefaultProxyValue,
  type ProviderProxyRouteValue,
} from './config.js'
import { normalizePartialBreakerConfig } from './schema-defaults.js'
import { hostMatches, parseHostList } from './host-rules.js'
import { defaultProxyProblem } from './proxy-address.js'
import { uniqueBackupProfileIds } from './backup-profile-ids.js'
import { resolveEndpoint, resolveFailover, routeBindingOf, withEndpoint, type ProfileMap } from './presets.js'
import type { DispatcherLike } from './fetch-router.js'

import type { BreakerConfig } from './schema-defaults.js'

export interface StandbyRouteEntry {
  profileId: string
  proxyOrigin: string
  dispatcher: DispatcherLike
  breaker?: Partial<BreakerConfig>
}

export interface RouteEntry {
  provider: string
  /** Normalized proxy origin, for diagnostics only. Never logged with credentials. */
  proxyOrigin: string
  dispatcher: DispatcherLike
  /** Whether one request's target host goes through the proxy or stays direct. */
  decide: (host: string | undefined) => 'proxy' | 'direct'
  /**
   * This route's self-check target: a URL, or '' to use the top-level `testUrl`.
   * Only the self-check reads it; a bad value fails a check, never a route.
   */
  testTarget: string
  /** Standby proxy preset IDs for active-standby failover (N26). */
  backupProfileIds: string[]
  /** Whether active-standby failover is enabled (N26). */
  enableProxyFailover: boolean
  /** Standby dispatchers ready to take over on primary failure (N26). */
  standbyDispatchers: StandbyRouteEntry[]
  /** Resolved primary preset ID (`__default__` for shared default, undefined for own) (N27). */
  primaryProfileId?: string
  /** Optional per-endpoint circuit breaker override (N28). */
  breaker?: Partial<BreakerConfig>
  /** Route-level breaker override ONLY (excludes the primary endpoint's preset breaker). */
  routeBreakerOverride?: Partial<BreakerConfig>
}

export {
  EWMA_ALPHA,
  createLatencyTracker,
  updateEwmaRtt,
  type LatencyTracker,
  type NodeLatencyStats,
} from './latency-routing.js'
export {
  CircuitBreakerOpenError,
  createCircuitBreakerRegistry,
  isCircuitBreakerOpenError,
  type CircuitBreakerEvent,
  type CircuitBreakerRegistry,
  type CircuitBreakerSnapshot,
  type CircuitBreakerState,
} from './circuit-breaker.js'

/** The routing inputs that make one route's `lastUse` meaningful. */
export interface RouteFingerprintInput {
  enabled?: boolean
  useDefault?: boolean
  protocol?: string
  host?: string
  port?: number
  username?: string
  password?: string
  proxyTls?: boolean
  proxyTlsRejectUnauthorized?: boolean
  onlyHosts?: string
  bypassHosts?: string
  localDirect?: boolean
  /** Standby preset IDs, in failover order. */
  backupProfileIds?: string[]
  /** Whether active-standby failover is enabled for this route. */
  enableProxyFailover?: boolean
  /** Optional preset map so edits to a referenced standby preset change the fingerprint. */
  profiles?: ProfileMap
}

/** Stable, non-secret representation of the rule set in one route. */
function normalizedRuleSet(raw: string | undefined): string[] {
  // The SHARED parser, not a second splitter: a private copy here read
  // `a.com，b.com` (full-width comma) as one rule while the matcher read it as
  // two, so the fingerprint disagreed with what the route actually did.
  const rules = parseHostList(raw ?? '')
  return [...new Set(rules)].sort()
}

/**
 * A pure fingerprint of everything that decides where a route's traffic goes.
 *
 * `enabled` and the self-check target are deliberately absent: switching a route
 * off does not invalidate its last result, and a probe URL cannot change real
 * traffic. Host-rule lists are ordered SETS, so reordering or deduplicating a
 * list must not clear the card's health record.
 */
export function routeFingerprint(input: RouteFingerprintInput): string {
  const backups = uniqueBackupProfileIds(input.backupProfileIds)
  const standby =
    input.enableProxyFailover === true && input.profiles !== undefined
      ? backups.map(id => {
          const raw = input.profiles?.[id]
          if (raw === undefined) return [id, null]
          let norm: DefaultProxyValue
          try {
            norm = normalizeDefaultProxy(raw)
          } catch {
            return [id, 'invalid']
          }
          return [
            id,
            norm.protocol,
            norm.host,
            norm.port,
            norm.username,
            norm.password,
            norm.proxyTls,
            norm.proxyTlsRejectUnauthorized,
          ]
        })
      : backups
  return JSON.stringify([
    input.protocol ?? 'http',
    String(input.host ?? '').trim(),
    input.port ?? 0,
    String(input.username ?? '').trim(),
    input.password ?? '',
    input.proxyTls === true,
    input.proxyTlsRejectUnauthorized !== false,
    normalizedRuleSet(input.onlyHosts),
    normalizedRuleSet(input.bypassHosts),
    input.localDirect !== false,
    // Failover order is meaningful, so this list is NOT sorted like host rules.
    standby,
    input.enableProxyFailover === true,
  ])
}

export interface RouteState {
  fingerprint: string
  enabled: boolean
  token: number
}

/**
 * Whether a config diff allocates a fresh token and/or clears `lastUse`.
 *
 * Kept pure so the token rules can be tested without a dispatcher or a live
 * config. The caller owns the global monotonically increasing token counter.
 */
export function routeStateDecision(
  previous: Pick<RouteState, 'fingerprint' | 'enabled' | 'token'> | undefined,
  next: Pick<RouteState, 'fingerprint' | 'enabled'>,
): { token: 'new' | 'keep'; clearLastUse: boolean } {
  if (previous === undefined) return { token: 'new', clearLastUse: false }
  if (previous.fingerprint !== next.fingerprint) return { token: 'new', clearLastUse: true }
  if (previous.enabled !== next.enabled) return { token: 'new', clearLastUse: false }
  return { token: 'keep', clearLastUse: false }
}

function proxyUrl(route: ProviderProxyRouteValue): string {
  // A colon in the username stays percent-encoded (%3A), never rewritten to a
  // literal ':'. A WHATWG URL splits userinfo at the FIRST literal colon, so a
  // literal one coming from a name like `a:b` would be misread as the password
  // separator (`a` + password `b`); keeping it encoded is exactly what lets
  // undici's decodeURIComponent restore the real name. Earlier code rewrote %3A
  // back to ':' — that was subtly wrong.
  //
  // HTTP/HTTPS carry credentials in the userinfo, which undici turns into a
  // Proxy-Authorization header. SOCKS5 embeds the USERNAME only: its password is
  // handed to Socks5ProxyAgent as an option, so it never enters this string (nor
  // the credential-free origin derived from it).
  const credentials =
    route.username.length === 0
      ? ''
      : route.password.length > 0 && route.protocol !== 'socks5'
        ? `${encodeURIComponent(route.username)}:${encodeURIComponent(route.password)}@`
        : `${encodeURIComponent(route.username)}@`
  // IPv6 literals need brackets in a URL authority.
  const host = route.host.includes(':') && !route.host.startsWith('[') ? `[${route.host}]` : route.host
  return `${route.protocol}://${credentials}${host}:${route.port}`
}

/**
 * A credential-free origin, for diagnostics only.
 *
 * `new URL(url).origin` is NOT usable for socks5: socks5 is a non-special
 * scheme, and WHATWG URL serializes the origin of a non-special scheme as the
 * string `'null'` (the same rule that made `gopher` return `'null'` in Node
 * 15). That value is surfaced verbatim in `ctx.providerProxyState` and in the
 * settings page's diagnostics, so it would hide which proxy a SOCKS5 provider
 * is using. HTTP keeps using `.origin`, which is what it already did.
 *
 * Credentials are never part of this string: it is built from host and port.
 */
function displayOrigin(route: ProviderProxyRouteValue, url: string): string {
  if (route.protocol !== 'socks5') return new URL(url).origin
  const scheme = route.proxyTls === true ? 'socks5s' : 'socks5'
  const host = route.host.includes(':') && !route.host.startsWith('[') ? `[${route.host}]` : route.host
  return `${scheme}://${host}:${route.port}`
}

/**
 * Build the dispatcher for one route.
 *
 * SOCKS5 authentication is passed as options rather than through the URL so the
 * password never appears in the proxy address. `Socks5ProxyAgent` also accepts
 * userinfo in the URL, but `proxyUrl()` already emits the username there for
 * the HTTP case, and the explicit option takes precedence — so the password
 * stays out of the string that is logged and reported.
 */
function createDispatcher(
  route: ProviderProxyRouteValue,
  url: string,
  password: string,
): DispatcherLike {
  if (route.protocol === 'socks5') {
    const auth: { username?: string; password?: string } = {}
    if (route.username.length > 0) auth.username = route.username
    if (password.length > 0) auth.password = password
    const options: any = { ...auth }
    if (route.proxyTls === true) {
      options.proxyTls = {
        rejectUnauthorized: route.proxyTlsRejectUnauthorized !== false,
      }
    }
    return new Socks5ProxyAgent(url, options) as unknown as DispatcherLike
  }
  return new ProxyAgent({ uri: url }) as unknown as DispatcherLike
}

/**
 * The dotted quad an IPv4-mapped IPv6 literal carries, or `undefined`.
 *
 * A dual-stack socket reports an IPv4 peer as `::ffff:127.0.0.1`, and WHATWG
 * serializes that literal as `::ffff:7f00:1`, so BOTH spellings must decode to
 * the IPv4 address — otherwise a loopback relay is forced through a forward proxy
 * that cannot reach it, and the failure reads as "the proxy is broken".
 */
function mappedIpv4(bare: string): string | undefined {
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(bare)
  if (dotted !== null) return dotted[1]
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(bare)
  if (hex === null) return undefined
  const high = Number.parseInt(hex[1], 16)
  const low = Number.parseInt(hex[2], 16)
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.')
}

/** Whether one dotted-quad is loopback or on a private network. */
function isLocalIpv4(address: string): boolean {
  const octets = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address)
  if (octets === null) return false
  const [a, b, c, d] = octets.slice(1).map(Number)
  if (a > 255 || b > 255 || c > 255 || d > 255) return false
  if (a === 127) return true // 127.0.0.0/8 — loopback
  if (a === 10) return true // 10.0.0.0/8 — private
  if (a === 192 && b === 168) return true // 192.168.0.0/16 — private
  if (a === 169 && b === 254) return true // 169.254.0.0/16 — link-local
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12 — private
  return false
}

/**
 * Whether a target host is loopback or on a private network.
 *
 * Such a target is almost always a relay running on the same machine (LiteLLM,
 * Ollama, a local mock), which a forward proxy cannot reach at all — forcing it
 * through one fails, and the failure reads as "the proxy is broken". Sending it
 * direct is the only answer that can work.
 *
 * Matched by ADDRESS, not by the domain-suffix matcher above: `192.168.1.5` is
 * not a suffix of anything, so `hostMatches` cannot express these rules.
 */
function isLocalHost(host: string): boolean {
  // WHATWG URL keeps an IPv6 literal bracketed (`[::1]`), so strip first.
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  // A trailing dot only marks an absolute name, so `localhost.` is `localhost`.
  const name = bare.replace(/\.+$/, '').toLowerCase()
  if (name === 'localhost' || name.endsWith('.localhost')) return true
  if (name === '::1') return true
  return isLocalIpv4(mappedIpv4(name) ?? name)
}

/**
 * Build the proxy/direct decision for one route.
 *
 * FAIL-CLOSED: an enabled route proxies by default, and only explicit exceptions
 * send a request direct — a loopback/private target (when `localDirect` is on),
 * a `bypassHosts` match, and an `onlyHosts` list that does not cover the target.
 * A target whose host cannot be parsed (`undefined`) stays on the proxy, so a
 * malformed URL cannot quietly leak a credentialed request.
 */
export function buildDecide(
  route: ProviderProxyRouteValue,
  localDirect: boolean,
  bypassAll: boolean = false,
): (host: string | undefined) => 'proxy' | 'direct' {
  if (bypassAll) return () => 'direct'
  const only = parseHostList(route.onlyHosts)
  const bypass = parseHostList(route.bypassHosts)
  return host => {
    if (host === undefined) return 'proxy'
    if (localDirect && isLocalHost(host)) return 'direct'
    if (hostMatches(host, bypass)) return 'direct'
    if (only.length > 0 && !hostMatches(host, only)) return 'direct'
    return 'proxy'
  }
}

/**
 * The identity of the settings one built route answers for.
 *
 * Every field that can change what a self-check PROVES is folded in: the
 * transport (via {@link routeFingerprint}, which covers protocol, host, port,
 * credentials, TLS flags), the target-host rules, `localDirect`, and the
 * route's own self-check target. Comparing the proxy ORIGIN alone could not
 * tell a changed password, a changed rule list or a changed target apart, and
 * the table is rebuilt asynchronously after a settings write — so those edits
 * used to be checked against the previous dispatcher and reported as the new
 * configuration's verdict.
 *
 * `testTarget` is trimmed on both sides: `normalizeRoute` trims it before the
 * entry is built, so the comparison has to normalize the raw value the same way.
 */
export function routeCheckIdentity(
  route: RouteFingerprintInput & { testTarget?: string },
  localDirect: boolean,
  profiles?: ProfileMap,
): string {
  return `${routeFingerprint({ ...route, localDirect, ...(profiles !== undefined ? { profiles } : {}) })}\u0000${(route.testTarget ?? '').trim()}`
}

/** One built route, or the reason it could not be built. */
export type RouteBuildResult =
  | { ok: true; entry: RouteEntry }
  | { ok: false; problem: string }

/** Everything one route's build needs beyond its own settings. */
export interface RouteBuildOptions {
  /** The shared endpoint, already normalized. */
  defaultProxy: DefaultProxyValue
  /**
   * Named presets a route may bind with `profileId`. Partial values are
   * normalized here, exactly like the shared default.
   */
  profiles?: ProfileMap
  /**
   * Forwarded to `normalizeRoute`. The table passes `true` — it skips a disabled
   * route before building it — while the self-check passes `false` to get exactly
   * the validation routing would apply once the route is switched on.
   */
  requireEnabled: boolean
  /** Whether loopback/private targets are sent direct; see {@link buildDecide}. */
  localDirect: boolean
  bypassAll?: boolean
  /** Whether to instantiate failover standby dispatchers; defaults to true. */
  includeStandbyDispatchers?: boolean
}

/**
 * Build one route entry, or explain why it cannot be built.
 *
 * Shared by the routing table and the connection self-check ON PURPOSE: the
 * check must run the exact validations routing runs, or it would report a route
 * healthy that the table refuses — the false positive this whole feature exists
 * to eliminate.
 */
export function buildRouteEntry(
  provider: string,
  raw: Partial<ProviderProxyRouteValue>,
  options: RouteBuildOptions,
): RouteBuildResult {
  let effective = raw
  // A route bound to a preset, or opted into the shared endpoint, takes its
  // proxy address from there. Checked BEFORE the merge so a refusal names the
  // setting the user actually has to fix — the preset or the default block —
  // instead of the card's empty fields.
  const resolved = resolveEndpoint(provider, raw, options.defaultProxy, options.profiles)
  if (!resolved.ok) return { ok: false, problem: resolved.problem }
  let presetBreaker: Partial<BreakerConfig> | undefined
  if (resolved.binding.kind === 'profile') {
    const preset = resolved.endpoint ?? {}
    // The SAME predicate the default block uses: a preset is one endpoint, and
    // a half-filled credential in it must refuse every card that binds it, with
    // a message that points at the preset.
    const why = defaultProxyProblem(preset)
    if (why !== undefined) {
      return {
        ok: false,
        problem: `dsh-provider-proxy: provider "${provider}" 绑定的预设「${resolved.binding.profileId}」不可用：${why}`,
      }
    }
    try {
      const normalized = normalizeDefaultProxy(preset)
      presetBreaker = normalized.breaker
      effective = withEndpoint(raw, normalized)
    } catch (error) {
      return {
        ok: false,
        problem: `dsh-provider-proxy: provider "${provider}" 绑定的预设「${resolved.binding.profileId}」不可用：${error instanceof Error ? error.message : String(error)}`,
      }
    }
  } else if (resolved.binding.kind === 'default') {
    const why = defaultProxyProblem(options.defaultProxy)
    if (why !== undefined) {
      return {
        ok: false,
        problem: `dsh-provider-proxy: provider "${provider}" 启用了「使用默认代理」，但顶层默认代理不可用：${why}`,
      }
    }
    // Only the TRANSPORT fields move; `onlyHosts`/`bypassHosts`/`testTarget` stay
    // the route's own, because they describe that provider's traffic, not the
    // proxy. The merge happens AFTER the endpoint is proven usable, so a route
    // can never be silently downgraded to its own (empty) fields while the user
    // believes it is using the default.
    effective = withEndpoint(raw, options.defaultProxy)
  }

  let route: ProviderProxyRouteValue
  try {
    route = normalizeRoute(provider, effective, { requireEnabled: options.requireEnabled })
  } catch (error) {
    return { ok: false, problem: error instanceof Error ? error.message : String(error) }
  }

  // A SOCKS5 username without a password must be REFUSED, not downgraded.
  //
  // undici's Socks5Client only offers USERNAME_PASSWORD when both parts are
  // present (`if (options.username && options.password)`); with a username
  // alone it quietly advertises NO_AUTH. Against a proxy that requires
  // authentication the user would then be told "Authentication failed" — a
  // wrong diagnosis pointing at the proxy rather than at the missing setting.
  if (route.protocol === 'socks5' && route.username.length > 0 && route.password.length === 0) {
    return {
      ok: false,
      problem: 'dsh-provider-proxy: SOCKS5 配置了用户名但没有密码；请补全密码或清空用户名',
    }
  }

  // The mirror of the rule above, for the same reason: undici only offers
  // USERNAME_PASSWORD when BOTH parts are present, so a lone password is worse
  // than useless — the client advertises NO_AUTH. The tunnel would succeed
  // against an open proxy and fail against the one the credential was entered
  // for, which reads as "the password is wrong" when it was never sent.
  if (route.protocol === 'socks5' && route.password.length > 0 && route.username.length === 0) {
    return {
      ok: false,
      problem: 'dsh-provider-proxy: SOCKS5 配置了密码但没有用户名；请补全用户名或清空密码',
    }
  }

  // An HTTP/HTTPS password WITHOUT a username is refused outright: basic auth
  // cannot send a password alone, and silently dropping it would leave the user
  // believing a credential is in use when it is not. This is the symmetric
  // counterpart of the SOCKS5 guard above and lives on the same `problems`
  // path, so both mistakes are reported the same way.
  if (route.protocol !== 'socks5' && route.password.length > 0 && route.username.length === 0) {
    return {
      ok: false,
      problem: 'dsh-provider-proxy: 配置了代理密码但没有用户名；请补全用户名或清空密码',
    }
  }

  // The mirror for HTTP/HTTPS, where the asymmetry is worth spelling out:
  // undici WOULD send `Basic base64("alice:")` — a username with an EMPTY
  // password — so nothing is dropped and a lenient proxy accepts it. It is
  // refused anyway, because a half-filled credential is nearly always a
  // half-typed one, and "both or neither" is one rule to hold across all three
  // transports instead of "the pairing each transport happens to carry". The
  // cost is real and documented in the README: a proxy whose credential truly
  // has an empty password cannot be configured here.
  if (route.protocol !== 'socks5' && route.username.length > 0 && route.password.length === 0) {
    return {
      ok: false,
      problem: 'dsh-provider-proxy: 配置了代理用户名但没有密码；请补全密码或清空用户名',
    }
  }

  const url = proxyUrl(route)
  let dispatcher: DispatcherLike
  try {
    dispatcher = createDispatcher(route, url, route.password)
  } catch (error) {
    return { ok: false, problem: error instanceof Error ? error.message : String(error) }
  }

  const standbyDispatchers: StandbyRouteEntry[] = []
  if (
    options.includeStandbyDispatchers !== false &&
    route.enableProxyFailover &&
    Array.isArray(route.backupProfileIds)
  ) {
    const currentBindingId = resolved.binding.kind === 'profile' ? resolved.binding.profileId : undefined
    // `normalizeRoute` already dedupes; this second guard keeps a directly
    // constructed RouteBuildInput from creating two dispatchers for one preset.
    const seenStandbys = new Set<string>()
    for (const profileId of route.backupProfileIds) {
      if (!profileId || profileId === currentBindingId || seenStandbys.has(profileId)) continue
      seenStandbys.add(profileId)
      const preset = options.profiles?.[profileId]
      if (!preset) continue
      let normalizedPreset: DefaultProxyValue
      try {
        normalizedPreset = normalizeDefaultProxy(preset)
      } catch {
        // Skip a malformed standby preset rather than failing the whole route.
        continue
      }
      if (defaultProxyProblem(normalizedPreset) !== undefined) continue
      const standbyRoute = withEndpoint(route, normalizedPreset) as ProviderProxyRouteValue
      const standbyUrl = proxyUrl(standbyRoute)
      try {
        const standbyDispatcher = createDispatcher(standbyRoute, standbyUrl, standbyRoute.password)
        standbyDispatchers.push({
          profileId,
          proxyOrigin: displayOrigin(standbyRoute, standbyUrl),
          dispatcher: standbyDispatcher,
          ...(normalizedPreset.breaker !== undefined ? { breaker: normalizedPreset.breaker } : {}),
        })
      } catch {
        // Skip unusable standby dispatcher
      }
    }
  }

  const primaryProfileId =
    resolved.binding.kind === 'profile'
      ? resolved.binding.profileId
      : resolved.binding.kind === 'default'
        ? '__default__'
        : undefined

  const endpointBreaker =
    resolved.binding.kind === 'profile'
      ? presetBreaker
      : resolved.binding.kind === 'default'
        ? options.defaultProxy.breaker
        : undefined
  const primaryBreaker =
    endpointBreaker !== undefined || route.breaker !== undefined
      ? { ...(endpointBreaker ?? {}), ...(route.breaker ?? {}) }
      : undefined

  return {
    ok: true,
    entry: {
      provider,
      proxyOrigin: displayOrigin(route, url),
      dispatcher,
      decide: buildDecide(route, options.localDirect, options.bypassAll === true),
      testTarget: route.testTarget,
      backupProfileIds: route.backupProfileIds,
      enableProxyFailover: route.enableProxyFailover,
      standbyDispatchers,
      ...(primaryProfileId !== undefined ? { primaryProfileId } : {}),
      ...(primaryBreaker !== undefined ? { breaker: primaryBreaker } : {}),
      ...(route.breaker !== undefined ? { routeBreakerOverride: route.breaker } : {}),
    },
  }
}

/**
 * Deterministic key of every input consumed by {@link buildRouteEntry} for one
 * provider. Two rebuilds producing the same key yield an equivalent
 * {@link RouteEntry} (same dispatcher options, standby list, decide and
 * breaker), so the previous entry and its warm connections can be reused.
 */
export function routeEntryBuildKey(
  provider: string,
  raw: Partial<ProviderProxyRouteValue>,
  buildOptions: Pick<RouteBuildOptions, 'defaultProxy' | 'profiles' | 'localDirect' | 'bypassAll'>,
): string {
  const resolved = resolveEndpoint(provider, raw, buildOptions.defaultProxy, buildOptions.profiles)
  let resolvedEndpoint: unknown = null
  let resolvedProblem: string | undefined
  if (resolved.ok) {
    if (resolved.endpoint !== undefined) {
      try {
        resolvedEndpoint = normalizeDefaultProxy(resolved.endpoint)
      } catch {
        resolvedEndpoint = 'unparsable'
      }
    }
  } else {
    resolvedProblem = resolved.problem
  }
  let normOwn: unknown
  try {
    normOwn = normalizeRoute(provider, raw, { requireEnabled: false })
  } catch {
    normOwn = { invalid: raw.protocol, host: raw.host, port: raw.port }
  }
  // Include standby preset definitions after failover inheritance (primary preset
  // or defaultProxy may supply backupProfileIds when the route's own list is empty).
  const binding = routeBindingOf(raw)
  const effectiveStandbyIds = resolveFailover(raw, resolved.ok ? resolved.endpoint : undefined).backupProfileIds
  const standbyPresets = effectiveStandbyIds.map(id => {
    const preset = buildOptions.profiles?.[id]
    if (preset === undefined) return [id, null]
    try {
      return [id, normalizeDefaultProxy(preset)]
    } catch {
      return [id, 'unparsable']
    }
  })
  return JSON.stringify([
    provider,
    binding,
    raw.enabled === true,
    normOwn,
    resolvedProblem ?? null,
    resolvedEndpoint,
    // defaultProxy matters only for binding='default'; keep unrelated routes stable.
    binding.kind === 'default' ? normalizeDefaultProxyShape(buildOptions.defaultProxy) : null,
    buildOptions.localDirect !== false,
    buildOptions.bypassAll === true,
    standbyPresets,
  ])
}

function normalizeDefaultProxyShape(raw: Partial<DefaultProxyValue>): unknown {
  try {
    return normalizeDefaultProxy(raw)
  } catch {
    return 'unparsable-default'
  }
}

/** Everything the table build needs beyond the routes themselves. */
export interface ProxyTableOptions {
  /** The shared endpoint a route may opt into with `useDefault`. */
  defaultProxy?: Partial<DefaultProxyValue>
  /** Named presets a route may bind with `profileId`. */
  profiles?: ProfileMap
  /**
   * Whether a loopback/private target is sent direct instead of through the
   * proxy. Defaults to true; `undefined`/absent means "on".
   */
  localDirect?: boolean
  bypassAll?: boolean
  /** Previous generation's entries; unchanged routes reuse their live dispatchers. */
  previous?: Map<string, RouteEntry>
  /** Keys matching `previous` from the build that produced it. */
  previousKeys?: Map<string, string>
}

/**
 * Build the dispatchers for every enabled, valid route.
 *
 * Invalid routes are skipped rather than thrown: one mistyped provider must not
 * stop the others from proxying. The caller surfaces the reason through
 * `problems`, which the Client shows instead of failing the whole table.
 *
 * Only an ENABLED route is carried — and, consequently, only an enabled route
 * is ever refused: a route nobody has switched on has not asked for anything
 * yet, so a half-typed endpoint on it is not a problem to report. The self-check
 * is what makes a disabled route buildable on demand.
 */
export function createProxyTable(
  config: { readonly [provider: string]: Partial<ProviderProxyRouteValue> } | undefined,
  options: ProxyTableOptions = {},
): { entries: Map<string, RouteEntry>; problems: Map<string, string>; keys: Map<string, string> } {
  const entries = new Map<string, RouteEntry>()
  const problems = new Map<string, string>()
  const keys = new Map<string, string>()
  let normalizedDefault: DefaultProxyValue
  try {
    normalizedDefault = normalizeDefaultProxy(options.defaultProxy)
  } catch (error) {
    // A malformed shared default must not crash every route's build; routes
    // bound to it report the reason, and independent routes keep routing.
    const message = `dsh-provider-proxy: 顶层默认代理配置无效：${error instanceof Error ? error.message : String(error)}`
    for (const [provider, raw] of Object.entries(config ?? {})) {
      if (raw?.enabled !== true) continue
      const boundToPreset = typeof raw.profileId === 'string' && raw.profileId.trim().length > 0
      if (!boundToPreset && raw.useDefault === true) {
        problems.set(provider, message)
      }
    }
    normalizedDefault = normalizeDefaultProxy({})
  }
  const buildOptions: RouteBuildOptions = {
    defaultProxy: normalizedDefault,
    profiles: options.profiles,
    requireEnabled: true,
    localDirect: options.localDirect !== false,
    bypassAll: options.bypassAll === true,
  }

  for (const [provider, raw] of Object.entries(config ?? {})) {
    if (raw?.enabled !== true) continue
    if (problems.has(provider)) continue
    try {
      const nextKey = routeEntryBuildKey(provider, raw, buildOptions)
      keys.set(provider, nextKey)
      const prior = options.previous?.get(provider)
      if (prior !== undefined && options.previousKeys?.get(provider) === nextKey) {
        entries.set(provider, prior)
        continue
      }
      const built = buildRouteEntry(provider, raw, buildOptions)
      if (!built.ok) problems.set(provider, built.problem)
      else entries.set(provider, built.entry)
    } catch (error) {
      problems.set(
        provider,
        error instanceof Error ? error.message : `dsh-provider-proxy: ${String(error)}`,
      )
    }
  }

  return { entries, problems, keys }
}

/** Close every dispatcher, ignoring individual failures. */
export async function closeTable(entries: Map<string, RouteEntry>): Promise<void> {
  const closing: Promise<unknown>[] = []
  for (const entry of entries.values()) {
    closing.push(entry.dispatcher.close().catch(() => undefined))
    for (const standby of entry.standbyDispatchers ?? []) {
      closing.push(standby.dispatcher.close().catch(() => undefined))
    }
  }
  await Promise.allSettled(closing)
  entries.clear()
}

export function endpointDisplayOrigin(raw: Partial<DefaultProxyValue> | undefined): string | undefined {
  try {
    const normalized = normalizeDefaultProxy(raw)
    if (!normalized.host || !Number.isInteger(normalized.port) || normalized.port < 1 || normalized.port > 65535) {
      return undefined
    }
    const route = withEndpoint({}, normalized) as ProviderProxyRouteValue
    return displayOrigin(route, proxyUrl(route))
  } catch {
    return undefined
  }
}

export { proxyUrl }
