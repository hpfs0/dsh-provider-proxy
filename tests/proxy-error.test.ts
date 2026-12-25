const PROXY_TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCvDQlsWF727/Dm
k8Wtej//60XfX4u6SS6dlwx0drrjCLCNKX9l0fmaUOPVetnqNqjxyjYlOKrTz1bn
TJ/12/t4anOBoCmR62rN9WiMf42wQfu9InnMbTgVcNBLEHea+KCs1L5CpSWYVhA2
2/j2OkOZ6QGlTnOKQ6WrDVl0VzT2OPKLMJaoQH4/i35OWvVMdKaoHbLSSrxsJUKy
/Fqljhqw41mRpXbpGApQ61PEGd104hohmJgPPtpcNw3prAXBxIzDwilMjN16I4ND
62mu1VB5Hf+FYSO53RULdsF1k2+ocWWRn9vVZeCun1KEtzmyTY13jv95A5H0pBjQ
QZLt9e5xAgMBAAECggEAHx0JljzU0D5QiqMsSQvIEVQ/jJbeboNwaik9WPv7drwG
KWj9UFs0arXC8SBPWD5T4/oFirMaReB9+UmYyunJNhtxoVIW4W0/BBGA/ivzwqbP
uEvG60tkYwc0torcP2q+oEmF8bGJz5xIcH/DrfwoJNSR6tBZX/NrIE6UnkWbz8F+
ktvpzaa8VauWXK2aMPI70z1VI9AIe4Wf6RiaUYNGTNxeOUAjReEd0/DwH86QK4rU
WzlyQFCZw29xAtmo1k/UP8Ae7uEfTuYyzD1FEDVZQ2R6h2nxZLN9fYTwFSr3v4Ks
yiRzUHWMzJFeXuGrKFpr0qCLHrt3q87sf/I3KxEjOwKBgQDxF+wbxN83Z3Blikjo
v2fe0JknUlW65sj5Ts5M+34qE57Fx/p70tccdgNt8Z1/FGq9UpM8T2mXK/Fzds8X
L2zGpx/PN2TKn2zka7sdms4cv3m1iqwp0J1bp73vQGqgvoQPtHhPUihh+Ey7W82H
b9SgWsqcdZk0PVoYry2OOBMRkwKBgQC538eUqngwKnd3N7FUrb4TIsv5G3lbPbwe
hSrNeksEtZqSXh14Sjtadu0geUE3xZJitVWFNA/lRMtCEotyoe6USb64YuNkIteM
frfu3OlbmObN6PuoowByrZanz8GNAUeIoowd791qn1/3AeF3DYzBtOJpu3XqyrFX
SDyTGAHSawKBgQDayCqqyG0HigalHmgrTgakXAefd0f045ldI/ZyRYaoCEX8lQzp
cNtkKHPUQX365Dw4scaK5EWduXLSpO4ozBCZ9O8Yy9vbQ/E9F8Ylh2WjEN8Rr1Ws
XHNvyTjC9GHOnRSaa9sBoDylKv32x8grL4B0Q++5K75reYFZBR8CAEDNoQKBgB0a
00+OGd/A5o/+YoAV7ItmiXXqPWhyFEDbLUabfZ+xKBD/N7IcPYr+0EajdfjbsP5P
0qJW8p491W31JWy/unHx0jFhGqYVZpcTSI3YfZngKVPYxX80dt9+GvcP6wi/SIo2
maYeZxdI+WfeHYXc00uJnWJc/ivTrU0zfHiz66UdAoGAAzXHRJ7IyxL2YP1JTAtL
B9VckvBo1EVo3twFu3OHY4bl5iWkxYNpyxydJXQy7wo+XxvHD7E8YhBMUnpCLFVy
u4d6dtAEzFKQqCxLi0Ew3JtDqEI0//zvXgDkrXdTXpipYefb/LzfuJ9R7m5JpotI
03FxWQYIg3lYjhnw0jy6Pm4=
-----END PRIVATE KEY-----`

const PROXY_TEST_CERT = `-----BEGIN CERTIFICATE-----
MIIDCTCCAfGgAwIBAgIUJy8KWAz/ZJHscHIOUvjskEAVee8wDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJMTI3LjAuMC4xMB4XDTI2MTEwMzAzMDMzMloXDTM2MTAz
MTAzMDMzMlowFDESMBAGA1UEAwwJMTI3LjAuMC4xMIIBIjANBgkqhkiG9w0BAQEF
AAOCAQ8AMIIBCgKCAQEArw0JbFhe9u/w5pPFrXo//+tF31+LukkunZcMdHa64wiw
jSl/ZdH5mlDj1XrZ6jao8co2JTiq089W50yf9dv7eGpzgaApketqzfVojH+NsEH7
vSJ5zG04FXDQSxB3mvigrNS+QqUlmFYQNtv49jpDmekBpU5zikOlqw1ZdFc09jjy
izCWqEB+P4t+Tlr1THSmqB2y0kq8bCVCsvxapY4asONZkaV26RgKUOtTxBnddOIa
IZiYDz7aXDcN6awFwcSMw8IpTIzdeiODQ+tprtVQeR3/hWEjud0VC3bBdZNvqHFl
kZ/b1WXgrp9ShLc5sk2Nd47/eQOR9KQY0EGS7fXucQIDAQABo1MwUTAdBgNVHQ4E
FgQUMaRG+Me1lwOZkNKkiP/4NdDZlxgwHwYDVR0jBBgwFoAUMaRG+Me1lwOZkNKk
iP/4NdDZlxgwDwYDVR0TAQH/BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOCAQEAPZqT
O3ObUR41kheLhhNth1+CI1VseWvWQSH1Rh8yBMxB/gTfWBKNIeo37Bcp5v2KCyUt
XlzYOWl9VO2opjHKCQdOCmuH2PpwtiUUZOVvp0QxB86cEfy8gH+/tZtEEN/fczEc
MRY3CT4SK2opNCYW7PTH8b5JdsogCG6Uut8KfSYAN1gseo5NYc+83Q2pNCSN5oAL
cfME9v7qcs76FhurWN2GFNwlzaUXGV/HIhCw9pK0EUzRMxiFwU2BHAP1FMWSAsWj
deRifJcbtYCnby8/rhKHKiQ1qyWdePFZcUgO9q4TAB5wNpoiWRc6SarFJOabPyAu
C2b0aS7vNvZnYQWCYQ==
-----END CERTIFICATE-----`
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { connect as tcpConnect } from 'node:net'
import { EventEmitter } from 'node:events'
import { ProxyAgent } from 'undici'

import {
  acquireFetchRouter,
  apply,
  createCircuitBreakerRegistry,
  isNetworkFailoverError,
  isProxyAuthError,
  proxyErrorStatus,
} from '../lib/index.js'

/**
 * Real HTTP forward proxy that can refuse CONNECT with any status, and forwards
 * absolute-form requests and CONNECT 200 tunnels to the target origin.
 */
async function startForwardingProxy(connectStatus = 200, httpStatus = connectStatus) {
  let hits = 0
  let connectHits = 0
  const server = createServer((req, res) => {
    hits += 1
    if (httpStatus !== 200) {
      res.writeHead(httpStatus, { 'proxy-authenticate': httpStatus === 407 ? 'Basic realm="proxy"' : undefined })
      res.end('{}')
      return
    }
    try {
      const target = new URL(req.url ?? '')
      const upstream = httpRequest(
        {
          hostname: target.hostname,
          port: target.port,
          path: target.pathname + target.search,
          method: req.method,
          headers: req.headers,
        },
        up => {
          res.writeHead(up.statusCode ?? 502, up.headers)
          up.pipe(res)
        },
      )
      upstream.on('error', () => {
        res.writeHead(502)
        res.end()
      })
      req.pipe(upstream)
    } catch {
      res.writeHead(400)
      res.end()
    }
  })
  server.on('connect', (req, clientSocket, head) => {
    connectHits += 1
    if (connectStatus !== 200) {
      const body = '{}'
      clientSocket.write(
        `HTTP/1.1 ${connectStatus} Refused\r\nProxy-Authenticate: Basic realm="proxy"\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`,
      )
      clientSocket.end()
      return
    }
    const [host, portStr] = (req.url ?? '').split(':')
    const upstreamSocket = tcpConnect(Number(portStr), host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head?.length) upstreamSocket.write(head)
      upstreamSocket.pipe(clientSocket)
      clientSocket.pipe(upstreamSocket)
    })
    upstreamSocket.on('error', () => clientSocket.destroy())
    clientSocket.on('error', () => upstreamSocket.destroy())
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as { port: number }).port
  return {
    port,
    getHits: () => hits,
    getConnectHits: () => connectHits,
    close: () =>
      new Promise<void>(resolve => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      }),
  }
}

async function startOrigin(https: boolean) {
  let hits = 0
  const server = https
    ? createHttpsServer({ key: PROXY_TEST_KEY, cert: PROXY_TEST_CERT }, (_req, res) => {
        hits += 1
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{"via":"origin"}')
      })
    : createServer((_req, res) => {
        hits += 1
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{"via":"origin"}')
      })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as { port: number }).port
  return {
    url: `${https ? 'https' : 'http'}://127.0.0.1:${port}/v1/chat`,
    getHits: () => hits,
    close: () =>
      new Promise<void>(resolve => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      }),
  }
}

