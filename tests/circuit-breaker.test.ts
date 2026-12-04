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
