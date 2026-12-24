import test from 'node:test'
import assert from 'node:assert/strict'

import {
  apply,
  buildRouteEntry,
  closeTable,
  createProxyTable,
  deadRuleEntries,
  defaultProxyProblem,
  routeFingerprint,
  routeStateDecision,
  hostMatches,
  normalizeDefaultProxy,
  normalizeRoute,
  parseHostList,
  bindingFields,
  profileNameProblem,
  PROVIDER_HOST_TEMPLATES,
  appendHostRules,
  providerHostTemplate,
  proxyHostProblem,
  proxyUrl,
  reinterpretedRuleEntries,
  routeBindingOf,
  routesBoundTo,
} from '../lib/index.js'

test('proxyUrl assembles host, port and protocol', () => {
  assert.equal(
    proxyUrl({ enabled: true, protocol: 'http', host: '127.0.0.1', port: 7890, username: '', password: '' }),
    'http://127.0.0.1:7890',
  )
})

test('proxyUrl brackets an IPv6 literal', () => {
  assert.equal(
    proxyUrl({ enabled: true, protocol: 'http', host: '::1', port: 1080, username: '', password: '' }),
    'http://[::1]:1080',
  )
})

test('proxyUrl includes an http username and password', () => {
  const url = proxyUrl({
    enabled: true,
    protocol: 'http',
    host: 'proxy.test',
    port: 8080,
    username: 'alice',
    password: 'hunter2',
  })
  assert.equal(url, 'http://alice:hunter2@proxy.test:8080')
})

test('proxyUrl includes an https username and password', () => {
  const url = proxyUrl({
    enabled: true,
    protocol: 'https',
    host: 'proxy.test',
    port: 8443,
    username: 'alice',
    password: 'hunter2',
  })
  assert.equal(url, 'https://alice:hunter2@proxy.test:8443')
})

test('proxyUrl never puts a socks5 password in the URL', () => {
  // The SOCKS5 password is handed to Socks5ProxyAgent as an option, so it must
  // never enter the string the diagnostics derive an origin from.
  const url = proxyUrl({
    enabled: true,
    protocol: 'socks5',
    host: 'proxy.test',
    port: 1080,
    username: 'alice',
    password: 'hunter2',
  })
  assert.equal(url, 'socks5://alice@proxy.test:1080')
  assert.ok(!url.includes('hunter2'))
})

test('proxyUrl keeps a colon in the username percent-encoded', () => {
  // Rewriting %3A back to a literal ':' (as an earlier version did) makes the
  // WHATWG parser split userinfo there, turning `a:b` into user `a` + password
  // `b`. Keeping it encoded is what lets undici's decodeURIComponent restore the
  // real name.
  const url = proxyUrl({
    enabled: true,
    protocol: 'http',
    host: 'proxy.test',
    port: 8080,
    username: 'a:b',
    password: 'pw',
  })
  assert.equal(url, 'http://a%3Ab:pw@proxy.test:8080')
  assert.equal(new URL(url).username, 'a%3Ab', 'the encoded colon survives URL parsing')
  assert.equal(new URL(url).password, 'pw', 'the literal colon is the separator, not the name')
})

test('proxyUrl percent-encodes a password with special characters', () => {
  const url = proxyUrl({
    enabled: true,
    protocol: 'http',
    host: 'proxy.test',
    port: 8080,
    username: 'alice',
    password: 'p@ss:w/rd',
  })
  assert.equal(url, 'http://alice:p%40ss%3Aw%2Frd@proxy.test:8080')
  // Only one literal '@' remains, so the authority still parses unambiguously.
  assert.equal(new URL(url).hostname, 'proxy.test')
})

test('each enabled provider gets its own dispatcher', async () => {
  const { entries } = await createProxyTable({
    a: { enabled: true, protocol: 'http', host: '127.0.0.1', port: 7890 },
    b: { enabled: true, protocol: 'http', host: '127.0.0.1', port: 7890 },
  })
  assert.equal(entries.size, 2)
  // Same proxy address, but never the same dispatcher instance.
  assert.notEqual(entries.get('a').dispatcher, entries.get('b').dispatcher)
  await closeTable(entries)
})

test('disabled and absent providers create no dispatcher', async () => {
  const { entries } = await createProxyTable({
    off: { enabled: false, protocol: 'http', host: '127.0.0.1', port: 7890 },
  })
  assert.equal(entries.size, 0)
  await closeTable(entries)
})

test('one invalid route does not prevent the others from proxying', async () => {
  const { entries, problems } = await createProxyTable({
    good: { enabled: true, protocol: 'http', host: '127.0.0.1', port: 7890 },
    bad: { enabled: true, protocol: 'http', host: '127.0.0.1', port: 0 },
  })
  assert.equal(entries.size, 1)
  assert.ok(entries.has('good'))
  assert.match(problems.get('bad'), /端口无效/)
  await closeTable(entries)
})

test('socks5 builds a dispatcher instead of being rejected', async () => {
  const { entries, problems } = await createProxyTable({
    s: { enabled: true, protocol: 'socks5', host: '127.0.0.1', port: 1080 },
  })
  assert.equal(problems.size, 0, 'socks5 is implemented via undici Socks5ProxyAgent')
  assert.equal(entries.size, 1)
  await closeTable(entries)
})

test('a socks5 origin is reported, not the "null" a non-special scheme yields', async () => {
  // `new URL('socks5://…').origin` is the STRING 'null' — WHATWG serializes a
  // non-special scheme's origin that way, so diagnostics would show nothing.
  assert.equal(new URL('socks5://127.0.0.1:1080').origin, 'null')

  const { entries } = await createProxyTable({
    s: { enabled: true, protocol: 'socks5', host: '127.0.0.1', port: 1080 },
  })
  assert.equal(entries.get('s').proxyOrigin, 'socks5://127.0.0.1:1080')
  await closeTable(entries)
})

test('a socks5 origin carries no credentials', async () => {
  const { entries } = createProxyTable({
    s: {
      enabled: true,
      protocol: 'socks5',
      host: 'proxy.test',
      port: 1080,
      username: 'alice',
      password: 'hunter2',
    },
  })
  assert.equal(entries.get('s').proxyOrigin, 'socks5://proxy.test:1080')
  assert.ok(!entries.get('s').proxyOrigin.includes('hunter2'))
  await closeTable(entries)
})

test('a socks5 username without a password is refused, never downgraded to NO_AUTH', async () => {
  const { entries, problems } = await createProxyTable({
    s: { enabled: true, protocol: 'socks5', host: '127.0.0.1', port: 1080, username: 'alice' },
  })
  assert.equal(entries.size, 0)
  assert.match(problems.get('s'), /用户名/)
  assert.match(problems.get('s'), /密码/)
})

test('a socks5 password without a username is refused, never silently dropped', async () => {
  // The mirror of the rule above, and for the same reason: undici only offers
  // USERNAME_PASSWORD when BOTH parts are present
  // (`if (options.username && options.password)` in socks5-client.js), so a lone
  // password is not just ignored at the proxy — the client advertises NO_AUTH.
  // The tunnel would work against an open proxy and fail against the one the
  // credential was entered for.
  const { entries, problems } = await createProxyTable({
    s: { enabled: true, protocol: 'socks5', host: '127.0.0.1', port: 1080, password: 'hunter2' },
  })
  assert.equal(entries.size, 0)
  assert.match(problems.get('s'), /密码/)
  assert.match(problems.get('s'), /用户名/)
})

