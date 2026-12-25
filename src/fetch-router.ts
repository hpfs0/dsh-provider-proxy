/**
 * Provider-scoped fetch routing.
 *
 * DeepSeek Harness 0.2.0-rc.2 offers no supported seam for giving one LLM
 * provider its own transport:
 *
 * - `llm-deepseek` calls the unqualified global `fetch` with no `dispatcher`;
 * - `llm-pi-ai` delegates to the pi-ai SDK, whose HTTP layer DSH cannot
 *   configure (its own source notes a fetch/dispatcher hook does not exist);
 * - `LlmCallControls` carries only reasoningEffort/temperature/maxTokens/stop;
 * - `llm/stream` intercepts already-decoded `StreamChunk`s, i.e. after HTTP;
 * - `ctx.web` serves `web_search`/`web_fetch` only, never provider traffic;
 * - the official `@deepseek-ai/dsh-http-proxy` is a library with a private
 *   installer: one process-wide policy from env vars, no service, no Config.
 *
 * So the request is routed where the only available signal actually is: the
 * `llm/stream` waterfall, whose `options.provider` names the route. An
 * AsyncLocalStorage scope carries the chosen dispatcher over the stream, and a
 * thin `globalThis.fetch` wrapper applies it. Because every provider gets its
 * OWN dispatcher instance, one provider's proxy can never be picked up by
 * another provider's call — including two providers that resolve to the same
 * upstream host.
 *
 * IMPORTANT — one undici realm only. Node's built-in `fetch` uses an internal
 * undici and REJECTS a dispatcher built by the npm `undici` package with
 * `invalid onRequestStart method`, and vice versa. Every dispatcher here is
 * built from the npm `undici` that this module imports, so the wrapper must
 * dispatch through THAT same package's `fetch` rather than re-entering Node's.
 * The proxy therefore receives an absolute-form request line
 * (`GET http://host/path HTTP/1.1`), which is how an HTTP forward proxy is
 * addressed; an `https:` target is tunnelled with CONNECT.
 *
 * In-flight streams keep the dispatcher they started on; a configuration
 * change only affects new requests.
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { Request as UndiciRequest, fetch as undiciFetch } from 'undici'
import {
  normalizePoolRoutingPolicy,
  type BreakerConfig,
  type PoolRoutingPolicy,
} from './schema-defaults.js'
import { createLatencyTracker, type LatencyTracker } from './latency-routing.js'
import {
  CircuitBreakerOpenError,
  createCircuitBreakerRegistry,
  isCircuitBreakerOpenError,
  type CircuitBreakerRegistry,
} from './circuit-breaker.js'

/** Undici dispatcher, kept structurally typed so this file needs no undici types. */
export interface DispatcherLike {
  close(): Promise<void>
}

/**
 * The kind of traffic one router scope carries (N24).
 *
 * DSH exposes no provider identity on `ctx.web.search`, so the distinction has
 * to be made where the scope is entered: the `llm/stream` wrapper marks
 * `reasoning`, the `ctx.web.search` wrapper marks `search`. A scope that does
 * not say (every pre-1.1.0 call site, including the tests) stays `undefined`,
 * which is why the field is optional rather than defaulted here — this module
 * must not invent an answer it does not have.
 */
export type TrafficType = 'reasoning' | 'search'

/** What a route's target-host rules are told about the request. */
export interface TrafficContext {
  trafficType?: TrafficType
}

export const kNativeFetch = Symbol.for('dsh-provider-proxy.native-fetch')

/**
 * Collect every error object reachable through `.cause` and `AggregateError.errors`.
 *
 * `fetch` wraps transport failures in `TypeError: fetch failed` while hiding
 * the real socket code or HTTP 407 message down the chain, so both failover
 * detection and self-check/lastUse diagnostics walk the same graph.
 */
export function causesOf(error: unknown): unknown[] {
  const out: unknown[] = []
  const seen = new Set<unknown>()
  const queue: unknown[] = [error]
  while (queue.length > 0) {
    const node = queue.shift()
    if (node === null || typeof node !== 'object' || seen.has(node)) continue
    seen.add(node)
    out.push(node)
    const cause = (node as { cause?: unknown }).cause
    if (cause !== undefined && cause !== null) queue.push(cause)
    const errors = (node as { errors?: unknown }).errors
    if (Array.isArray(errors)) queue.push(...errors)
  }
  return out
}

/**
 * Whether a failed request may be re-sent directly.
 *
 * ONLY a failure that provably happened BEFORE the request could reach the
 * upstream qualifies — a refused connection, an unreachable host/network, or a
 * connect timeout. Those mean the proxy was never spoken to, so re-sending the
 * request cannot duplicate anything upstream.
 *
 * Two codes were deliberately REMOVED from the old list:
 *
 * - `ECONNRESET` means the peer closed a connection that already existed, so the
 *   request (a POST body included) may have been executed upstream and re-sending
 *   it is exactly how a non-idempotent call runs twice;
 * - `TimeoutError` is the CALLER's `AbortSignal.timeout` firing. It says nothing
 *   about whether the request left the machine, so it cannot authorise a retry.
 *
 * `ETIMEDOUT` stays: it is what the OS reports when a connection attempt itself
 * times out (undici's own connect timeout surfaces as `ConnectTimeoutError`).
 */
