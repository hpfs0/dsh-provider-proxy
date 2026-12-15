import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { EventEmitter } from 'node:events'
import { ProxyAgent } from 'undici'

import {
  EWMA_ALPHA,
  acquireFetchRouter,
  apply,
  buildNodeLeaderboard,
  calculateNodeHealthScore,
  createLatencyTracker,
  updateEwmaRtt,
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

async function startDelayedProxy(name: string, initialDelayMs: number) {
  let hits = 0
  let delayMs = initialDelayMs
  const server = createServer((_req, res) => {
    hits += 1
    const respond = () => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ via: name, hits }))
    }
    if (delayMs > 0) setTimeout(respond, delayMs)
    else respond()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const { port } = server.address() as { port: number }
  return {
    name,
    port,
    getHits: () => hits,
    resetHits: () => {
      hits = 0
    },
    setDelay: (ms: number) => {
      delayMs = ms
    },
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

test('N27: updateEwmaRtt follows alpha=0.2 smoothing formula', () => {
  assert.equal(EWMA_ALPHA, 0.2)
  // First measurement seeds directly
  assert.equal(updateEwmaRtt(null, 50), 50)
  assert.equal(updateEwmaRtt(undefined, 50), 50)

  // Spike from 50ms to 1000ms converges smoothly across samples
  const r1 = updateEwmaRtt(50, 1000) // 0.2*1000 + 0.8*50 = 240
  assert.equal(r1, 240)
  const r2 = updateEwmaRtt(r1, 1000) // 0.2*1000 + 0.8*240 = 392
  assert.equal(r2, 392)
  const r3 = updateEwmaRtt(r2, 1000) // 0.2*1000 + 0.8*392 = 513.6
  assert.ok(Math.abs(r3 - 513.6) < 1e-9)

  // Invalid measurements leave previous value intact
  assert.equal(updateEwmaRtt(120, -10), 120)
  assert.equal(updateEwmaRtt(120, Number.NaN), 120)
})

test('N27: selectCandidates orders nodes according to priority, lowest-latency, and round-robin', () => {
  const tracker = createLatencyTracker()
  tracker.recordSuccess('node-a', 500)
  tracker.recordSuccess('node-b', 50)
  const nodes = [
    { nodeKey: 'node-a', isHealthy: true, id: 'A' },
    { nodeKey: 'node-b', isHealthy: true, id: 'B' },
  ]

  assert.deepEqual(
    tracker.selectCandidates('priority', 'pool', nodes).map(n => n.id),
    ['A', 'B'],
    'priority preserves configured order even when A is slower',
  )

  assert.deepEqual(
    tracker.selectCandidates('lowest-latency', 'pool', nodes).map(n => n.id),
    ['B', 'A'],
    'lowest-latency selects B (50ms) ahead of A (500ms)',
  )

  // Unhealthy node moves to back even if it has lower historical RTT
  const withUnhealthy = [
    { nodeKey: 'node-a', isHealthy: true, id: 'A' },
    { nodeKey: 'node-b', isHealthy: false, id: 'B' },
  ]
  assert.deepEqual(
    tracker.selectCandidates('lowest-latency', 'pool', withUnhealthy).map(n => n.id),
    ['A', 'B'],
  )

  // Round-robin distributes across healthy nodes
  const rrTracker = createLatencyTracker()
  rrTracker.recordSuccess('node-a', 40)
  rrTracker.recordSuccess('node-b', 40)
  const picks: string[] = []
  for (let i = 0; i < 6; i++) {
    picks.push(rrTracker.selectCandidates('round-robin', 'pool-rr', nodes)[0].id)
  }
  assert.deepEqual(picks, ['A', 'B', 'A', 'B', 'A', 'B'])
})

test('N27: router lowest-latency aggregates traffic on faster proxy B and adapts when B spikes', async () => {
  const origin = await startOriginServer()
  // Proxy A: ~180ms; Proxy B: ~5ms
  const proxyA = await startDelayedProxy('proxy-A', 180)
  const proxyB = await startDelayedProxy('proxy-B', 5)
  const router = acquireFetchRouter()
  const agentA = new ProxyAgent({ uri: `http://127.0.0.1:${proxyA.port}` })
  const agentB = new ProxyAgent({ uri: `http://127.0.0.1:${proxyB.port}` })
  const tracker = createLatencyTracker()

  let failoverEvents = 0
  const sendOne = async () => {
    const res = (await router.run(
      {
        dispatcher: agentA,
        enableProxyFailover: true,
        poolRoutingPolicy: 'lowest-latency',
        primaryNodeKey: 'node-A',
        latencyTracker: tracker,
        standbyDispatchers: [
          { profileId: 'B', dispatcher: agentB, nodeKey: 'node-B' },
        ],
        onFailover: () => {
          failoverEvents += 1
        },
      },
      () => fetch(origin.url),
    )) as Response
    return (await res.json()) as { via: string }
  }

  try {
    // First 2 requests measure unmeasured nodes (A then B)
    const first = await sendOne()
    const second = await sendOne()
    assert.equal(first.via, 'proxy-A')
    assert.equal(second.via, 'proxy-B')

    // Next 5 requests should all go to faster B
    proxyA.resetHits()
    proxyB.resetHits()
    for (let i = 0; i < 5; i++) {
      const body = await sendOne()
      assert.equal(body.via, 'proxy-B')
    }
    assert.equal(proxyB.getHits(), 5, 'all traffic aggregates to low-latency node B')
    assert.equal(proxyA.getHits(), 0)
    assert.equal(failoverEvents, 0, 'healthy load-balancing does not trigger failover alarm')

    // Now B's latency spikes well above A (~450ms vs ~180ms)
    proxyB.setDelay(450)
    let switchedToA = false
    for (let i = 0; i < 10; i++) {
      const body = await sendOne()
      if (body.via === 'proxy-A') {
        switchedToA = true
        break
      }
    }
    assert.equal(switchedToA, true, 'EWMA adapts and shifts traffic back to A after B spikes')

    // Subsequent traffic stays on A
    proxyA.resetHits()
    proxyB.resetHits()
    for (let i = 0; i < 3; i++) {
      const body = await sendOne()
      assert.equal(body.via, 'proxy-A')
    }
    assert.equal(proxyA.getHits(), 3)
    assert.equal(proxyB.getHits(), 0)
  } finally {
    await agentA.close()
    await agentB.close()
    router.release()
    await proxyA.close()
    await proxyB.close()
    await origin.close()
  }
})

test('N27: router round-robin distributes requests across healthy nodes', async () => {
  const origin = await startOriginServer()
  const proxyA = await startDelayedProxy('proxy-A', 5)
  const proxyB = await startDelayedProxy('proxy-B', 5)
  const router = acquireFetchRouter()
  const agentA = new ProxyAgent({ uri: `http://127.0.0.1:${proxyA.port}` })
  const agentB = new ProxyAgent({ uri: `http://127.0.0.1:${proxyB.port}` })
  const tracker = createLatencyTracker()

  try {
    for (let i = 0; i < 6; i++) {
      const res = (await router.run(
        {
          dispatcher: agentA,
          enableProxyFailover: true,
          poolRoutingPolicy: 'round-robin',
          primaryNodeKey: 'node-A',
          latencyTracker: tracker,
          standbyDispatchers: [{ profileId: 'B', dispatcher: agentB, nodeKey: 'node-B' }],
        },
        () => fetch(origin.url),
      )) as Response
      await res.json()
    }
    assert.equal(proxyA.getHits(), 3)
    assert.equal(proxyB.getHits(), 3)
  } finally {
    await agentA.close()
    await agentB.close()
    router.release()
    await proxyA.close()
    await proxyB.close()
    await origin.close()
  }
})

test('N27: calculateNodeHealthScore and buildNodeLeaderboard rank nodes and compute traffic share', () => {
  const fast = calculateNodeHealthScore({
    id: 'fast',
    label: 'Fast',
    proxyOrigin: 'http://127.0.0.1:1001',
    ewmaMs: 80,
    samples: 10,
    hits: 90,
    successes: 10,
    failures: 0,
  })
  assert.equal(fast.score, 100)
  assert.equal(fast.recommendation, 'recommended')
  assert.equal(fast.status, 'healthy')

  const slow = calculateNodeHealthScore({
    id: 'slow',
    label: 'Slow',
    proxyOrigin: 'http://127.0.0.1:1002',
    ewmaMs: 1800,
    samples: 10,
    hits: 10,
    successes: 8,
    failures: 2,
    consecutiveFailures: 1,
  })
  assert.ok(slow.score < 55)
  assert.equal(slow.status, 'degraded')

  const leaderboard = buildNodeLeaderboard([
    {
      id: 'slow',
      label: 'Slow',
      proxyOrigin: 'http://127.0.0.1:1002',
      ewmaMs: 1800,
      samples: 10,
      hits: 10,
      successes: 8,
      failures: 2,
      consecutiveFailures: 1,
    },
    {
      id: 'fast',
      label: 'Fast',
      proxyOrigin: 'http://127.0.0.1:1001',
      ewmaMs: 80,
      samples: 10,
      hits: 90,
      successes: 10,
      failures: 0,
    },
    {
      id: 'idle',
      label: 'Idle',
      proxyOrigin: 'http://127.0.0.1:1003',
      ewmaMs: null,
      samples: 0,
      hits: 0,
    },
  ])
  assert.deepEqual(
    leaderboard.map(n => n.id),
    ['fast', 'slow', 'idle'],
  )
  assert.equal(leaderboard[0].trafficShareFormatted, '90%')
  assert.equal(leaderboard[1].trafficShareFormatted, '10%')
  assert.equal(leaderboard[2].trafficShareFormatted, '0%')
})

test('N27: e2e apply() routes with lowest-latency policy and publishes leaderboard on /providers', async () => {
  const origin = await startOriginServer()
  const proxyA = await startDelayedProxy('A', 150)
  const proxyB = await startDelayedProxy('B', 5)

  const events = new EventEmitter()
  const effects: (() => unknown)[] = []
  const routes: Record<string, any> = {}

  const ctx: any = {
    logger: { info: () => {} },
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
      openai: {
        enabled: true,
        profileId: 'Node-A',
        enableProxyFailover: true,
        backupProfileIds: ['Node-B'],
      },
    },
    proxyProfiles: {
      'Node-A': { protocol: 'http', host: '127.0.0.1', port: proxyA.port },
      'Node-B': { protocol: 'http', host: '127.0.0.1', port: proxyB.port },
    },
    poolRoutingPolicy: 'lowest-latency',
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
      const items = []
      for await (const item of stream) items.push(item)
      return items[0]
    }

    // Explore A and B once, then next 3 should go straight to B
    await callLlm()
    await callLlm()
    proxyA.resetHits()
    proxyB.resetHits()
    for (let i = 0; i < 3; i++) {
      await callLlm()
    }
    assert.equal(proxyB.getHits(), 3)
    assert.equal(proxyA.getHits(), 0)

    // Verify /dsh-provider-proxy/providers exposes poolRoutingPolicy and nodes leaderboard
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
    assert.equal(payload.poolRoutingPolicy, 'lowest-latency')
    assert.ok(Array.isArray(payload.nodes))
    assert.equal(payload.nodes.length, 2)
    assert.equal(payload.nodes[0].label, 'Node-B', 'fastest node leads the leaderboard')
    assert.ok(typeof payload.nodes[0].ewmaMs === 'number')
    assert.ok(payload.nodes[0].trafficSharePct > 50)
  } finally {
    for (const fn of cleanup) {
      if (typeof fn === 'function') await fn()
    }
    await proxyA.close()
    await proxyB.close()
    await origin.close()
  }
})