async function startStandbyProxy() {
  let hits = 0
  const server = createServer((req, res) => {
    hits += 1
    // Answer absolute-form HTTP directly as a stand-in upstream so proxy
    // failover can be proven without origin certificates for plain HTTP.
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"via":"standby"}')
  })
  server.on('connect', (req, clientSocket) => {
    hits += 1
    const [host, portStr] = (req.url ?? '').split(':')
    const upstreamSocket = tcpConnect(Number(portStr), host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstreamSocket.pipe(clientSocket)
      clientSocket.pipe(upstreamSocket)
    })
    upstreamSocket.on('error', () => clientSocket.destroy())
    clientSocket.on('error', () => upstreamSocket.destroy())
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as { port: number }).port
  return {
    port,
    getHits: () => hits,
    close: () =>
      new Promise<void>(resolve => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      }),
  }
}

test('proxyErrorStatus / isProxyAuthError / isNetworkFailoverError classify undici proxy refusals', () => {
  const e407Http = new TypeError('fetch failed', {
    cause: Object.assign(new Error('Proxy Authentication Required (407)'), {
      name: 'InvalidArgumentError',
      code: 'UND_ERR_INVALID_ARG',
    }),
  })
  assert.equal(proxyErrorStatus(e407Http), 407)
  assert.equal(isProxyAuthError(e407Http), true)
  assert.equal(isNetworkFailoverError(e407Http), true)

  const e407Connect = new TypeError('fetch failed', {
    cause: Object.assign(new Error('Proxy response (407) !== 200 when HTTP Tunneling'), {
      name: 'AbortError',
      code: 'UND_ERR_ABORTED',
    }),
  })
  assert.equal(proxyErrorStatus(e407Connect), 407)
  assert.equal(isProxyAuthError(e407Connect), true)
  assert.equal(isNetworkFailoverError(e407Connect), true)

  const e502Connect = new TypeError('fetch failed', {
    cause: Object.assign(new Error('Proxy response (502) !== 200 when HTTP Tunneling'), {
      name: 'AbortError',
      code: 'UND_ERR_ABORTED',
    }),
  })
  assert.equal(proxyErrorStatus(e502Connect), 502)
  assert.equal(isProxyAuthError(e502Connect), false)
  assert.equal(isNetworkFailoverError(e502Connect), true)

  const prx = new TypeError('fetch failed', {
    cause: Object.assign(new Error('Proxy Connection failed'), {
      name: 'ProxyConnectionError',
      code: 'UND_ERR_PRX_CONN',
    }),
  })
  assert.equal(isNetworkFailoverError(prx), true)

  const timeout = new DOMException('The operation timed out.', 'TimeoutError')
  assert.equal(isNetworkFailoverError(timeout), false)
  assert.equal(proxyErrorStatus(timeout), undefined)
})