test('an http password without a username is refused', async () => {
  // Basic auth cannot send a password alone; dropping it silently would leave the
  // user believing a credential is in use when it is not.
  const { entries, problems } = await createProxyTable({
    p: { enabled: true, protocol: 'http', host: 'proxy.test', port: 8080, password: 'hunter2' },
  })
  assert.equal(entries.size, 0)
  assert.match(problems.get('p'), /密码/)
  assert.match(problems.get('p'), /用户名/)
})

test('an http username without a password is refused', async () => {
  // Basic auth CAN carry a username with an empty password (`alice:`), so nothing
  // would be dropped here. The half-filled credential is still refused: paired
  // credentials are one rule for every transport, and `alice:` is virtually never
  // what someone who typed a username meant.
  const { entries, problems } = await createProxyTable({
    p: { enabled: true, protocol: 'http', host: 'proxy.test', port: 8080, username: 'alice' },
  })
  assert.equal(entries.size, 0)
  assert.match(problems.get('p'), /用户名/)
  assert.match(problems.get('p'), /密码/)
})

test('an http username with a password builds a dispatcher', async () => {
  const { entries, problems } = await createProxyTable({
    p: {
      enabled: true,
      protocol: 'http',
      host: 'proxy.test',
      port: 8080,
      username: 'alice',
      password: 'hunter2',
    },
  })
  assert.equal(problems.size, 0)
  assert.equal(entries.size, 1)
  await closeTable(entries)
})

test('a socks5 username WITH a password builds a dispatcher', async () => {
  const { entries, problems } = createProxyTable({
    s: {
      enabled: true,
      protocol: 'socks5',
      host: '127.0.0.1',
      port: 1080,
      username: 'alice',
      password: 'hunter2',
    },
  })
  assert.equal(problems.size, 0)
  assert.equal(entries.size, 1)
  await closeTable(entries)
})

test('socks5 without any credentials is a normal unauthenticated tunnel', async () => {
  const { entries, problems } = await createProxyTable({
    s: { enabled: true, protocol: 'socks5', host: '127.0.0.1', port: 1080 },
  })
  assert.equal(problems.size, 0, 'no username means no password is required')
  assert.equal(entries.size, 1)
  await closeTable(entries)
})

test('the reported origin carries no credentials', async () => {
  const { entries } = await createProxyTable({
    p: {
      enabled: true,
      protocol: 'http',
      host: 'proxy.test',
      port: 8080,
      username: 'alice',
      password: 'hunter2',
    },
  })
  assert.equal(entries.get('p').proxyOrigin, 'http://proxy.test:8080')
  assert.ok(!entries.get('p').proxyOrigin.includes('hunter2'))
  await closeTable(entries)
})

test('target-host rules decide proxy vs direct and fail closed', async () => {
  const { entries } = await createProxyTable({
    p: {
      enabled: true,
      protocol: 'http',
      host: 'proxy.test',
      port: 8080,
      onlyHosts: 'Api.Example.COM, .internal.test',
      // Deliberately NOT `localhost`: the built-in loopback rule would make that
      // assertion pass on its own, and this test is about the bypass list.
      bypassHosts: 'bypass.test, *.skip.test',
    },
  })
  const decide = entries.get('p').decide
  assert.equal(decide('api.example.com'), 'proxy', 'an onlyHosts match is proxied, case-insensitively')
  assert.equal(decide('sub.api.example.com'), 'proxy', 'a subdomain is covered by the rule')
  assert.equal(decide('internal.test'), 'proxy', 'a leading dot is accepted as a suffix rule')
  assert.equal(decide('other.test'), 'direct', 'onlyHosts set and not matched goes direct')
  assert.equal(decide('bypass.test'), 'direct', 'bypass beats onlyHosts')
  assert.equal(decide('x.skip.test'), 'direct', 'a *. bypass rule is a suffix match')
  assert.equal(decide(undefined), 'proxy', 'an unparsable target stays proxied (fail-closed)')
  await closeTable(entries)
})

test('the shared host-rule matrix matches the Host matcher', () => {
  // One matrix fixes the shared parser/matcher contract. The browser imports
  // these same functions, so a future change to either half fails here first.
  const rules = ['api.example.com', '.internal.test', '*.skip.test', '*']
  assert.deepEqual(parseHostList(rules.join(', ')), [
    'api.example.com',
    'internal.test',
    'skip.test',
    '*',
  ])
  assert.equal(hostMatches('api.example.com', rules), true)
  assert.equal(hostMatches('x.api.example.com', rules), true)
  assert.equal(hostMatches('internal.test', rules), true)
  assert.equal(hostMatches('x.skip.test', rules), true)
  assert.equal(hostMatches('anything.invalid', rules), true)
})

// ---- P1-3: one parsing matrix for the four spellings that used to disagree ----

/**
 * The four inputs that made the page and the matcher contradict each other:
 * a full-width comma (an IME comma glued two rules into one dead token), a
 * trailing dot (a legal absolute name the matcher could never equal), a doubled
 * dot (never a hostname), and `.*`/`*.*` (matched EVERYTHING while the page
 * reported a dead entry). All three readers must give the same answer here.
 */
test('P1-3: parse, dead-rule reporting and matching agree on every rule spelling', () => {
  const matrix: Array<{
    raw: string
    parsed: string[]
    dead: string[]
    /** A host the rule list is expected to match, when it can match one. */
    matches?: string
  }> = [
    // Full-width comma: two rules, not one dead token.
    { raw: 'example.com，api.example.com', parsed: ['example.com', 'api.example.com'], dead: [], matches: 'api.example.com' },
    // Trailing dots are absolute-name syntax, not part of the rule.
    { raw: 'example.com.，.internal.test.', parsed: ['example.com', 'internal.test'], dead: [], matches: 'internal.test' },
    // Repeated prefixes mean the same thing as one.
    { raw: '..foo.example, *.*.bar.example', parsed: ['foo.example', 'bar.example'], dead: [], matches: 'x.bar.example' },
    // `.*` / `*.*` mean "everything" — never a dead entry.
    { raw: '.*', parsed: ['*'], dead: [], matches: 'anything.invalid' },
    { raw: '*.*', parsed: ['*'], dead: [], matches: 'anything.invalid' },
    // A doubled interior dot is collapsed: it is a typo for the single-dot rule,
    // and it could never be matched literally, so the Host resolves it the same
    // way the page reads it instead of silently doing nothing.
    { raw: 'a..b.com', parsed: ['a.b.com'], dead: [], matches: 'x.a.b.com' },
    { raw: 'a..b.com.', parsed: ['a.b.com'], dead: [], matches: 'a.b.com' },
    { raw: '*.', parsed: [], dead: ['*.'] },
  ]

  for (const entry of matrix) {
    assert.deepEqual(parseHostList(entry.raw), entry.parsed, `parse: ${entry.raw}`)
    assert.deepEqual(deadRuleEntries(entry.raw), entry.dead, `dead: ${entry.raw}`)
    const rules = parseHostList(entry.raw)
    if (entry.matches !== undefined) {
      assert.equal(hostMatches(entry.matches, rules), true, `match ${entry.matches}: ${entry.raw}`)
    }
    // Every entry the page calls dead must be unmatched by the matcher too.
    for (const dead of entry.dead) {
      assert.equal(hostMatches(dead, rules), false, `${dead} is reported dead but still matched`)
    }
  }
})