export function isNetworkFailoverError(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const chain = causesOf(error)
  const codes = chain
    .map(n => (n as { code?: unknown }).code)
    .filter((c): c is string => typeof c === 'string')
  const names = chain
    .map(n => (n as { name?: unknown }).name)
    .filter((name): name is string => typeof name === 'string')
  const messages = chain
    .map(n => (n as { message?: unknown }).message)
    .filter((m): m is string => typeof m === 'string')

  const failoverCodes = ['ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH']
  if (codes.some(c => failoverCodes.includes(c))) return true
  // `ConnectTimeoutError` is undici's connect-phase timeout. `TimeoutError` and
  // `AbortError` are NOT listed: both come from the caller's own abort signal.
  if (names.some(n => n === 'ConnectTimeoutError')) return true
  if (messages.some(m => m.includes('ECONNREFUSED') || m.includes('ETIMEDOUT') || m.includes('ConnectTimeoutError'))) return true
  // Proxy-side failures raised before the target ever sees a request:
  // - ProxyConnectionError (UND_ERR_PRX_CONN): undici wraps a socket reset/DNS
  //   failure during CONNECT establishment in this non-recoverable error;
  // - "Proxy response (<status>) !== 200 when HTTP Tunneling": the proxy refused
  //   CONNECT (407/502/503/504/...), surfaced by undici as RequestAbortedError
  //   (code UND_ERR_ABORTED) — distinguish it from caller aborts by its message;
  // - "Proxy Authentication Required (407)" (http:// target via ProxyAgent).
  if (codes.some(c => PROXY_TUNNEL_CODES.includes(c))) return true
  if (names.some(n => n === 'ProxyConnectionError' || n === 'ProxyAuthenticationError')) return true
  if (messages.some(isProxyTunnelMessage)) return true
  return false
}

const PROXY_TUNNEL_CODES = ['UND_ERR_PRX_CONN', 'UND_ERR_PRX_TLS']

function isProxyTunnelMessage(message: string): boolean {
  return (
    /^Proxy response \(\d+\) !== 200 when HTTP Tunneling/.test(message) ||
    message.includes('Proxy Authentication Required') ||
    message.includes('Proxy-Authorization') ||
    message.includes('Proxy Connection failed')
  )
}

/**
 * Extract the HTTP status of a proxy refusal from an undici error chain, when
 * the proxy answered with a status code instead of forwarding the request:
 * - http:// via ProxyAgent + 407 -> `InvalidArgumentError("Proxy Authentication Required (407)")`;
 * - https:// CONNECT via ProxyAgent -> `AbortError("Proxy response (407) !== 200 when HTTP Tunneling")`.
 * Returns `undefined` when the failure is not a proxy status refusal.
 */
export function proxyErrorStatus(error: unknown): number | undefined {
  if (error === null || typeof error !== 'object') return undefined
  for (const node of causesOf(error)) {
    const message = (node as { message?: unknown }).message
    if (typeof message !== 'string') continue
    const tunnelMatch = /^Proxy response \((\d+)\) !== 200 when HTTP Tunneling/.exec(message)
    if (tunnelMatch !== null) {
      const status = Number.parseInt(tunnelMatch[1], 10)
      if (Number.isInteger(status) && status >= 100 && status <= 599) return status
    }
    if (
      message.includes('Proxy Authentication Required (407)') ||
      (message.includes('Proxy') && message.includes('(407)'))
    ) {
      return 407
    }
  }
  return undefined
}

/** Whether an error represents the proxy demanding authentication (HTTP 407). */
export function isProxyAuthError(error: unknown): boolean {
  if (proxyErrorStatus(error) === 407) return true
  if (error === null || typeof error !== 'object') return false
  for (const node of causesOf(error)) {
    const name = (node as { name?: unknown }).name
    if (name === 'ProxyAuthenticationError' || name === 'ProxyAuthentication') return true
    const message = (node as { message?: unknown }).message
    if (typeof message === 'string' && /\b407\b/.test(message) && /proxy/i.test(message)) return true
  }
  return false
}

/**
 * Whether a request can be sent a SECOND time.
 *
 * A body undici can serialize again and again (string, buffer, typed array,
 * `URLSearchParams`, `FormData`, `Blob`) is replayable. A stream — a Node
 * Readable, a web ReadableStream, an async iterable — is consumed by the first
 * attempt, so a fallback would throw `TypeError: body used already` and swallow
 * the real proxy error. A `Request` carries its own body, so it is only replayable
 * when that body is empty.
 */
export function canReplayRequest(input: unknown, init: unknown): boolean {
  if (init === undefined || init === null) {
    // No init: a `Request` may still carry its own body, and only an empty one can
    // be sent again. A string or URL input has no body at all.
    const request = input as { body?: unknown } | null | undefined
    if (request !== null && typeof request === 'object' && 'body' in request) {
      return request.body === null || request.body === undefined
    }
    return true
  }
  const body = (init as { body?: unknown }).body
  if (body === undefined || body === null) {
    // An init object without a body does not replace the Request's own body:
    // `fetch(requestWithBody, { signal })` still sends the Request body, and
    // that body is not replayable once the first attempt consumed it.
    const request = input as { body?: unknown } | null | undefined
    if (request !== null && typeof request === 'object' && 'body' in request) {
      return request.body === null || request.body === undefined
    }
    return true
  }
  if (typeof body === 'string') return true
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) return true
  if (typeof Blob !== 'undefined' && body instanceof Blob) return true
  if (typeof FormData !== 'undefined' && body instanceof FormData) return true
  if (typeof ArrayBuffer !== 'undefined' && (body instanceof ArrayBuffer || ArrayBuffer.isView(body))) {
    return true
  }
  return false
}