test('N27 fix: slow failing node does not gain higher SWRR weight and unmeasured failing node does not starve measured healthy node', () => {
  const tracker = createLatencyTracker()
  // Node-Fast: 40ms (weight 4); Node-Slow: 2000ms (base weight 1), then fails once.
  tracker.recordSuccess('fast', 40)
  tracker.recordSuccess('slow', 2000)
  tracker.recordFailure('slow')

  const nodes = [
    { nodeKey: 'fast', isHealthy: true, id: 'fast' },
    { nodeKey: 'slow', isHealthy: true, id: 'slow' },
  ]
  const picks: string[] = []
  for (let i = 0; i < 10; i++) {
    picks.push(tracker.selectCandidates('round-robin', 'pool-weight', nodes)[0].id)
  }
  const slowCount = picks.filter(id => id === 'slow').length
  const fastCount = picks.filter(id => id === 'fast').length
  assert.equal(fastCount, 8, 'fast node (weight 4) gets 4/5 of traffic')
  assert.equal(slowCount, 2, 'slow failing node stays at weight 1 (1/5), never inverted to weight 3')

  // Unmeasured node that already failed once must rank behind measured healthy node in lowest-latency
  const tracker2 = createLatencyTracker()
  tracker2.recordSuccess('measured', 120)
  tracker2.recordFailure('broken-unmeasured')
  const ordered = tracker2.selectCandidates('lowest-latency', 'pool-ll', [
    { nodeKey: 'broken-unmeasured', isHealthy: true, id: 'broken' },
    { nodeKey: 'measured', isHealthy: true, id: 'measured' },
  ])
  assert.deepEqual(
    ordered.map(n => n.id),
    ['measured', 'broken'],
    'unmeasured node with consecutiveFailures > 0 does not preempt measured healthy node',
  )
})