test('P1-3: the routing decision follows the same matrix (onlyHosts / bypassHosts)', async () => {
  const only = await createProxyTable({
    p: {
      enabled: true,
      protocol: 'http',
      host: 'proxy.test',
      port: 8080,
      // A trailing dot and a full-width comma: both used to make every target go
      // DIRECT while the card claimed the proxy was in use.
      onlyHosts: 'api.example.com.，example.org',
    },
  })
  const onlyDecide = only.entries.get('p').decide
  assert.equal(onlyDecide('api.example.com'), 'proxy', 'a trailing dot is the same rule')
  assert.equal(onlyDecide('example.org'), 'proxy', 'a full-width comma separates rules')
  assert.equal(onlyDecide('other.test'), 'direct')
  await closeTable(only.entries)

  const bypass = await createProxyTable({
    p: {
      enabled: true,
      protocol: 'http',
      host: 'proxy.test',
      port: 8080,
      // The dangerous one: this used to send ALL traffic direct while the page
      // reported "this entry can never match".
      bypassHosts: '.*',
    },
  })
  assert.equal(bypass.entries.get('p').decide('api.example.com'), 'direct')
  assert.deepEqual(deadRuleEntries('.*'), [], '`.*` is a live "everything" rule, not a dead entry')
  await closeTable(bypass.entries)
})

test('P1-3: entries whose meaning changed are listed, the documented spellings are not', () => {
  // The page names every entry it reads differently than 1.1.x did, so a resolved
  // rule can never change where traffic goes without the user being told.
  assert.deepEqual(
    reinterpretedRuleEntries('example.com.，a..b.com, ..foo, *.*.bar.example'),
    ['example.com.', 'a..b.com', '..foo', '*.*.bar.example'],
  )
  // These spellings always meant what they mean now.
  for (const raw of ['example.com', '*.ok.example', '.internal.test', '*', '.*', '*.*', '[::1]']) {
    assert.deepEqual(reinterpretedRuleEntries(raw), [], raw)
  }
})

test('P1-3: the Host stores rule lists in the spelling it matches', () => {
  const route = normalizeRoute('p', {
    enabled: true,
    protocol: 'http',
    host: 'proxy.test',
    port: 8080,
    onlyHosts: ' Api.Example.COM. ，.internal.test ',
    bypassHosts: 'skip.test.，*.',
  })
  assert.equal(route.onlyHosts, 'api.example.com, internal.test')
  assert.equal(route.bypassHosts, 'skip.test')
  assert.deepEqual(parseHostList(route.onlyHosts), ['api.example.com', 'internal.test'])
  assert.deepEqual(parseHostList(route.bypassHosts), ['skip.test'])
})

test('P1-3: a dead rule survives normalization so the refusal it causes stays visible', () => {
  // Dropping the dead token would turn "proxy nothing" into "proxy everything":
  // a dead `onlyHosts` entry is what makes an unmatched target go direct.
  const route = normalizeRoute('p', {
    enabled: true,
    protocol: 'http',
    host: 'proxy.test',
    port: 8080,
    onlyHosts: 'example.com:443，*foo',
  })
  assert.equal(route.onlyHosts, 'example.com:443, *foo')
  assert.deepEqual(deadRuleEntries(route.onlyHosts), ['example.com:443', '*foo'])
})

// ---- route fingerprints and route-state decisions ----

test('the route fingerprint treats host-rule lists as ordered sets', () => {
  const base = {
    enabled: true,
    protocol: 'http',
    host: 'proxy.test',
    port: 8080,
    onlyHosts: 'api.example.com, .internal.test',
    bypassHosts: 'skip.test',
    localDirect: true,
  }
  const same = routeFingerprint({
    ...base,
    onlyHosts: '*.INTERNAL.test, API.EXAMPLE.COM, api.example.com',
  })
  assert.equal(
    routeFingerprint(base),
    same,
    'case, wildcard spelling and duplicates must not change the fingerprint',
  )
  assert.equal(
    routeFingerprint({ ...base, onlyHosts: 'api.example.com, internal.test' }),
    routeFingerprint({ ...base, onlyHosts: 'internal.test, api.example.com' }),
    'rule order must not change the fingerprint',
  )
  assert.equal(
    routeFingerprint({ ...base, onlyHosts: ' api.example.com,  api.example.com ' }),
    routeFingerprint({ ...base, onlyHosts: 'api.example.com' }),
    'whitespace and duplicate rules must not change the fingerprint',
  )
  assert.notEqual(
    routeFingerprint({ ...base, onlyHosts: 'api.example.com' }),
    routeFingerprint({ ...base, onlyHosts: 'other.example.com' }),
    'a genuinely different rule set must change the fingerprint',
  )
})

test('the route fingerprint includes effective transport and localDirect', () => {
  const base = {
    enabled: true,
    useDefault: false,
    protocol: 'http',
    host: 'proxy.test',
    port: 8080,
    username: '',
    password: '',
    onlyHosts: '',
    bypassHosts: '',
    testTarget: 'http://one.invalid/ip',
    localDirect: true,
  }
  const fingerprint = routeFingerprint(base)
  assert.equal(routeFingerprint({ ...base, enabled: false }), fingerprint)
  assert.equal(routeFingerprint({ ...base, testTarget: 'http://two.invalid/ip' }), fingerprint)
  assert.notEqual(routeFingerprint({ ...base, port: 8081 }), fingerprint)
  assert.notEqual(routeFingerprint({ ...base, localDirect: false }), fingerprint)
})

test('N26: the route fingerprint includes failover state and standby order', () => {
  const base = {
    enabled: true,
    protocol: 'http',
    host: 'proxy.test',
    port: 8080,
    localDirect: true,
  }
  const fingerprint = routeFingerprint(base)
  assert.notEqual(routeFingerprint({ ...base, enableProxyFailover: true }), fingerprint)
  assert.notEqual(
    routeFingerprint({ ...base, backupProfileIds: ['standby-a'] }),
    fingerprint,
  )
  assert.notEqual(
    routeFingerprint({ ...base, backupProfileIds: ['standby-a', 'standby-b'] }),
    routeFingerprint({ ...base, backupProfileIds: ['standby-b', 'standby-a'] }),
    'standby order is meaningful',
  )
})

test('route-state decisions preserve lastUse for enabled-only changes and clear it for real changes', () => {
  const base = { fingerprint: 'a', enabled: true, token: 1 }
  assert.deepEqual(routeStateDecision(undefined, { fingerprint: 'a', enabled: true }), {
    token: 'new',
    clearLastUse: false,
  })
  assert.deepEqual(routeStateDecision(base, { fingerprint: 'a', enabled: false }), {
    token: 'new',
    clearLastUse: false,
  })
  assert.deepEqual(routeStateDecision(base, { fingerprint: 'b', enabled: true }), {
    token: 'new',
    clearLastUse: true,
  })
  assert.deepEqual(routeStateDecision(base, { fingerprint: 'a', enabled: true }), {
    token: 'keep',
    clearLastUse: false,
  })
})