test('router fails over on first 407 (http & https CONNECT) and never degrades 407 to direct', async () => {
  const originHttp = await startOrigin(false)
  const originHttps = await startOrigin(true)
  const badProxy = await startForwardingProxy(407)
  const goodProxy = await startStandbyProxy()
  const router = acquireFetchRouter()
  const badAgent = new ProxyAgent({ uri: `http://127.0.0.1:${badProxy.port}`, requestTls: { rejectUnauthorized: false } } as never)
  const goodAgent = new ProxyAgent({ uri: `http://127.0.0.1:${goodProxy.port}`, requestTls: { rejectUnauthorized: false } } as never)

  try {
    let expectedBadAttempts = 0
    for (const origin of [originHttp, originHttps]) {
      const breaker = createCircuitBreakerRegistry()
      expectedBadAttempts += 1
      const res = (await router.run(
        {
          dispatcher: badAgent,
          primaryNodeKey: `p407-${origin.url}`,
          enableProxyFailover: true,
          enableFallbackDirect: true,
          retryAttempts: 3,
          circuitBreaker: breaker,
          breakerConfig: { threshold: 5, cooldownMs: 30_000, sampleSize: 6, errorRatePct: 50 },
          standbyDispatchers: [{ profileId: 'good', dispatcher: goodAgent, nodeKey: `good-${origin.url}` }],
        },
        () => fetch(origin.url),
      )) as Response
      assert.equal(res.status, 200)
      // For https CONNECT, standby tunnels to originHttps; for http absolute-form, standby answers itself.
      if (origin === originHttp) {
        const body = (await res.json()) as { via: string }
        assert.equal(body.via, 'standby')
      } else {
        const body = (await res.json()) as { via: string }
        assert.equal(body.via, 'origin')
      }
      assert.equal(breaker.snapshot(`p407-${origin.url}`).lastError, 'HTTP_407')
      assert.equal(
        badProxy.getHits() + badProxy.getConnectHits(),
        expectedBadAttempts,
        'one attempt per target, no auth retry',
      )
      assert.equal(originHttp.getHits(), 0, 'must never degrade 407 to direct origin')
    }

    await assert.rejects(
      () =>
        router.run(
          {
            dispatcher: badAgent,
            enableFallbackDirect: true,
            retryAttempts: 2,
          },
          () => fetch(originHttp.url),
        ) as Promise<Response>,
    )
    assert.equal(originHttp.getHits(), 0, '407 without standby must not leak direct to origin')
    assert.equal(
      badProxy.getHits() + badProxy.getConnectHits(),
      expectedBadAttempts + 1,
      '407 without standby is attempted once (never retried with same bad credentials)',
    )
  } finally {
    await badAgent.close()
    await goodAgent.close()
    router.release()
    await badProxy.close()
    await goodProxy.close()
    await originHttp.close()
    await originHttps.close()
  }
})

