// `web_search` reaches the network with a BARE global `fetch` inside
// `ctx.web.search`, and `ctx.web` exposes no waterfall to hook. The plugin
// therefore wraps the service method itself. These tests pin that the wrapper
// routes the search through the reserved `web-search` route, stays out of the way
// when that route is absent, and is restored on dispose.

import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { ProxyAgent } from 'undici'

const { apply } = await import('../lib/index.js')

/** A fake HTTP forward proxy: answers 200 to the absolute-form request it sees. */
async function startRecordingProxy() {
  const seen = []
  const server = createServer((req, res) => {
    seen.push({ url: req.url })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"sources":[]}')
  })
  server.on('connect', (req, socket) => {
    seen.push({ url: req.url })
    socket.on('error', () => {})
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    socket.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return { seen, port, close: () => new Promise(resolve => server.close(resolve)) }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 60))

/**
 * A stand-in `ctx.web` whose `search` reaches the network like the real one.
 *
 * `search` is deliberately a PROTOTYPE method, exactly as it is on the real
 * `WebRuntime`. The plugin restores the service by deleting the own property it
 * installed, and only a prototype method proves that the original shows through
 * again: with an own property (an object literal) the same restore would look
 * like the method vanishing instead of the original coming back.
 */
class FakeWeb {
  async search() {
    // The provider-private client issues a plain global fetch — exactly what
    // dsh-web-search-deepseek does.
    await fetch('http://search.invalid/api/search')
    return { sources: [], truncated: false }
  }
}

/** A search that answers without ever issuing a fetch (cache, local result). */
class NoFetchWeb {
  async search() {
    return { sources: [], truncated: false }
  }
}

/**
 * The ONE behaviour of Cordis's traceable service proxy that broke the restore:
 * `ctx.web` is a proxy, and reading a function-valued property through it returns
 * a fresh wrapper every time. `web.search === patched` can therefore never hold,
 * so a dispose guard written that way silently never fires. Own-property reads,
 * writes and deletes pass through to the instance, as they do under Cordis.
 */
function asServiceProxy(instance) {
  return new Proxy(instance, {
    get: (target, prop, receiver) => {
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? (...args) => value.apply(receiver, args) : value
    },
  })
}

/** Mount the Host half with the fake web service, collecting effect disposers. */
function mount(config, WebClass = FakeWeb) {
  const disposers = []
  const listeners = []
  // The plugin must see the service through the proxy, exactly as it does when
  // the real `ctx.web` is injected.
  const web = asServiceProxy(new WebClass())
  const ctx = {
    on: (event, fn) => {
      listeners.push({ event, fn })
      return () => {}
    },
    effect: fn => {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return () => {}
    },
    logger: { info() {}, error() {}, warn() {} },
    inject: (services, cb) => {
      if (services.includes('web')) cb({ web, effect: ctx.effect })
      return () => {}
    },
    llm: { listProviders: () => [], listConfigurableProviders: () => [] },
  }
  apply(ctx, config)
  const installed = () => Object.getOwnPropertyDescriptor(web, 'search')?.value
  return { web, disposers, listeners, installed }
}

const webSearchRoute = port => ({
  providers: {
    get: () => ({
      'web-search': { enabled: true, protocol: 'http', host: '127.0.0.1', port },
    }),
  },
})

test('web_search follows the reserved web-search route', async () => {
  const proxy = await startRecordingProxy()
  try {
    const { web } = mount(webSearchRoute(proxy.port))
    await settle()
    await web.search({ query: 'x' })
    assert.equal(proxy.seen.length, 1, 'the search request crossed the proxy')
    assert.equal(proxy.seen[0].url, 'http://search.invalid/api/search', 'the proxy saw the real target')
  } finally {
    await proxy.close()
  }
})