test('dead host-rule entries are classified from the raw token', () => {
  const dead = deadRuleEntries(
    'example.com:443, *foo, foo*, https://x, x/path, [::1]:443, *., good.example, *.ok.example, *, [::1]',
  )
  assert.deepEqual(dead, [
    'example.com:443',
    '*foo',
    'foo*',
    'https://x',
    'x/path',
    '[::1]:443',
    '*.',
  ])
})

test('without rules every target is proxied', async () => {
  const { entries } = await createProxyTable({
    p: { enabled: true, protocol: 'http', host: 'proxy.test', port: 8080 },
  })
  assert.equal(entries.get('p').decide('anything.invalid'), 'proxy')
  assert.equal(entries.get('p').decide(undefined), 'proxy')
  await closeTable(entries)
})

// ---- loopback and private targets ----

test('a loopback or private target is sent direct', async () => {
  // Forcing a local relay through a forward proxy cannot work — the proxy cannot
  // reach the user's own machine — and the failure reads as "the proxy is
  // broken". These are the addresses that must never be forced through it.
  const { entries } = await createProxyTable({
    p: { enabled: true, protocol: 'http', host: 'proxy.test', port: 8080 },
  })
  const decide = entries.get('p').decide
  const local = [
    'localhost',
    'app.localhost',
    // P3-j: a trailing dot is absolute-name syntax, not a different host.
    'localhost.',
    'app.localhost.',
    '127.0.0.1',
    '127.9.9.9',
    '::1',
    '[::1]', // what WHATWG URL actually yields for an IPv6 literal
    '10.0.0.5',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.1.1',
    // P3-j: an IPv4-mapped IPv6 literal IS the IPv4 address, in both spellings —
    // `::ffff:7f00:1` is what WHATWG hands back for `::ffff:127.0.0.1`.
    '::ffff:127.0.0.1',
    '[::ffff:127.0.0.1]',
    '[::ffff:7f00:1]',
    '::ffff:10.0.0.5',
    '[::ffff:c0a8:101]',
  ]
  for (const host of local) {
    assert.equal(decide(host), 'direct', `${host} is local and must not be forced through a proxy`)
  }
  await closeTable(entries)
})

test('a public target is still proxied', async () => {
  const { entries } = await createProxyTable({
    p: { enabled: true, protocol: 'http', host: 'proxy.test', port: 8080 },
  })
  const decide = entries.get('p').decide
  // Boundary values around every private range, so an off-by-one cannot pass.
  const publicHosts = [
    'api.deepseek.com',
    'example.com',
    'not-an-ip',
    '11.0.0.1',
    '128.0.0.1',
    '172.15.0.1',
    '172.32.0.1',
    '192.169.0.1',
    '::2',
    // An IPv4-mapped literal carrying a PUBLIC address is not local either.
    '::ffff:203.0.113.9',
    '[::ffff:cb00:7109]',
  ]
  for (const host of publicHosts) {
    assert.equal(decide(host), 'proxy', `${host} must stay on the proxy`)
  }
  await closeTable(entries)
})

test('the loopback rule can be turned off', async () => {
  const { entries } = await createProxyTable(
    { p: { enabled: true, protocol: 'http', host: 'proxy.test', port: 8080 } },
    { localDirect: false },
  )
  assert.equal(entries.get('p').decide('127.0.0.1'), 'proxy', 'turned off, the target goes through the proxy')
  await closeTable(entries)
})

test('the loopback rule does not weaken fail-closed', async () => {
  const { entries } = await createProxyTable({
    p: { enabled: true, protocol: 'http', host: 'proxy.test', port: 8080 },
  })
  assert.equal(entries.get('p').decide(undefined), 'proxy', 'an unparsable target still stays proxied')
  await closeTable(entries)
})

// ---- shared default endpoint (useDefault) ----

test('a route that opts into the shared endpoint takes its address from it', async () => {
  const { entries, problems } = await createProxyTable(
    { p: { enabled: true, useDefault: true, onlyHosts: 'api.example.com' } },
    { defaultProxy: { protocol: 'http', host: '127.0.0.1', port: 7890 } },
  )
  assert.equal(problems.size, 0)
  assert.equal(entries.get('p').proxyOrigin, 'http://127.0.0.1:7890')
  // Only the TRANSPORT moves: the target-host rules stay the route's own.
  assert.equal(entries.get('p').decide('api.example.com'), 'proxy')
  assert.equal(entries.get('p').decide('other.test'), 'direct')
  await closeTable(entries)
})

test('a route without useDefault keeps its own endpoint', async () => {
  const { entries } = await createProxyTable(
    { p: { enabled: true, protocol: 'socks5', host: '10.0.0.1', port: 1080 } },
    { defaultProxy: { protocol: 'http', host: '127.0.0.1', port: 7890 } },
  )
  assert.equal(entries.get('p').proxyOrigin, 'socks5://10.0.0.1:1080')
  await closeTable(entries)
})

test('two providers sharing the shared endpoint still get their own dispatchers', async () => {
  const shared = { protocol: 'http', host: '127.0.0.1', port: 7890 }
  const { entries } = await createProxyTable(
    { a: { enabled: true, useDefault: true }, b: { enabled: true, useDefault: true } },
    { defaultProxy: shared },
  )
  assert.equal(entries.size, 2)
  assert.equal(entries.get('a').proxyOrigin, entries.get('b').proxyOrigin)
  // The endpoint is shared; the DISPATCHER instance never is — one provider's
  // proxy must not be reachable from another provider's call.
  assert.notEqual(entries.get('a').dispatcher, entries.get('b').dispatcher)
  await closeTable(entries)
})

test('opting into an unconfigured shared endpoint is refused, naming the default', async () => {
  const withoutEndpoint = await createProxyTable({ p: { enabled: true, useDefault: true } })
  assert.equal(withoutEndpoint.entries.size, 0)
  assert.match(withoutEndpoint.problems.get('p'), /默认代理/)

  const blank = await createProxyTable(
    { p: { enabled: true, useDefault: true } },
    { defaultProxy: { protocol: 'http', host: '   ', port: 0 } },
  )
  assert.equal(blank.entries.size, 0)
  assert.match(blank.problems.get('p'), /默认代理/)
})

test('the shared-endpoint predicate is the SAME record the Host and browser apply', async () => {
  // One predicate, imported by both halves. A missing host, a host carrying a
  // scheme or path, and an out-of-range port are each reported with the reason;
  // a populated endpoint is fine.
  assert.equal(defaultProxyProblem({ host: '', port: 0 }), '未填写代理地址')
  assert.match(defaultProxyProblem({ host: 'https://1.2.3.4', port: 8080 }) ?? '', /只能填 IPv4、IPv6 或域名/)
  assert.match(defaultProxyProblem({ host: 'proxy.test/path', port: 8080 }) ?? '', /只能填 IPv4、IPv6 或域名/)
  assert.match(defaultProxyProblem({ host: 'proxy.test', port: 0 }) ?? '', /端口/)
  assert.match(defaultProxyProblem({ host: 'bad host', port: 8080 }) ?? '', /只能填 IPv4、IPv6 或域名/)
  assert.equal(defaultProxyProblem({ host: 'proxy.test', port: 8080 }), undefined)
})