test('router fails over on first CONNECT 502/503/504 from proxy to https target', async () => {
  const originHttps = await startOrigin(true)
  const goodProxy = await startStandbyProxy()
  const router = acquireFetchRouter()
  const goodAgent = new ProxyAgent({ uri: `http://127.0.0.1:${goodProxy.port}`, requestTls: { rejectUnauthorized: false } } as never)

  try {
    for (const status of [502, 503, 504]) {
      const badProxy = await startForwardingProxy(status)
      const badAgent = new ProxyAgent({ uri: `http://127.0.0.1:${badProxy.port}`, requestTls: { rejectUnauthorized: false } } as never)
      try {
        const res = (await router.run(
          {
            dispatcher: badAgent,
            primaryNodeKey: `tunnel-${status}`,
            enableProxyFailover: true,
            retryAttempts: 0,
            breakerConfig: { threshold: 5, cooldownMs: 30_000, sampleSize: 6, errorRatePct: 50 },
            standbyDispatchers: [{ profileId: 'good', dispatcher: goodAgent, nodeKey: `good-${status}` }],
          },
          () => fetch(originHttps.url),
        )) as Response
        assert.equal(res.status, 200)
        const expectedOriginHits = status === 502 ? 1 : status === 503 ? 2 : 3
        assert.equal(
          originHttps.getHits(),
          expectedOriginHits,
          `CONNECT ${status} must reach origin once via standby (never direct or retried on bad proxy)`,
        )
      } finally {
        await badAgent.close()
        await badProxy.close()
      }
    }
  } finally {
    await goodAgent.close()
    router.release()
    await goodProxy.close()
    await originHttps.close()
  }
})