/**
 * Whether a request may be retried after a 5xx response.
 *
 * A connection-establishment failure never reached the upstream, so it is safe
 * to retry any method (subject to the body being replayable). A 502/503/504 is
 * different: the proxy may have already forwarded the request, so only an
 * HTTP-idempotent method may be sent a second time. POST/PATCH are excluded —
 * retrying them risks duplicate generations or side effects.
 */
const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'TRACE', 'PUT', 'DELETE'])

export function isIdempotentRequest(input: unknown, init: unknown): boolean {
  const fromInit = (init as { method?: unknown } | undefined)?.method
  const fromInput = (input as { method?: unknown } | null | undefined)?.method
  const method = typeof fromInit === 'string'
    ? fromInit
    : typeof fromInput === 'string'
      ? fromInput
      : 'GET'
  return IDEMPOTENT_METHODS.has(method.toUpperCase())
}

/** Read the caller's abort signal from an init object or a Request input. */
function requestSignal(input: unknown, init: unknown): AbortSignal | undefined {
  const fromInit = (init as { signal?: unknown } | undefined)?.signal
  const fromInput = (input as { signal?: unknown } | null | undefined)?.signal
  const value = fromInit ?? fromInput
  return value !== null &&
    typeof value === 'object' &&
    typeof (value as AbortSignal).aborted === 'boolean' &&
    typeof (value as AbortSignal).addEventListener === 'function'
    ? (value as AbortSignal)
    : undefined
}

function abortError(signal: AbortSignal | undefined): unknown {
  return signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError')
}

/**
 * Sleep for a retry, stopping immediately when the caller aborts.
 *
 * A bare `setTimeout` keeps the request alive past the caller's deadline: the
 * signal only becomes visible on the NEXT fetch attempt, so a 200ms timeout
 * with a 5s backoff would reject seconds late.
 */
async function sleepWithSignal(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted) throw abortError(signal)
  if (ms <= 0) return
  await new Promise<void>((resolve, reject) => {
    let settled = false
    const finish = (settle: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      settle()
    }
    const timer = setTimeout(() => finish(resolve), ms)
    const onAbort = (): void => finish(() => reject(abortError(signal)))
    signal?.addEventListener('abort', onAbort, { once: true })
    // Aborted between the initial check and the listener registration.
    if (signal?.aborted) onAbort()
  })
}

/**
 * Full Jitter exponential backoff (N29):
 * Delay = random(0, min(maxDelayMs, baseMs * 2^attempt))
 */
export function fullJitterBackoff(attempt: number, baseMs: number, maxDelayMs = 5000): number {
  if (baseMs <= 0) return 0
  const cap = Math.min(maxDelayMs, baseMs * Math.pow(2, attempt))
  return Math.floor(Math.random() * (cap + 1))
}

export interface StandbyDispatcher {
  profileId: string
  dispatcher: DispatcherLike
  proxyOrigin?: string
  nodeKey?: string
  breakerConfig?: Partial<BreakerConfig>
}

export interface RouterStore {
  dispatcher: DispatcherLike
  standbyDispatchers?: readonly StandbyDispatcher[]
  enableProxyFailover?: boolean
  poolRoutingPolicy?: PoolRoutingPolicy
  poolKey?: string
  primaryNodeKey?: string
  latencyTracker?: LatencyTracker
  breakerConfig?: Partial<BreakerConfig>
  circuitBreaker?: CircuitBreakerRegistry
  onCircuitOpen?: (nodeKey: string, error: CircuitBreakerOpenError) => void
  failbackCooldownMs?: number
  isPrimaryFailed?: () => boolean
  markPrimaryFailed?: () => void
  markPrimaryRecovered?: () => void
  primaryFailedAt?: number
  onFailover?: (profileId: string) => void
  /** Maximum retry attempts on connection error or 502/503/504 (0-3, default 0: off) (N29). */
  retryAttempts?: number
  /** Base delay in ms for Full Jitter exponential backoff (default 200) (N29). */
  retryBackoffBaseMs?: number
  /** Hook called whenever a retry attempt is initiated (N29). */
  onRetry?: (attempt: number, reason: unknown) => void
  /** Called once per request that actually leaves through the proxy. */
  onHit?: () => void
  /**
   * Called once the request is ANSWERED — a response arrives, or it fails
   * outright.
   *
   * "Answered" is the point at which `fetch` resolves, i.e. response HEADERS,
   * NOT the end of the body. `ok` therefore means "a response below 500 came
   * back", exactly as the connection self-check reads it; it does NOT mean the
   * whole stream ran to completion. A body cut off mid-transfer still reads ok,
   * and that is deliberate: the body is a lazily-consumed stream a proxy must
   * forward without draining, so its end is not observable here. The card's
   * "last ok" carries that same meaning.
   *
   * `detail` is the response on success, or the raw error on failure — left
   * unclassified so the caller can name the failure with whatever error
   * vocabulary it already has.
   */
  onSettle?: (
    ok: boolean,
    detail: unknown,
    meta?: { fallback?: boolean; failoverProfileId?: string; selectedProfileId?: string; retries?: number; ms?: number },
  ) => void
  /**
   * Decide whether one request is proxied or sent directly, given its target
   * host (`undefined` when the input carries no parsable URL). Absent means
   * "always proxy within this scope".
   *
   * The second argument carries the scope's traffic type, so a rule that only
   * applies to search (or only to model calls) can tell them apart without a
   * second router. Existing one-argument rules keep working unchanged.
   */
  decide?: (host: string | undefined, context: TrafficContext) => 'proxy' | 'direct'
  /** What this scope carries; see {@link TrafficType}. */
  trafficType?: TrafficType
  enableFallbackDirect?: boolean
  onFallback?: () => void
  bypassAll?: boolean
  /**
   * Release the claim the caller took on this scope's dispatcher.
   *
   * A settings write rebuilds the whole proxy table and retires the previous one,
   * while a stream created BEFORE the write is only consumed AFTER it (an adapter
   * runs on the first `next()`). Closing that generation's dispatcher blindly
   * failed a request the user had already started, so the caller keeps a claim and
   * the rebuild waits for it. This hook says when waiting is over: at the moment
   * the scope initiates a request (from then on undici itself keeps it alive
   * through a close), or when a wrapped stream ends, fails or is abandoned
   * without ever issuing one.
   *
   * It is called from more than one of those points, so the callback must be
   * idempotent — the Host's release is, and it is the only caller.
   */
  onLeaseRelease?: () => void
}