test('the shared host rule accepts only IPv4, IPv6, or a domain name', () => {
  const rejected = [
    'https://1.2.3.4',
    'proxy.test/path',
    'bad host',
    'alice@proxy.test',
    'proxy.test?x=1',
    'proxy.test#frag',
    'proxy,test',
    '127.0.0.1:7890',
    '256.256.256.256',
    '127',
    '127.',
    'proxy..test',
    '_dmarc.proxy.test',
    '例え.テスト',
    '1.2.3.4.5',
    // P3-a: a trailing dot is not part of an IPv6 literal. Accepting it made the
    // page say "valid" and the Host throw `Invalid URL` while building the agent.
    '::1.',
    '[::1.]',
    '::ffff:127.0.0.1.',
    '2001:db8::1.',
  ]
  for (const host of rejected) {
    assert.match(proxyHostProblem(host) ?? '', /只能填 IPv4、IPv6 或域名/, host)
  }

  const accepted = [
    '127.0.0.1',
    '255.255.255.255',
    'proxy.test',
    'proxy-1.test',
    'localhost',
    'LOCALHOST.',
    '[::1]',
    '::1',
    '2001:db8::1',
    '::ffff:127.0.0.1',
    '[::ffff:127.0.0.1]',
  ]
  for (const host of accepted) {
    assert.equal(proxyHostProblem(host), undefined, host)
  }
})

test('P3-a: every host the predicate accepts can actually be turned into a proxy URL', () => {
  // The predicate's whole job is to predict what the Host can build. A branch
  // that disagrees with `proxyUrl` + `new URL` is the defect, whichever side is
  // wrong — so the two are asserted together here.
  for (const host of ['127.0.0.1', 'LOCALHOST.', 'proxy.test.', '::1', '[::1]', '2001:db8::1', '::ffff:127.0.0.1']) {
    assert.equal(proxyHostProblem(host), undefined, host)
    const url = proxyUrl({
      enabled: true,
      protocol: 'http',
      host,
      port: 8080,
      username: '',
      password: '',
    })
    assert.doesNotThrow(() => new URL(url), `${host} produced an unusable proxy URL: ${url}`)
  }
})

test('a half-filled default credential is not usable — the guards would refuse the route', async () => {
  // The predicate must PREDICT the build, or the browser goes green on a default
  // that produces `entries.size === 0` for every card pointing at it. Both
  // directions of the pairing, on the predicate and on the build that follows it.
  const endpoint = (username: string, password: string) => ({ host: 'proxy.test', port: 8080, username, password })
  assert.match(defaultProxyProblem(endpoint('alice', '')) ?? '', /用户名.*密码/)
  assert.match(defaultProxyProblem(endpoint('', 'hunter2')) ?? '', /密码.*用户名/)
  // The Host trims the username before its guards: whitespace alone is absent,
  // and a padded name is present. The predicate must give the same verdict.
  assert.match(defaultProxyProblem(endpoint('   ', 'hunter2')) ?? '', /密码.*用户名/)
  assert.equal(defaultProxyProblem(endpoint('   ', '')), undefined)
  assert.equal(defaultProxyProblem(endpoint(' alice ', 'hunter2')), undefined)
  // A paired credential — including the empty pair — is fine.
  assert.equal(defaultProxyProblem(endpoint('', '')), undefined)
  assert.equal(defaultProxyProblem(endpoint('alice', 'hunter2')), undefined)

  // And the build agrees: each half-filled pair is refused, each complete one is not.
  for (const [username, password] of [['alice', ''], ['', 'hunter2'], ['   ', 'hunter2']]) {
    const { entries, problems } = await createProxyTable(
      { p: { enabled: true, useDefault: true } },
      { defaultProxy: { protocol: 'http', host: 'proxy.test', port: 8080, username, password } },
    )
    assert.equal(entries.size, 0, `"${username}"/"${password}" must build no route`)
    assert.notEqual(problems.get('p'), undefined)
  }

  const paired = await createProxyTable(
    { p: { enabled: true, useDefault: true } },
    { defaultProxy: { protocol: 'http', host: 'proxy.test', port: 8080, username: ' alice ', password: 'hunter2' } },
  )
  assert.equal(paired.entries.size, 1, 'a padded username is still a complete pair')
})

test('the shared predicate tolerates a partial or empty endpoint instead of throwing', async () => {
  // The browser calls it with whatever the settings document currently holds, and
  // during a half-typed edit that is not a complete endpoint. `{}` used to throw
  // `Cannot read properties of undefined (reading 'trim')`.
  assert.equal(defaultProxyProblem({}), '未填写代理地址')
  assert.equal(defaultProxyProblem({ host: undefined, port: undefined }), '未填写代理地址')
  assert.equal(defaultProxyProblem({ host: '   ', port: 8080 }), '未填写代理地址')
  assert.match(defaultProxyProblem({ host: 'proxy.test', port: 8080, username: 'alice', password: undefined }) ?? '', /用户名/)
})

test('a shared endpoint carrying a scheme is refused, naming the default block', async () => {
  // The Host rejects this at the DEFAULT block, with a message naming the
  // default — rather than accepting it and only failing later on each card.
  const { entries, problems } = await createProxyTable(
    { p: { enabled: true, useDefault: true } },
    { defaultProxy: { protocol: 'http', host: 'https://1.2.3.4', port: 8080 } },
  )
  assert.equal(entries.size, 0)
  assert.match(problems.get('p'), /使用默认代理/)
  assert.match(problems.get('p'), /只能填 IPv4、IPv6 或域名/)
})

test('useDefault is irrelevant to a disabled route', async () => {
  const { entries, problems } = await createProxyTable(
    { p: { enabled: false, useDefault: true } },
    { defaultProxy: { host: '', port: 0 } },
  )
  assert.equal(entries.size, 0)
  assert.equal(problems.size, 0, 'a disabled route is not refused for a default it never uses')
})

test('credentials from the shared endpoint reach the route, guards included', async () => {
  // Half-filled credentials must be refused HERE too, which is only possible if
  // the shared username/password actually flowed into the route's own guard.
  const { entries, problems } = await createProxyTable(
    { p: { enabled: true, useDefault: true } },
    { defaultProxy: { protocol: 'http', host: 'proxy.test', port: 8080, username: 'alice' } },
  )
  assert.equal(entries.size, 0)
  assert.match(problems.get('p'), /用户名/)
  assert.match(problems.get('p'), /密码/)
})

test('a complete shared credential builds the dispatcher', async () => {
  const { entries, problems } = await createProxyTable(
    { p: { enabled: true, useDefault: true } },
    {
      defaultProxy: {
        protocol: 'http',
        host: 'proxy.test',
        port: 8080,
        username: 'alice',
        password: 'hunter2',
      },
    },
  )
  assert.equal(problems.size, 0)
  assert.equal(entries.get('p').proxyOrigin, 'http://proxy.test:8080')
  assert.ok(
    !JSON.stringify(entries.get('p')).includes('hunter2'),
    'the shared credential must still never appear in a route entry',
  )
  await closeTable(entries)
})

// ---- building a disabled route for the connection self-check ----

test('normalizeRoute validates a disabled route only when explicitly asked', () => {
  const incomplete = { enabled: false, protocol: 'http', host: '', port: 0 }
  // Nothing was asked of a disabled route, so a half-typed endpoint is not a
  // problem to report.
  assert.doesNotThrow(() => normalizeRoute('p', incomplete))
  // The self-check DOES ask: it applies exactly the validation routing would.
  assert.throws(
    () => normalizeRoute('p', incomplete, { requireEnabled: false }),
    /未填写代理地址/,
  )
  assert.throws(
    () => normalizeRoute('p', { enabled: false, host: '127.0.0.1', port: 0 }, { requireEnabled: false }),
    /端口无效/,
  )
  assert.doesNotThrow(() =>
    normalizeRoute('p', { enabled: false, host: '127.0.0.1', port: 7890 }, { requireEnabled: false }),
  )
})