test('self-check and heartbeat classify https CONNECT 407 as proxy-auth / HTTP_407', async () => {
  const proxy407 = await startForwardingProxy(407)
  const events = new EventEmitter()
  const routes = new Map<string, any>()
  const ctx: any = {
    logger: { info() {}, warn() {} },
    llm: { listProviders: () => [], listConfigurableProviders: () => [] },
    on: (name: string, fn: any) => {
      events.on(name, fn)
      return () => events.off(name, fn)
    },
    effect: (fn: any) => {
      fn()
      return () => {}
    },
    inject: (deps: string[], cb: any) => {
      if (deps.includes('webServer')) cb({ webServer: { register: (r: any) => routes.set(r.path, r) } })
      return () => {}
    },
  }
  apply(ctx, {
    providers: { p: { enabled: true, protocol: 'http', host: '127.0.0.1', port: proxy407.port } },
    localDirect: false,
    heartbeatEnabled: true,
    testUrl: 'https://api.deepseek.com/v1/models',
  })

  const post = (payload: unknown) =>
    new Promise<any>(resolve => {
      routes.get('/dsh-provider-proxy/test').handler(
        {
          method: 'POST',
          on(ev: string, cb: any) {
            if (ev === 'data') cb(Buffer.from(JSON.stringify(payload)))
            if (ev === 'end') queueMicrotask(cb)
            return this
          },
        },
        { writeHead() {}, end(text: string) { resolve(JSON.parse(text)) } },
      )
    })

  try {
    const check = await post({ provider: 'p' })
    assert.equal(check.ok, false)
    assert.equal(check.kind, 'proxy-auth', `expected proxy-auth, got ${JSON.stringify(check)}`)
    assert.match(check.error, /407/)

    await ctx.providerProxyState.triggerHeartbeatCycle()
    await new Promise(r => setTimeout(r, 20))
    const hb = ctx.providerProxyState.heartbeat.p
    assert.ok(hb, 'heartbeat state recorded')
    assert.equal(hb.error, 'HTTP_407', `heartbeat error must be HTTP_407, got ${hb.error}`)
  } finally {
    await proxy407.close()
  }
})