test('N27 fix: shared primary across different standby pools maintains isolated SWRR weights', async () => {
  const origin = await startOriginServer()
  const primary = await startDelayedProxy('P', 5)
  const standbyB = await startDelayedProxy('B', 5)
  const standbyC = await startDelayedProxy('C', 5)
  const router = acquireFetchRouter()
  const agentP = new ProxyAgent({ uri: `http://127.0.0.1:${primary.port}` })
  const agentB = new ProxyAgent({ uri: `http://127.0.0.1:${standbyB.port}` })
  const agentC = new ProxyAgent({ uri: `http://127.0.0.1:${standbyC.port}` })
  const tracker = createLatencyTracker()

  try {
    // Interleave requests across two providers sharing primary P but using different standbys B and C.
    for (let i = 0; i < 4; i++) {
      const res1 = (await router.run(
        {
          dispatcher: agentP,
          enableProxyFailover: true,
          poolRoutingPolicy: 'round-robin',
          poolKey: 'provider-1',
          primaryNodeKey: 'node-P',
          latencyTracker: tracker,
          standbyDispatchers: [{ profileId: 'B', dispatcher: agentB, nodeKey: 'node-B' }],
        },
        () => fetch(origin.url),
      )) as Response
      await res1.json()

      const res2 = (await router.run(
        {
          dispatcher: agentP,
          enableProxyFailover: true,
          poolRoutingPolicy: 'round-robin',
          poolKey: 'provider-2',
          primaryNodeKey: 'node-P',
          latencyTracker: tracker,
          standbyDispatchers: [{ profileId: 'C', dispatcher: agentC, nodeKey: 'node-C' }],
        },
        () => fetch(origin.url),
      )) as Response
      await res2.json()
    }
    assert.equal(standbyB.getHits(), 2, 'provider-1 distributes evenly across P and B')
    assert.equal(standbyC.getHits(), 2, 'provider-2 distributes evenly across P and C')
    assert.equal(primary.getHits(), 4, 'primary P receives half of each pool (2 + 2 = 4)')
  } finally {
    await agentP.close()
    await agentB.close()
    await agentC.close()
    router.release()
    await primary.close()
    await standbyB.close()
    await standbyC.close()
    await origin.close()
  }
})

test('N27 fix: lowest-latency deprioritizes measured node with consecutiveFailures and deleteStats prunes removed origin', () => {
  const tracker = createLatencyTracker()
  tracker.recordSuccess('fast-failing', 40)
  tracker.recordFailure('fast-failing')
  tracker.recordFailure('fast-failing')
  tracker.recordSuccess('healthy-steady', 120)

  const ordered = tracker.selectCandidates('lowest-latency', 'pool', [
    { nodeKey: 'fast-failing', isHealthy: true, id: 'fast-failing' },
    { nodeKey: 'healthy-steady', isHealthy: true, id: 'healthy-steady' },
  ])
  assert.deepEqual(
    ordered.map(n => n.id),
    ['healthy-steady', 'fast-failing'],
    'measured node accumulating consecutive failures yields to steady healthy node',
  )

  tracker.deleteStats('fast-failing')
  assert.equal(tracker.snapshot('fast-failing'), undefined, 'deleteStats removes stale node entry')
})