test('buildRouteEntry builds a disabled route the self-check can run', async () => {
  const defaultProxy = normalizeDefaultProxy({ host: '', port: 0 })
  const built = buildRouteEntry(
    'p',
    { enabled: false, protocol: 'http', host: '127.0.0.1', port: 7890 },
    { defaultProxy, requireEnabled: false, localDirect: true },
  )
  assert.equal(built.ok, true)
  if (!built.ok) return
  assert.equal(built.entry.proxyOrigin, 'http://127.0.0.1:7890')
  await built.entry.dispatcher.close()
})

test('buildRouteEntry reports the reason a disabled route cannot be built', () => {
  const defaultProxy = normalizeDefaultProxy({ host: '', port: 0 })
  // Half-filled credentials must be refused HERE too: the self-check runs the
  // same guards as routing, so a setting that would be refused is not reported
  // as checked-and-fine.
  const refused = buildRouteEntry(
    'p',
    { enabled: false, protocol: 'http', host: 'proxy.test', port: 8080, password: 'secret' },
    { defaultProxy, requireEnabled: false, localDirect: true },
  )
  assert.equal(refused.ok, false)
  if (refused.ok) return
  assert.match(refused.problem, /没有用户名/)
})

test('buildRouteEntry resolves the shared endpoint for a disabled route too', async () => {
  const defaultProxy = normalizeDefaultProxy({ protocol: 'http', host: '127.0.0.1', port: 7890 })
  const built = buildRouteEntry(
    'p',
    { enabled: false, useDefault: true },
    { defaultProxy, requireEnabled: false, localDirect: true },
  )
  assert.equal(built.ok, true)
  if (!built.ok) return
  assert.equal(built.entry.proxyOrigin, 'http://127.0.0.1:7890')
  await built.entry.dispatcher.close()
})

// ---- N14: named proxy presets ----

const PROFILES = {
  'HK-Proxy': { protocol: 'socks5' as const, host: '127.0.0.1', port: 7891 },
  'US-Proxy': { protocol: 'http' as const, host: '10.0.0.2', port: 1080 },
}

test('N14: a route bound to a preset takes its transport from that preset', async () => {
  const { entries, problems } = createProxyTable(
    { p: { enabled: true, profileId: 'HK-Proxy', onlyHosts: 'api.example.com' } },
    { profiles: PROFILES },
  )
  assert.equal(problems.size, 0)
  assert.equal(entries.get('p').proxyOrigin, 'socks5://127.0.0.1:7891')
  // Only the transport moves: the target-host rules stay the route's own.
  assert.equal(entries.get('p').decide('api.example.com'), 'proxy')
  assert.equal(entries.get('p').decide('other.test'), 'direct')
  await closeTable(entries)
})

test('N14: two routes bound to different presets get different endpoints', async () => {
  const { entries } = createProxyTable(
    {
      a: { enabled: true, profileId: 'HK-Proxy' },
      b: { enabled: true, profileId: 'US-Proxy' },
    },
    { profiles: PROFILES },
  )
  assert.equal(entries.get('a').proxyOrigin, 'socks5://127.0.0.1:7891')
  assert.equal(entries.get('b').proxyOrigin, 'http://10.0.0.2:1080')
  assert.notEqual(entries.get('a').dispatcher, entries.get('b').dispatcher)
  await closeTable(entries)
})

test('N14: a non-empty profileId wins over useDefault', async () => {
  // The page clears useDefault when a preset is picked, but a hand-edited file
  // may carry both. The preset is the more specific intent.
  const { entries } = createProxyTable(
    { p: { enabled: true, profileId: 'US-Proxy', useDefault: true } },
    {
      defaultProxy: { protocol: 'http', host: '127.0.0.1', port: 7890 },
      profiles: PROFILES,
    },
  )
  assert.equal(entries.get('p').proxyOrigin, 'http://10.0.0.2:1080')
  await closeTable(entries)
})

test('N14: an empty profileId keeps the 0.8.0 useDefault behaviour', async () => {
  const { entries } = createProxyTable(
    { p: { enabled: true, profileId: '', useDefault: true } },
    {
      defaultProxy: { protocol: 'http', host: '127.0.0.1', port: 7890 },
      profiles: PROFILES,
    },
  )
  assert.equal(entries.get('p').proxyOrigin, 'http://127.0.0.1:7890')
  await closeTable(entries)
})

test('N14: binding a preset that does not exist is refused, naming the preset', async () => {
  const { entries, problems } = createProxyTable(
    { p: { enabled: true, profileId: 'gone' } },
    { profiles: PROFILES },
  )
  assert.equal(entries.size, 0, 'a missing preset must never fall back to the card fields')
  assert.match(problems.get('p'), /gone/)
  assert.match(problems.get('p'), /不存在/)
})

test('N14: a preset with a half-filled credential refuses every route bound to it', async () => {
  const { entries, problems } = createProxyTable(
    { p: { enabled: true, profileId: 'broken' } },
    { profiles: { broken: { host: 'proxy.test', port: 8080, username: 'alice' } } },
  )
  assert.equal(entries.size, 0)
  assert.match(problems.get('p'), /broken/)
  assert.match(problems.get('p'), /密码/)
})

test('N14: credentials from a preset reach the route, guards included', async () => {
  const withoutPassword = createProxyTable(
    { p: { enabled: true, profileId: 'cred' } },
    { profiles: { cred: { host: 'proxy.test', port: 8080, username: 'alice', password: '' } } },
  )
  assert.equal(withoutPassword.entries.size, 0)
  assert.match(withoutPassword.problems.get('p'), /用户名但没有密码/)

  const complete = createProxyTable(
    { p: { enabled: true, profileId: 'cred' } },
    { profiles: { cred: { host: 'proxy.test', port: 8080, username: 'alice', password: 's3cret' } } },
  )
  assert.equal(complete.problems.size, 0)
  // The origin is always credential-free, even when the preset carries one.
  assert.equal(complete.entries.get('p').proxyOrigin, 'http://proxy.test:8080')
  await closeTable(complete.entries)
})

test('N14: editing a preset changes the route fingerprint, so its cache is invalidated', () => {
  const route = { enabled: true, profileId: 'HK-Proxy' }
  const before = routeFingerprint({ ...route, ...PROFILES['HK-Proxy'] })
  const after = routeFingerprint({ ...route, ...PROFILES['HK-Proxy'], port: 7892 })
  assert.notEqual(before, after, 'a preset edit must produce a new route token')
})

test('N14: the preset resolver is the same rule the browser applies', () => {
  assert.deepEqual(routeBindingOf({ profileId: 'HK-Proxy', useDefault: true }), {
    kind: 'profile',
    profileId: 'HK-Proxy',
  })
  assert.deepEqual(routeBindingOf({ profileId: '  ', useDefault: true }), { kind: 'default' })
  assert.deepEqual(routeBindingOf({ profileId: '', useDefault: false }), { kind: 'own' })
  assert.deepEqual(routeBindingOf(undefined), { kind: 'own' })

  assert.deepEqual(bindingFields({ kind: 'profile', profileId: 'x' }), {
    profileId: 'x',
    useDefault: false,
  })
  assert.deepEqual(bindingFields({ kind: 'default' }), { profileId: '', useDefault: true })
  assert.deepEqual(bindingFields({ kind: 'own' }), { profileId: '', useDefault: false })
})