test('circuit breaker ignores non-probe inflight outcomes while open and tracks single probe generation', () => {
  let now = 1_000_000
  const registry = createCircuitBreakerRegistry({ now: () => now })
  const cfg = { threshold: 2, cooldownMs: 10_000, sampleSize: 6, errorRatePct: 50 }

  registry.recordFailure('node-c', cfg, 'ECONNREFUSED')
  registry.recordFailure('node-c', cfg, 'ECONNREFUSED')
  assert.equal(registry.peekState('node-c', cfg), 'open')

  // Non-probe outcome arriving after open must NOT close the breaker or advance window
  registry.recordSuccess('node-c', cfg, { isProbe: false })
  assert.equal(registry.peekState('node-c', cfg), 'open')
  registry.recordFailure('node-c', cfg, 'ECONNREFUSED', { isProbe: false })
  assert.equal(registry.snapshot('node-c', cfg).windowTotal, 2)

  // Cooldown elapses -> half-open probe 1 admitted
  now += 10_000
  const p1 = registry.allowRequest('node-c', cfg)
  assert.equal(p1.allowed, true)
  assert.equal(p1.isProbe, true)
  assert.equal(registry.allowRequest('node-c', cfg).allowed, false)

  // Non-probe late failure during half-open must not reset cooldown
  registry.recordFailure('node-c', cfg, 'ECONNREFUSED', { isProbe: false })
  assert.equal(registry.peekState('node-c', cfg), 'half-open')

  // Non-probe success during half-open must not close it either
  registry.recordSuccess('node-c', cfg, { isProbe: false })
  assert.equal(registry.peekState('node-c', cfg), 'half-open')

  // Probe 1 fails -> back to open, nextProbeToken advanced after next cooldown
  registry.recordFailure('node-c', cfg, 'ECONNREFUSED', p1)
  assert.equal(registry.peekState('node-c', cfg), 'open')
  now += 10_000
  const p2 = registry.allowRequest('node-c', cfg)
  assert.equal(p2.allowed, true)
  assert.notEqual(p1.permitToken, p2.permitToken)
  // Late duplicate release/outcome from stale p1 must not release p2 or close breaker
  registry.releaseProbe('node-c', p1.permitToken)
  registry.recordSuccess('node-c', cfg, p1)
  assert.equal(registry.peekState('node-c', cfg), 'half-open')
  assert.equal(registry.allowRequest('node-c', cfg).allowed, false)
  registry.recordSuccess('node-c', cfg, p2)
  assert.equal(registry.peekState('node-c', cfg), 'closed')
})

test('route-level breaker override also applies to standbys without their own breaker', async () => {
  const events = new EventEmitter()
  const routes = new Map<string, any>()
  const ctx: any = {
    logger: { info() {}, warn() {} },
    llm: { listProviders: () => [{ id: 'p', name: 'P' }] },
    on: (name: string, fn: any) => { events.on(name, fn); return () => events.off(name, fn) },
    effect: (fn: any) => { fn(); return () => {} },
    inject: (deps: string[], cb: any) => {
      if (deps.includes('webServer')) cb({ webServer: { register: (r: any) => routes.set(r.path, r) } })
      return () => {}
    },
  }
  apply(ctx, {
    providers: {
      p: {
        enabled: true,
        protocol: 'http',
        host: '127.0.0.1',
        port: 1,
        breaker: { threshold: 1 },
        enableProxyFailover: true,
        backupProfileIds: ['S1'],
      },
    },
    proxyProfiles: {
      // S1 is also pointed at an unreachable port so its own breaker trips using inherited threshold=1
      S1: { protocol: 'http', host: '127.0.0.1', port: 2 },
    },
    breaker: { threshold: 5, cooldownMs: 60_000, sampleSize: 6, errorRatePct: 50 },
    localDirect: false,
  })

  const call = async () => {
    const listeners = events.rawListeners('llm/stream') as Array<(o: any, n: any) => AsyncIterable<unknown>>
    const stream = listeners[0](
      { provider: 'p' },
      () => (async function* () { const r = await fetch('http://example.invalid/'); yield await r.text() })(),
    )
    for await (const _ of stream) {}
  }

  await assert.rejects(call)
  await assert.rejects(call)
  // Primary tripped at threshold 1 (route override), standby also tripped at threshold 1 (inherited from route override)
  assert.equal(ctx.providerProxyState.circuitBreakers.p.state, 'open')
  assert.equal(ctx.providerProxyState.circuitBreakers.p.hasHealthyStandby, undefined)
  // Health leaderboard must reflect the same route-inherited breaker threshold on the standby node.
  const standbyNode = ctx.providerProxyState.nodes.find((n: any) => n.id === 'S1')
  assert.ok(standbyNode, 'standby node present in leaderboard')
  assert.equal(standbyNode.breakerState, 'open', 'leaderboard standby inherits route breaker override')
})