/** Shared across every plugin instance in one process, keyed so copies cooperate. */
const STATE_KEY = Symbol.for('dsh-provider-proxy.fetch-router.v1')

interface RouterState {
  owners: number
  storage: AsyncLocalStorage<RouterStore>
  originalFetch: typeof globalThis.fetch
  routedFetch: typeof globalThis.fetch
  descriptor?: PropertyDescriptor
  latencyTracker: LatencyTracker
  circuitBreaker: CircuitBreakerRegistry
  dispatcherKeys: WeakMap<DispatcherLike, string>
  nextDispatcherId: number
}

/**
 * The host a fetch input targets, or `undefined` when it carries none.
 *
 * `new URL` THROWS on a relative or malformed input instead of returning
 * `undefined`, so every branch is guarded; an unparsable input falls through to
 * `undefined`, and the scope's `decide` decides what that means (the plugin's
 * route treats it as "keep proxying", i.e. fail-closed).
 */
function requestHost(input: unknown): string | undefined {
  try {
    if (typeof input === 'string') return new URL(input).hostname
    if (input instanceof URL) return input.hostname
    const url = (input as { url?: unknown } | null | undefined)?.url
    if (typeof url === 'string') return new URL(url).hostname
  } catch {
    return undefined
  }
  return undefined
}

/**
 * Normalize a foreign `Request` (such as Node's built-in `globalThis.Request`)
 * into a URL string + plain init object for npm `undici`'s `fetch`.
 *
 * Node's `globalThis.Request` belongs to Node's internal undici realm; handing
 * it directly to npm `undici.fetch` fails its internal brand check and falls
 * back to `String(input)` ("Failed to parse URL from [object Request]").
 */
function normalizeUndiciCall(
  input: Parameters<typeof globalThis.fetch>[0],
  init: Parameters<typeof globalThis.fetch>[1],
): { target: Parameters<typeof globalThis.fetch>[0]; init: Record<string, unknown> | undefined } {
  const rawInit = init as Record<string, unknown> | undefined
  if (
    input === null ||
    typeof input !== 'object' ||
    input instanceof URL ||
    input instanceof UndiciRequest ||
    typeof (input as { url?: unknown }).url !== 'string'
  ) {
    return { target: input, init: rawInit }
  }
  const req = input as Request
  const merged: Record<string, unknown> = { ...(rawInit ?? {}) }
  if (merged.method === undefined && typeof req.method === 'string') merged.method = req.method
  if (merged.headers === undefined && req.headers !== undefined) {
    const entries = (req.headers as unknown as { entries?: () => Iterable<[string, string]> }).entries
    merged.headers = typeof entries === 'function' ? Array.from(entries.call(req.headers)) : req.headers
  }
  if (merged.signal === undefined && req.signal !== undefined) merged.signal = req.signal
  if (merged.redirect === undefined && req.redirect !== undefined) merged.redirect = req.redirect
  if (merged.referrer === undefined && typeof req.referrer === 'string' && req.referrer.length > 0) {
    merged.referrer = req.referrer
  }
  if (merged.referrerPolicy === undefined && typeof req.referrerPolicy === 'string' && req.referrerPolicy.length > 0) {
    merged.referrerPolicy = req.referrerPolicy
  }
  if (!('body' in merged) && req.body !== null && req.body !== undefined) {
    merged.body = req.body
    if (merged.duplex === undefined) merged.duplex = 'half'
  }
  return { target: req.url, init: merged }
}