test('N14: a preset name is validated before it becomes a dictionary key', () => {
  assert.equal(profileNameProblem('HK-Proxy'), undefined)
  assert.match(profileNameProblem('   ') ?? '', /不能为空/)
  assert.match(profileNameProblem('a'.repeat(41)) ?? '', /40/)
  assert.match(profileNameProblem('默认预设 (Default)') ?? '', /保留/)
  assert.match(profileNameProblem('__default__') ?? '', /保留/)
  assert.match(profileNameProblem('bad\u0000name') ?? '', /控制字符/)
})

test('N14: routes bound to a preset are enumerable for cache invalidation', () => {
  const routes = {
    a: { profileId: 'HK-Proxy' },
    b: { profileId: 'HK-Proxy ' },
    c: { profileId: 'US-Proxy' },
    d: {},
  }
  assert.deepEqual(routesBoundTo(routes, 'HK-Proxy'), ['a', 'b'])
  assert.deepEqual(routesBoundTo(routes, 'none'), [])
})

// ---- N16: official provider host templates ----

test('N16: every template entry is a live rule with zero dead entries', () => {
  // A dead entry inside a template is the worst kind: fail-closed would send
  // traffic DIRECT while the user believes the button proxied it.
  for (const [id, template] of Object.entries(PROVIDER_HOST_TEMPLATES)) {
    assert.ok(template.hosts.length > 0, `${id} must carry a host list`)
    assert.deepEqual(deadRuleEntries(template.hosts), [], `${id} has a dead rule entry`)
    // And each template really covers the host it names.
    for (const rule of parseHostList(template.hosts)) {
      assert.equal(hostMatches(rule.replace(/^\*\./, ''), parseHostList(template.hosts)), true)
    }
  }
})

test('N16: the four required providers all have a template', () => {
  for (const id of ['openai', 'anthropic', 'google', 'deepseek']) {
    const template = providerHostTemplate(id)
    assert.ok(template, `${id} must have a template`)
    assert.equal(template.id, id)
  }
  assert.match(PROVIDER_HOST_TEMPLATES.openai.hosts, /api\.openai\.com/)
  assert.match(PROVIDER_HOST_TEMPLATES.anthropic.hosts, /api\.anthropic\.com/)
  assert.match(PROVIDER_HOST_TEMPLATES.google.hosts, /generativelanguage\.googleapis\.com/)
  assert.match(PROVIDER_HOST_TEMPLATES.deepseek.hosts, /api\.deepseek\.com/)
})

test('N16: a suffixed or namespaced provider id still finds its template', () => {
  assert.equal(providerHostTemplate('openai-responses')?.id, 'openai')
  assert.equal(providerHostTemplate('DEEPSEEK:default')?.id, 'deepseek')
  assert.equal(providerHostTemplate(' anthropic ')?.id, 'anthropic')
})

test('N16: an unknown provider offers no template instead of guessing one', () => {
  assert.equal(providerHostTemplate('sensenova'), undefined)
  assert.equal(providerHostTemplate('my-openai'), undefined, 'a later segment is not a match')
  assert.equal(providerHostTemplate(''), undefined)
})

test('N16: template hosts are appended without duplicating existing rules', () => {
  assert.equal(appendHostRules('', 'api.openai.com, *.openai.com'), 'api.openai.com, *.openai.com')
  assert.equal(
    appendHostRules('relay.internal', 'api.openai.com'),
    'relay.internal, api.openai.com',
    'a card rule of its own must be preserved',
  )
  // The same rule written differently must not be added twice.
  assert.equal(appendHostRules('api.openai.com', 'api.openai.com, *.openai.com'), 'api.openai.com, *.openai.com')
  assert.equal(
    appendHostRules('*.openai.com', 'api.openai.com, *.openai.com'),
    '*.openai.com, api.openai.com',
  )
  assert.equal(appendHostRules('api.anthropic.com', 'api.anthropic.com'), 'api.anthropic.com')
})

test('N16: an appended template still passes the dead-rule check', () => {
  for (const template of Object.values(PROVIDER_HOST_TEMPLATES)) {
    const merged = appendHostRules('relay.internal', template.hosts)
    assert.deepEqual(deadRuleEntries(merged), [], merged)
  }
})

test('P2: routeFingerprint deduplicates standby profile IDs before capping', () => {
  const base = {
    enabled: true,
    protocol: 'http',
    host: 'proxy.test',
    port: 8080,
    localDirect: true,
  }
  assert.equal(
    routeFingerprint({ ...base, backupProfileIds: ['a', 'a', 'b', 'c'] }),
    routeFingerprint({ ...base, backupProfileIds: ['a', 'b', 'c'] }),
  )
})

test('editing a standby preset changes routeFingerprint and clears stale state on rebuild', async () => {
  const base = {
    enabled: true,
    protocol: 'http',
    host: 'primary.test',
    port: 8080,
    localDirect: true,
    enableProxyFailover: true,
    backupProfileIds: ['standby-1'],
  }
  const fpBefore = routeFingerprint({
    ...base,
    profiles: {
      'standby-1': { protocol: 'http', host: 'standby.test', port: 9001 },
      unrelated: { protocol: 'http', host: 'other.test', port: 9002 },
    },
  })
  const fpAfterPortChange = routeFingerprint({
    ...base,
    profiles: {
      'standby-1': { protocol: 'http', host: 'standby.test', port: 9009 },
      unrelated: { protocol: 'http', host: 'other.test', port: 9002 },
    },
  })
  const fpAfterUnrelatedChange = routeFingerprint({
    ...base,
    profiles: {
      'standby-1': { protocol: 'http', host: 'standby.test', port: 9001 },
      unrelated: { protocol: 'http', host: 'other.test', port: 9999 },
    },
  })
  assert.notEqual(fpBefore, fpAfterPortChange)
  assert.equal(fpBefore, fpAfterUnrelatedChange)

  // Verify rebuild clears stale lastUse & retired standby origin on standby edit.
  const listeners: Record<string, Array<() => unknown>> = {}
  const disposers: Array<() => unknown> = []
  const ctx: any = {
    on: (event: string, fn: () => unknown) => {
      ;(listeners[event] ??= []).push(fn)
      return () => {}
    },
    effect: (fn: () => unknown) => {
      const d = fn()
      if (typeof d === 'function') disposers.push(d)
      return () => {}
    },
    logger: { info() {}, error() {}, warn() {} },
    inject: () => () => {},
  }
  const config: any = {
    proxyProfiles: {
      get: () => currentProfiles,
    },
    providers: {
      get: () => ({
        deepseek: {
          enabled: true,
          protocol: 'http',
          host: '127.0.0.1',
          port: 7890,
          enableProxyFailover: true,
          backupProfileIds: ['standby-1'],
        },
      }),
    },
  }
  let currentProfiles: Record<string, unknown> = {
    'standby-1': { protocol: 'http', host: '127.0.0.1', port: 9101 },
  }

  apply(ctx, config)
  await new Promise(resolve => setTimeout(resolve, 20))

  // Seed heartbeat and verify initial standby origin exists in nodes snapshot.
  ctx.providerProxyState.setHeartbeatState('deepseek', { status: 'unreachable', fails: 2 })
  assert.ok(ctx.providerProxyState.nodes.some((n: any) => n.proxyOrigin === 'http://127.0.0.1:9101'))

  // Edit standby-1 port and trigger loader/volatile-update.
  currentProfiles = {
    'standby-1': { protocol: 'http', host: '127.0.0.1', port: 9102 },
  }
  for (const fn of listeners['loader/volatile-update'] ?? []) await fn()

  assert.equal(ctx.providerProxyState.heartbeat.deepseek, undefined)
  assert.ok(!ctx.providerProxyState.nodes.some((n: any) => n.proxyOrigin === 'http://127.0.0.1:9101'))
  assert.ok(ctx.providerProxyState.nodes.some((n: any) => n.proxyOrigin === 'http://127.0.0.1:9102'))
  for (const fn of disposers) await fn()
})