test('circuit breaker manual recovery closes open breaker and ignores stale probe after recovery', () => {
  let now = 2_000_000
  const registry = createCircuitBreakerRegistry({ now: () => now })
  const cfg = { threshold: 2, cooldownMs: 10_000, sampleSize: 6, errorRatePct: 50 }

  registry.recordFailure('node-m', cfg, 'ECONNREFUSED')
  registry.recordFailure('node-m', cfg, 'ECONNREFUSED')
  assert.equal(registry.peekState('node-m', cfg), 'open')

  // Manual self-check (no permit argument) closes an open breaker immediately.
  const recovered = registry.recordSuccess('node-m', cfg)
  assert.equal(recovered.state, 'closed')
  assert.equal(recovered.consecutiveFailures, 0)

  // Re-open, enter half-open with probe p1, manually recover before p1 finishes.
  registry.recordFailure('node-m', cfg, 'ECONNREFUSED')
  registry.recordFailure('node-m', cfg, 'ECONNREFUSED')
  now += 10_000
  const p1 = registry.allowRequest('node-m', cfg)
  assert.equal(p1.isProbe, true)
  assert.equal(registry.recordSuccess('node-m', cfg).state, 'closed')

  // Stale p1 failure arriving after circuit is closed must be ignored.
  const afterStale = registry.recordFailure('node-m', cfg, 'ECONNRESET', p1)
  assert.equal(afterStale.state, 'closed')
  assert.equal(afterStale.consecutiveFailures, 0)
  assert.equal(afterStale.windowTotal, 0)
})

test('CONNECT 403 does not retry on same proxy and primary 407 + standby down never falls back to direct', async () => {
  const proxy403 = await startForwardingProxy(403, 403)
  const proxy407 = await startForwardingProxy(407, 407)
  const httpsTarget = createHttpsServer({ key: PROXY_TEST_KEY, cert: PROXY_TEST_CERT }, (_req, res) => {
    res.writeHead(200)
    res.end('ok')
  })
  await new Promise<void>(resolve => httpsTarget.listen(0, '127.0.0.1', resolve))
  const targetPort = (httpsTarget.address() as any).port
  const router = acquireFetchRouter()
  try {
    const scope403 = {
      dispatcher: new ProxyAgent({ uri: `http://127.0.0.1:${proxy403.port}` }),
      decide: () => 'proxy' as const,
      proxyOrigin: `http://127.0.0.1:${proxy403.port}`,
      poolKey: 'p403',
      enableProxyFailover: true,
      enableFallbackDirect: false,
      retryAttempts: 2,
      retryBackoffBaseMs: 1,
      standbyDispatchers: [],
      breakerConfig: { threshold: 5, cooldownMs: 30_000, sampleSize: 6, errorRatePct: 50 },
    }
    await assert.rejects(() =>
      router.run(scope403 as any, () => fetch(`https://127.0.0.1:${targetPort}/`, { method: 'GET' })),
    )
    assert.equal(proxy403.getConnectHits(), 1, 'CONNECT 403 must not retry on the same proxy')

    // Primary refuses with 407, standby is unreachable (ECONNREFUSED), enableFallbackDirect is true.
    let fellBackDirect = false
    const scope407 = {
      dispatcher: new ProxyAgent({ uri: `http://127.0.0.1:${proxy407.port}` }),
      decide: () => 'proxy' as const,
      proxyOrigin: `http://127.0.0.1:${proxy407.port}`,
      poolKey: 'p407',
      enableProxyFailover: true,
      enableFallbackDirect: true,
      retryAttempts: 1,
      retryBackoffBaseMs: 1,
      standbyDispatchers: [
        {
          profileId: 'dead-standby',
          proxyOrigin: 'http://127.0.0.1:1',
          dispatcher: new ProxyAgent({ uri: 'http://127.0.0.1:1' }),
        },
      ],
      onFallback: () => {
        fellBackDirect = true
      },
      breakerConfig: { threshold: 5, cooldownMs: 30_000, sampleSize: 6, errorRatePct: 50 },
    }
    await assert.rejects(() =>
      router.run(scope407 as any, () => fetch(`https://127.0.0.1:${targetPort}/`, { method: 'GET' })),
    )
    assert.equal(fellBackDirect, false, '407 from primary must block direct fallback even when standby is unreachable')
  } finally {
    await proxy403.close()
    await proxy407.close()
    await new Promise<void>(resolve => httpsTarget.close(() => resolve()))
  }
})