test('a search that never fetches releases its dispatcher claim on rebuild', async () => {
  const proxy = await startRecordingProxy()
  const originalClose = ProxyAgent.prototype.close
  let closes = 0
  ;(ProxyAgent.prototype as any).close = function (this: unknown, ...args: unknown[]) {
    closes += 1
    return (originalClose as any).apply(this, args)
  }
  const secondProxy = await startRecordingProxy()
  const providerState: Record<string, any> = {
    'web-search': { enabled: true, protocol: 'http', host: '127.0.0.1', port: proxy.port },
  }
  const cfg = { providers: { get: () => providerState } }
  let mounted: any
  try {
    mounted = mount(cfg, NoFetchWeb)
    await settle()
    await mounted.web.search({ query: 'x' })

    // A no-op rebuild (unchanged settings) must REUSE the live route entry and NOT close its pool.
    const rebuild = mounted.listeners.find(listener => listener.event === 'loader/volatile-update')
    assert.ok(rebuild, 'the rebuild hook is registered')
    const beforeNoop = closes
    await Promise.resolve(rebuild.fn())
    await settle()
    assert.equal(closes, beforeNoop, 'unchanged route keeps its warm connection pool on no-op rebuild')

    // A real endpoint change retires the previous generation after the claim is released.
    providerState['web-search'] = { ...providerState['web-search'], port: secondProxy.port }
    const before = closes
    await Promise.resolve(rebuild.fn())
    await settle()
    await settle()

    assert.ok(
      closes > before,
      'the retired dispatcher must close after config change: the run scope released its claim even though no fetch happened',
    )
  } finally {
    for (const dispose of mounted?.disposers ?? []) dispose()
    ;(ProxyAgent.prototype as any).close = originalClose
    await proxy.close()
    await secondProxy.close()
  }
})

test('web_search stays direct when the web-search route is absent', async () => {
  const proxy = await startRecordingProxy()
  try {
    const { web } = mount({ providers: { get: () => ({}) } })
    await settle()
    // No proxy to reach: the direct request fails at DNS, which is the point.
    await assert.rejects(() => web.search({ query: 'x' }))
    assert.equal(proxy.seen.length, 0, 'nothing crossed the proxy')
  } finally {
    await proxy.close()
  }
})

test('a search right after a binding change never uses the previous preset', async () => {
  // `presetReady` used to mean "some dedicated dispatcher exists", not "it is the
  // preset the settings name". Switching the binding from A to B before the
  // rebuild therefore carried the search through A — the exit the user had just
  // replaced — while the diagnostics reported `profileId: B` next to A's origin.
  const proxyA = await startRecordingProxy()
  try {
    const profiles = { A: { protocol: 'http', host: '127.0.0.1', port: proxyA.port } }
    const config = {
      providers: { get: () => ({}) },
      proxyProfiles: { get: () => profiles },
      searchProxyStrategy: 'dedicated',
      searchProxyProfileId: 'A',
    }
    const { web } = mount(config as any)
    await settle()
    await web.search({ query: 'x' })
    assert.equal(proxyA.seen.length, 1, 'the bound preset carries the search')

    profiles.B = { protocol: 'http', host: '127.0.0.1', port: proxyA.port }
    config.searchProxyProfileId = 'B'
    await assert.rejects(
      () => web.search({ query: 'y' }),
      /正在生效/,
      'the call is refused briefly rather than carried by the previous preset',
    )
    assert.equal(proxyA.seen.length, 1, 'nothing more crossed the preset the user replaced')
  } finally {
    await proxyA.close()
  }
})

test('disposing restores the original web.search', async () => {
  const proxy = await startRecordingProxy()
  try {
    const { web, disposers, installed } = mount(webSearchRoute(proxy.port))
    await settle()
    const original = Object.getPrototypeOf(web).search
    assert.notEqual(installed(), undefined, 'the wrapper must be installed while mounted')
    assert.notEqual(installed(), original, 'what is installed is our wrapper, not the prototype method')
    const before = proxy.seen.length
    await web.search({ query: 'x' })
    assert.equal(proxy.seen.length, before + 1, 'while mounted the search crosses the proxy')

    for (const dispose of disposers) await dispose()
    assert.equal(installed(), undefined, 'our own property is removed on dispose')
    assert.equal(Object.getPrototypeOf(web).search, original, 'the prototype method is untouched')

    const afterDispose = proxy.seen.length
    await assert.rejects(() => web.search({ query: 'x' }))
    assert.equal(proxy.seen.length, afterDispose, 'the restored search is no longer proxied')
  } finally {
    await proxy.close()
  }
})