test('buildRouteEntry skips standby dispatchers when includeStandbyDispatchers is false', async () => {
  const built = buildRouteEntry(
    'openai',
    {
      enabled: false,
      protocol: 'http',
      host: '127.0.0.1',
      port: 7890,
      enableProxyFailover: true,
      backupProfileIds: ['standby-1'],
    },
    {
      defaultProxy: normalizeDefaultProxy(undefined),
      profiles: {
        'standby-1': { protocol: 'http', host: '127.0.0.1', port: 9101 },
      },
      requireEnabled: false,
      localDirect: true,
      includeStandbyDispatchers: false,
    },
  )
  assert.equal(built.ok, true)
  if (built.ok) {
    assert.deepEqual(built.entry.standbyDispatchers, [])
    await built.entry.dispatcher.close()
  }
})


test('v1.5.2: malformed preset or defaultProxy never throws out of createProxyTable or buildRouteEntry', async () => {
  const { createProxyTable, buildRouteEntry, normalizeDefaultProxy: normDef } = await import('../lib/index.js')
  const badProfiles = {
    BadProto: { protocol: 'bogus', host: '127.0.0.1', port: 7890 },
    BadPort: { protocol: 'http', host: '127.0.0.1', port: 'abc' },
    Good: { protocol: 'http', host: '127.0.0.1', port: 7890 },
  } as any

  const single = buildRouteEntry(
    'p1',
    { enabled: true, profileId: 'BadProto', backupProfileIds: ['BadPort', 'BadProto', 'Good'], enableProxyFailover: true } as any,
    { defaultProxy: normDef({}), profiles: badProfiles, requireEnabled: true, localDirect: true },
  )
  assert.equal(single.ok, false)
  assert.ok(!single.ok && single.problem.includes('BadProto'))

  const table = createProxyTable(
    {
      fromPreset: { enabled: true, profileId: 'BadProto' },
      fromDefault: { enabled: true, useDefault: true },
      ownBroken: { enabled: true, profileId: 'Good', useDefault: false, breaker: { threshold: 2 } },
    } as any,
    { defaultProxy: { host: '127.0.0.1', port: 7890, protocol: 'invalid-proto' } as any, profiles: badProfiles },
  )
  assert.equal(table.entries.get('ownBroken')?.proxyOrigin, 'http://127.0.0.1:7890', 'preset-bound route is unaffected by bad defaultProxy')
  assert.ok(table.problems.get('fromDefault')?.includes('默认代理'), 'useDefault route gets a readable default problem')
  assert.ok(table.problems.get('fromPreset')?.includes('BadProto'))
})

test('v1.5.2: rebuild reuses unchanged RouteEntry dispatchers and retires only changed routes', async () => {
  const p1 = { enabled: true, protocol: 'http', host: '127.0.0.1', port: 7891, testTarget: '' }
  const p2 = { enabled: true, protocol: 'http', host: '127.0.0.1', port: 7892, testTarget: '' }
  const t1 = createProxyTable({ a: p1, b: p2 } as any, {})
  const t2 = createProxyTable(
    { a: { ...p1, testTarget: 'http://other.example' }, b: { ...p2 } } as any,
    { previous: t1.entries, previousKeys: t1.keys },
  )
  assert.notEqual(t2.entries.get('a')?.dispatcher, t1.entries.get('a')?.dispatcher, 'changed testTarget rebuilds entry')
  assert.equal(t2.entries.get('b')?.dispatcher, t1.entries.get('b')?.dispatcher, 'unchanged route reuses same dispatcher instance')
  await t2.entries.get('a')!.dispatcher.close()
  await t2.entries.get('b')!.dispatcher.close()
  await t1.entries.get('a')!.dispatcher.close()
})

test('v1.5.2: routeEntryBuildKey tracks inherited standby presets and ignores defaultProxy for non-default routes', async () => {
  const baseProfiles = {
    Primary: { protocol: 'http', host: '127.0.0.1', port: 7891, enableProxyFailover: true, backupProfileIds: ['Standby'] },
    Standby: { protocol: 'http', host: '127.0.0.1', port: 7892 },
  } as any
  const providers = {
    viaPreset: { enabled: true, profileId: 'Primary' },
    own: { enabled: true, protocol: 'http', host: '127.0.0.1', port: 7893 },
    viaDefault: { enabled: true, useDefault: true },
  } as any
  const t1 = createProxyTable(providers, {
    defaultProxy: { protocol: 'http', host: '127.0.0.1', port: 7890 } as any,
    profiles: baseProfiles,
  })
  // Editing unrelated defaultProxy must only rebuild `viaDefault`.
  const t2 = createProxyTable(providers, {
    defaultProxy: { protocol: 'http', host: '127.0.0.1', port: 7899 } as any,
    profiles: baseProfiles,
    previous: t1.entries,
    previousKeys: t1.keys,
  })
  assert.equal(t2.entries.get('viaPreset')?.dispatcher, t1.entries.get('viaPreset')?.dispatcher)
  assert.equal(t2.entries.get('own')?.dispatcher, t1.entries.get('own')?.dispatcher)
  assert.notEqual(t2.entries.get('viaDefault')?.dispatcher, t1.entries.get('viaDefault')?.dispatcher)

  // Editing an INHERITED standby preset must invalidate `viaPreset`.
  const t3 = createProxyTable(providers, {
    defaultProxy: { protocol: 'http', host: '127.0.0.1', port: 7899 } as any,
    profiles: {
      ...baseProfiles,
      Standby: { protocol: 'http', host: '127.0.0.1', port: 7895 },
    },
    previous: t2.entries,
    previousKeys: t2.keys,
  })
  assert.notEqual(t3.entries.get('viaPreset')?.dispatcher, t2.entries.get('viaPreset')?.dispatcher)
  assert.equal(t3.entries.get('viaPreset')?.standbyDispatchers[0]?.proxyOrigin, 'http://127.0.0.1:7895')

  const seen = new Set<any>()
  for (const t of [t1, t2, t3]) {
    for (const entry of t.entries.values()) {
      for (const d of [entry.dispatcher, ...entry.standbyDispatchers.map(s => s.dispatcher)]) {
        if (seen.has(d)) continue
        seen.add(d)
        await d.close()
      }
    }
  }
})