test('first HTTP 407 on POST marks primary failed and fails over immediately before breaker opens', async () => {
  const proxy407 = await startForwardingProxy(407, 407)
  const proxyOk = await startForwardingProxy(200, 200)
  const origin = await startOrigin(false)
  let primaryMarkedFailed = false
  let failoverTo: string | undefined
  const router = acquireFetchRouter()
  const primaryAgent = new ProxyAgent({ uri: `http://127.0.0.1:${proxy407.port}` })
  const standbyAgent = new ProxyAgent({ uri: `http://127.0.0.1:${proxyOk.port}` })
  try {
    const res = (await router.run(
      {
        dispatcher: primaryAgent,
        proxyOrigin: `http://127.0.0.1:${proxy407.port}`,
        enableProxyFailover: true,
        standbyDispatchers: [
          {
            profileId: 'standby-ok',
            proxyOrigin: `http://127.0.0.1:${proxyOk.port}`,
            dispatcher: standbyAgent,
          },
        ],
        breakerConfig: { threshold: 5, cooldownMs: 30_000, sampleSize: 6, errorRatePct: 50 },
        markPrimaryFailed: () => {
          primaryMarkedFailed = true
        },
        onFailover: id => {
          failoverTo = id
        },
      } as any,
      () => fetch(origin.url, { method: 'POST', body: '{}' }),
    )) as Response
    assert.equal(res.status, 200)
    assert.equal(primaryMarkedFailed, true, 'primary must be marked failed on first 407')
    assert.equal(failoverTo, 'standby-ok', 'first 407 must fail over immediately before breaker opens')
  } finally {
    await primaryAgent.close()
    await standbyAgent.close()
    await proxy407.close()
    await proxyOk.close()
    await origin.close()
    router.release()
  }
})

test('breaker opened by HTTP_407 blocks direct fallback on subsequent requests', async () => {
  const proxy407 = await startForwardingProxy(407, 407)
  const origin = await startOrigin(false)
  const router = acquireFetchRouter()
  const agent = new ProxyAgent({ uri: `http://127.0.0.1:${proxy407.port}` })
  const breaker = createCircuitBreakerRegistry()
  let fallbackCalls = 0
  const scope = {
    dispatcher: agent,
    proxyOrigin: `http://127.0.0.1:${proxy407.port}`,
    primaryNodeKey: 'node-auth-open',
    circuitBreaker: breaker,
    enableFallbackDirect: true,
    onFallback: () => {
      fallbackCalls += 1
    },
    breakerConfig: { threshold: 1, cooldownMs: 60_000, sampleSize: 6, errorRatePct: 50 },
  }
  try {
    // 1st request trips the breaker with HTTP_407.
    await assert.rejects(() => router.run(scope as any, () => fetch(origin.url, { method: 'GET' })))
    assert.equal(breaker.peekState('node-auth-open', scope.breakerConfig), 'open')
    assert.equal(breaker.snapshot('node-auth-open', scope.breakerConfig).lastError, 'HTTP_407')
    // 2nd request hits the open breaker — must NOT fall back to direct!
    await assert.rejects(
      () => router.run(scope as any, () => fetch(origin.url, { method: 'GET' })),
      /CIRCUIT_OPEN|熔断/,
    )
    assert.equal(fallbackCalls, 0, 'open breaker caused by HTTP_407 must never degrade to direct')
  } finally {
    await agent.close()
    await proxy407.close()
    await origin.close()
    router.release()
  }
})