test('switching dedicated search preset clears primaryFailures cooldown', async () => {
  const proxyB = await startRecordingProxy()
  const standby = await startRecordingProxy()
  try {
    // Get a guaranteed refused port by opening and closing a temporary server
    const { createServer } = await import('node:http')
    const deadServer = createServer()
    await new Promise(resolve => deadServer.listen(0, '127.0.0.1', resolve))
    const deadPort = (deadServer.address() as any).port
    await new Promise(resolve => deadServer.close(resolve))

    const profiles: Record<string, any> = {
      A: {
        protocol: 'http',
        host: '127.0.0.1',
        port: deadPort,
        enableProxyFailover: true,
        backupProfileIds: ['standby'],
      },
      B: {
        protocol: 'http',
        host: '127.0.0.1',
        port: proxyB.port,
        enableProxyFailover: true,
        backupProfileIds: ['standby'],
      },
      standby: { protocol: 'http', host: '127.0.0.1', port: standby.port },
    }
    const config: any = {
      providers: { get: () => ({}) },
      proxyProfiles: { get: () => profiles },
      searchProxyStrategy: 'dedicated',
      searchProxyProfileId: 'A',
    }
    const mounted = mount(config)
    await settle()

    // First search fails on A's primary and fails over to standby, putting WEB_SEARCH_KEY in cooldown.
    await mounted.web.search({ query: 'first' })
    assert.equal(standby.seen.length, 1)

    // Switch dedicated preset from A to healthy B and trigger rebuild.
    config.searchProxyProfileId = 'B'
    const rebuild = mounted.listeners.find(l => l.event === 'loader/volatile-update')
    assert.ok(rebuild)
    await Promise.resolve(rebuild.fn())
    await settle()

    await mounted.web.search({ query: 'second' })
    assert.equal(proxyB.seen.length, 1, 'new dedicated primary B must be tried first, not skipped by A cooldown')
    assert.equal(standby.seen.length, 1, 'standby must not receive the second search')
  } finally {
    await proxyB.close()
    await standby.close()
  }
})

test('search bypassed to direct inside card scope updates searchLast ok/code instead of keeping prior failure', async () => {
  const { createServer } = await import('node:http')
  const deadServer = createServer()
  await new Promise<void>(resolve => deadServer.listen(0, '127.0.0.1', () => resolve()))
  const deadPort = (deadServer.address() as any).port
  await new Promise<void>(resolve => deadServer.close(() => resolve()))

  const targetServer = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"sources":["direct-ok"]}')
  })
  await new Promise<void>(resolve => targetServer.listen(0, '127.0.0.1', () => resolve()))
  const targetPort = (targetServer.address() as any).port

  class DirectAwareWeb {
    async search(req: { url?: string }) {
      const res = await fetch(req.url ?? `http://127.0.0.1:${targetPort}/search`)
      return { status: res.status, data: await res.json() }
    }
  }

  try {
    const disposers: any[] = []
    const listeners: any[] = []
    const web = asServiceProxy(new DirectAwareWeb())
    const ctx: any = {
      on: (event: string, fn: any) => {
        listeners.push({ event, fn })
        return () => {}
      },
      effect: (fn: any) => {
        const d = fn()
        if (typeof d === 'function') disposers.push(d)
        return () => {}
      },
      logger: { info() {}, error() {}, warn() {} },
      inject: (services: string[], cb: any) => {
        if (services.includes('web')) cb({ web, effect: ctx.effect })
        return () => {}
      },
      llm: { listProviders: () => [], listConfigurableProviders: () => [] },
    }
    const config: any = {
      bypassAll: false,
      localDirect: true,
      providers: {
        get: () => ({
          'web-search': { enabled: true, protocol: 'http', host: '127.0.0.1', port: deadPort },
        }),
      },
    }
    apply(ctx, config)
    await settle()

    // First call hits dead proxy -> searchLast.ok === false
    await assert.rejects(() => web.search({ url: 'http://search.invalid/api' }))
    assert.equal(ctx.providerProxyState.search.ok, false)

    // Second call goes direct via bypassAll inside the same card scope -> searchLast.ok must flip to true
    config.bypassAll = true
    const rebuild = listeners.find(l => l.event === 'loader/volatile-update')
    await Promise.resolve(rebuild.fn())
    await settle()

    const outcome = await web.search({ url: `http://127.0.0.1:${targetPort}/search` })
    assert.equal(outcome.status, 200)
    assert.equal(ctx.providerProxyState.search.ok, true)
    assert.equal(ctx.providerProxyState.search.code, '200')
    for (const d of disposers) await d()
  } finally {
    await new Promise<void>(resolve => targetServer.close(() => resolve()))
  }
})