function installSharedRouter(): RouterState {
  const current = (globalThis as Record<symbol, RouterState | undefined>)[STATE_KEY]
  if (current !== undefined) {
    current.owners += 1
    return current
  }

  if (typeof globalThis.fetch !== 'function') {
    throw new Error('dsh-provider-proxy: this Node runtime does not expose global fetch')
  }

  const storage = new AsyncLocalStorage<RouterStore>()
  const originalFetch = globalThis.fetch
  if ((globalThis as Record<symbol, unknown>)[kNativeFetch] === undefined) {
    Object.defineProperty(globalThis, kNativeFetch, {
      configurable: true,
      enumerable: false,
      writable: true,
      value: originalFetch,
    })
  }
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch')

  const defaultLatencyTracker = createLatencyTracker()
  const defaultCircuitBreaker = createCircuitBreakerRegistry()
  const dispatcherKeys = new WeakMap<DispatcherLike, string>()
  let nextDispatcherId = 1
  const nodeKeyFor = (dispatcher: DispatcherLike, explicit?: string): string => {
    if (typeof explicit === 'string' && explicit.length > 0) return explicit
    let key = dispatcherKeys.get(dispatcher)
    if (key === undefined) {
      key = `disp:${nextDispatcherId++}`
      dispatcherKeys.set(dispatcher, key)
    }
    return key
  }

  const routedFetch = function routedFetch(
    this: unknown,
    input: Parameters<typeof globalThis.fetch>[0],
    init?: Parameters<typeof globalThis.fetch>[1],
  ): ReturnType<typeof globalThis.fetch> {
    const active = storage.getStore()
    // No scope, or a caller that already picked a dispatcher: stay out of the way.
    if (active === undefined) return originalFetch.call(globalThis, input, init)
    if (init !== undefined && init !== null && (init as { dispatcher?: unknown }).dispatcher !== undefined) {
      return originalFetch.call(globalThis, input, init)
    }
    // Global emergency bypass all: short-circuit directly to native fetch.
    if (active.bypassAll === true) {
      return originalFetch.call(globalThis, input, init)
    }

    // A `direct` verdict from the route's target-host rules keeps the native
    // path, exactly as if there were no scope at all.
    if (
      active.decide !== undefined &&
      active.decide(requestHost(input), { trafficType: active.trafficType }) === 'direct'
    ) {
      return originalFetch.call(globalThis, input, init)
    }
    // Counted at INITIATION: the request is about to cross the proxy. A stream
    // abandoned later still counts, which is the documented semantics.
    active.onHit?.()
    // Same undici realm as the dispatcher — Node's own fetch would reject it.
    // The init is passed through structurally: the DOM `RequestInit` and the
    // undici one disagree on `body`/`duplex`, so both are erased here.
    const nativeFetch =
      ((globalThis as Record<symbol, unknown>)[kNativeFetch] as typeof globalThis.fetch | undefined) ??
      originalFetch

    const failbackCooldownMs = active.failbackCooldownMs ?? 10_000
    const checkPrimaryFailed = (): boolean => {
      if (typeof active.isPrimaryFailed === 'function') {
        return active.isPrimaryFailed()
      }
      if (typeof active.primaryFailedAt === 'number') {
        return Date.now() - active.primaryFailedAt < failbackCooldownMs
      }
      return false
    }

    const setPrimaryFailed = () => {
      active.markPrimaryFailed?.()
      active.primaryFailedAt = Date.now()
    }

    const setPrimaryRecovered = () => {
      active.markPrimaryRecovered?.()
      active.primaryFailedAt = undefined
    }

    type Candidate =
      | {
          kind: 'primary'
          dispatcher: DispatcherLike
          nodeKey: string
          isHealthy: boolean
          breakerConfig?: Partial<BreakerConfig>
        }
      | {
          kind: 'standby'
          profileId: string
          dispatcher: DispatcherLike
          nodeKey: string
          isHealthy: boolean
          breakerConfig?: Partial<BreakerConfig>
        }

    const policy = normalizePoolRoutingPolicy(active.poolRoutingPolicy)
    const tracker = active.latencyTracker ?? defaultLatencyTracker
    const breaker = active.circuitBreaker ?? state.circuitBreaker
    const isPrimaryDown = checkPrimaryFailed()
    const rawCandidates: Candidate[] = []
    const hasStandbys =
      active.enableProxyFailover === true &&
      Array.isArray(active.standbyDispatchers) &&
      active.standbyDispatchers.length > 0

    const primaryNodeKey = nodeKeyFor(active.dispatcher, active.primaryNodeKey)
    const primaryBreakerOpen = breaker.peekState(primaryNodeKey, active.breakerConfig) === 'open'
    rawCandidates.push({
      kind: 'primary',
      dispatcher: active.dispatcher,
      nodeKey: primaryNodeKey,
      isHealthy: !isPrimaryDown && !primaryBreakerOpen,
      breakerConfig: active.breakerConfig,
    })
    if (hasStandbys) {
      for (const s of active.standbyDispatchers!) {
        const sNodeKey = nodeKeyFor(s.dispatcher, s.nodeKey ?? s.proxyOrigin ?? s.profileId)
        const sBreakerCfg = s.breakerConfig ?? active.breakerConfig
        rawCandidates.push({
          kind: 'standby',
          profileId: s.profileId,
          dispatcher: s.dispatcher,
          nodeKey: sNodeKey,
          isHealthy: breaker.peekState(sNodeKey, sBreakerCfg) !== 'open',
          breakerConfig: sBreakerCfg,
        })
      }
    }

    // Key SWRR state by logical pool (provider route) and policy only: stale
    // node keys are pruned inside selectCandidates on each selection, so changing
    // pool membership or failover toggles cannot leak orphaned pool maps.
    const swrrPoolKey = `${active.poolKey ?? primaryNodeKey}\u0000${policy}`
    const candidates = tracker.selectCandidates(policy, swrrPoolKey, rawCandidates)

    let isFallback = false
    let sawAuthError = false
    let failoverProfileId: string | undefined
    let selectedProfileId: string | undefined
    let primaryFailedThisCall = false
    let lastElapsedMs: number | undefined

    const maxRetries = Math.max(0, Math.min(3, active.retryAttempts ?? 0))
    const baseBackoffMs = active.retryBackoffBaseMs ?? 200
    const signal = requestSignal(input, init)
    const undiciCall = normalizeUndiciCall(input, init)
    let totalRetries = 0

    const execute = async (): Promise<any> => {
      let lastError: unknown
      for (let i = 0; i < candidates.length; i++) {
        const candidate = candidates[i]
        const permit = breaker.allowRequest(candidate.nodeKey, candidate.breakerConfig)
        if (!permit.allowed) {
          if (breaker.snapshot(candidate.nodeKey, candidate.breakerConfig).lastError === 'HTTP_407') {
            sawAuthError = true
          }
          const openError = new CircuitBreakerOpenError(candidate.nodeKey, permit.cooldownRemainingMs)
          if (lastError === undefined) lastError = openError
          if (candidate.kind === 'primary') primaryFailedThisCall = true
          active.onCircuitOpen?.(candidate.nodeKey, openError)
          continue
        }

        let firstAttemptOnCandidate = true
        while (true) {
          // A retry after backoff must respect a breaker that tripped (from a
          // concurrent request) during the wait — Open means zero outbound calls.
          if (!firstAttemptOnCandidate) {
            const nowSnap = breaker.snapshot(candidate.nodeKey, candidate.breakerConfig)
            if (nowSnap.state === 'open') {
              lastError = new CircuitBreakerOpenError(candidate.nodeKey, nowSnap.cooldownRemainingMs)
              if (candidate.kind === 'primary') {
                setPrimaryFailed()
                primaryFailedThisCall = true
              }
              break
            }
          }
          firstAttemptOnCandidate = false
          let retry5xxDelay: number | undefined
          const attemptStarted = performance.now()
          try {
            const response = await undiciFetch(undiciCall.target as never, {
              ...(undiciCall.init ?? {}),
              dispatcher: candidate.dispatcher as never,
            } as never)
            const elapsedMs = Math.max(0, performance.now() - attemptStarted)
            lastElapsedMs = Math.round(elapsedMs)

            // N29: HTTP 502/503/504 retryable if body is replayable and retries remain
            // (Half-Open permits strictly 1 single trial attempt without N29 amplification)
            if (
              !permit.isProbe &&
              typeof response?.status === 'number' &&
              (response.status === 502 || response.status === 503 || response.status === 504) &&
              totalRetries < maxRetries &&
              isIdempotentRequest(input, init) &&
              canReplayRequest(input, init)
            ) {
              tracker.recordFailure(candidate.nodeKey, Date.now(), true)
              const snap = breaker.recordFailure(
                candidate.nodeKey,
                candidate.breakerConfig,
                `HTTP_${response.status}`,
                permit,
              )
              if (signal?.aborted) throw abortError(signal)
              if (snap.state === 'open') {
                if (candidate.kind === 'primary') {
                  setPrimaryFailed()
                  primaryFailedThisCall = true
                }
                const hasRemainingCandidate = candidates
                  .slice(i + 1)
                  .some(c => breaker.peekState(c.nodeKey, c.breakerConfig) !== 'open')
                if (hasRemainingCandidate) {
                  try {
                    await response.body?.cancel?.()
                  } catch {}
                  lastError = new CircuitBreakerOpenError(candidate.nodeKey, snap.cooldownRemainingMs)
                  break
                }
                if (candidate.kind === 'standby') {
                  selectedProfileId = candidate.profileId
                  if (policy === 'priority' || isPrimaryDown || primaryBreakerOpen || primaryFailedThisCall) {
                    failoverProfileId = candidate.profileId
                    active.onFailover?.(candidate.profileId)
                  }
                }
                return response
              }
              try {
                await response.body?.cancel?.()
              } catch {}
              totalRetries += 1
              active.onRetry?.(totalRetries, response)
              retry5xxDelay = fullJitterBackoff(totalRetries - 1, baseBackoffMs)
            } else {
              const responseOk =
                typeof response?.status === 'number'
                  ? response.status < 500 && response.status !== 407
                  : true
              if (responseOk) {
                tracker.recordSuccess(candidate.nodeKey, elapsedMs, Date.now(), true)
                breaker.recordSuccess(candidate.nodeKey, candidate.breakerConfig, permit)
              } else {
                tracker.recordFailure(candidate.nodeKey, Date.now(), true)
                const snap = breaker.recordFailure(
                  candidate.nodeKey,
                  candidate.breakerConfig,
                  `HTTP_${response.status}`,
                  permit,
                )
                if (response.status === 407) {
                  sawAuthError = true
                }
                if (snap.state === 'open' || response.status === 407) {
                  if (candidate.kind === 'primary') {
                    setPrimaryFailed()
                    primaryFailedThisCall = true
                  }
                  const safeToFailover =
                    canReplayRequest(input, init) &&
                    (response.status === 407 || isIdempotentRequest(input, init))
                  const hasRemainingCandidate =
                    safeToFailover &&
                    candidates
                      .slice(i + 1)
                      .some(c => breaker.peekState(c.nodeKey, c.breakerConfig) !== 'open')
                  if (hasRemainingCandidate) {
                    try {
                      await response.body?.cancel?.()
                    } catch {}
                    lastError =
                      snap.state === 'open'
                        ? new CircuitBreakerOpenError(candidate.nodeKey, snap.cooldownRemainingMs)
                        : new Error('Proxy Authentication Required (407)')
                    break
                  }
                }
              }
              if (candidate.kind === 'primary') {
                if (responseOk) setPrimaryRecovered()
              } else {
                selectedProfileId = candidate.profileId
                if (policy === 'priority' || isPrimaryDown || primaryBreakerOpen || primaryFailedThisCall) {
                  failoverProfileId = candidate.profileId
                  active.onFailover?.(candidate.profileId)
                }
              }
              return response
            }
          } catch (error: unknown) {
            lastError = error
            if (signal?.aborted) {
              if (permit.isProbe) breaker.releaseProbe(candidate.nodeKey, permit.permitToken)
              throw error
            }
            tracker.recordFailure(candidate.nodeKey, Date.now(), true)
            const proxyStatus = proxyErrorStatus(error)
            const isAuthFailure = proxyStatus === 407 || isProxyAuthError(error)
            const errCode = isAuthFailure
              ? 'HTTP_407'
              : proxyStatus !== undefined
                ? `HTTP_${proxyStatus}`
                : causesOf(error)
                    .map(n => (n as { code?: unknown }).code)
                    .find((c): c is string => typeof c === 'string' && c.length > 0) ??
                  (error as { name?: unknown } | null | undefined)?.name
            const snap = breaker.recordFailure(
              candidate.nodeKey,
              candidate.breakerConfig,
              typeof errCode === 'string' ? errCode : undefined,
              permit,
            )
            if (isAuthFailure) {
              // Proxy refused credentials: retrying the same credentials on the
              // same proxy cannot succeed, and must NEVER fall back to direct
              // (that would bypass the proxy the user required). Fail over to a
              // healthy standby instead when the body can be replayed.
              sawAuthError = true
              if (candidate.kind === 'primary') {
                setPrimaryFailed()
                primaryFailedThisCall = true
              }
              if (!canReplayRequest(input, init)) throw error
              break
            }
            if (proxyStatus !== undefined) {
              // Proxy refused CONNECT with a non-200 status (e.g. 502/503/504):
              // undici throws RequestAbortedError instead of returning a
              // Response. Retry transient proxy statuses (5xx/429) for idempotent
              // requests while the breaker stays closed, then fail over.
              if (candidate.kind === 'primary') {
                setPrimaryFailed()
                primaryFailedThisCall = true
              }
              if (!canReplayRequest(input, init)) throw error
              if (
                (proxyStatus >= 500 || proxyStatus === 429) &&
                !permit.isProbe &&
                snap.state !== 'open' &&
                totalRetries < maxRetries &&
                isIdempotentRequest(input, init)
              ) {
                if (signal?.aborted) throw abortError(signal)
                totalRetries += 1
                active.onRetry?.(totalRetries, error)
                const delay = fullJitterBackoff(totalRetries - 1, baseBackoffMs)
                await sleepWithSignal(delay, signal)
                continue
              }
              break
            }
            if (!isNetworkFailoverError(error)) {
              if (snap.state === 'open' && candidate.kind === 'primary') {
                setPrimaryFailed()
                primaryFailedThisCall = true
              }
              throw error
            }
            if (!canReplayRequest(input, init)) {
              // The request body cannot be sent twice, so this request cannot
              // fail over — but the primary is demonstrably down. Record it so
              // the NEXT request (including a new streaming upload) starts with
              // the standbys instead of hitting the dead node again.
              if (candidate.kind === 'primary') {
                setPrimaryFailed()
                primaryFailedThisCall = true
              }
              throw error
            }

            // N29: retry connection errors on current candidate before failing over
            // (only while breaker stays closed and not in a single-probe Half-Open trial)
            if (!permit.isProbe && snap.state !== 'open' && totalRetries < maxRetries) {
              if (signal?.aborted) throw abortError(signal)
              totalRetries += 1
              active.onRetry?.(totalRetries, error)
              const delay = fullJitterBackoff(totalRetries - 1, baseBackoffMs)
              await sleepWithSignal(delay, signal)
              continue
            }

            if (candidate.kind === 'primary') {
              setPrimaryFailed()
              primaryFailedThisCall = true
            }
            break
          }
          if (retry5xxDelay !== undefined) {
            await sleepWithSignal(retry5xxDelay, signal)
            continue
          }
        }
      }

      if (
        active.enableFallbackDirect &&
        (isNetworkFailoverError(lastError) || isCircuitBreakerOpenError(lastError)) &&
        !sawAuthError &&
        !isProxyAuthError(lastError) &&
        canReplayRequest(input, init)
      ) {
        isFallback = true
        lastElapsedMs = undefined
        active.onFallback?.()
        return nativeFetch.call(globalThis, input, init)
      }
      throw lastError
    }

    const promise = execute().finally(() => {
      active.onLeaseRelease?.()
    })

    if (active.onSettle !== undefined) {
      const settle = active.onSettle
      void promise
        .then(
          (response: any) => {
            const ok =
              typeof response?.status === 'number'
                ? response.status < 500 && response.status !== 407
                : true
            settle(ok, response, {
              fallback: isFallback,
              failoverProfileId,
              selectedProfileId,
              retries: totalRetries,
              ...(lastElapsedMs !== undefined ? { ms: lastElapsedMs } : {}),
            })
          },
          (error: unknown) =>
            settle(false, error, {
              fallback: isFallback,
              failoverProfileId,
              selectedProfileId,
              retries: totalRetries,
              ...(lastElapsedMs !== undefined ? { ms: lastElapsedMs } : {}),
            }),
        )
        .catch(() => undefined)
    }
    return promise as never
  }

  // A host may expose `fetch` as an accessor property (get/set), as the DSH
  // desktop runtime does. Spreading such a descriptor copies the accessors,
  // and adding `value` to them is illegal in V8 ("Cannot both specify
  // accessors and a value or writable attribute"), so build a plain data
  // descriptor from the fields that can be carried over. `release()` restores
  // the descriptor captured above, accessor hosts included.
  Object.defineProperty(globalThis, 'fetch', {
    configurable: descriptor?.configurable ?? true,
    enumerable: descriptor?.enumerable ?? true,
    writable: true,
    value: routedFetch,
  })

  const state: RouterState = {
    owners: 1,
    storage,
    originalFetch,
    routedFetch,
    descriptor,
    latencyTracker: defaultLatencyTracker,
    circuitBreaker: defaultCircuitBreaker,
    dispatcherKeys,
    nextDispatcherId,
  }
  Object.defineProperty(globalThis, STATE_KEY, {
    configurable: true,
    value: state,
  })
  return state
}

