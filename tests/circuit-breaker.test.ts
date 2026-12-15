import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createServer as createTcpServer } from 'node:net'
import { EventEmitter } from 'node:events'
import { ProxyAgent } from 'undici'

import {
  CircuitBreakerOpenError,
  acquireFetchRouter,
  apply,
  createCircuitBreakerRegistry,
  isCircuitBreakerOpenError,
} from '../lib/index.js'

async function startOriginServer() {
  let hits = 0
  const server = createServer((_req, res) => {
    hits += 1
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ origin: true, hits }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const { port } = server.address() as { port: number }
  return {
    port,
    url: `http://127.0.0.1:${port}/upstream`,
    getHits: () => hits,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

async function startCountingRejectingProxy() {
  let tcpConnections = 0
  const server = createTcpServer(socket => {
    tcpConnections += 1
    socket.destroy()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const { port } = server.address() as { port: number }
  return {
    port,
    getConnections: () => tcpConnections,
    resetConnections: () => {
      tcpConnections = 0
    },
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

async function startHealthyProxy(name = 'healthy') {
  let hits = 0
  const server = createServer((_req, res) => {
    hits += 1
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ via: name, hits }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const { port } = server.address() as { port: number }
  return {
    port,
    getHits: () => hits,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

async function startSwitchableProxy() {
  let healthy = false
  let connections = 0
  let httpHits = 0
  const server = createServer((_req, res) => {
    httpHits += 1
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ recovered: true, httpHits }))
  })
  server.on('connection', socket => {
    connections += 1
    if (!healthy) {
      socket.destroy()
    }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const { port } = server.address() as { port: number }
  return {
    port,
    setHealthy: (v: boolean) => {
      healthy = v
    },
    getConnections: () => connections,
    resetConnections: () => {
      connections = 0
    },
    getHttpHits: () => httpHits,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

async function getUnusedPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const { port } = server.address() as { port: number }
  await new Promise<void>(resolve => server.close(() => resolve()))
  return port
}

test('N28: state machine trips on 5 consecutive failures, fast-fails during 30s cooldown, and recovers via Half-Open', () => {
  let now = 1_000_000
  const transitions: string[] = []
  const registry = createCircuitBreakerRegistry({
    now: () => now,
    onStateChange: ev => {
      transitions.push(`${ev.previousState}->${ev.state}`)
    },
  })

  // 4 consecutive failures stay closed
  for (let i = 0; i < 4; i++) {
    const snap = registry.recordFailure('node-1', undefined, 'ECONNREFUSED')
    assert.equal(snap.state, 'closed')
    assert.equal(snap.consecutiveFailures, i + 1)
  }
  // 5th consecutive failure opens the circuit
  const opened = registry.recordFailure('node-1', undefined, 'ECONNREFUSED')
  assert.equal(opened.state, 'open')
  assert.equal(opened.cooldownRemainingMs, 30_000)

  // During cooldown, requests are rejected immediately
  now += 15_000
  const blocked = registry.allowRequest('node-1')
  assert.equal(blocked.allowed, false)
  assert.equal(blocked.state, 'open')
  assert.equal(blocked.cooldownRemainingMs, 15_000)

  // After 30s cooldown elapses, transitions to half-open and admits exactly 1 probe
  now += 15_000
  const probe = registry.allowRequest('node-1')
  assert.equal(probe.allowed, true)
  assert.equal(probe.isProbe, true)
  assert.equal(probe.state, 'half-open')

  // Concurrent 2nd request during in-flight half-open probe is fast-failed
  const concurrent = registry.allowRequest('node-1')
  assert.equal(concurrent.allowed, false)
  assert.equal(concurrent.state, 'half-open')

  // Half-open probe failure resets cooldown back to open
  const reOpened = registry.recordFailure('node-1', undefined, 'ECONNREFUSED')
  assert.equal(reOpened.state, 'open')
  assert.equal(reOpened.cooldownRemainingMs, 30_000)

  // Advance another 30s, probe succeeds -> closed
  now += 30_000
  const probe2 = registry.allowRequest('node-1')
  assert.equal(probe2.allowed, true)
  assert.equal(probe2.isProbe, true)
  const closed = registry.recordSuccess('node-1')
  assert.equal(closed.state, 'closed')
  assert.equal(closed.consecutiveFailures, 0)
  assert.deepEqual(transitions, [
    'closed->open',
    'open->half-open',
    'half-open->open',
    'open->half-open',
    'half-open->closed',
  ])
})

test('N28: state machine trips on >50% sliding window error rate with sampleSize >= 6', () => {
  const registry = createCircuitBreakerRegistry()
  // 3 successes, 3 failures = 50% (not strictly > 50%) -> stays closed
  for (let i = 0; i < 3; i++) {
    registry.recordSuccess('node-rate')
    const snap = registry.recordFailure('node-rate')
    assert.equal(snap.state, 'closed')
  }
  assert.equal(registry.snapshot('node-rate').errorRatePct, 50)

  // Next failure makes window [F, S, F, S, F, F] -> 4/6 = 66.7% > 50% -> trips open!
  const tripped = registry.recordFailure('node-rate')
  assert.equal(tripped.state, 'open')
  assert.equal(tripped.windowTotal, 6)
  assert.equal(tripped.windowFailures, 4)
})

test('N28: router fast-fails on 6th request after 5 failures with ZERO outbound connection, then recovers after 30s cooldown', async () => {
  const origin = await startOriginServer()
  const deadPort = await getUnusedPort()
  const proxy = await startSwitchableProxy()
  let now = 10_000_000
  const breaker = createCircuitBreakerRegistry({ now: () => now })
  const router = acquireFetchRouter()
  const agent = new ProxyAgent({ uri: `http://127.0.0.1:${deadPort}` })
  const switchAgent = new ProxyAgent({ uri: `http://127.0.0.1:${proxy.port}` })

  // Note: ProxyAgent against a closed port fails with ECONNREFUSED, while
  // startSwitchableProxy lets us observe actual outbound TCP connections when
  // proxy is down vs restored! We use switchAgent for both counting and recovery.
  try {
    // 5 failures against down switchable proxy (which refuses via socket destroy -> ECONNRESET or 502)
    // Wait: socket.destroy() after HTTP request sends produces ECONNRESET (not ECONNREFUSED) in undici,
    // which triggers breaker failure AND throws immediately without retries.
    for (let i = 0; i < 5; i++) {
      await assert.rejects(
        () =>
          router.run(
            {
              dispatcher: switchAgent,
              primaryNodeKey: 'node-switch',
              circuitBreaker: breaker,
            },
            () => fetch(origin.url),
          ) as Promise<Response>,
      )
    }
    assert.equal(breaker.peekState('node-switch'), 'open')
    assert.ok(proxy.getConnections() >= 5)

    // 6th request: MUST return CircuitBreakerOpenError instantaneously with ZERO outbound connection!
    proxy.resetConnections()
    await assert.rejects(
      () =>
        router.run(
          {
            dispatcher: switchAgent,
            primaryNodeKey: 'node-switch',
            circuitBreaker: breaker,
          },
          () => fetch(origin.url),
        ) as Promise<Response>,
      err => {
        assert.equal(isCircuitBreakerOpenError(err), true)
        assert.equal((err as CircuitBreakerOpenError).code, 'CIRCUIT_OPEN')
        return true
      },
    )
    assert.equal(proxy.getConnections(), 0, 'open circuit must make ZERO outbound TCP/TLS connections')

    // Advance 30s cooldown and restore proxy -> Half-Open single probe succeeds -> Closed!
    proxy.setHealthy(true)
    now += 30_000
    const res = (await router.run(
      {
        dispatcher: switchAgent,
        primaryNodeKey: 'node-switch',
        circuitBreaker: breaker,
      },
      () => fetch(origin.url),
    )) as Response
    assert.equal(res.status, 200)
    const body = (await res.json()) as { recovered: boolean }
    assert.equal(body.recovered, true)
    assert.equal(breaker.peekState('node-switch'), 'closed')
  } finally {
    await agent.close()
    await switchAgent.close()
    router.release()
    await proxy.close()
    await origin.close()
  }
})

test('N28: open breaker skips bad primary to standby, then falls back direct if enabled when all breakers open', async () => {
  const origin = await startOriginServer()
  const badProxy = await startCountingRejectingProxy()
  const standbyProxy = await startHealthyProxy('standby-ok')
  const breaker = createCircuitBreakerRegistry()
  const router = acquireFetchRouter()
  const badAgent = new ProxyAgent({ uri: `http://127.0.0.1:${badProxy.port}` })
  const standbyAgent = new ProxyAgent({ uri: `http://127.0.0.1:${standbyProxy.port}` })

  try {
    // Trip primary open (5 failures)
    for (let i = 0; i < 5; i++) {
      await assert.rejects(
        () =>
          router.run(
            {
              dispatcher: badAgent,
              primaryNodeKey: 'primary-bad',
              circuitBreaker: breaker,
            },
            () => fetch(origin.url),
          ) as Promise<Response>,
      )
    }
    assert.equal(breaker.peekState('primary-bad'), 'open')

    // With standby configured, 6th request skips Open primary (0 TCP connections) and hits standby
    badProxy.resetConnections()
    let failoverId: string | undefined
    const resStandby = (await router.run(
      {
        dispatcher: badAgent,
        primaryNodeKey: 'primary-bad',
        enableProxyFailover: true,
        standbyDispatchers: [
          { profileId: 'standby-ok', dispatcher: standbyAgent, nodeKey: 'standby-ok' },
        ],
        circuitBreaker: breaker,
        onFailover: id => {
          failoverId = id
        },
      },
      () => fetch(origin.url),
    )) as Response
    assert.equal(resStandby.status, 200)
    assert.equal(badProxy.getConnections(), 0, 'open primary must not receive TCP connection')
    assert.equal(standbyProxy.getHits(), 1)
    assert.equal(failoverId, 'standby-ok')

    // With no standbys and enableFallbackDirect: true, Open primary fast-fails into direct fallback
    let fellBackDirect = false
    const resDirect = (await router.run(
      {
        dispatcher: badAgent,
        primaryNodeKey: 'primary-bad',
        enableFallbackDirect: true,
        circuitBreaker: breaker,
        onFallback: () => {
          fellBackDirect = true
        },
      },
      () => fetch(origin.url),
    )) as Response
    assert.equal(resDirect.status, 200)
    assert.equal(badProxy.getConnections(), 0)
    assert.equal(fellBackDirect, true)
    assert.equal(origin.getHits(), 1)
  } finally {
    await badAgent.close()
    await standbyAgent.close()
    router.release()
    await badProxy.close()
    await standbyProxy.close()
    await origin.close()
  }
})

test('N28: e2e apply() emits circuit-breaker event, publishes state on /providers, and records CIRCUIT_OPEN in lastUse', async () => {
  const origin = await startOriginServer()
  const badPort = await getUnusedPort()

  const events = new EventEmitter()
  const breakerEvents: any[] = []
  const effects: (() => unknown)[] = []
  const routes: Record<string, any> = {}

  const ctx: any = {
    logger: { info: () => {}, warn: () => {} },
    llm: {
      listProviders: () => [{ id: 'openai', name: 'OpenAI' }],
    },
    emit: (eventName: string, payload: any) => {
      if (eventName === 'dsh-provider-proxy/circuit-breaker') breakerEvents.push(payload)
    },
    on: (name: string, fn: (...args: any[]) => unknown) => {
      events.on(name, fn)
      return () => events.off(name, fn)
    },
    effect: (fn: () => unknown) => {
      effects.push(fn)
    },
    inject: (deps: string[], fn: (child: any) => void) => {
      if (deps.includes('webServer')) {
        fn({
          webServer: {
            register: (r: { path: string; handler: any }) => {
              routes[r.path] = r.handler
            },
          },
        })
      }
    },
  }

  const config = {
    providers: {
      openai: { enabled: true, protocol: 'http', host: '127.0.0.1', port: badPort },
    },
    breaker: { threshold: 5, cooldownMs: 30_000, sampleSize: 6, errorRatePct: 50 },
    localDirect: false,
  }

  apply(ctx, config)
  const cleanup = effects.map(fn => fn())

  try {
    const callLlm = async () => {
      const listeners = events.rawListeners('llm/stream') as ((opts: any, next: any) => AsyncIterable<any>)[]
      const stream = listeners[0](
        { provider: 'openai' },
        () =>
          (async function* () {
            const res = await fetch(origin.url)
            yield await res.json()
          })(),
      )
      for await (const _chunk of stream) {
        // consume
      }
    }

    for (let i = 0; i < 5; i++) {
      await assert.rejects(callLlm)
    }
    assert.equal(breakerEvents.length, 1)
    assert.equal(breakerEvents[0].state, 'open')

    // 6th call fast-fails with CIRCUIT_OPEN
    await assert.rejects(callLlm, err => isCircuitBreakerOpenError(err))
    await new Promise(r => setTimeout(r, 20))

    assert.equal(ctx.providerProxyState.lastUse.openai.code, 'CIRCUIT_OPEN')
    assert.equal(ctx.providerProxyState.circuitBreakers.openai.state, 'open')

    let payloadText = ''
    await new Promise<void>(resolve => {
      routes['/dsh-provider-proxy/providers'](
        {},
        {
          writeHead: () => {},
          end: (text: string) => {
            payloadText = text
            resolve()
          },
        },
      )
    })
    const payload = JSON.parse(payloadText)
    assert.equal(payload.circuitBreakers.openai.state, 'open')
    assert.ok(payload.circuitBreakers.openai.cooldownRemainingMs > 0)
  } finally {
    for (const fn of cleanup) {
      if (typeof fn === 'function') await fn()
    }
    await origin.close()
  }
})

test('N28 fix: lowest-latency triggers failover alert when primary breaker is open, and 502 breaker trip returns 502 instead of direct fallback', async () => {
  const origin = await startOriginServer()
  const standbyProxy = await startHealthyProxy('standby-ok')
  let proxy502Hits = 0
  const proxy502 = createServer((_req, res) => {
    proxy502Hits += 1
    res.writeHead(502, { 'content-type': 'text/plain' })
    res.end('bad gateway')
  })
  await new Promise<void>(resolve => proxy502.listen(0, '127.0.0.1', () => resolve()))
  const { port: port502 } = proxy502.address() as { port: number }

  const breaker = createCircuitBreakerRegistry()
  const router = acquireFetchRouter()
  const agent502 = new ProxyAgent({ uri: `http://127.0.0.1:${port502}` })
  const agentStandby = new ProxyAgent({ uri: `http://127.0.0.1:${standbyProxy.port}` })

  try {
    // With threshold=2, retryAttempts=2, enableFallbackDirect=true, no standbys:
    // 2nd 502 trips breaker open; must return 502 instead of bypassing proxy via enableFallbackDirect!
    const res1 = (await router.run(
      {
        dispatcher: agent502,
        primaryNodeKey: 'node-502',
        circuitBreaker: breaker,
        breakerConfig: { threshold: 2, cooldownMs: 30_000, sampleSize: 6, errorRatePct: 50 },
        retryAttempts: 2,
        retryBackoffBaseMs: 0,
        enableFallbackDirect: true,
      },
      () => fetch(origin.url),
    )) as Response
    assert.equal(res1.status, 502)
    assert.equal(breaker.peekState('node-502'), 'open')
    assert.equal(origin.getHits(), 0, '502 tripping breaker must not bypass proxy to direct origin')
    assert.equal(proxy502Hits, 2)

    // Under lowest-latency with primary breaker OPEN (and primaryFailures not set),
    // routing to standby must report failoverProfileId & onFailover!
    let failoverId: string | undefined
    let settledMeta: any
    const res2 = (await router.run(
      {
        dispatcher: agent502,
        primaryNodeKey: 'node-502',
        enableProxyFailover: true,
        poolRoutingPolicy: 'lowest-latency',
        standbyDispatchers: [
          { profileId: 'standby-ok', dispatcher: agentStandby, nodeKey: 'standby-ok' },
        ],
        circuitBreaker: breaker,
        onFailover: id => {
          failoverId = id
        },
        onSettle: (_ok, _detail, meta) => {
          settledMeta = meta
        },
      },
      () => fetch(origin.url),
    )) as Response
    assert.equal(res2.status, 200)
    assert.equal(failoverId, 'standby-ok')
    assert.equal(settledMeta?.failoverProfileId, 'standby-ok')
  } finally {
    await agent502.close()
    await agentStandby.close()
    router.release()
    await new Promise<void>(resolve => proxy502.close(() => resolve()))
    await standbyProxy.close()
    await origin.close()
  }
})

test('N28 fix: standby success under lowest-latency does not heal primary heartbeat and unrelated route rebuild keeps shared open breaker', async () => {
  const origin = await startOriginServer()
  const badPort = await getUnusedPort()
  const standbyProxy = await startHealthyProxy('standby-ok')

  const events = new EventEmitter()
  const effects: (() => unknown)[] = []
  let volatileListener: (() => void) | undefined

  const config: any = {
    providers: {
      openai: {
        enabled: true,
        profileId: 'Bad-Primary',
        enableProxyFailover: true,
        backupProfileIds: ['Good-Standby'],
      },
      anthropic: {
        enabled: true,
        profileId: 'Bad-Primary',
      },
    },
    proxyProfiles: {
      'Bad-Primary': { protocol: 'http', host: '127.0.0.1', port: badPort },
      'Good-Standby': { protocol: 'http', host: '127.0.0.1', port: standbyProxy.port },
    },
    poolRoutingPolicy: 'lowest-latency',
    heartbeatEnabled: true,
    breaker: { threshold: 2, cooldownMs: 30_000, sampleSize: 6, errorRatePct: 50 },
    localDirect: false,
  }

  const ctx: any = {
    logger: { info: () => {}, warn: () => {} },
    llm: {
      listProviders: () => [
        { id: 'openai', name: 'OpenAI' },
        { id: 'anthropic', name: 'Anthropic' },
      ],
    },
    on: (name: string, fn: (...args: any[]) => unknown) => {
      events.on(name, fn)
      if (name === 'loader/volatile-update') volatileListener = fn as () => void
      return () => events.off(name, fn)
    },
    effect: (fn: () => unknown) => {
      effects.push(fn)
    },
  }

  apply(ctx, config)
  const cleanup = effects.map(fn => fn())

  try {
    // Mark primary unreachable in heartbeat for openai
    ctx.providerProxyState.setHeartbeatState('openai', {
      status: 'unreachable',
      lastCheckAt: Date.now(),
      latencyMs: null,
      fails: 3,
      error: 'ECONNREFUSED',
    })

    const callProvider = async (provider: string) => {
      const listeners = events.rawListeners('llm/stream') as ((opts: any, next: any) => AsyncIterable<any>)[]
      const stream = listeners[0](
        { provider },
        () =>
          (async function* () {
            const res = await fetch(origin.url)
            yield await res.json()
          })(),
      )
      for await (const _chunk of stream) {
        // consume
      }
    }

    // Trip Bad-Primary breaker open via anthropic (no standby)
    await assert.rejects(() => callProvider('anthropic'))
    await assert.rejects(() => callProvider('anthropic'))
    assert.equal(ctx.providerProxyState.circuitBreakers.anthropic.state, 'open')

    // Call openai: Bad-Primary is open, so lowest-latency routes to Good-Standby and succeeds
    await callProvider('openai')
    await new Promise(r => setTimeout(r, 20))
    assert.equal(
      ctx.providerProxyState.heartbeat.openai.status,
      'unreachable',
      'standby response must not falsely heal primary heartbeat unreachable status',
    )
    assert.equal(
      ctx.providerProxyState.lastUse.openai.failoverProfileId,
      'Good-Standby',
      'standby takeover while primary breaker is open must be recorded',
    )

    // Edit openai onlyHosts and trigger volatile rebuild: anthropic still uses Bad-Primary,
    // so Bad-Primary open circuit breaker must NOT be reset!
    config.providers.openai.onlyHosts = 'example.com'
    volatileListener?.()
    assert.equal(
      ctx.providerProxyState.circuitBreakers.anthropic.state,
      'open',
      'unrelated route rebuild must not reset shared proxy open circuit breaker',
    )
    assert.equal(
      ctx.providerProxyState.circuitBreakers.openai.hasHealthyStandby,
      true,
      'route with open primary and healthy standby marks hasHealthyStandby=true',
    )
    assert.equal(
      ctx.providerProxyState.circuitBreakers.anthropic.hasHealthyStandby,
      undefined,
      'route without standby does not set hasHealthyStandby',
    )
  } finally {
    for (const fn of cleanup) {
      if (typeof fn === 'function') await fn()
    }
    await standbyProxy.close()
    await origin.close()
  }
})

test('N28 fix: own-route breaker override applies and partial preset breaker inherits remaining fields from global breaker', async () => {
  const origin = await startOriginServer()
  const badPort1 = await getUnusedPort()
  const badPort2 = await getUnusedPort()

  const events = new EventEmitter()
  const effects: (() => unknown)[] = []

  const config: any = {
    providers: {
      ownCustom: {
        enabled: true,
        protocol: 'http',
        host: '127.0.0.1',
        port: badPort1,
        breaker: { threshold: 2 },
      },
      presetPartial: {
        enabled: true,
        profileId: 'Partial-Preset',
      },
    },
    proxyProfiles: {
      'Partial-Preset': {
        protocol: 'http',
        host: '127.0.0.1',
        port: badPort2,
        breaker: { threshold: 2 },
      },
    },
    breaker: { threshold: 5, cooldownMs: 12_345, sampleSize: 6, errorRatePct: 50 },
    localDirect: false,
  }

  const ctx: any = {
    logger: { info: () => {}, warn: () => {} },
    llm: {
      listProviders: () => [
        { id: 'ownCustom', name: 'Own Custom' },
        { id: 'presetPartial', name: 'Preset Partial' },
      ],
    },
    on: (name: string, fn: (...args: any[]) => unknown) => {
      events.on(name, fn)
      return () => events.off(name, fn)
    },
    effect: (fn: () => unknown) => {
      effects.push(fn)
    },
  }

  apply(ctx, config)
  const cleanup = effects.map(fn => fn())

  try {
    const callProvider = async (provider: string) => {
      const listeners = events.rawListeners('llm/stream') as ((opts: any, next: any) => AsyncIterable<any>)[]
      const stream = listeners[0](
        { provider },
        () =>
          (async function* () {
            const res = await fetch(origin.url)
            yield await res.json()
          })(),
      )
      for await (const _chunk of stream) {
        // consume
      }
    }

    // Both routes have threshold=2 override (instead of global 5), and inherit global cooldownMs=12345
    await assert.rejects(() => callProvider('ownCustom'))
    assert.equal(ctx.providerProxyState.circuitBreakers.ownCustom.state, 'closed')
    await assert.rejects(() => callProvider('ownCustom'))
    assert.equal(ctx.providerProxyState.circuitBreakers.ownCustom.state, 'open')
    assert.equal(ctx.providerProxyState.circuitBreakers.ownCustom.cooldownMs, 12_345)

    await assert.rejects(() => callProvider('presetPartial'))
    assert.equal(ctx.providerProxyState.circuitBreakers.presetPartial.state, 'closed')
    await assert.rejects(() => callProvider('presetPartial'))
    assert.equal(ctx.providerProxyState.circuitBreakers.presetPartial.state, 'open')
    assert.equal(
      ctx.providerProxyState.circuitBreakers.presetPartial.cooldownMs,
      12_345,
      'partial preset breaker inherits global cooldownMs instead of resetting to 30000ms default',
    )
  } finally {
    for (const fn of cleanup) {
      if (typeof fn === 'function') await fn()
    }
    await origin.close()
  }
})

test('N28 fix: 502 tripping breaker on final retry or retryAttempts 0 fails over to healthy standby', async () => {
  const origin = await startOriginServer()
  const proxy502 = createServer((_req, res) => {
    res.writeHead(502, { 'content-type': 'text/plain' })
    res.end('bad gateway')
  })
  await new Promise<void>(resolve => proxy502.listen(0, '127.0.0.1', () => resolve()))
  const { port: port502 } = proxy502.address() as { port: number }

  const standbyProxy = await startHealthyProxy('standby-ok')
  const router = acquireFetchRouter()
  const agent502 = new ProxyAgent({ uri: `http://127.0.0.1:${port502}` })
  const agentStandby = new ProxyAgent({ uri: `http://127.0.0.1:${standbyProxy.port}` })

  try {
    // 1. retryAttempts=1, threshold=2: 1st attempt 502 (count=1), retry attempt 502 (count=2 -> open) -> fails over to standby!
    const breaker502 = createCircuitBreakerRegistry()
    let settled502Meta: any
    const res1 = (await router.run(
      {
        dispatcher: agent502,
        enableProxyFailover: true,
        retryAttempts: 1,
        retryBackoffBaseMs: 1,
        primaryNodeKey: 'node-502',
        circuitBreaker: breaker502,
        breakerConfig: { threshold: 2, cooldownMs: 30_000, sampleSize: 6, errorRatePct: 50 },
        standbyDispatchers: [{ profileId: 'standby-ok', dispatcher: agentStandby, nodeKey: 'node-ok' }],
        onSettle: (_ok, _detail, meta) => {
          settled502Meta = meta
        },
      },
      () => fetch(origin.url, { method: 'GET' }),
    )) as Response
    assert.equal(res1.status, 200)
    assert.equal(breaker502.peekState('node-502'), 'open')
    assert.equal(settled502Meta?.failoverProfileId, 'standby-ok')

    // 2. retryAttempts=0, threshold=1: single 502 on idempotent GET trips breaker and fails over immediately
    const breakerNoRetry = createCircuitBreakerRegistry()
    let settledNoRetryMeta: any
    const res2 = (await router.run(
      {
        dispatcher: agent502,
        enableProxyFailover: true,
        retryAttempts: 0,
        primaryNodeKey: 'node-502-noretry',
        circuitBreaker: breakerNoRetry,
        breakerConfig: { threshold: 1, cooldownMs: 30_000, sampleSize: 6, errorRatePct: 50 },
        standbyDispatchers: [{ profileId: 'standby-ok', dispatcher: agentStandby, nodeKey: 'node-ok' }],
        onSettle: (_ok, _detail, meta) => {
          settledNoRetryMeta = meta
        },
      },
      () => fetch(origin.url, { method: 'GET' }),
    )) as Response
    assert.equal(res2.status, 200)
    assert.equal(breakerNoRetry.peekState('node-502-noretry'), 'open')
    assert.equal(settledNoRetryMeta?.failoverProfileId, 'standby-ok')
  } finally {
    await agent502.close()
    await agentStandby.close()
    router.release()
    await new Promise<void>(resolve => proxy502.close(() => resolve()))
    await standbyProxy.close()
    await origin.close()
  }
})

test('buildNodesSnapshot honors route-level breaker overrides when preset shares origin', async () => {
  const origin = await startOriginServer()
  const badPort = await getUnusedPort()
  const events = new EventEmitter()
  const effects: (() => unknown)[] = []

  const config: any = {
    retryAttempts: 0,
    breaker: { threshold: 5, cooldownMs: 60_000, sampleSize: 6, errorRatePct: 50 },
    localDirect: false,
    proxyProfiles: {
      // Preset itself does NOT define a custom breaker -> registers origin first with global 60_000ms.
      'Shared-Preset': { protocol: 'http', host: '127.0.0.1', port: badPort },
    },
    providers: {
      openai: {
        enabled: true,
        profileId: 'Shared-Preset',
        // Route overrides threshold & cooldownMs so nodes leaderboard must use this shorter cooldown.
        breaker: { threshold: 2, cooldownMs: 40 },
      },
    },
  }

  const ctx: any = {
    logger: { info: () => {}, warn: () => {} },
    llm: {
      listProviders: () => [{ id: 'openai', name: 'OpenAI' }],
    },
    on: (name: string, fn: (...args: any[]) => unknown) => {
      events.on(name, fn)
      return () => events.off(name, fn)
    },
    effect: (fn: () => unknown) => {
      effects.push(fn)
    },
  }

  apply(ctx, config)
  const cleanup = effects.map(fn => fn())

  try {
    const callOpenAI = async () => {
      const listeners = events.rawListeners('llm/stream') as ((opts: any, next: any) => AsyncIterable<any>)[]
      const stream = listeners[0](
        { provider: 'openai' },
        () =>
          (async function* () {
            const res = await fetch(origin.url)
            yield await res.json()
          })(),
      )
      for await (const _chunk of stream) {
        // consume
      }
    }

    await assert.rejects(() => callOpenAI())
    await assert.rejects(() => callOpenAI())

    const proxyOrigin = `http://127.0.0.1:${badPort}`
    assert.equal(ctx.providerProxyState.circuitBreakers.openai.state, 'open')
    const nodeOpen = ctx.providerProxyState.nodes.find((n: any) => n.proxyOrigin === proxyOrigin)
    assert.equal(nodeOpen?.breakerState, 'open')
    assert.ok((nodeOpen?.cooldownRemainingMs ?? Infinity) <= 40)

    await new Promise(r => setTimeout(r, 60))

    assert.equal(ctx.providerProxyState.circuitBreakers.openai.state, 'half-open')
    const nodeHalfOpen = ctx.providerProxyState.nodes.find((n: any) => n.proxyOrigin === proxyOrigin)
    assert.equal(
      nodeHalfOpen?.breakerState,
      'half-open',
      'leaderboard node must apply route breaker override cooldown instead of stalling at preset/global cooldown',
    )
    assert.equal(nodeHalfOpen?.cooldownRemainingMs, undefined)
  } finally {
    for (const fn of cleanup) {
      if (typeof fn === 'function') await fn()
    }
    await origin.close()
  }
})