test('direct web.search does not heal web-search heartbeat state and marks lastUse direct', async () => {
  const { createServer } = await import('node:http')
  const targetServer = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"sources":["direct-ok"]}')
  })
  await new Promise<void>(resolve => targetServer.listen(0, '127.0.0.1', () => resolve()))
  const targetPort = (targetServer.address() as any).port

  class DirectWeb {
    async search() {
      const res = await fetch(`http://127.0.0.1:${targetPort}/search`)
      return { status: res.status, data: await res.json() }
    }
  }

  try {
    const routes = new Map<string, any>()
    const web = asServiceProxy(new DirectWeb())
    const ctx: any = {
      on: () => () => {},
      effect: () => () => {},
      logger: { info() {}, error() {}, warn() {} },
      inject: (services: string[], cb: any) => {
        if (services.includes('web')) cb({ web, effect: ctx.effect })
        if (services.includes('webServer')) {
          cb({ webServer: { register: (r: any) => routes.set(r.path, r) } })
        }
        return () => {}
      },
      llm: { listProviders: () => [], listConfigurableProviders: () => [] },
    }
    const config: any = {
      bypassAll: true,
      searchProxyStrategy: 'direct',
      providers: {
        get: () => ({
          'web-search': { enabled: true, protocol: 'http', host: '127.0.0.1', port: 1 },
        }),
      },
    }
    apply(ctx, config)
    await settle()

    // Simulate an unreachable proxy heartbeat recorded earlier for web-search.
    ctx.providerProxyState.setHeartbeatState('web-search', {
      status: 'unreachable',
      fails: 3,
      error: 'ECONNREFUSED',
      lastCheckAt: Date.now(),
    })

    const outcome = await web.search()
    assert.equal(outcome.status, 200)
    await settle()

    const providersRoute = routes.get('/dsh-provider-proxy/providers')
    let providersJson = ''
    providersRoute.handler(
      {},
      { writeHead() {}, end(text: string) { providersJson = text } },
    )
    const body = JSON.parse(providersJson)
    assert.equal(body.lastUse['web-search']?.direct, true)
    assert.equal(body.heartbeat['web-search']?.status, 'unreachable')
    assert.equal(body.heartbeat['web-search']?.fails, 3)
  } finally {
    await new Promise<void>(resolve => targetServer.close(() => resolve()))
  }
})

test('a search right after preset endpoint edit (same profileId, before rebuild) never uses old dispatcher', async () => {
  const proxyA = await startRecordingProxy()
  const proxyB = await startRecordingProxy()
  try {
    const profiles: Record<string, any> = {
      A: { protocol: 'http', host: '127.0.0.1', port: proxyA.port },
    }
    const config = {
      providers: { get: () => ({}) },
      proxyProfiles: { get: () => profiles },
      searchProxyStrategy: 'dedicated',
      searchProxyProfileId: 'A',
    }
    const { web } = mount(config as any)
    await settle()
    await web.search({ query: 'x' })
    assert.equal(proxyA.seen.length, 1)

    // Edit preset A's endpoint in place (same profileId 'A') WITHOUT firing volatile rebuild
    profiles.A = { protocol: 'http', host: '127.0.0.1', port: proxyB.port }
    await assert.rejects(
      () => web.search({ query: 'y' }),
      /正在生效/,
      'edited preset endpoint before rebuild must block search instead of using stale dispatcher',
    )
    assert.equal(proxyA.seen.length, 1, 'stale dispatcher is never used')
    assert.equal(proxyB.seen.length, 0, 'rebuilt-only dispatcher is not used early either')
  } finally {
    await proxyA.close()
    await proxyB.close()
  }
})