/**
 * Re-apply the AsyncLocalStorage scope to every iterator operation.
 *
 * This is essential, not cosmetic: an adapter's stream is consumed lazily, so
 * the HTTP call typically happens inside a later `next()`, long after
 * `als.run(...)` returned. Without wrapping the iterator, every request would
 * silently fall back to the default dispatcher.
 */
function contextualIterable(
  storage: AsyncLocalStorage<RouterStore>,
  store: RouterStore,
  factory: () => AsyncIterable<unknown>,
): AsyncIterable<unknown> {
  return {
    [Symbol.asyncIterator]() {
      let iterator: AsyncIterator<unknown> | undefined

      const ensureIterator = (): AsyncIterator<unknown> => {
        if (iterator !== undefined) return iterator
        const iterable = factory()
        if (iterable === null || typeof iterable?.[Symbol.asyncIterator] !== 'function') {
          throw new TypeError('dsh-provider-proxy: llm/stream next() did not return an AsyncIterable')
        }
        iterator = iterable[Symbol.asyncIterator]()
        return iterator
      }

      const invoke = (
        method: 'next' | 'return' | 'throw',
        hasValue: boolean,
        value?: unknown,
      ): Promise<IteratorResult<unknown>> =>
        storage.run(store, () => {
          // A stream abandoned before its first next() must not touch the adapter.
          if (method === 'return' && iterator === undefined) {
            store.onLeaseRelease?.()
            return Promise.resolve({ done: true, value })
          }
          if (method === 'throw' && iterator === undefined) {
            store.onLeaseRelease?.()
            return Promise.reject(value)
          }
          try {
            const target = ensureIterator()
            const operation = target[method]
            if (typeof operation !== 'function') {
              store.onLeaseRelease?.()
              if (method === 'return') return Promise.resolve({ done: true, value })
              return Promise.reject(value)
            }
            const result = Promise.resolve(
              Reflect.apply(operation, target, hasValue ? [value] : []),
            )
            // A stream that ends without ever issuing a request must release its
            // claim too, or a retired dispatcher would never be closed at all.
            return result.then(
              outcome => {
                if ((outcome as { done?: unknown } | undefined)?.done === true) {
                  store.onLeaseRelease?.()
                }
                return outcome
              },
              error => {
                store.onLeaseRelease?.()
                throw error
              },
            )
          } catch (error) {
            store.onLeaseRelease?.()
            return Promise.reject(error)
          }
        })

      return {
        next: (...args: [] | [unknown]) => invoke('next', args.length > 0, args[0]),
        return: (...args: [] | [unknown]) => invoke('return', args.length > 0, args[0]),
        throw: (...args: [] | [unknown]) => invoke('throw', args.length > 0, args[0]),
        [Symbol.asyncIterator]() {
          return this
        },
      }
    },
  }
}

export interface FetchRouter {
  /** Run one synchronous callback inside the scope. */
  run(store: RouterStore, callback: () => unknown): unknown
  /** Wrap a lazy stream so every consumption step keeps the scope. */
  wrap(store: RouterStore, factory: () => AsyncIterable<unknown>): AsyncIterable<unknown>
  /** Release this holder; the shim is removed once the last holder releases. */
  release(): void
}

/** Install (or share) the single process-wide fetch shim. */
export function acquireFetchRouter(): FetchRouter {
  const state = installSharedRouter()
  let released = false

  return {
    run(store, callback) {
      return state.storage.run(store, callback)
    },
    wrap(store, factory) {
      return contextualIterable(state.storage, store, factory)
    },
    release() {
      if (released) return
      released = true
      state.owners -= 1
      if (state.owners !== 0) return

      if (globalThis.fetch === state.routedFetch) {
        if (state.descriptor === undefined) delete (globalThis as { fetch?: unknown }).fetch
        else Object.defineProperty(globalThis, 'fetch', state.descriptor)
      }
      delete (globalThis as Record<symbol, unknown>)[STATE_KEY]
      delete (globalThis as Record<symbol, unknown>)[kNativeFetch]
      state.storage.disable()
    },
  }
}
