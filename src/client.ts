import {
  calculateCoverage,
  calculateObservabilityMetrics,
  calculateTotalHits,
  calculateTrafficSplit,
  countUnreachableProviders,
} from './dashboard.js'
/**
 * dsh-provider-proxy — browser half.
 *
 * Contributes ONE settings page (a `settings.section` list entry) that lists
 * every known provider with its proxy switch, type, host, port and username.
 *
 * This replaces an earlier attempt to render into each provider card on the
 * Models page (`settings.models.provider-card`). That seat is keyed and
 * dispatched per provider namespace, and a third-party registration never
 * matched it on this build: no error, no request, simply no output. A
 * `settings.section` entry is a plain list contribution with an `id`, which is
 * the shape the shipped `dsh-llm-retry-settings` plugin uses successfully in
 * this same desktop profile.
 *
 * The whole bundle runs inside the client module system's lazy-CJS factory:
 * executing the script only REGISTERS the factory, and every side effect
 * (including the CSS injection) happens at materialization.
 */

// The CSS-Modules build turns this sheet into a hashed class map AND injects it
// at materialization. The binding is what the component reads; importing it for
// side effects only would leave `styles` undefined at render time.
import styles from './client.css'
import {
  appendHostRules,
  deadRuleEntries,
  providerHostTemplate,
  reinterpretedRuleEntries,
} from './host-rules.js'
import { defaultProxyProblem, proxyHostProblem } from './proxy-address.js'
import {
  DEFAULT_PROFILE_LABEL,
  DEFAULT_PROFILE_BINDING,
  backupIdsAfterDelete,
  backupIdsAfterRename,
  backupReferencesTo,
  bindingFields,
  endpointAddress,
  endpointSummary,
  profileNameProblem,
  profileNames,
  resolveFailover,
  routeBindingOf,
  routesBoundTo,
} from './presets.js'
import { PROXY_CLIENT_PRESETS, proxyClientPreset } from './proxy-clients.js'
import { backupCounts, backupFileName, backupOps, buildBackup, parseBackup } from './backup.js'
import {
  SEARCH_PROXY_STRATEGIES,
  normalizeSearchSplitConfig,
  resolveSearchPlan,
  searchSplitProblem,
  type SearchProxyStrategy,
} from './search-split.js'

import {
  DEFAULT_TEST_URL,
  PROTOCOLS,
  type DefaultProxyValue as ProfileValue,
  type Protocol,
  type ProviderProxyRouteValue as RouteValue,
} from './schema-defaults.js'

/** The provider rows we know about, and which of them are actually live. */
type ProviderRow = { id: string; name: string; live: boolean }

/**
 * React, resolved from the client module table.
 *
 * React is NOT a Cordis service and is not reachable from `ctx` — reading it
 * there produced a silently null component. The module table is the only route:
 * the build leaves `react` external, so this compiles to a `require("react")`
 * inside the factory closure, answered from the shell-seeded baseline.
 *
 * Resolved lazily on first render so merely REGISTERING the bundle — which is
 * all a script evaluation does — never materializes React.
 */
let ReactCache: unknown

function react(): any {
  if (ReactCache === undefined) {
    ReactCache = ((): unknown => {
      try {
        return require('react')
      } catch {
        return (globalThis as Record<string, unknown>).React
      }
    })()
  }
  return ReactCache
}

/** Our own settings namespace; the profile entry id created by the bundle patch. */
const NAMESPACE = 'provider-proxy'

/**
 * Cordis services this half needs.
 *
 * ONLY `slots` is declared. That is the complete set this release actually
 * offers on a client fiber: `layout, locale, sessions, slots, theme, timer,
 * uiWorkspace, workspaces`.
 *
 * A declared service that never arrives leaves the fiber PENDING forever, and
 * that is NOT a client-only failure — it is reported as
 *   web boot: 1 entry did not activate
 *   dsh-provider-proxy: pending (waiting for service: settingsScope)
 * which fails the whole Desktop boot. `settingsScope` and `configForms` were
 * both guessed and both are absent here, so neither may be declared.
 *
 * Settings are therefore reached through `ctx.get(name)` — the framework's own
 * non-throwing lookup — and the page degrades to read-only when it is absent.
 */
const PLUGINS = ['slots']

export const inject = PLUGINS

export function apply(ctx: any): void {
  // The settings shell declares `settings.section` on its own fiber, so
  // `slots.inject` waits for that declaration and the contribution is removed
  // when the panel is torn down.
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register(
      {
        name: 'settings.section',
        id: NAMESPACE,
        order: 20,
        label: () => stringsFor(ctx).sectionLabel,
      },
      () => renderPage(ctx),
    ),
  )
}

/**
 * Pick the dictionary.
 *
 * Chinese is the default, not English: this plugin is written for a
 * Chinese-speaking operator, and a page that renders in the wrong language is
 * worse than one that never matches the shell's locale.
 *
 * `ctx.locale` is not injected — declaring a service that this release does not
 * provide left the fiber PENDING and failed the whole Desktop boot — so the
 * locale is probed with the non-throwing `ctx.get`, then the browser's own
 * language, and only then English.
 */
function localeOf(ctx: any): string {
  try {
    const service = optionalService(ctx, 'locale')
    const snapshot = service?.getSnapshot?.() ?? service?.getLocale?.()
    const id = typeof snapshot?.locale === 'string' ? snapshot.locale : undefined
    if (id !== undefined) return id.toLowerCase().startsWith('zh') ? 'zh' : 'en'
  } catch {
    // fall through to the browser language
  }
  const browser = globalThis.navigator?.language
  if (typeof browser === 'string' && browser.toLowerCase().startsWith('zh')) return 'zh'
  return browser === undefined ? 'zh' : 'en'
}

/**
 * Look a service up WITHOUT declaring it in `inject`.
 *
 * `ctx.get(name)` is the framework's own optional lookup: it returns undefined
 * instead of throwing, and — unlike a declared service — it cannot leave the
 * fiber PENDING. That is what makes an optional integration safe here: this
 * release has no settings service at all, so the page simply shows its fields
 * and reports that saving is unavailable.
 */
function optionalService(ctx: any, ...names: string[]): any {
  for (const name of names) {
    try {
      const found = typeof ctx?.get === 'function' ? ctx.get(name) : undefined
      if (found !== undefined && found !== null) return found
    } catch {
      // try the next spelling
    }
  }
  return undefined
}

/** The settings form for this plugin's namespace, when one exists. */
function formOf(ctx: any): any {
  const forms = optionalService(ctx, 'configForms', 'settingsScope')
  if (forms === undefined) return undefined
  try {
    if (typeof forms.get === 'function') return forms.get(NAMESPACE)
    // A settingsScope-style service is already bound to one namespace.
    if (typeof forms.getSnapshot === 'function' || typeof forms.bind === 'function') return forms
  } catch {
    return undefined
  }
  return undefined
}

function readConfig(ctx: any): { value: any; revision: number } {
  const form = formOf(ctx)
  if (form === undefined) return { value: {}, revision: 0 }
  try {
    const snapshot = form.getSnapshot?.()
    return {
      value: snapshot?.value ?? snapshot?.user ?? {},
      revision: snapshot?.revision ?? 0,
    }
  } catch {
    return { value: {}, revision: 0 }
  }
}

async function writeConfig(ctx: any, ops: readonly unknown[]): Promise<void> {
  const form = formOf(ctx)
  if (typeof form?.mutate !== 'function') {
    throw new Error('dsh-provider-proxy: settings transport unavailable')
  }
  await form.mutate(ops as any[], readConfig(ctx).revision)
}

/**
 * The provider rows, read from the Host.
 *
 * This release exposes no client-facing LLM service, so the page cannot ask for
 * the directory itself. The Host serves it at this same-origin endpoint, where
 * `ctx.llm.listProviders()` / `listConfigurableProviders()` actually live. The
 * list is therefore automatic — the user never types a route id.
 *
 * Only ACTIVE routes are shown. A provider this deployment merely *offers* —
 * declared but not registered, so nothing would ever be sent through it — is
 * not the user's business on this page, and listing it only invites them to
 * configure a proxy for a route that cannot be selected. A provider that is
 * already configured is kept regardless, so a saved setting never silently
 * disappears from view.
 */
/**
 * The provider rows, read from the Host AND the saved configuration.
 *
 * The Host catalogue is authoritative: a provider that the Host no longer
 * registers — whether or not the user deleted its plugin — is not a provider the
 * user can select, so it is not a card. With `allowSavedOrphans` the saved config
 * may keep a ghost row (name cached, live:false) for a provider that the Host
 * still knows but no longer offers live; a provider the Host does not know at ALL
 * is dropped entirely. When the catalogue fails the saved config is kept as the
 * fallback so the page never degrades to an empty list.
 */
function knownProviders(
  configured: Record<string, RouteValue>,
  published: ProviderRow[],
  allowSavedOrphans = false,
): ProviderRow[] {
  const rows = new Map<string, ProviderRow>()
  const byId = new Map<string, ProviderRow>()
  for (const row of published) {
    byId.set(row.id, row)
    if (row.live) rows.set(row.id, row)
  }
  for (const id of Object.keys(configured)) {
    if (rows.has(id)) continue
    // A saved route must stay visible, but switching the proxy ON does not make
    // its provider live. `live` comes from the Host catalogue exclusively; using
    // `route.enabled` here made a card flip between "offline" and "proxied" as
    // the user toggled the switch, while no provider became available at all.
    //
    // A provider the Host does not know at ALL — typically a plugin the user
    // deleted — is not rendered, even if it has a saved route: there is no
    // provider to proxy to. Only a saved route whose provider the Host still
    // knows, but ships disabled, keeps a card (with `allowSavedOrphans`).
    const known = byId.get(id)
    if (known === undefined && !allowSavedOrphans) continue
    rows.set(id, { id, name: known?.name ?? id, live: known?.live === true })
  }
  return [...rows.values()].sort(byName)
}

/**
 * The reserved web-search route rides in the same dictionary. Its Host entry
 * only exists when the web service does, so the prune must never touch it.
 */
const RESERVED_PROVIDER_IDS = new Set(['web-search'])

/**
 * A saved route entry this page has never actually shaped.
 *
 * "Pristine" means: only the two keys the defaults flow writes — `useDefault`
 * and `enabled` — and the route is not enabled. Anything else (a host, a
 * protocol, a `testTarget`, a credential, `enabled: true`) means the user
 * touched it, so a vanished provider gets a flag row, never a deletion.
 */
function isPristineDefaultRoute(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false
  const keys = Object.keys(value)
  if (keys.length === 0) return false
  if (!keys.every(key => key === 'enabled' || key === 'useDefault')) return false
  return (value as { enabled?: unknown }).enabled !== true
}

/**
 * Overlay per-entry drafts onto a stored dictionary, ONE FIELD AT A TIME.
 *
 * A draft entry holds only the fields the user touched in this page session
 * (`edit()` writes exactly one key), while the stored entry holds all of them.
 * A dictionary-level spread (`{ ...stored, ...draft }`) therefore replaces the
 * whole entry with that fragment: every untouched field — host, port,
 * credentials, target-host rules — silently disappears from anything built on
 * the merge. That is how "export a backup after editing one field" used to
 * write an endpoint-less route, and how adding one preset could wipe the
 * credentials of another.
 *
 * Merging per entry keeps the stored fields and lets a draft win only for the
 * keys it actually carries. A draft with no stored counterpart is a value added
 * in this session (a preset the user just created), so it is kept as-is.
 */
function overlayDrafts<T extends object>(
  stored: Readonly<Record<string, T | undefined>> | undefined,
  drafts: Readonly<Record<string, Partial<T> | null | undefined>> | undefined,
): Record<string, T> {
  const merged: Record<string, T> = {}
  for (const [id, value] of Object.entries(stored ?? {})) {
    if (value === undefined || drafts?.[id] === null) continue
    merged[id] = { ...value, ...(drafts?.[id] ?? {}) }
  }
  for (const [id, value] of Object.entries(drafts ?? {})) {
    if (value === undefined || value === null || merged[id] !== undefined) continue
    merged[id] = { ...value } as T
  }
  return merged
}

/**
 * How many consecutive successful catalogue reads may miss an id before its entry is dropped.
 *
 * TWO, not one: a catalogue can be momentarily incomplete without being an
 * error — a provider plugin still loading, a registry read that returns a
 * partial list. One such read must never destroy a saved route, so the first
 * miss only records the streak and the next authoritative read decides.
 */
const ORPHAN_PRUNE_STREAK = 2
/** Per provider id: how many consecutive successful reads missed it. Only prunes at the threshold. */
const orphanAbsentStreak = new Map<string, number>()

/**
 * Drop saved route entries whose provider the Host has forgotten — the page's
 * answer to "I deleted the plugin, why is the card still there?".
 *
 * Safety rails, because deleting a user's data silently is the failure mode we
 * are here to avoid:
 *  - the Host must actually be able to read its llm registry (`llmAvailable`),
 *    so a composition without one never prunes;
 *  - the id must be missed by at least `ORPHAN_PRUNE_STREAK` successful reads
 *    (mount + every 10 s poll) — two, because a single incomplete catalogue is
 *    an ordinary transient (a plugin mid-load, a partial registry read) and a
 *    saved route must not disappear because of one;
 *  - the entry must be a pristine default (`{ useDefault, enabled: false? }` only,
 *    never enabled, no custom host/target/credential of any kind);
 *  - it is not touched mid-edit: an id with a pending draft is preserved;
 *  - `web-search` is reserved and never pruned;
 *  - the write goes through the same `enqueueWrite`/revision path as settings edits.
 * Customized orphans keep the existing "listed but not in the Host catalogue" row.
 */
function maybePruneOrphans(opts: {
  ctx: any
  configured: Record<string, RouteValue>
  draft: Record<string, RouteValue>
  catalog: Catalog
  messages: { pruned: string; label: string }
  note: (value: any) => void
  onError: (value: any) => void
}): void {
  const { ctx, configured, draft, catalog, messages, note, onError } = opts
  if (catalog.error !== undefined || catalog.llmAvailable !== true) return
  const publishedIds = new Set((catalog.publishedRows ?? []).map(row => row.id))
  const candidateIds = new Set<string>()
  const prunable: string[] = []
  for (const id of Object.keys(configured)) {
    if (RESERVED_PROVIDER_IDS.has(id)) continue
    if (!isPristineDefaultRoute(configured[id])) continue
    if (draft[id] !== undefined) continue
    if (publishedIds.has(id)) continue
    candidateIds.add(id)
    const streak = (orphanAbsentStreak.get(id) ?? 0) + 1
    orphanAbsentStreak.set(id, streak)
    if (streak >= ORPHAN_PRUNE_STREAK) prunable.push(id)
  }
  // Ids that stopped being candidates (re-appeared, became customized, left the
  // config, gained a draft) lose their streak, so nothing stale is ever acted on.
  for (const id of [...orphanAbsentStreak.keys()]) {
    if (!candidateIds.has(id)) orphanAbsentStreak.delete(id)
  }
  if (prunable.length === 0) return
  for (const id of prunable) orphanAbsentStreak.delete(id)
  const pruned = new Set(prunable)
  // Field-level merge: a drafted route must keep every field the draft does not
  // mention, or saving the prune would strip its endpoint and credentials.
  const next = overlayDrafts(configured, draft)
  for (const id of pruned) delete next[id]
  void enqueueWrite(() =>
    writeConfig(ctx, [{ op: 'set', path: ['providers'], value: next }])
      .then(() => note(`${messages.pruned}${prunable.join('、')}`))
      .catch((error: any) => {
        onError({ label: messages.label, message: String(error?.message ?? error) })
      }),
  )
}

/**
 * Where the Host publishes the live provider catalogue.
 */
const CATALOG_PATH = '/dsh-provider-proxy/providers'

/** Where the Host runs a per-provider connection self-check. */
const TEST_PATH = '/dsh-provider-proxy/test'

/**
 * Latency bands for the self-check result, in milliseconds.
 *
 * The colour is decoration, never information: the numeric value is always
 * printed, so an unknown theme token (which resolves to `unset`) costs colour,
 * never the reading. The `var(..., fallback)` form keeps the colours visible even
 * if the theme renames the token.
 */
const LATENCY_FAST_MS = 500
const LATENCY_SLOW_MS = 1500
const MAX_TEST_URLS = 5

function latencyColor(ms: unknown): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return 'var(--dsw-alias-label-secondary)'
  if (ms <= LATENCY_FAST_MS) return 'var(--dsw-alias-state-success-primary, #2ea043)'
  if (ms <= LATENCY_SLOW_MS) return 'var(--dsw-alias-state-warn-primary, #d29922)'
  return 'var(--dsw-alias-state-error-primary, #f85149)'
}

/** Normalize the Host's self-check payload into the shape the card renders. */
function testResultFrom(body: any, strings: Record<string, string>): Record<string, unknown> {
  const ok = body?.ok === true
  return {
    pending: false,
    ok,
    at: Date.now(),
    ms: typeof body?.ms === 'number' && Number.isFinite(body.ms) ? body.ms : undefined,
    ip: typeof body?.exitIp === 'string' && body.exitIp.length > 0 ? body.exitIp : undefined,
    status:
      typeof body?.status === 'number' && Number.isInteger(body.status) ? body.status : undefined,
    target: typeof body?.target === 'string' && body.target.length > 0 ? body.target : undefined,
    targetSource:
      body?.targetSource === 'route' || body?.targetSource === 'upstream'
        ? body.targetSource
        : body?.targetSource === 'testUrl'
          ? 'testUrl'
          : undefined,
    cached: body?.cached === true,
    // The Host probes a target the way routing would: a loopback/private upstream
    // (or a bypassHosts match) is reached DIRECT, not through the proxy. The card
    // says so, so a green check is not read as "the proxy works".
    direct: body?.viaProxy === false,
    error: ok
      ? undefined
      : typeof body?.error === 'string' && body.error.length > 0
        ? body.error
        : strings.testFailed,
  }
}

/** Split `testUrl` the same way the Host does: commas or whitespace. */
function splitTestUrls(raw: string): string[] {
  return raw
    .split(/[,\s]+/)
    .map(entry => entry.trim())
    .filter(entry => entry.length > 0)
}

/**
 * Hint-only validation for `testUrl`.
 *
 * The Host does not refuse malformed candidates; it simply fails that check.
 * The page therefore warns without blocking the write, so a user can still save
 * a value the Host accepts (including an empty string, which means "use the
 * built-in default").
 */
function testUrlHint(raw: string, t: Record<string, string>): string | undefined {
  const entries = splitTestUrls(raw)
  if (entries.length === 0) return t.testUrlEmptyHint
  const invalid = entries.filter(entry => !isAbsoluteHttpUrl(entry))
  if (invalid.length > 0) return t.testUrlInvalidHint
  if (entries.length > MAX_TEST_URLS) return t.testUrlTooManyHint
  return undefined
}

function isAbsoluteHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname.length > 0
  } catch {
    return false
  }
}

/**
 * Where the check's target came from, in the card's own words.
 *
 * The target is NOT always the top-level `testUrl`: a route's own
 * `testTarget` wins, then the provider's REAL upstream, and only a provider
 * that publishes none falls back to `testUrl`. Saying so is what explains why
 * editing `testUrl` changed one card and not another.
 */
function targetSourceSuffix(
  result: { targetSource?: unknown },
  t: Record<string, string>,
): string {
  switch (result.targetSource) {
    case 'route':
      return t.targetSourceRoute
    case 'upstream':
      return t.targetSourceUpstream
    case 'testUrl':
      return t.targetSourceTestUrl
    default:
      return ''
  }
}

/**
 * Remove values and URL credentials from text that will be shown to the user.
 *
 * Settings errors may quote the rejected value. A password field must never
 * echo that value, even inside an otherwise useful error message, so exact
 * known secrets are replaced before anything is rendered or written to the
 * diagnostics panel.
 */
function redactSensitiveText(text: string, secrets: readonly unknown[] = []): string {
  let safe = text
  for (const secret of secrets) {
    if (typeof secret !== 'string' || secret.length === 0) continue
    safe = safe.split(secret).join('***')
  }
  // A URL in an error may carry userinfo and query/fragment values even when
  // the individual secret is not known to this call.
  safe = safe.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, '$1')
  safe = safe.replace(/([?&#])[^\s"'<>]*/g, '$1')
  return safe.length > 500 ? `${safe.slice(0, 500)}…` : safe
}

/** Values that may be echoed by a failed multi-field write. */
function secretsFromOps(ops: readonly any[]): string[] {
  const out: string[] = []
  for (const op of ops) {
    const field = op?.path?.[op.path.length - 1]
    if (field === 'password' && typeof op?.value === 'string' && op.value.length > 0) {
      out.push(op.value)
    }
  }
  return out
}

/**
 * The setter the lazy catalogue initializer resolves through.
 *
 * It is republished after every render, so the newest one always wins, and a
 * promise that settles after an unmount writes to a harmless no-op.
 */
let catalogueSetter: ((catalog: Catalog) => void) | undefined = () => {}

/** How one provider's last proxied request ended, as the Host recorded it. */
type LastUse = {
  /** When the most recent proxied request BEGAN. */
  startedAt?: number
  /** When the last request that FINISHED ended; paired with `ok`/`code`. */
  at?: number
  ok?: boolean
  code?: string
  fallback?: boolean
  failoverProfileId?: string
  /** Retry attempts consumed by the request that produced this outcome (N29). */
  retries?: number
}

type HeartbeatState = {
  status: 'healthy' | 'unreachable'
  lastCheckAt?: number
  lastSuccessAt?: number
  latencyMs?: number | null
  error?: string
  fails?: number
}
/**
 * Search-traffic classification published by the Host (N24).
 *
 * `plan` is the chain the NEXT search call would take; the counters describe
 * calls already made. Both are needed: the page must explain a broken binding
 * before any search runs, and must classify calls that never crossed a proxy.
 */
type SearchTraffic = {
  strategy?: string
  profileId?: string
  plan?: 'card' | 'dedicated' | 'direct' | 'blocked'
  reason?: string
  endpoint?: string
  problem?: string
  hits?: number
  proxied?: number
  direct?: number
  failed?: number
  lastAt?: number
  ok?: boolean
  code?: string
}
/** What the Host endpoint publishes: provider rows, hit counts, rejected routes. */
type Catalog = {
  rows: ProviderRow[]
  /**
   * Exactly what the Host published, before `knownProviders` merges saved
   * routes in. N7 must compare against this set: comparing against `rows`
   * would make every saved provider look published.
   */
  publishedRows: ProviderRow[]
  hits: Record<string, number>
  problems: Record<string, string>
  lastUse: Record<string, LastUse>
  heartbeat?: Record<string, HeartbeatState>
  /** N24: the resolved search chain and its counters. */
  search?: SearchTraffic
  bypassAll?: boolean
  /**
   * The forward proxy the Host inherited from its environment, if any. The
   * Host already dropped the credentials; `hadCredentials` says the variable
   * carried some, so the page can ask the user to re-enter them.
   */
  environmentProxy?: DetectedProxy | null
  /** Set when the FIRST read failed; a later successful poll clears it. */
  error?: string
  /**
   * Published by the Host: whether it can read the llm registry at all. The page
   * gates auto-pruning of vanished default routes on it — a composition with
   * no llm service must never trigger the prune, even though the list is empty.
   */
  llmAvailable?: boolean
}

/** One proxy detected in the Host's environment (see `src/proxy-env.ts`). */
type DetectedProxy = {
  source: string
  protocol: Protocol
  host: string
  port: number
  hadCredentials: boolean
}

/**
 * A coarse "how long ago", for the last-use line.
 *
 * Deliberately coarse: the page only re-reads the catalogue every 10 s, so a
 * second-precision string would look stale on its own and mean nothing.
 */
function relativeTime(at: number, t: Record<string, string>): string {
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000))
  if (seconds < 60) return t.justNow
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}${t.minutesAgo}`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}${t.hoursAgo}`
  return `${Math.floor(hours / 24)}${t.daysAgo}`
}

/**
 * Read the Host's search-traffic classification (N24).
 *
 * Every field is optional and type-checked: a Host from an older build
 * publishes nothing here, and the page must keep working from the settings
 * snapshot alone.
 */
function normalizeSearchTraffic(raw: unknown): SearchTraffic | undefined {
  if (raw === null || raw === undefined || typeof raw !== 'object') return undefined
  const value = raw as Record<string, unknown>
  const out: SearchTraffic = {}
  if (typeof value.strategy === 'string' && value.strategy.length > 0) out.strategy = value.strategy
  if (typeof value.profileId === 'string' && value.profileId.length > 0) out.profileId = value.profileId
  if (
    value.plan === 'card' ||
    value.plan === 'dedicated' ||
    value.plan === 'direct' ||
    value.plan === 'blocked'
  ) {
    out.plan = value.plan
  }
  if (typeof value.reason === 'string' && value.reason.length > 0) out.reason = value.reason
  if (typeof value.endpoint === 'string' && value.endpoint.length > 0) out.endpoint = value.endpoint
  if (typeof value.problem === 'string' && value.problem.length > 0) out.problem = value.problem
  for (const key of ['hits', 'proxied', 'direct', 'failed'] as const) {
    const count = value[key]
    if (typeof count === 'number' && Number.isFinite(count) && count >= 0) out[key] = Math.floor(count)
  }
  if (typeof value.lastAt === 'number' && Number.isFinite(value.lastAt)) out.lastAt = value.lastAt
  if (typeof value.ok === 'boolean') out.ok = value.ok
  if (typeof value.code === 'string' && value.code.length > 0) out.code = value.code
  return out
}

/** Read the Host's provider catalogue. Same-origin, so no token is needed. */
async function fetchCatalog(): Promise<Catalog> {
  const response = await globalThis.fetch(CATALOG_PATH, { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`Host answered ${response.status}`)
  const body = await response.json()
  const list = Array.isArray(body?.providers) ? body.providers : []
  const rows = list
    .filter((row: any) => typeof row?.id === 'string' && row.id.length > 0)
    .map((row: any) => ({
      id: row.id,
      name: typeof row.name === 'string' && row.name.length > 0 ? row.name : row.id,
      live: row.live === true,
    }))
  // The Host counts requests it routed through each provider's proxy. Anything
  // malformed is dropped rather than rendered, so a bad payload cannot put a
  // non-numeric string on the page.
  const hits: Record<string, number> = {}
  const published = body?.hits
  if (published !== null && typeof published === 'object') {
    for (const [id, count] of Object.entries(published)) {
      if (typeof count === 'number' && Number.isFinite(count)) hits[id] = count
    }
  }
  // A route the Host REFUSED (a bad port, half-filled credentials) is absent from
  // the provider list entirely, so this map is the only place that says why it is
  // missing. The Host already stripped the log prefix from it.
  const problems: Record<string, string> = {}
  const rejected = body?.problems
  if (rejected !== null && typeof rejected === 'object') {
    for (const [id, message] of Object.entries(rejected)) {
      if (typeof message === 'string' && message.length > 0) problems[id] = message
    }
  }
  // The last-use record: when each provider's most recent proxied request
  // began, and — separately — how the last request that FINISHED ended. Anything
  // malformed is dropped rather than rendered, so a bad payload cannot put a
  // non-numeric timestamp on the page. An entry carrying only `startedAt` is
  // kept: it is a request still in flight, and the page says when it was started.
  const lastUse: Record<string, LastUse> = {}
  const publishedLastUse = body?.lastUse
  if (publishedLastUse !== null && typeof publishedLastUse === 'object') {
    for (const [id, raw] of Object.entries(publishedLastUse)) {
      const entry = raw as LastUse | undefined
      if (entry === null || typeof entry !== 'object') continue
      const at = typeof entry.at === 'number' && Number.isFinite(entry.at) ? entry.at : undefined
      const startedAt =
        typeof entry.startedAt === 'number' && Number.isFinite(entry.startedAt)
          ? entry.startedAt
          : undefined
      if (at === undefined && startedAt === undefined) continue
      lastUse[id] = {
        ...(startedAt === undefined ? {} : { startedAt }),
        ...(at === undefined ? {} : { at }),
        ...(typeof entry.ok === 'boolean' ? { ok: entry.ok } : {}),
        ...(typeof entry.code === 'string' && entry.code.length > 0 ? { code: entry.code } : {}),
        ...(entry.fallback === true ? { fallback: true } : {}),
        ...(typeof entry.failoverProfileId === 'string' && entry.failoverProfileId.length > 0
          ? { failoverProfileId: entry.failoverProfileId }
          : {}),
        ...(typeof entry.retries === 'number' && Number.isFinite(entry.retries) && entry.retries > 0
          ? { retries: Math.floor(entry.retries) }
          : {}),
      }
    }
  }
  // The environment probe is OPTIONAL decoration: a missing or malformed value
  // only costs the "detect from environment" option, never a render.
  const environmentProxy = ((): DetectedProxy | null => {
    const raw = (body?.environment as { proxy?: unknown } | undefined)?.proxy
    if (raw === null || typeof raw !== 'object') return null
    const candidate = raw as Record<string, unknown>
    const protocol = candidate.protocol
    if (protocol !== 'http' && protocol !== 'https' && protocol !== 'socks5') return null
    if (typeof candidate.host !== 'string' || candidate.host.length === 0) return null
    const port = candidate.port
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return null
    return {
      source: typeof candidate.source === 'string' ? candidate.source : 'environment',
      protocol,
      host: candidate.host,
      port,
      hadCredentials: candidate.hadCredentials === true,
    }
  })()
  const heartbeat: Record<string, HeartbeatState> = {}
  const publishedHeartbeat = body?.heartbeat
  if (publishedHeartbeat !== null && typeof publishedHeartbeat === 'object') {
    for (const [id, raw] of Object.entries(publishedHeartbeat)) {
      const entry = raw as any
      if (entry && (entry.status === 'healthy' || entry.status === 'unreachable')) {
        heartbeat[id] = {
          status: entry.status,
          lastCheckAt: typeof entry.lastCheckAt === 'number' ? entry.lastCheckAt : undefined,
          lastSuccessAt: typeof entry.lastSuccessAt === 'number' ? entry.lastSuccessAt : undefined,
          latencyMs: typeof entry.latencyMs === 'number' ? entry.latencyMs : null,
          error: typeof entry.error === 'string' ? entry.error : undefined,
          fails: typeof entry.fails === 'number' ? entry.fails : 0,
        }
      }
    }
  }
  const bypassAll = body?.bypassAll === true
  const llmAvailable = body?.llmAvailable === true
  const search = normalizeSearchTraffic(body?.search)
  return {
    rows,
    publishedRows: rows,
    hits,
    problems,
    lastUse,
    heartbeat,
    ...(search === undefined ? {} : { search }),
    environmentProxy,
    bypassAll,
    llmAvailable,
  }
}

/**
 * Catalogue polling while the page is open.
 *
 * The catalogue (published rows, hit counts, rejected routes) is fetched once at
 * mount and would otherwise stay a snapshot for the page's lifetime: the hit
 * counter never moves, and a route the Host starts or stops refusing stays
 * invisible. One shared interval re-fetches it every CATALOG_REFRESH_MS.
 *
 * `touchCatalogPolling` runs on every render. Writing the module-level timestamp
 * there is deliberately not treated as a render side effect: it is idempotent,
 * re-enters nothing (unlike a setState during render), and it is the only signal
 * that the page is still alive. A page that stops rendering — a closed panel —
 * goes stale, and the next tick cancels the interval instead of fetching for
 * nobody. A failed poll is swallowed: the page keeps its last data, and the
 * mount-time fetch already reports a broken endpoint in the diagnostics.
 */
const CATALOG_REFRESH_MS = 10_000
let catalogPoll: ReturnType<typeof setInterval> | undefined
let catalogTouchedAt = 0

function touchCatalogPolling(): void {
  catalogTouchedAt = Date.now()
  if (catalogPoll !== undefined) return
  catalogPoll = setInterval(() => {
    if (Date.now() - catalogTouchedAt > CATALOG_REFRESH_MS * 2 + 1_000) {
      clearInterval(catalogPoll)
      catalogPoll = undefined
      return
    }
    void fetchCatalog()
      .then(catalog => catalogueSetter?.(catalog))
      // A failed poll is NOT evidence that the page closed. Keeping the timer
      // alive lets a transient Host outage heal on the next tick instead of
      // freezing the page on its last successful catalogue forever.
      .catch(() => undefined)
  }, CATALOG_REFRESH_MS)
}

const byName = (a: ProviderRow, b: ProviderRow): number => a.name.localeCompare(b.name)

function view(route: Partial<RouteValue> | undefined): RouteValue {
  return {
    enabled: route?.enabled === true,
    profileId: typeof route?.profileId === 'string' ? route.profileId : '',
    useDefault: route?.useDefault === true,
    protocol: PROTOCOLS.includes(route?.protocol as Protocol) ? (route!.protocol as Protocol) : 'http',
    host: route?.host ?? '',
    port: route?.port ?? 0,
    username: route?.username ?? '',
    password: route?.password ?? '',
    proxyTls: route?.proxyTls === true,
    proxyTlsRejectUnauthorized: route?.proxyTlsRejectUnauthorized !== false,
    onlyHosts: route?.onlyHosts ?? '',
    bypassHosts: route?.bypassHosts ?? '',
    testTarget: route?.testTarget ?? '',
    backupProfileIds: Array.isArray(route?.backupProfileIds) ? [...route!.backupProfileIds] : [],
    enableProxyFailover: route?.enableProxyFailover === true,
  }
}

/** Schema defaults for one preset, so a half-filled one still renders. */
function profileView(profile: Partial<ProfileValue> | undefined): ProfileValue {
  const result: ProfileValue = {
    protocol: PROTOCOLS.includes(profile?.protocol as Protocol)
      ? (profile!.protocol as Protocol)
      : 'http',
    host: typeof profile?.host === 'string' ? profile.host : '',
    port: typeof profile?.port === 'number' ? profile.port : 0,
    username: typeof profile?.username === 'string' ? profile.username : '',
    password: typeof profile?.password === 'string' ? profile.password : '',
    proxyTls: profile?.proxyTls === true,
    proxyTlsRejectUnauthorized: profile?.proxyTlsRejectUnauthorized !== false,
    backupProfileIds: Array.isArray(profile?.backupProfileIds) ? [...profile!.backupProfileIds] : [],
    enableProxyFailover: profile?.enableProxyFailover === true,
  }
  if (!result.backupProfileIds.length) {
    delete (result as any).backupProfileIds
  }
  if (!result.enableProxyFailover) {
    delete (result as any).enableProxyFailover
  }
  return result
}

/** Drop the brackets WHATWG URL keeps on an IPv6 literal host. */
function unbracket(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
}

/**
 * Split a pasted full proxy URL into route fields, or `undefined` when the text
 * is not one.
 *
 * `socks5` is a NON-special scheme, so WHATWG URL still parses its userinfo and
 * port (verified), but three quirks are handled here:
 *  - the userinfo is NOT percent-decoded by the parser, so it is decoded here;
 *  - an IPv6 literal comes back bracketed, and the host field wants it bare;
 *  - a DEFAULT port is stripped by WHATWG for http/https; the original text is
 *    consulted so an explicitly written :80/:443 is preserved, while an absent
 *    port still stays 0 ("not configured") instead of being invented.
 */
function explicitPortOf(text: string): number {
  const authority = text.slice(text.indexOf('://') + 3).split(/[/?#]/, 1)[0]
  const hostPort = authority.slice(authority.lastIndexOf('@') + 1)
  const match = /^\[[^\]]+\]:(\d+)$/.exec(hostPort) ?? /^[^:]+:(\d+)$/.exec(hostPort)
  if (match === null) return 0
  const port = Number.parseInt(match[1], 10)
  return Number.isNaN(port) ? 0 : port
}

function splitProxyUrl(text: string): Partial<RouteValue> | undefined {
  const trimmed = text.trim()
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return undefined
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return undefined
  }
  const scheme = url.protocol.slice(0, -1).toLowerCase()
  let protocol: Protocol | undefined
  let proxyTls = false
  if (scheme === 'socks' || scheme === 'socks5') {
    protocol = 'socks5'
  } else if (scheme === 'socks5s' || scheme === 'socks5+tls') {
    protocol = 'socks5'
    proxyTls = true
  } else if (scheme === 'http' || scheme === 'https') {
    protocol = scheme
  }
  if (protocol === undefined || !PROTOCOLS.includes(protocol)) return undefined
  if (url.hostname.length === 0) return undefined
  const decode = (value: string): string => {
    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }
  const parsedPort = url.port.length > 0
    ? Number.parseInt(url.port, 10)
    : explicitPortOf(trimmed)
  const result: Partial<RouteValue> = {
    protocol,
    host: unbracket(url.hostname),
    port: Number.isNaN(parsedPort) ? 0 : parsedPort,
    username: decode(url.username),
    password: decode(url.password),
    // ALWAYS explicit, including `false`. Omitting it left whatever `proxyTls` the
    // card already held, so pasting a plain `socks5://` over a card that had the
    // TLS tunnel on produced a SOCKS5-over-TLS connection the URL never asked for
    // — which fails against a plain proxy, and the failure reads as "the address
    // is wrong".
    proxyTls,
  }
  return result
}

/**
 * Pending writes, one debounced timer per provider+field.
 *
 * Every keystroke of an input fires `bind`, and the Host rebuilds its whole
 * proxy table on each settings write (`loader/volatile-update` → `rebuild()`).
 * Writing per keystroke therefore churns a dispatcher generation per character —
 * and, worse, a half-typed credential ("username without a password") hits the
 * Host guards between keystrokes, so the route is refused for an instant and a
 * misleading problem is recorded. Only the LAST value of a burst needs to reach
 * the Host; the draft already gives the control its instant feedback.
 *
 * Module-level, so the timers survive a re-render (each pass rebuilds `save`)
 * and a page unmount: a write that was already promised still lands.
 */
const WRITE_DELAY_MS = 300
type PendingWrite = { timer?: ReturnType<typeof setTimeout>; flush: () => Promise<void> }
const pendingWrites = new Map<string, PendingWrite>()

/**
 * Where the page remembers its own VIEW preferences.
 *
 * The settings page is torn down and remounted whenever the user navigates
 * away, so anything held in `useState` alone resets: a user who prefers the
 * compact list had to switch back on every visit. These are preferences about
 * how to LOOK at the page, never about what it configures, so they live in
 * `localStorage` rather than in the plugin's settings file — writing them to
 * `cordis.patch.yml` would make a display toggle look like configuration, and
 * a failed settings write would silently discard it.
 */
const VIEW_PREFS_KEY = 'dsh-provider-proxy:view'

type ViewPrefs = {
  viewMode?: 'card' | 'compact'
  statusFilter?: 'all' | 'proxied' | 'direct' | 'rejected'
  /** Which settings tab was open; the page reopens where the user left it. */
  tab?: 'providers' | 'presets' | 'global' | 'backup'
}

/** Stored preferences, or `{}` when storage is missing or unreadable. */
function readViewPrefs(): ViewPrefs {
  try {
    const raw = globalThis.localStorage?.getItem(VIEW_PREFS_KEY)
    if (typeof raw !== 'string' || raw.length === 0) return {}
    const parsed = JSON.parse(raw) as ViewPrefs
    if (parsed === null || typeof parsed !== 'object') return {}
    const out: ViewPrefs = {}
    if (parsed.viewMode === 'card' || parsed.viewMode === 'compact') out.viewMode = parsed.viewMode
    if (
      parsed.statusFilter === 'all' ||
      parsed.statusFilter === 'proxied' ||
      parsed.statusFilter === 'direct' ||
      parsed.statusFilter === 'rejected'
    ) {
      out.statusFilter = parsed.statusFilter
    }
    if (
      parsed.tab === 'providers' ||
      parsed.tab === 'presets' ||
      parsed.tab === 'global' ||
      parsed.tab === 'backup'
    ) {
      out.tab = parsed.tab
    }
    return out
  } catch {
    // Private mode, a quota error, or a corrupt value: the page still works,
    // it just forgets the preference.
    return {}
  }
}

/** Persist one preference, merging with what is already stored. */
function writeViewPrefs(patch: ViewPrefs): void {
  try {
    const next = { ...readViewPrefs(), ...patch }
    globalThis.localStorage?.setItem(VIEW_PREFS_KEY, JSON.stringify(next))
  } catch {
    // A view preference that cannot be saved must never break the page.
  }
}

/**
 * Writes are serialized so a test can await every write it flushed without
 * racing the settings revision fence. A run handles its own failures, so the
 * tail never rejects the next write.
 */
let writeQueue: Promise<void> = Promise.resolve()
function enqueueWrite(run: () => Promise<void>): Promise<void> {
  const next = writeQueue.then(run, run)
  writeQueue = next.catch(() => undefined)
  return next
}

/** Schedule one debounced write; `flush` runs it immediately and only once. */
function scheduleWrite(key: string, run: () => Promise<void>): void {
  const pending = pendingWrites.get(key)
  if (pending?.timer !== undefined) clearTimeout(pending.timer)
  const entry: PendingWrite = {
    flush: () => {
      if (entry.timer !== undefined) clearTimeout(entry.timer)
      pendingWrites.delete(key)
      return enqueueWrite(run)
    },
  }
  entry.timer = setTimeout(() => { void entry.flush() }, WRITE_DELAY_MS)
  pendingWrites.set(key, entry)
}

/**
 * A self-check result belongs to the configuration it was measured against.
 * Every relevant edit bumps this counter; a response that started under an older
 * generation is discarded instead of being pasted onto the new settings.
 */
const testGeneration = new Map<string, number>()
const TEST_RELEVANT_FIELDS = new Set([
  'protocol',
  'host',
  'port',
  'username',
  'password',
  'proxyTls',
  'proxyTlsRejectUnauthorized',
  'onlyHosts',
  'bypassHosts',
  'testTarget',
  'useDefault',
])

/**
 * Background-monitor knobs. They only reconfigure the periodic probe; they change
 * NOTHING about how a click on a card's self-check button would route. Invalidate
 * the cached self-check answers for the OTHER global fields (which do change
 * routing), but never for these — toggling the monitor must not wipe the answer
 * the user asked for a moment ago.
 */
const HEARTBEAT_GLOBAL_FIELDS = new Set(['heartbeatEnabled', 'heartbeatInterval', 'heartbeatConsecutiveFails'])

/**
 * Split knobs (N24). Same reasoning as the heartbeat set: `searchProxyStrategy`
 * and its binding change where SEARCH requests go, but a card's self-check still
 * probes that card's own endpoint, so its cached answer is still valid.
 */
const SEARCH_GLOBAL_FIELDS = new Set(['searchProxyStrategy', 'searchProxyProfileId'])
const RETRY_GLOBAL_FIELDS = new Set(['retryAttempts', 'retryBackoffBaseMs'])

/** Global fields whose edit must NOT invalidate cached self-check answers. */
const TEST_NEUTRAL_GLOBAL_FIELDS = new Set([...HEARTBEAT_GLOBAL_FIELDS, ...SEARCH_GLOBAL_FIELDS, ...RETRY_GLOBAL_FIELDS])

/** The provider directory, cached module-side. See renderPage. */
let directoryCache: ProviderRow[] | undefined

/**
 * Everything the page learned about its own wiring, rendered verbatim.
 *
 * The browser side of a plugin has no other diagnostic channel — the Host log
 * never sees it — so a silent failure had to be diagnosed by inference. This
 * panel is what proved that `remote.settings` and `remote.llm` do not exist in
 * this release, and that the catalogue had to come from the Host endpoint.
 *
 * Cleared at the start of every render so the panel shows the CURRENT state
 * rather than an ever-growing log of the session.
 */
let diagnostics: string[] = []

function note(message: string): void {
  if (!diagnostics.includes(message)) diagnostics.push(message)
}

/**
 * Layout constants, applied as INLINE styles.
 *
 * The page is rendered into the settings panel, and the CSS-Modules pipeline
 * that feeds the stylesheet has broken twice in ways that were invisible from
 * the source: the class map failed to bind at all, and a shared class prefix
 * silently merged two rules. Both left the page readable but laid out as one
 * unstyled block.
 *
 * Structure is therefore expressed as inline styles, which cannot be lost by
 * the bundle, and the stylesheet is kept for the purely decorative parts. A
 * theme token that is not defined simply resolves to `unset`, so an unknown
 * token costs colour, never layout.
 */
const S = {
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
    maxWidth: '760px',
  },
  /**
   * The settings tab strip.
   *
   * A tab is a BUTTON, not a link: it changes local state and never navigates,
   * so the browser's back button must not treat it as history. `role="tab"`
   * plus `aria-selected` is what makes that state visible to assistive tech.
   */
  tabBar: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '6px',
    padding: '4px',
    borderRadius: '10px',
    background: 'var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.10))',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--dsw-alias-separator-secondary, rgba(128, 128, 128, 0.18))',
  },
  tab: {
    appearance: 'none',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'transparent',
    background: 'transparent',
    color: 'var(--dsw-alias-label-secondary)',
    fontSize: '12px',
    fontWeight: 500,
    lineHeight: '1.4',
    padding: '5px 12px',
    borderRadius: '7px',
    cursor: 'pointer',
  },
  tabActive: {
    background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
    borderColor: 'var(--dsw-alias-separator-secondary, rgba(128, 128, 128, 0.25))',
    color: 'var(--dsw-alias-label-primary)',
    fontWeight: 600,
  },
  /**
   * One tab's content. Layout lives in the CSS module, not here: an inline
   * `display` would override the browser's `[hidden] { display: none }` and all
   * four panels would stay visible.
   */
  tabPanel: {
    minWidth: '0',
  },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
    padding: '14px 16px',
    // Longhands, for the same reason as `chip`: `cardActive`/`cardRejected`
    // override ONLY `borderColor`, and a shorthand here would lose its colour
    // the moment a card went back to the resting state.
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--dsw-alias-border-l1)',
    borderRadius: '10px',
    background: 'var(--dsw-alias-bg-layer-1)',
  },
  cardActive: {
    borderColor: 'var(--dsw-alias-state-success-primary)',
    background: 'var(--dsw-alias-bg-layer-2)',
  },
  /** An enabled route the Host refused: active-looking styling would be a lie. */
  cardRejected: {
    borderColor: 'var(--dsw-alias-state-error-primary, #f85149)',
    background: 'var(--dsw-alias-bg-layer-2)',
  },
  head: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
  },
  titles: { display: 'flex', alignItems: 'baseline', gap: '8px', minWidth: '0' },
  name: {
    fontSize: '14px',
    fontWeight: '600',
    color: 'var(--dsw-alias-label-primary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  id: {
    flex: 'none',
    padding: '1px 6px',
    borderRadius: '4px',
    background: 'var(--dsw-alias-bg-layer-2)',
    fontFamily: 'ui-monospace, monospace',
    fontSize: '11px',
    color: 'var(--dsw-alias-label-secondary)',
  },
  hits: {
    flex: 'none',
    fontSize: '11px',
    color: 'var(--dsw-alias-label-secondary)',
    whiteSpace: 'nowrap',
  },
  testRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    flexWrap: 'wrap',
  },
  testButton: {
    padding: '5px 12px',
    border: '1px solid var(--dsw-alias-border-l1)',
    borderRadius: '6px',
    background: 'var(--dsw-alias-bg-layer-1)',
    color: 'var(--dsw-alias-label-primary)',
    font: 'inherit',
    fontSize: '12px',
    cursor: 'pointer',
  },
  /** The reveal/hide control sits inside the password field's right edge. */
  passwordControl: {
    position: 'relative',
    minWidth: '0',
  },
  passwordToggle: {
    position: 'absolute',
    top: '50%',
    right: '4px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '26px',
    height: '26px',
    padding: '0',
    border: '0',
    borderRadius: '6px',
    background: 'transparent',
    color: 'var(--dsw-alias-label-secondary)',
    lineHeight: '1',
    transform: 'translateY(-50%)',
    cursor: 'pointer',
  },
  testResult: {
    // A flex row so the target can drop onto its own line: the container was a
    // plain span, where `flexBasis: 100%` does nothing and the target ran into
    // the "cached" label.
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    columnGap: '6px',
    rowGap: '2px',
    fontSize: '11px',
    color: 'var(--dsw-alias-label-secondary)',
    wordBreak: 'break-all',
  },
  /**
   * A failed check is the answer, not decoration: it takes the error colour and
   * a heavier weight, unlike the latency band colour which only tints a number
   * that is printed anyway.
   */
  testFailure: {
    color: 'var(--dsw-alias-state-error-primary, #f85149)',
    fontWeight: '500',
  },
  /** A rejected route is a failure of the settings, not a warning about them. */
  diagProblem: {
    color: 'var(--dsw-alias-state-error-primary, #f85149)',
  },
  /** Informational catalogue mismatch: not a rejected route, so no error red. */
  diagNote: {
    color: 'var(--dsw-alias-label-secondary)',
  },
  advanced: {
    marginTop: '4px',
    fontSize: '12px',
  },
  advancedSummary: {
    cursor: 'pointer',
    fontSize: '11px',
    color: 'var(--dsw-alias-label-secondary)',
  },
  pill: {
    flex: 'none',
    padding: '2px 10px',
    borderRadius: '999px',
    fontSize: '11px',
    fontWeight: '500',
    whiteSpace: 'nowrap',
  },
  pillOn: {
    background: 'var(--dsw-alias-state-success-primary)',
    color: 'var(--dsw-alias-bg-base)',
  },
  pillLive: {
    border: '1px solid var(--dsw-alias-border-l2)',
    color: 'var(--dsw-alias-label-secondary)',
  },
  pillOff: { color: 'var(--dsw-alias-state-idle-primary)' },
  /** The route is configured but bypassed, so its pill must not read "proxied". */
  pillBypass: {
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--dsw-alias-state-warning-border, rgba(210, 153, 34, 0.4))',
    background: 'var(--dsw-alias-state-warning-subtle, rgba(210, 153, 34, 0.15))',
    color: 'var(--dsw-alias-state-warning-primary, #d29922)',
  },
  pillRejected: {
    border: '1px solid var(--dsw-alias-state-error-primary, #f85149)',
    color: 'var(--dsw-alias-state-error-primary, #f85149)',
  },
  /**
   * The shared default endpoint sits on its own layer so it reads as global
   * rather than as one more provider card — the mistake it exists to prevent is
   * a user typing the same address into every card.
   */
  defaultCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
    padding: '14px 16px',
    border: '1px solid var(--dsw-alias-border-l2)',
    borderRadius: '10px',
    background: 'var(--dsw-alias-bg-layer-2)',
  },
  defaultLead: {
    margin: '-2px 0 0',
    fontSize: '11px',
    lineHeight: '1.5',
    color: 'var(--dsw-alias-label-secondary)',
  },
  inheritNote: {
    margin: '0',
    fontSize: '11px',
    lineHeight: '1.5',
    color: 'var(--dsw-alias-label-secondary)',
  },
  /** The default is not configured: an answer, so it takes the error colour. */
  inheritWarning: {
    margin: '0',
    fontSize: '11px',
    lineHeight: '1.5',
    fontWeight: '500',
    color: 'var(--dsw-alias-state-error-primary, #f85149)',
  },
  fallbackWarning: {
    margin: '0',
    fontSize: '11px',
    lineHeight: '1.5',
    fontWeight: '500',
    color: 'var(--dsw-alias-state-warning-primary, #d29922)',
  },
  toggle: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    fontSize: '12px',
    color: 'var(--dsw-alias-label-primary)',
  },
  field: {
    display: 'grid',
    gridTemplateColumns: '76px 1fr',
    alignItems: 'center',
    gap: '8px',
    fontSize: '12px',
    minWidth: '0',
  },
  /** A row of peer controls, each with its own label above it. */
  controlRow: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
    alignItems: 'end',
    gap: '10px 14px',
  },
  /** One cell of `controlRow`: a small label over its control. */
  controlCell: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    fontSize: '12px',
    minWidth: '0',
  },
  label: { color: 'var(--dsw-alias-label-secondary)' },
  input: {
    boxSizing: 'border-box',
    width: '100%',
    minWidth: '0',
    padding: '6px 8px',
    border: '1px solid var(--dsw-alias-border-l1)',
    borderRadius: '6px',
    outline: 'none',
    background: 'var(--dsw-alias-bg-layer-1)',
    color: 'var(--dsw-alias-label-primary)',
    font: 'inherit',
    fontSize: '12px',
  },
  diag: {
    padding: '10px 14px',
    border: '1px solid var(--dsw-alias-border-l1)',
    borderRadius: '10px',
    fontSize: '11px',
    color: 'var(--dsw-alias-label-secondary)',
  },
  hint: {
    gridColumn: '1 / -1',
    fontSize: '11px',
    color: 'var(--dsw-alias-state-warn-primary, #d29922)',
  },
  /** The shared shell of every collapsible panel on the page. */
  panelBody: {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    marginTop: '8px',
  },
  /** The bordered block of list controls, directly above the list. */
  toolbar: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    padding: '10px 12px',
    border: '1px solid var(--dsw-alias-border-l1)',
    borderRadius: '10px',
    background: 'var(--dsw-alias-bg-layer-1)',
  },
  toolbarRow: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '8px',
    minWidth: '0',
  },
  /** The backup bar: explanation on the left, its two actions on the right. */
  backupBar: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: '10px',
    padding: '10px 12px',
    border: '1px solid var(--dsw-alias-border-l1)',
    borderRadius: '10px',
    background: 'var(--dsw-alias-bg-layer-1)',
  },
  chipRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    flexWrap: 'wrap',
    marginBottom: '2px',
  },
  chip: {
    display: 'inline-flex',
    alignItems: 'center',
    padding: '3px 10px',
    borderRadius: '999px',
    // An UNSELECTED chip is bare text: no outline, no fill.
    //
    // It used to carry a faint 1px border, which is the same shape as the
    // selected chip's outline — so after switching filters the old chip still
    // read as "selected, just with dimmer text". The border is kept in the
    // declaration as `transparent` rather than removed, so selecting a chip
    // cannot shift the row by a pixel.
    //
    // WRITTEN AS THREE LONGHANDS, NOT AS THE `border` SHORTHAND. This is not
    // style: React diffs inline styles key by key, and `chipActive` only
    // overrides `borderColor`. Deselecting a chip therefore DELETES the
    // `borderColor` key, React writes `style.borderColor = ''`, and the
    // shorthand's transparent value is NOT restored — the border falls back to
    // the CSS initial value `currentColor`, leaving a text-coloured outline on
    // a chip that is supposed to have none. Keeping all three longhands present
    // in every state means only the VALUE changes, never the key.
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'transparent',
    background: 'transparent',
    color: 'var(--dsw-alias-label-secondary)',
    fontSize: '11px',
    fontWeight: '500',
    cursor: 'pointer',
    userSelect: 'none',
  },
  /** The one selected chip: a solid fill, unmistakable at a glance. */
  chipActive: {
    borderColor: 'var(--dsw-alias-brand-primary)',
    background: 'var(--dsw-alias-brand-primary)',
    color: 'var(--dsw-alias-bg-base)',
    fontWeight: '600',
  },
  compactRow: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    padding: '12px 16px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--dsw-alias-border-l1)',
    borderRadius: '10px',
    background: 'var(--dsw-alias-bg-layer-1)',
  },
  /** Row 1 of a compact entry: identity and the proxy it uses. */
  compactLine: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '8px',
    minWidth: '0',
  },
  /** Row 2 of a compact entry: every control, right-aligned. */
  compactActions: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '8px',
    minWidth: '0',
  },
  /**
   * Row 3 of a compact entry: the self-check outcome.
   *
   * Its own line, so a running or failing check never shifts the picker or the
   * buttons, and a long failure message gets the full width instead of being
   * squeezed between two controls.
   */
  compactResultLine: {
    display: 'flex',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    gap: '6px',
    paddingTop: '6px',
    borderTop: '1px solid var(--dsw-alias-border-l1)',
    fontSize: '11px',
    color: 'var(--dsw-alias-label-secondary)',
    minWidth: '0',
    wordBreak: 'break-all',
  },
  compactRowActive: {
    borderColor: 'var(--dsw-alias-state-success-primary)',
    background: 'var(--dsw-alias-bg-layer-2)',
  },
  compactRowRejected: {
    borderColor: 'var(--dsw-alias-state-error-primary, #f85149)',
    background: 'var(--dsw-alias-bg-layer-2)',
  },
  compactEndpoint: {
    fontSize: '11px',
    color: 'var(--dsw-alias-label-secondary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    maxWidth: '180px',
  },
  formGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    alignItems: 'start',
    gap: '10px 14px',
  },
  formGridFull: {
    gridColumn: '1 / -1',
  },
  copyButton: {
    display: 'inline-flex',
    alignItems: 'center',
    padding: '2px 4px',
    border: 'none',
    borderRadius: '4px',
    background: 'transparent',
    color: 'var(--dsw-alias-label-secondary)',
    cursor: 'pointer',
    fontSize: '11px',
    lineHeight: '1',
  },
  dashboardContainer: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
    padding: '14px 16px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--dsw-alias-border-l1)',
    borderRadius: '10px',
    background: 'var(--dsw-alias-bg-layer-1)',
  },
  dashboardHeaderRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
    flexWrap: 'wrap',
  },
  dashboardTitleWrap: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
  },
  dashboardTitle: {
    fontSize: '13px',
    fontWeight: '600',
    letterSpacing: '0.2px',
    color: 'var(--dsw-alias-label-primary)',
  },
  dashboardGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
    gap: '10px',
  },
  metricCard: {
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    gap: '6px',
    padding: '11px 13px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--dsw-alias-border-l1)',
    borderRadius: '8px',
    background: 'var(--dsw-alias-bg-layer-2)',
    position: 'relative',
    overflow: 'hidden',
    minWidth: '0',
  },
  metricHead: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '6px',
    fontSize: '11px',
    fontWeight: '500',
    lineHeight: '1.4',
    color: 'var(--dsw-alias-label-secondary)',
  },
  metricHeadTitle: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    minWidth: '0',
    overflow: 'hidden',
    whiteSpace: 'nowrap',
    textOverflow: 'ellipsis',
  },
  metricValue: {
    display: 'flex',
    alignItems: 'baseline',
    gap: '6px',
    fontSize: '15px',
    fontWeight: '600',
    lineHeight: '1.3',
    color: 'var(--dsw-alias-label-primary)',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
  metricSub: {
    fontSize: '10px',
    color: 'var(--dsw-alias-label-secondary)',
    opacity: '0.75',
    lineHeight: '1.2',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  resetHitsButton: {
    background: 'transparent',
    border: '1px solid var(--dsw-alias-border-l1)',
    borderRadius: '4px',
    padding: '1px 7px',
    fontSize: '10px',
    fontWeight: '500',
    color: 'var(--dsw-alias-label-secondary)',
    cursor: 'pointer',
    lineHeight: '1.4',
    flexShrink: 0,
    alignSelf: 'center',
  },
  bypassToggle: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    fontSize: '12px',
    fontWeight: '500',
    cursor: 'pointer',
    color: 'var(--dsw-alias-label-secondary)',
    padding: '3px 10px',
    borderRadius: '6px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--dsw-alias-border-l1)',
    background: 'var(--dsw-alias-bg-layer-2)',
    userSelect: 'none',
  },
  bypassToggleActive: {
    color: 'var(--dsw-alias-state-warning-primary, #d29922)',
    borderColor: 'var(--dsw-alias-state-warning-border, rgba(210, 153, 34, 0.5))',
    background: 'var(--dsw-alias-state-warning-subtle, rgba(210, 153, 34, 0.12))',
  },
  heartbeatAlertBanner: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    padding: '10px 14px',
    borderRadius: '8px',
    background: 'var(--dsw-alias-state-error-subtle, rgba(248, 81, 73, 0.12))',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--dsw-alias-state-error-border, rgba(248, 81, 73, 0.4))',
    color: 'var(--dsw-alias-state-error-primary, #f85149)',
    fontSize: '12px',
    lineHeight: '1.5',
  },
  failoverAlertBanner: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    padding: '10px 14px',
    borderRadius: '8px',
    background: 'var(--dsw-alias-state-warning-subtle, rgba(210, 153, 34, 0.12))',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--dsw-alias-state-warning-border, rgba(210, 153, 34, 0.4))',
    color: 'var(--dsw-alias-state-warning-primary, #d29922)',
    fontSize: '12px',
    lineHeight: '1.5',
  },
  heartbeatWarningBadge: {
    display: 'inline-block',
    padding: '1px 6px',
    borderRadius: '4px',
    background: 'var(--dsw-alias-state-warning-subtle, rgba(210, 153, 34, 0.15))',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--dsw-alias-state-warning-border, rgba(210, 153, 34, 0.4))',
    color: 'var(--dsw-alias-state-warning-primary, #d29922)',
    fontSize: '11px',
    fontWeight: 500,
    whiteSpace: 'nowrap',
  },
  bypassAlertBanner: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    padding: '10px 14px',
    borderRadius: '8px',
    background: 'var(--dsw-alias-state-warning-subtle, rgba(210, 153, 34, 0.12))',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--dsw-alias-state-warning-border, rgba(210, 153, 34, 0.4))',
    color: 'var(--dsw-alias-state-warning-primary, #d29922)',
    fontSize: '12px',
    lineHeight: '1.5',
  },
  /** The per-card bypass banner: the same alert, sized for a card head. */
  cardBypassBanner: {
    padding: '8px 12px',
    fontSize: '11px',
    lineHeight: '1.4',
  },
  /** N24: the split block inside the advanced settings panel. */
  searchSplitBox: {
    marginTop: '10px',
    paddingTop: '10px',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'var(--dsw-alias-separator-secondary, rgba(128, 128, 128, 0.18))',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  searchSplitTitle: {
    fontSize: '12px',
    fontWeight: 600,
    color: 'var(--dsw-alias-label-primary)',
  },
  /** The refused-search banner: same red as the unreachable alert, distinct key. */
  searchAlertBanner: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    padding: '10px 14px',
    borderRadius: '8px',
    background: 'var(--dsw-alias-state-error-subtle, rgba(248, 81, 73, 0.12))',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--dsw-alias-state-error-border, rgba(248, 81, 73, 0.4))',
    color: 'var(--dsw-alias-state-error-primary, #f85149)',
    fontSize: '12px',
    lineHeight: '1.5',
  },
  /** The per-card traffic-class badge (`[搜索] 跟随本卡片`). */
  searchBadge: {
    display: 'inline-block',
    padding: '1px 6px',
    borderRadius: '4px',
    background: 'var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.12))',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--dsw-alias-separator-secondary, rgba(128, 128, 128, 0.25))',
    color: 'var(--dsw-alias-label-secondary)',
    fontSize: '11px',
    whiteSpace: 'nowrap',
  },
  /** The split strategy radio group: one labelled row of four options. */
  radioGroup: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px',
  },
  radioOption: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    padding: '4px 10px',
    borderRadius: '6px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--dsw-alias-separator-secondary, rgba(128, 128, 128, 0.25))',
    background: 'transparent',
    fontSize: '12px',
    cursor: 'pointer',
  },
  radioOptionActive: {
    borderColor: 'var(--dsw-alias-state-success-primary, #238636)',
    background: 'var(--dsw-alias-bg-layer-2, rgba(35, 134, 54, 0.10))',
    fontWeight: 600,
  },
  /**
   * The restore file picker: visually hidden, still focusable.
   *
   * `display: none` (the obvious spelling) removes it from the tab order, which
   * left keyboard users with a "Restore configuration" button they could not
   * press. Clipped to 1px instead, it keeps its place in the tab sequence.
   */
  fileInput: {
    position: 'absolute',
    width: '1px',
    height: '1px',
    margin: '-1px',
    padding: 0,
    overflow: 'hidden',
    clip: 'rect(0 0 0 0)',
    whiteSpace: 'nowrap',
    borderWidth: 0,
  },
} as const

function renderPage(ctx: any): unknown {
  const React = react()
  if (React === undefined || typeof React.createElement !== 'function') return null

  const h = React.createElement
  const t = stringsFor(ctx)
  // Defined before the card map: the compact failover branch reads it while
  // building rows, which happens well before the dashboard metrics below.
  const isZh = t.protocol === '类型'
  diagnostics = []

  // `useState` is only reached after the React check, so the early return above
  // cannot desync the hooks order.
  let snapshot: { value: any; revision: number }
  try {
    snapshot = readConfig(ctx)
  } catch {
    snapshot = { value: {}, revision: 0 }
  }
  const configured = (snapshot.value?.providers ?? {}) as Record<string, RouteValue>
  note(
    formOf(ctx) === undefined
      ? '设置：未找到 configForms 服务，只能显示、无法保存'
      : `设置：正常（修订号 ${snapshot.revision}，${Object.keys(configured).length} 个 provider）`,
  )

  // The provider catalogue comes from the Host over a same-origin endpoint, so
  // it arrives asynchronously. The initial state is a LAZY initializer, so the
  // fetch starts from `useState(() => …)` instead of by calling a setter during
  // render: a render must have no side effects, and doing so also shifted the
  // hook order between passes.
  const [state, setState] = (React.useState ?? ((fn: any) => [fn(), () => {}]))(() => {
    void fetchCatalog()
      .then(catalog => catalogueSetter?.(catalog))
      .catch((error: any) => {
        catalogueSetter?.({
          rows: [],
          publishedRows: [],
          hits: {},
          problems: {},
          lastUse: {},
          heartbeat: {},
          error: String(error?.message ?? error),
        })
      })
    return {
      rows: undefined as ProviderRow[] | undefined,
      publishedRows: undefined as ProviderRow[] | undefined,
      hits: {} as Record<string, number>,
      problems: {} as Record<string, string>,
      lastUse: {} as Record<string, LastUse>,
      heartbeat: {} as Record<string, HeartbeatState>,
      search: undefined as SearchTraffic | undefined,
      environmentProxy: null as DetectedProxy | null,
      bypassAll: false as boolean,
      error: undefined as string | undefined,
      pending: true,
    }
  })
  // The setter is published right after the hook so the initializer's promise
  // can reach it. It is re-published on every render, so the latest wins.
  catalogueSetter = catalog => {
    maybePruneOrphans({
      ctx,
      configured,
      draft,
      catalog,
      messages: { pruned: t.orphanPruned, label: t.orphanPrunedLabel },
      note: setSavedNote,
      onError: value => setSaveError(value),
    })
    setState({
      rows: catalog.rows,
      publishedRows: catalog.publishedRows,
      hits: catalog.hits,
      problems: catalog.problems,
      lastUse: catalog.lastUse,
      heartbeat: catalog.heartbeat ?? {},
      search: catalog.search,
      environmentProxy: catalog.environmentProxy ?? null,
      bypassAll: catalog.bypassAll === true,
      error: catalog.error,
      pending: false,
    })
  }
  // Keeps the catalogue (rows, hit counts, rejected routes) current while the
  // page is open; see the function's own notes for the staleness handling.
  touchCatalogPolling()

  const published = state.rows ?? []
  const publishedRows = state.publishedRows ?? []
  const hits = state.hits ?? {}
  const lastUse = state.lastUse ?? {}
  const heartbeat = state.heartbeat ?? {}
  const searchTraffic = (state.search ?? {}) as SearchTraffic

  /**
   * The one-line last-use summary for a card, or `undefined` when the route has
   * never carried a request. `hits` says the route HAS been used; this says
   * whether it still works — the question a silently stalled proxy raises.
   *
   * A success or failure uses `at`, the time the last request FINISHED — the
   * time its outcome belongs to. A request that has only STARTED uses
   * `startedAt`, so a still-in-flight call cannot make the page claim an outcome
   * it does not have yet.
   *
   * N24: the line is prefixed with the traffic class, because the same line now
   * reports two different kinds of call. The reserved search route is `[搜索]`;
   * every model route is `[推理]`.
   */
  const lastUseText = (id: string): string | undefined => {
    const use = lastUse[id]
    if (use === undefined) return undefined
    const tag = RESERVED_PROVIDER_IDS.has(id) ? t.trafficSearchTag : t.trafficReasoningTag
    const retrySuffix =
      typeof use.retries === 'number' && use.retries > 0
        ? typeof t.retryCountSuffix === 'function'
          ? t.retryCountSuffix(use.retries)
          : ` · retry ${use.retries}`
        : ''
    const endedAt = relativeTime(use.at ?? use.startedAt ?? Date.now(), t)
    if (typeof use.failoverProfileId === 'string' && use.failoverProfileId.length > 0) {
      const alertMsg = typeof t.failoverAlert === 'function' ? t.failoverAlert(use.failoverProfileId) : `[故障切换: 备用节点 ${use.failoverProfileId}]`
      return `${tag} ${alertMsg} (${endedAt})${retrySuffix}`
    }
    if (use.fallback === true || use.code === '[告警: 代理宕机，已降级直连]') {
      return `${tag} ${t.fallbackAlert} (${endedAt})${retrySuffix}`
    }
    if (use.ok === true) {
      return `${tag} ${t.recentOk}${endedAt}${retrySuffix}`
    }
    if (use.ok === false) return `${tag} ${t.recentFail}${use.code ?? 'ERROR'}${retrySuffix}`
    return `${tag} ${t.recentStarted}${relativeTime(use.startedAt ?? use.at ?? Date.now(), t)}`
  }
  /**
   * The short split badge for the reserved search card: which chain its next
   * call takes. Without it the card looks like an ordinary proxy route even when
   * the strategy has taken search traffic away from it entirely.
   */
  const searchBadgeText = ((): string => {
    if (searchTraffic.plan === 'dedicated') {
      return `${t.searchBadgeDedicated}${
        searchTraffic.endpoint === undefined ? '' : ` · ${searchTraffic.endpoint}`
      }`
    }
    if (searchTraffic.plan === 'direct') return t.searchBadgeDirect
    if (searchTraffic.plan === 'blocked') return t.searchBadgeBlocked
    return t.searchBadgeCard
  })()
  /**
   * The shared unreachable badge, rendered at two sites (card header / compact row).
   * Extracted so a change to the wording — or the `globalHeartbeatEnabled` gate that
   * keeps a persisted record from leaking into the page while the monitor is off —
   * can never be applied to only one of them.
   */
  const heartbeatBadge = (rowId: string, enabled: boolean) => {
    const entry = heartbeat[rowId]
    if (!globalHeartbeatEnabled || !enabled || entry?.status !== 'unreachable') return null
    return h(
      'span',
      { className: styles.heartbeatWarningBadge, style: S.heartbeatWarningBadge },
      `${t.heartbeatUnreachableTag}${entry.error ? ` (${entry.error})` : ''}`,
    )
  }
  /**
   * The amber pre-alert: consecutive failed probes that have NOT yet reached the
   * threshold. Without it, a monitor that has already detected trouble says nothing
   * until the Nth failure — a 60s+ of silence inside the feature whose whole job is
   * early warning. Rendered only while the record is `healthy` with fails > 0, so it
   * never double-renders alongside the red badge.
   */
  const heartbeatProbeHint = (rowId: string, enabled: boolean) => {
    const entry = heartbeat[rowId]
    if (!globalHeartbeatEnabled || !enabled || entry === undefined || entry.status === 'unreachable') return null
    const fails = entry.fails ?? 0
    if (fails <= 0) return null
    return h(
      'span',
      {
        style: { ...S.hits, color: 'var(--dsw-alias-state-warning-primary, #d29922)' },
      },
      `${t.heartbeatProbeFailing}${entry.error ? ` (${entry.error})` : ''} ${fails}/${globalHeartbeatConsecutiveFails}`,
    )
  }
  // Rendered straight from state rather than through `note()`: `diagnostics` is
  // cleared at the start of every render, so a note written when the catalog
  // arrives would not survive to the next pass.
  const problems = state.problems ?? {}
  const problemLines = Object.entries(problems).map(([id, message]) =>
    h('li', { key: `p:${id}`, style: S.diagProblem }, `${id}：${message}`),
  )
  const publishedIds = new Set(publishedRows.map((row: ProviderRow) => row.id))
  const missingFromCatalog =
    state.pending === true || state.error !== undefined
      ? []
      : Object.keys(configured)
          .filter(id => !publishedIds.has(id))
          .sort()
  const catalogueMismatchLine =
    missingFromCatalog.length === 0
      ? undefined
      : h(
          'li',
          { key: 'catalogue-mismatch', style: S.diagNote },
          `${t.catalogueMismatch}${missingFromCatalog.join('、')}${t.catalogueMismatchSuffix}`,
        )
  const problemCount = problemLines.length + (catalogueMismatchLine === undefined ? 0 : 1)
  note(
    `provider 列表：来自 Host 共 ${published.length} 个（${published.map((r: ProviderRow) => r.id).join('、') || '无'}）`,
  )
  // Local draft, layered over the stored config.
  //
  // Without it a checkbox does not change until the panel remounts: the value
  // is read from the settings store, which only updates when the page is
  // rebuilt. The draft makes the control respond immediately, then reconciles
  // with the store so a refused write is visible rather than silently lost.
  const [draft, setDraft] = (React.useState ?? ((v: any) => [v, () => {}]))({})
  const edit = (id: string, field: string, value: unknown) =>
    setDraft((current: any) => ({ ...current, [id]: { ...current[id], [field]: value } }))

  /**
   * The shared default endpoint gets its own draft for the same reason a card
   * does: its controls must show an edit before the debounced write lands.
   *
   * It is deliberately NOT stored under a sentinel key inside `draft`:
   * `knownProviders` unions the stored config with the draft to build the card
   * list, so such a key would surface as a phantom provider with no name.
   */
  const [defaultDraft, setDefaultDraft] = (React.useState ?? ((v: any) => [v, () => {}]))({})
  const editDefault = (field: string, value: unknown) =>
    setDefaultDraft((current: any) => ({ ...current, [field]: value }))

  /**
   * Named presets: their own draft, keyed by preset name.
   *
   * Kept separate from `draft` (keyed by provider id) so a preset can never be
   * mistaken for a provider row, and separate from `defaultDraft` because the
   * built-in default preset is edited in its own block.
   */
  const [profileDraft, setProfileDraft] = (React.useState ?? ((v: any) => [v, () => {}]))({})
  const editProfile = (name: string, field: string, value: unknown) =>
    setProfileDraft((current: any) => ({
      ...current,
      [name]: { ...current[name], [field]: value },
    }))

  /**
   * The preset manager's own edit state.
   *
   * `window.prompt` is NOT usable here: Electron does not implement it, so the
   * call throws and a button wired to it does nothing at all — exactly the
   * symptom "clicking Add preset has no effect". Naming is therefore an inline
   * input, which also works in a web build.
   */
  const [newProfileName, setNewProfileName] = (React.useState ?? ((v: any) => [v, () => {}]))('')
  const [renamingProfile, setRenamingProfile] = (React.useState ?? ((v: any) => [v, () => {}]))(
    undefined as string | undefined,
  )
  const [renameDraft, setRenameDraft] = (React.useState ?? ((v: any) => [v, () => {}]))('')
  /**
   * Whether the preset manager is expanded.
   *
   * A controlled `<details>`: adding a preset must open the block that contains
   * it, otherwise the new row appears inside a collapsed section and the click
   * still reads as "nothing happened".
   */
  const [profileManagerOpen, setProfileManagerOpen] = (React.useState ?? ((v: any) => [v, () => {}]))(
    false,
  )

  /**
   * Whether each password input is temporarily shown as plain text.
   *
   * Provider cards are keyed by id; the shared default has its own state so a
   * real provider named `default` cannot collide with it. This is view state
   * only: it is deliberately not persisted and never written to the settings.
   */
  const [passwordVisible, setPasswordVisible] = (React.useState ?? ((v: any) => [v, () => {}]))({})
  const [defaultPasswordVisible, setDefaultPasswordVisible] = (React.useState ?? ((v: any) => [v, () => {}]))(false)
  const [profilePasswordVisible, setProfilePasswordVisible] = (React.useState ?? ((v: any) => [v, () => {}]))({})
  const togglePassword = (id: string): void =>
    setPasswordVisible((current: any) => ({ ...current, [id]: current[id] !== true }))
  const toggleDefaultPassword = (): void =>
    setDefaultPasswordVisible((current: boolean) => current !== true)
  const toggleProfilePassword = (name: string): void =>
    setProfilePasswordVisible((current: any) => ({ ...current, [name]: current[name] !== true }))
  const passwordToggle = (visible: boolean, onToggle: () => void): unknown =>
    h(
      'button',
      {
        className: styles.passwordToggle,
        style: S.passwordToggle,
        type: 'button',
        'aria-label': visible ? t.hidePassword : t.showPassword,
        'aria-pressed': visible,
        title: visible ? t.hidePassword : t.showPassword,
        onClick: onToggle,
      },
      h(
        'svg',
        {
          width: 16,
          height: 16,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        h('path', {
          key: 'eye',
          d: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z',
        }),
        h('circle', { key: 'pupil', cx: 12, cy: 12, r: 3 }),
        visible ? h('path', { key: 'slash', d: 'm3 3 18 18' }) : null,
      ),
    )

  /**
   * The advanced global fields live outside `draft` on purpose: `draft` is keyed
   * by provider id, and a sentinel would surface as a phantom provider row.
   */
  const [globalDraft, setGlobalDraft] = (React.useState ?? ((v: any) => [v, () => {}]))({})
  const editGlobal = (field: string, value: unknown) =>
    setGlobalDraft((current: any) => ({ ...current, [field]: value }))

  /** The latest refused write, shown above the cards instead of in the fold. */
  const [saveError, setSaveError] = (React.useState ?? ((v: any) => [v, () => {}]))(undefined)
  /** The latest accepted write, rendered in the diagnostics on the next pass. */
  const [savedNote, setSavedNote] = (React.useState ?? ((v: any) => [v, () => {}]))(undefined)

  // Self-check outcomes keyed by provider id: `{ pending: true }` while the Host
  // is testing, then the normalized result the card renders.
  const [tests, setTests] = (React.useState ?? ((v: any) => [v, () => {}]))({})

  /** Drop results for these providers and invalidate any response in flight. */
  const invalidateTests = (ids: readonly string[]): void => {
    if (ids.length === 0) return
    for (const id of ids) {
      testGeneration.set(id, (testGeneration.get(id) ?? 0) + 1)
    }
    setTests((current: any) => {
      let changed = false
      const next = { ...current }
      for (const id of ids) {
        if (next[id] === undefined) continue
        delete next[id]
        changed = true
      }
      return changed ? next : current
    })
  }

  /**
   * The list filter. Purely a view concern: it hides cards, it never touches a
   * saved setting, so a page with no filter one day still shows every route.
   */
  const [filter, setFilter] = (React.useState ?? ((v: any) => [v, () => {}]))('')
  /**
   * View preferences are seeded from storage, so a remount restores the view the
   * user left behind instead of snapping back to the card layout.
   *
   * The initializer is LAZY for the same reason the catalogue fetch is: reading
   * storage during render would be a side effect. `useState(fn)` runs it once
   * per mount, which is exactly the "remember across visits" semantic wanted.
   */
  const [statusFilter, setStatusFilter] = (React.useState ?? ((v: any) => [v, () => {}]))(
    () => readViewPrefs().statusFilter ?? 'all',
  ) as [
    'all' | 'proxied' | 'direct' | 'rejected',
    (v: any) => void,
  ]
  const [viewMode, setViewMode] = (React.useState ?? ((v: any) => [v, () => {}]))(
    () => readViewPrefs().viewMode ?? 'card',
  ) as ['card' | 'compact', (v: any) => void]
  /**
   * Which settings tab is open (N24 UI).
   *
   * The provider list is the landing tab: configuring per-provider routes is
   * what this page is for, and the presets / global / backup blocks are visited
   * far less often. The choice is persisted like the other view preferences, so
   * a remount reopens the tab the user was last on.
   */
  const [activeTab, setActiveTab] = (React.useState ?? ((v: any) => [v, () => {}]))(
    () => readViewPrefs().tab ?? 'providers',
  ) as ['providers' | 'presets' | 'global' | 'backup', (v: any) => void]
  const [expandedCards, setExpandedCards] = (React.useState ?? ((v: any) => [v, () => {}]))({}) as [
    Record<string, boolean>,
    (v: any) => void,
  ]
  const [batchProgress, setBatchProgress] = (React.useState ?? ((v: any) => [v, () => {}]))(null) as [
    { done: number; total: number } | null,
    (v: any) => void,
  ]
  const [copiedKey, setCopiedKey] = (React.useState ?? ((v: any) => [v, () => {}]))(undefined) as [
    string | undefined,
    (v: any) => void,
  ]
  const [dismissedMissing, setDismissedMissing] = (React.useState ?? ((v: any) => [v, () => {}]))({}) as [
    Record<string, boolean>,
    (v: any) => void,
  ]
  const visibleMissing = missingFromCatalog.filter(id => dismissedMissing[id] !== true)
  const deleteMissingProvider = (id: string): void => {
    const next = overlayDrafts(configured, draft)
    delete next[id]
    void enqueueWrite(() => writeConfig(ctx, [{ op: 'set', path: ['providers'], value: next }]))
      .then(() => setDismissedMissing((current: Record<string, boolean>) => ({ ...current, [id]: true })))
      .catch((error: any) => setSaveError({ label: `${t.missingDelete} ${id}`, message: String(error?.message ?? error) }))
  }

  const copyToClipboard = (key: string, text: string): void => {
    try {
      if (typeof globalThis.navigator?.clipboard?.writeText === 'function') {
        void globalThis.navigator.clipboard.writeText(text).then(() => {
          setCopiedKey(key)
          setTimeout(() => setCopiedKey((prev: any) => (prev === key ? undefined : prev)), 1500)
        }).catch(() => undefined)
      }
    } catch {
      // ignore
    }
  }

  const copyButton = (key: string, text: string, ariaLabel: string): unknown =>
    h(
      'button',
      {
        className: styles.copyButton,
        style: S.copyButton,
        type: 'button',
        'aria-label': ariaLabel,
        title: copiedKey === key ? t.copied : ariaLabel,
        onClick: (e: any) => {
          e.stopPropagation?.()
          copyToClipboard(key, text)
        },
      },
      copiedKey === key
        ? h(
            'svg',
            {
              width: 12,
              height: 12,
              viewBox: '0 0 24 24',
              fill: 'none',
              stroke: 'var(--dsw-alias-state-success-primary, #2ea043)',
              strokeWidth: 2,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
              'aria-hidden': 'true',
            },
            h('path', { d: 'M20 6 9 17l-5-5' }),
          )
        : h(
            'svg',
            {
              width: 12,
              height: 12,
              viewBox: '0 0 24 24',
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 2,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
              'aria-hidden': 'true',
            },
            h('rect', { width: 14, height: 14, x: 8, y: 8, rx: 2, ry: 2 }),
            h('path', { d: 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2' }),
          ),
      copiedKey === key
        ? h('span', { style: { marginLeft: '3px', fontSize: '10px', color: 'var(--dsw-alias-state-success-primary, #2ea043)' } }, t.copied)
        : null,
    )

  /**
   * Run the Host's self-check for one provider.
   *
   * The check is not routed traffic, so it never changes the hit count; the count
   * on the card is read at mount and stays put until the page reloads.
   *
   * Pending writes for this provider, the shared default it may inherit, and any
   * preset it may be bound to are flushed before the request: the Host reads the
   * saved settings, not the draft, so testing inside the 300 ms debounce would
   * otherwise test the OLD endpoint — for a preset-bound card the preset IS the
   * endpoint, and leaving its write behind the debounce made the result describe
   * a configuration the user had already replaced.
   */
  const runTest = (id: string): Promise<void> => {
    const generation = (testGeneration.get(id) ?? 0) + 1
    testGeneration.set(id, generation)
    setTests((current: any) => ({ ...current, [id]: { pending: true } }))
    return (async () => {
      try {
        for (const [key, entry] of [...pendingWrites]) {
          if (
            key.startsWith(`${id}\u0000`) ||
            key.startsWith('\u0000default\u0000') ||
            key.startsWith('\u0000global\u0000') ||
            key.startsWith('\u0000profile\u0000')
          ) {
            void entry.flush()
          }
        }
        await writeQueue
        if (testGeneration.get(id) !== generation) return
        const response = await globalThis.fetch(TEST_PATH, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ provider: id }),
        })
        const body = await response.json()
        if (testGeneration.get(id) !== generation) return
        setTests((current: any) => ({ ...current, [id]: testResultFrom(body, t) }))
      } catch (error: any) {
        if (testGeneration.get(id) !== generation) return
        setTests((current: any) => ({
          ...current,
          [id]: { pending: false, ok: false, error: String(error?.message ?? error) },
        }))
      }
    })()
  }

  const runBatchTest = (): void => {
    const activeIds = batchIds
    if (activeIds.length === 0 || batchProgress !== null) return
    setBatchProgress({ done: 0, total: activeIds.length })

    void (async () => {
      let index = 0
      let completed = 0
      const concurrency = Math.min(3, activeIds.length)
      const worker = async (): Promise<void> => {
        while (index < activeIds.length) {
          const id = activeIds[index++]
          await runTest(id)
          completed++
          setBatchProgress({ done: completed, total: activeIds.length })
        }
      }
      await Promise.all(Array.from({ length: concurrency }, () => worker()))
      setTimeout(() => {
        setBatchProgress(null)
      }, 2000)
    })()
  }

  const rows = knownProviders(
    { ...configured, ...draft },
    published,
    // Keep the saved list only until the catalogue is authoritative (or when the
    // catalogue fails); once it loads it decides which saved rows exist.
    state.pending === true || state.error !== undefined,
  )

  /** Cards whose effective endpoint comes from the shared default. */
  const inheritingIds = (): string[] =>
    rows
      .filter(row => view({ ...configured[row.id], ...draft[row.id] }).useDefault === true)
      .map(row => row.id)

  /**
   * Persist one field, debounced per `key`: a burst of edits to the same control
   * collapses into ONE write carrying the last value. The control already shows
   * the new value via the draft, so this only has to succeed quietly; a refusal
   * is reported in the diagnostics and undone by `onRefused`.
   */
  const save = (
    key: string,
    path: unknown[],
    label: string,
    value: unknown,
    onRefused: () => void,
  ) => {
    const field = path[path.length - 1]
    const secret = field === 'password' && typeof value === 'string' ? value : undefined
    const safeLabel = secret === undefined ? label : `${label}（值已隐藏）`
    scheduleWrite(key, () =>
      writeConfig(ctx, [{ op: 'set', path, value }])
        .then(() => {
          setSaveError(undefined)
          setSavedNote(`${t.savedPrefix}${secret === undefined ? label : safeLabel}`)
        })
        .catch((error: any) => {
          const message = redactSensitiveText(String(error?.message ?? error), [
            ...(secret === undefined ? [] : [secret]),
          ])
          setSavedNote(undefined)
          setSaveError({ label: safeLabel, message })
          onRefused()
        }),
    )
  }

  /**
   * Undo ONE refused field in a card's draft.
   *
   * Only that field is dropped. Other fields of the same provider may hold edits
   * that are still pending or already accepted — dropping the whole draft entry
   * would throw away values the Host never objected to. An entry left empty by
   * the removal is dropped entirely, so it cannot keep a phantom row alive.
   */
  const rollbackRouteField = (id: string, field: string): void => {
    setDraft((current: any) => {
      const entry = current[id]
      if (entry === undefined || entry[field] === undefined) return current
      const nextEntry = { ...entry }
      delete nextEntry[field]
      const next = { ...current }
      if (Object.keys(nextEntry).length === 0) delete next[id]
      else next[id] = nextEntry
      return next
    })
  }

  /** One card control: update the draft instantly, persist in the background. */
  const bind = (id: string, field: string) => (value: unknown) => {
    edit(id, field, value)
    if (TEST_RELEVANT_FIELDS.has(field)) invalidateTests([id])
    save(`${id}\u0000${field}`, ['providers', id, field], `${id}.${field}`, value, () =>
      rollbackRouteField(id, field),
    )
  }

  /** One default-block control: same contract, addressed at `defaultProxy`. */
  const bindDefault = (field: string) => (value: unknown) => {
    editDefault(field, value)
    invalidateTests(inheritingIds())
    save(`\u0000default\u0000${field}`, ['defaultProxy', field], `defaultProxy.${field}`, value, () => {
      // Same rule as a card field: drop only this field, and only if the draft
      // still holds it, so an already-accepted sibling edit is never discarded.
      setDefaultDraft((current: any) => {
        if (current[field] === undefined) return current
        const next = { ...current }
        delete next[field]
        return next
      })
    })
  }

  /** One advanced global control: draft, persist, and invalidate cached checks only when the routing verdict can change. */
  const bindGlobal = (field: 'testUrl' | 'localDirect' | 'enableFallbackDirect' | 'bypassAll' | 'heartbeatEnabled' | 'heartbeatInterval' | 'heartbeatConsecutiveFails' | 'searchProxyStrategy' | 'searchProxyProfileId' | 'retryAttempts' | 'retryBackoffBaseMs') => (value: unknown) => {
    editGlobal(field, value)
    if (!TEST_NEUTRAL_GLOBAL_FIELDS.has(field)) invalidateTests(rows.map(row => row.id))
    save(`\u0000global\u0000${field}`, [field], field, value, () => {
      setGlobalDraft((current: any) => {
        if (current[field] === undefined) return current
        const next = { ...current }
        delete next[field]
        return next
      })
    })
  }

  /**
   * One debounced write carrying SEVERAL edits at once.
   *
   * Used for a pasted proxy URL: five separate writes would each rebuild the
   * Host's whole proxy table, and a half-applied paste (credentials without the
   * host, say) would hit the credential guards mid-burst — the same trap the
   * per-field debounce exists to avoid.
   */
  const saveMany = (key: string, ops: unknown[], label: string, onRefused: () => void) => {
    const secrets = secretsFromOps(ops as any[])
    const hidesValues = (ops as any[]).some(op => op?.path?.[op.path.length - 1] === 'password')
    const safeLabel = hidesValues ? `${label}（值已隐藏）` : label
    scheduleWrite(key, () =>
      writeConfig(ctx, ops)
        .then(() => {
          setSaveError(undefined)
          setSavedNote(`${t.savedPrefix}${safeLabel}`)
        })
        .catch((error: any) => {
          const message = redactSensitiveText(String(error?.message ?? error), secrets)
          setSavedNote(undefined)
          setSaveError({ label: safeLabel, message })
          onRefused()
        }),
    )
  }

  /** Undo one set of pasted fields in a card's draft. */
  const rollbackRouteFields = (id: string, fields: readonly string[]): void => {
    setDraft((current: any) => {
      const entry = current[id]
      if (entry === undefined) return current
      const nextEntry = { ...entry }
      for (const field of fields) delete nextEntry[field]
      const next = { ...current }
      if (Object.keys(nextEntry).length === 0) delete next[id]
      else next[id] = nextEntry
      return next
    })
  }

  /** Apply a parsed proxy URL to one card: one draft update, one write. */
  const applyCardUrl = (id: string, parts: Record<string, unknown>): void => {
    setDraft((current: any) => ({ ...current, [id]: { ...current[id], ...parts } }))
    invalidateTests([id])
    const fields = Object.keys(parts)
    saveMany(
      `${id}\u0000*paste`,
      fields.map(field => ({ op: 'set', path: ['providers', id, field], value: parts[field] })),
      `${id}.*（粘贴代理 URL）`,
      () => rollbackRouteFields(id, fields),
    )
  }

  /** Apply a parsed proxy URL to the shared default endpoint. */
  const applyDefaultUrl = (parts: Record<string, unknown>): void => {
    setDefaultDraft((current: any) => ({ ...current, ...parts }))
    invalidateTests(inheritingIds())
    const fields = Object.keys(parts)
    saveMany(
      '\u0000default\u0000*paste',
      fields.map(field => ({ op: 'set', path: ['defaultProxy', field], value: parts[field] })),
      '默认代理（粘贴代理 URL）',
      () => {
        setDefaultDraft((current: any) => {
          const next = { ...current }
          for (const field of fields) delete next[field]
          return next
        })
      },
    )
  }

  /**
   * Promote a card's own endpoint to the shared default.
   *
   * The reduced form of "copy this card to another": once the endpoint lives in
   * the default block, every other card opts in with one switch, so a
   * multi-select picker would be a second way to do the same thing.
   */
  const promoteToDefault = (id: string): void => {
    if (
      defaultComplete &&
      inheritingIds().length > 0 &&
      globalThis.window?.confirm?.(t.confirmPromoteToDefault) !== true
    ) {
      return
    }
    const route = view({ ...configured[id], ...draft[id] })
    const endpoint: Record<string, unknown> = {
      protocol: route.protocol,
      host: route.host.trim(),
      port: route.port,
      username: route.username,
      password: route.password,
    }
    if (route.protocol === 'socks5') {
      endpoint.proxyTls = route.proxyTls
      endpoint.proxyTlsRejectUnauthorized = route.proxyTlsRejectUnauthorized
    }
    applyDefaultUrl(endpoint)
  }

  /** Point every card at the default endpoint, in one write. */
  const applyDefaultToAll = (): void => {
    const ids = rows.map(row => row.id)
    if (ids.length === 0) return
    // BOTH binding fields move. `profileId` wins over `useDefault` in the Host's
    // resolver, so writing only `useDefault` left every card that was bound to a
    // preset still routing through that OLD preset: the button promised "all
    // providers use the default" and the traffic did not. `bindingFields` is the
    // shared expression of the pair, so the page cannot invent a third spelling.
    const fields = bindingFields({ kind: 'default' })
    setDraft((current: any) => {
      const next = { ...current }
      for (const id of ids) {
        next[id] = { ...next[id], profileId: fields.profileId, useDefault: fields.useDefault }
      }
      return next
    })
    invalidateTests(ids)
    saveMany(
      '\u0000default\u0000applyAll',
      ids.flatMap(id => [
        { op: 'set', path: ['providers', id, 'profileId'], value: fields.profileId },
        { op: 'set', path: ['providers', id, 'useDefault'], value: fields.useDefault },
      ]),
      `所有 provider 的 useDefault（${ids.length} 个）`,
      () =>
        setDraft((current: any) => {
          const next = { ...current }
          for (const id of ids) {
            const entry = next[id]
            if (entry === undefined) continue
            const nextEntry = { ...entry }
            delete nextEntry.profileId
            delete nextEntry.useDefault
            if (Object.keys(nextEntry).length === 0) delete next[id]
            else next[id] = nextEntry
          }
          return next
        }),
    )
  }

  /**
   * A paste handler for any proxy-address field.
   *
   * Only a RECOGNISED proxy URL is intercepted; anything else falls through to
   * the browser so a pasted bare host still lands in the field normally.
   */
  const onProxyUrlPaste =
    (apply: (parts: Record<string, unknown>) => void) =>
    (event: any): void => {
      const text = event?.clipboardData?.getData?.('text')
      if (typeof text !== 'string') return
      const parts = splitProxyUrl(text)
      if (parts === undefined) return
      event.preventDefault?.()
      apply(parts)
    }

  /**
   * The common-client picker, as an "apply on choose" `<select>`.
   *
   * A `<select>` rather than four buttons: the panel already has a lot of
   * buttons, and this control has exactly the shape of a picker — choose one of
   * a fixed list, fill the fields, then edit them. The option carrying the
   * environment value appears only when the Host found one, so a composition
   * without it shows four plain presets instead of a dead entry.
   */
  const quickImportSelect = (
    key: string,
    apply: (parts: Record<string, unknown>) => void,
  ): unknown => {
    const detected = state.environmentProxy ?? null
    const select = h(
      'select',
      {
        className: styles.input,
        style: { ...S.input, flex: 'none', width: 'auto' },
        key: `${key}:select`,
        value: '',
        'aria-label': t.quickImport,
        onChange: (event: any) => {
          const value = String(event.target.value ?? '')
          if (value.length === 0) return
          if (value === 'environment') {
            if (detected === null) return
            apply({
              protocol: detected.protocol,
              host: detected.host,
              port: detected.port,
            })
            return
          }
          const preset = proxyClientPreset(value)
          if (preset === undefined) return
          apply({ protocol: preset.protocol, host: preset.host, port: preset.port })
        },
      },
      h('option', { key: 'none', value: '' }, t.quickImport),
      ...PROXY_CLIENT_PRESETS.map(preset =>
        h('option', { key: preset.id, value: preset.id }, preset.label),
      ),
      h(
        'option',
        { key: 'environment', value: 'environment', disabled: detected === null },
        detected === null ? t.quickImportEnvNone : `${t.quickImportEnv}${detected.source}`,
      ),
    )
    return h(
      'div',
      { key, style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '0' } },
      select,
      detected !== null && detected.hadCredentials
        ? h('span', { style: { ...S.hint, gridColumn: 'auto' } }, t.quickImportEnvCredentials)
        : null,
    )
  }

  const field = (
    label: string,
    control: unknown,
    hint?: string,
    hintError?: boolean,
    fullWidth?: boolean,
  ): unknown =>
    h(
      'label',
      {
        className: `${styles.field}${fullWidth ? ` ${styles.formGridFull}` : ''}`,
        style: {
          ...S.field,
          ...(fullWidth ? S.formGridFull : {}),
        },
        key: label,
      },
      h('span', { className: styles.label, style: S.label }, label),
      control,
      hint === undefined
        ? null
        : h(
            'span',
            {
              className: styles.hint,
              style: {
                ...S.hint,
                marginTop: '2px',
                // A warning that a value can never work is an answer, not
                // decoration — same rule as the failed self-check text.
                ...(hintError === true
                  ? { color: 'var(--dsw-alias-state-error-primary, #f85149)' }
                  : {}),
              },
            },
            hint,
          ),
    )

  /**
   * A collapsible panel: summary line, optional lead, then the content.
   *
   * Four panels used to be spelled out separately, which is how they drifted
   * into three different paddings and two different corner radii. One
   * constructor keeps them identical, and `open` is controlled so a panel can
   * open itself (adding a preset must reveal the new row).
   */
  const panel = (options: {
    key: string
    summary: string
    lead?: string
    open?: boolean
    onToggle?: (open: boolean) => void
    children: unknown[]
  }): unknown =>
    h(
      'details',
      {
        className: `${styles.diag} ${styles.panel}`,
        style: S.diag,
        key: options.key,
        ...(options.open === undefined ? {} : { open: options.open }),
        ...(options.onToggle === undefined
          ? {}
          : {
              onToggle: (event: any) => {
                const open = event?.currentTarget?.open
                if (typeof open === 'boolean') options.onToggle?.(open)
              },
            }),
      },
      h('summary', { className: styles.diagSummary }, options.summary),
      h(
        'div',
        { style: S.panelBody },
        options.lead === undefined
          ? null
          : h('p', { className: styles.defaultLead, style: S.defaultLead }, options.lead),
        ...options.children,
      ),
    )

  /**
   * The shared endpoint block, always rendered.
   *
   * It is the only place the address can be entered, so hiding it until some
   * card opts in would leave no way to configure it in the first place.
   */
  const storedDefault = (snapshot.value?.defaultProxy ?? {}) as Partial<RouteValue>
  const defaultView = view({ ...storedDefault, ...defaultDraft })
  // The SAME predicate the Host applies, imported rather than re-written: a
  // browser copy that only checked "host non-empty and port in range" called
  // `https://1.2.3.4` complete and enabled the bulk button, while the Host refused
  // every route pointed at it.
  //
  // The REASON is kept as well as the verdict: the block refuses for several
  // reasons (no host, a scheme-carrying host, a bad port, a half-filled
  // credential), and a card that said "missing host or port" for all of them sent
  // the user to the one field that was already correct.
  const defaultWhy = defaultProxyProblem(defaultView)
  // An empty optional block is "not configured", not a typed mistake. Only an
  // invalid NON-empty host gets the error colour under the input.
  const defaultHostWhy = defaultView.host.trim().length === 0
    ? undefined
    : proxyHostProblem(defaultView.host)
  const defaultComplete = defaultWhy === undefined
  const defaultScheme = defaultView.protocol === 'socks5' && defaultView.proxyTls ? 'socks5s' : defaultView.protocol
  const defaultOrigin = `${defaultScheme}://${defaultView.host}:${defaultView.port}`

  /**
   * What one card will actually use, and whether that is usable.
   *
   * One function for every card, because the question "which endpoint does this
   * card take" is asked in five places (state pill, test gate, refusal text,
   * compact row, promote button). Answers that disagreed produced the classic
   * bug: a green pill on a card the Host refused.
   */
  const cardEndpoint = (
    route: RouteValue,
  ): {
    binding: ReturnType<typeof routeBindingOf>
    endpoint?: ProfileValue
    /** Set when the bound preset no longer exists. */
    missingProfile?: string
    /** Why the resolved endpoint cannot carry a request. */
    why?: string
    /** Whether this card has an endpoint worth testing. */
    complete: boolean
  } => {
    const binding = routeBindingOf(route)
    if (binding.kind === 'profile') {
      const endpoint = profileValueOf(binding.profileId)
      if (endpoint === undefined) return { binding, missingProfile: binding.profileId, complete: false }
      const why = defaultProxyProblem(endpoint)
      return { binding, endpoint, why, complete: why === undefined }
    }
    if (binding.kind === 'default') {
      return { binding, endpoint: defaultView, why: defaultWhy, complete: defaultComplete }
    }
    // The card's OWN fields are judged by the very predicate the Host applies, so
    // `complete` and `why` cannot disagree: a half-filled credential used to read
    // as complete (host and port were fine), which offered "set as the default
    // proxy" on an endpoint that refuses every route — and clicking it copied the
    // half-typed credential into the shared default, taking every inheriting card
    // down with it.
    const why = defaultProxyProblem(route)
    return { binding, why, complete: why === undefined }
  }

  /**
   * The refusal text for one card, or `undefined` when it will be built.
   *
   * The wording distinguishes the three ways an endpoint can be unusable — a
   * missing preset, a preset/default that is itself incomplete, and the card's
   * own half-typed fields — because each one sends the user to a different
   * place to fix it.
   */
  const cardProblemText = (state: ReturnType<typeof cardEndpoint>): string | undefined => {
    if (state.missingProfile !== undefined) {
      return `${t.profileMissing}${state.missingProfile}${t.profileMissingSuffix}`
    }
    if (state.why === undefined) return undefined
    if (state.binding.kind === 'profile') {
      return `${t.profileUnusable}${state.binding.profileId}${t.profileUnusableSuffix}${state.why}`
    }
    if (state.binding.kind === 'default') return `${t.defaultMissing}${state.why}`
    return state.why
  }

  /**
   * The named presets, stored and drafted.
   *
   * `stored` is what the Host has; `profileDraft` overlays edits that have not
   * been written yet, exactly like a card's draft. The union of both is what the
   * page renders, so a just-added preset appears before its write lands.
   */
  const storedProfiles = (snapshot.value?.proxyProfiles ?? {}) as Record<string, Partial<ProfileValue>>
  const mergedProfiles = overlayDrafts(storedProfiles, profileDraft)
  const profileEntries = profileNames(mergedProfiles).map(name => ({
    name,
    value: profileView(mergedProfiles[name]),
  }))
  const profileValueOf = (name: string): ProfileValue | undefined => {
    if (profileDraft[name] === null) return undefined
    if (storedProfiles[name] === undefined && profileDraft[name] === undefined) return undefined
    return profileView({ ...storedProfiles[name], ...profileDraft[name] })
  }
  const failoverProfileProblem = (id: string): string | undefined => {
    const profile = profileValueOf(id)
    if (profile === undefined) return t.failoverMissing
    return defaultProxyProblem(profile)
  }
  /**
   * The standby chain this card will ACTUALLY use, after preset/default
   * inheritance and the same skip rules the Host applies.
   */
  const effectiveFailoverOf = (route: RouteValue) => {
    const endpointState = cardEndpoint(route)
    const resolved = resolveFailover(route, endpointState.endpoint)
    const binding = endpointState.binding
    const primaryProfileId = binding.kind === 'profile' ? binding.profileId : undefined
    const seen = new Set<string>()
    const valid: string[] = []
    const skipped: { id: string; reason: string }[] = []
    for (const id of resolved.backupProfileIds) {
      if (primaryProfileId !== undefined && id === primaryProfileId) {
        skipped.push({ id, reason: t.failoverPrimarySame })
        continue
      }
      if (seen.has(id)) {
        skipped.push({ id, reason: t.failoverDuplicate })
        continue
      }
      seen.add(id)
      const why = failoverProfileProblem(id)
      if (why !== undefined) {
        skipped.push({ id, reason: why })
        continue
      }
      valid.push(id)
    }
    const ownBackups = route.backupProfileIds.filter(id => id.trim().length > 0)
    const usesOwnConfig = route.enableProxyFailover === true || ownBackups.length > 0
    const source = usesOwnConfig
      ? t.failoverSourceOwn
      : binding.kind === 'profile'
        ? `${t.failoverSourceProfile}${binding.profileId}`
        : binding.kind === 'default'
          ? t.failoverSourceDefault
          : t.failoverSourceOwn
    return {
      resolved,
      valid,
      skipped,
      source,
      inherited: !usesOwnConfig && (resolved.enabled || resolved.backupProfileIds.length > 0),
    }
  }
  const failoverNote = (route: RouteValue): unknown => {
    const state = effectiveFailoverOf(route)
    if (!state.resolved.enabled) {
      if (state.resolved.backupProfileIds.length === 0) return null
      return h(
        'p',
        {
          key: 'failover-summary',
          style: { ...S.inheritNote, margin: '0' },
        },
        typeof t.failoverConfiguredOff === 'function'
          ? t.failoverConfiguredOff(state.resolved.backupProfileIds.join(' → '))
          : `已配置备用节点，但故障切换未开启：${state.resolved.backupProfileIds.join(' → ')}`,
      )
    }
    const chain = state.valid.length > 0 ? state.valid.join(' → ') : t.failoverNoUsable
    const skipped = state.skipped.map(item => `${item.id} (${item.reason})`).join('、')
    const text =
      typeof t.failoverChainText === 'function'
        ? t.failoverChainText(chain, state.source, state.inherited, skipped)
        : `备用链：${chain}${state.inherited ? ` (继承自 ${state.source})` : ''}${skipped ? `；已跳过：${skipped}` : ''}`
    const needsAttention = state.valid.length === 0 || state.skipped.length > 0
    return h(
      'p',
      {
        key: 'failover-summary',
        style: needsAttention ? { ...S.inheritWarning, margin: '0' } : { ...S.inheritNote, margin: '0' },
        role: needsAttention ? 'alert' : undefined,
      },
      text,
    )
  }

  /**
   * Persist the WHOLE preset dictionary in one write.
   *
   * Add, rename and delete all use this: a dictionary-level `set` can express a
   * rename (which a per-field write cannot, because the key itself changes) and
   * guarantees the Host sees one consistent dictionary rather than a moment
   * where both the old and the new name exist.
   */
  const writeProfiles = (
    key: string,
    next: Record<string, Partial<ProfileValue>>,
    label: string,
    onRefused: () => void,
  ): void => {
    // Every entry is normalized before it is written: the draft may hold a
    // single field of a preset, and a half object would make the file depend on
    // schema defaults the user never sees.
    const full: Record<string, ProfileValue> = {}
    for (const [name, value] of Object.entries(next)) full[name] = profileView(value)
    saveMany(key, [{ op: 'set', path: ['proxyProfiles'], value: full }], label, onRefused)
  }

  /** Add a preset from the inline name field. */
  const addProfile = (): void => {
    const name = String(newProfileName ?? '').trim()
    const problem = profileNameProblem(name)
    if (problem !== undefined) {
      setSavedNote(undefined)
      setSaveError({ label: t.profileNameLabel, message: problem })
      return
    }
    if (profileValueOf(name) !== undefined) {
      setSavedNote(undefined)
      setSaveError({ label: t.profileNameLabel, message: t.profileNameTaken })
      return
    }
    const prevDraftEntry = profileDraft[name]
    const addedEntry = profileView({})
    const next = overlayDrafts(storedProfiles, profileDraft)
    next[name] = addedEntry
    setNewProfileName('')
    setProfileDraft((current: any) => ({ ...current, [name]: addedEntry }))
    // A new row is worthless if it is still collapsed under the manager or
    // scrolled out of view, so the manager is opened with the new row.
    setProfileManagerOpen(true)
    writeProfiles(`\u0000profile\u0000add\u0000${name}`, next, `${t.profileNameLabel} ${name}`, () => {
      setProfileDraft((current: any) => {
        if (current[name] !== addedEntry) return current
        const nextDraft = { ...current }
        if (prevDraftEntry === undefined) delete nextDraft[name]
        else nextDraft[name] = prevDraftEntry
        return nextDraft
      })
    })
  }

  /** Restore only `backupProfileIds` on linked presets so concurrent field edits survive rollback. */
  const restoreLinkedProfileBackups = (
    nextDraft: Record<string, any>,
    linked: Map<string, { hadDraft: boolean; prevDraft?: unknown; nextIds: string[] }>,
  ): void => {
    for (const [presetName, change] of linked) {
      const currentEntry = nextDraft[presetName]
      if (!currentEntry || typeof currentEntry !== 'object') continue
      if (currentEntry.backupProfileIds !== change.nextIds) continue
      const prevIds = (change.prevDraft as { backupProfileIds?: unknown } | undefined)?.backupProfileIds
      const nextEntry = { ...currentEntry }
      if (!change.hadDraft || prevIds === undefined) delete nextEntry.backupProfileIds
      else nextEntry.backupProfileIds = prevIds
      if (Object.keys(nextEntry).length === 0) delete nextDraft[presetName]
      else nextDraft[presetName] = nextEntry
    }
  }

  /** Rename one preset, carrying its fields and every binding with it. */
  const renameProfile = (from: string): void => {
    const to = String(renameDraft ?? '').trim()
    setRenamingProfile(undefined)
    setRenameDraft('')
    if (to === from) return
    const problem = profileNameProblem(to)
    if (problem !== undefined) {
      setSavedNote(undefined)
      setSaveError({ label: t.profileNameLabel, message: problem })
      return
    }
    if (profileValueOf(to) !== undefined) {
      setSavedNote(undefined)
      setSaveError({ label: t.profileNameLabel, message: t.profileNameTaken })
      return
    }
    const source = profileValueOf(from) ?? profileView({})
    const next = overlayDrafts(storedProfiles, profileDraft)
    delete next[from]
    next[to] = source
    const routeState = overlayDrafts(configured, draft)
    const defaultState = { ...storedDefault, ...defaultDraft }
    const refs = backupReferencesTo(routeState, next, defaultState, from)
    const prevOtherProfileBackups = new Map<
      string,
      { hadDraft: boolean; prevDraft?: unknown; nextIds: string[] }
    >()
    // Presets travel as one dictionary write, so carry every standby reference
    // inside it across the rename too. The renamed preset's own list may name
    // itself, and other presets may use it as a failover node.
    for (const [name, value] of Object.entries(next)) {
      const backupProfileIds = backupIdsAfterRename(value.backupProfileIds, from, to)
      if (backupProfileIds !== undefined) {
        if (name !== to) {
          prevOtherProfileBackups.set(name, {
            hadDraft: profileDraft[name] !== undefined,
            prevDraft: profileDraft[name],
            nextIds: backupProfileIds,
          })
        }
        next[name] = { ...value, backupProfileIds }
      }
    }
    const full: Record<string, ProfileValue> = {}
    for (const [presetName, value] of Object.entries(next)) full[presetName] = profileView(value)
    const renamedEntry = full[to]
    const bound = routesBoundTo(routeState, from)
    const routeBackups = new Map<string, string[]>()
    for (const id of refs.routes) {
      const backupProfileIds = backupIdsAfterRename(routeState[id]?.backupProfileIds, from, to)
      if (backupProfileIds !== undefined) routeBackups.set(id, backupProfileIds)
    }
    const defaultBackups = backupIdsAfterRename(defaultState.backupProfileIds, from, to)
    // The search split binding is NOT a provider route: it lives in the top-level
    // `searchProxyProfileId`, so moving only the dictionary and the route bindings
    // left it naming a preset that no longer existed, and the next search was
    // refused as "preset missing" — a rename that broke search.
    const searchBound = globalSearchProfileId === from
    const prevFromDraft = profileDraft[from]
    const prevToDraft = profileDraft[to]
    const prevSearchProfileDraft = globalDraft.searchProxyProfileId
    const prevDefaultBackupsDraft = defaultDraft.backupProfileIds
    const prevRouteDrafts = new Map<string, { profileId?: string; backupProfileIds?: string[] }>()
    for (const id of new Set([...bound, ...routeBackups.keys()])) {
      prevRouteDrafts.set(id, {
        profileId: draft[id]?.profileId,
        backupProfileIds: draft[id]?.backupProfileIds,
      })
    }
    setProfileDraft((current: any) => {
      const nextDraft = { ...current }
      // Leave a null tombstone when `from` still exists in `storedProfiles`, so
      // an immediately following preset operation cannot resurrect `from` before
      // the store republishes.
      if (storedProfiles[from] !== undefined) nextDraft[from] = null
      else delete nextDraft[from]
      for (const [name, change] of prevOtherProfileBackups) {
        nextDraft[name] = { ...(nextDraft[name] ?? {}), backupProfileIds: change.nextIds }
      }
      nextDraft[to] = renamedEntry
      return nextDraft
    })
    if (bound.length > 0 || routeBackups.size > 0) {
      setDraft((current: any) => {
        const nextDraft = { ...current }
        for (const id of bound) nextDraft[id] = { ...nextDraft[id], profileId: to }
        for (const [id, backupProfileIds] of routeBackups) {
          nextDraft[id] = { ...nextDraft[id], backupProfileIds }
        }
        return nextDraft
      })
    }
    if (defaultBackups !== undefined) {
      setDefaultDraft((current: any) => ({ ...current, backupProfileIds: defaultBackups }))
    }
    if (searchBound) editGlobal('searchProxyProfileId', to)
    invalidateTests(bound)
    saveMany(
      `\u0000profile\u0000rename\u0000${from}\u0000${to}`,
      [
        { op: 'set', path: ['proxyProfiles'], value: full },
        ...bound.map(id => ({ op: 'set', path: ['providers', id, 'profileId'], value: to })),
        ...[...routeBackups].map(([id, backupProfileIds]) => ({
          op: 'set',
          path: ['providers', id, 'backupProfileIds'],
          value: backupProfileIds,
        })),
        ...(defaultBackups === undefined
          ? []
          : [{ op: 'set', path: ['defaultProxy', 'backupProfileIds'], value: defaultBackups }]),
        ...(searchBound ? [{ op: 'set', path: ['searchProxyProfileId'], value: to }] : []),
      ],
      `${t.profileNameLabel} ${from} → ${to}`,
      () => {
        setProfileDraft((current: any) => {
          const nextDraft = { ...current }
          if (nextDraft[to] === renamedEntry) {
            if (prevToDraft === undefined) delete nextDraft[to]
            else nextDraft[to] = prevToDraft
          }
          if (prevFromDraft === undefined) {
            if (nextDraft[from] === null) delete nextDraft[from]
          } else if (nextDraft[from] === undefined || nextDraft[from] === null) {
            nextDraft[from] = prevFromDraft
          }
          restoreLinkedProfileBackups(nextDraft, prevOtherProfileBackups)
          return nextDraft
        })
        if (prevRouteDrafts.size > 0) {
          setDraft((current: any) => {
            const nextDraft = { ...current }
            for (const [id, prev] of prevRouteDrafts) {
              const entry = nextDraft[id]
              if (entry === undefined) continue
              const nextEntry = { ...entry }
              if (bound.includes(id) && nextEntry.profileId === to) {
                if (prev.profileId === undefined) delete nextEntry.profileId
                else nextEntry.profileId = prev.profileId
              }
              if (routeBackups.has(id) && nextEntry.backupProfileIds === routeBackups.get(id)) {
                if (prev.backupProfileIds === undefined) delete nextEntry.backupProfileIds
                else nextEntry.backupProfileIds = prev.backupProfileIds
              }
              if (Object.keys(nextEntry).length === 0) delete nextDraft[id]
              else nextDraft[id] = nextEntry
            }
            return nextDraft
          })
        }
        if (defaultBackups !== undefined) {
          setDefaultDraft((current: any) => {
            if (current.backupProfileIds !== defaultBackups) return current
            const nextDraft = { ...current }
            if (prevDefaultBackupsDraft === undefined) delete nextDraft.backupProfileIds
            else nextDraft.backupProfileIds = prevDefaultBackupsDraft
            return nextDraft
          })
        }
        if (searchBound) {
          setGlobalDraft((current: any) => {
            if (current.searchProxyProfileId !== to) return current
            const nextDraft = { ...current }
            if (prevSearchProfileDraft === undefined) delete nextDraft.searchProxyProfileId
            else nextDraft.searchProxyProfileId = prevSearchProfileDraft
            return nextDraft
          })
        }
      },
    )
  }

  /** Delete one preset. Routes bound to it keep their id, and say it is gone. */
  const deleteProfile = (name: string): void => {
    const routeState = overlayDrafts(configured, draft)
    const defaultState = { ...storedDefault, ...defaultDraft }
    const next = overlayDrafts(storedProfiles, profileDraft)
    const bound = routesBoundTo(routeState, name)
    const refs = backupReferencesTo(routeState, next, defaultState, name)
    // The search split may bind this preset too. It is deliberately NOT cleared:
    // a `dedicated` search strategy refuses to run without a usable preset rather
    // than silently going direct, and clearing it would make that refusal
    // disappear while the user still believes search is proxied. The prompt is
    // therefore the only place that can tell them, so it must.
    const searchBound = globalSearchProfileId === name
    // A route already named as a primary binding is listed once; its standby
    // list is still cleaned below.
    const failoverDependents = [
      ...refs.routes.filter(id => !bound.includes(id)),
      ...refs.profiles,
      ...(refs.usesDefault ? [t.profileDeleteDefaultLabel] : []),
    ]
    const dependents = [
      ...(bound.length === 0 ? [] : [`${t.profileDeleteInUse}${bound.join('、')}`]),
      ...(failoverDependents.length === 0
        ? []
        : [`${t.profileDeleteFailoverInUse}${failoverDependents.join('、')}`]),
      ...(searchBound ? [t.profileDeleteSearchInUse] : []),
    ]
    if (
      globalThis.window?.confirm?.(
        dependents.length === 0
          ? t.profileDeleteConfirm
          : `${dependents.join('\n')}\n\n${t.profileDeleteConfirm}`,
      ) !== true
    ) {
      return
    }
    const prevDeletedDraft = profileDraft[name]
    const prevDefaultBackupsDraft = defaultDraft.backupProfileIds
    const prevRouteBackupsDraft = new Map<string, string[] | undefined>()
    for (const id of refs.routes) prevRouteBackupsDraft.set(id, draft[id]?.backupProfileIds)
    delete next[name]
    const prevOtherProfileBackups = new Map<
      string,
      { hadDraft: boolean; prevDraft?: unknown; nextIds: string[] }
    >()
    // Presets travel as one dictionary write: remove the deleted name from every
    // other preset's standby list in the same write.
    for (const [presetName, value] of Object.entries(next)) {
      const backupProfileIds = backupIdsAfterDelete(value.backupProfileIds, name)
      if (backupProfileIds !== undefined) {
        prevOtherProfileBackups.set(presetName, {
          hadDraft: profileDraft[presetName] !== undefined,
          prevDraft: profileDraft[presetName],
          nextIds: backupProfileIds,
        })
        next[presetName] = { ...value, backupProfileIds }
      }
    }
    setProfileDraft((current: any) => {
      const nextDraft = { ...current }
      if (storedProfiles[name] !== undefined) nextDraft[name] = null
      else delete nextDraft[name]
      for (const [presetName, change] of prevOtherProfileBackups) {
        nextDraft[presetName] = { ...(nextDraft[presetName] ?? {}), backupProfileIds: change.nextIds }
      }
      return nextDraft
    })
    const routeBackups = new Map<string, string[]>()
    for (const id of refs.routes) {
      const backupProfileIds = backupIdsAfterDelete(routeState[id]?.backupProfileIds, name)
      if (backupProfileIds !== undefined) routeBackups.set(id, backupProfileIds)
    }
    const defaultBackups = backupIdsAfterDelete(defaultState.backupProfileIds, name)
    if (routeBackups.size > 0) {
      setDraft((current: any) => {
        const nextDraft = { ...current }
        for (const [id, backupProfileIds] of routeBackups) {
          nextDraft[id] = { ...nextDraft[id], backupProfileIds }
        }
        return nextDraft
      })
    }
    if (defaultBackups !== undefined) {
      setDefaultDraft((current: any) => ({ ...current, backupProfileIds: defaultBackups }))
    }
    invalidateTests(bound)
    const full: Record<string, ProfileValue> = {}
    for (const [presetName, value] of Object.entries(next)) full[presetName] = profileView(value)
    saveMany(
      `\u0000profile\u0000delete\u0000${name}`,
      [
        { op: 'set', path: ['proxyProfiles'], value: full },
        ...[...routeBackups].map(([id, backupProfileIds]) => ({
          op: 'set',
          path: ['providers', id, 'backupProfileIds'],
          value: backupProfileIds,
        })),
        ...(defaultBackups === undefined
          ? []
          : [{ op: 'set', path: ['defaultProxy', 'backupProfileIds'], value: defaultBackups }]),
      ],
      `${t.profileNameLabel} ${name}`,
      () => {
        setProfileDraft((current: any) => {
          const nextDraft = { ...current }
          if (prevDeletedDraft === undefined) {
            if (nextDraft[name] === null) delete nextDraft[name]
          } else if (nextDraft[name] === undefined || nextDraft[name] === null) {
            nextDraft[name] = prevDeletedDraft
          }
          restoreLinkedProfileBackups(nextDraft, prevOtherProfileBackups)
          return nextDraft
        })
        if (routeBackups.size > 0) {
          setDraft((current: any) => {
            const nextDraft = { ...current }
            for (const [id, nextIds] of routeBackups) {
              const entry = nextDraft[id]
              if (entry === undefined || entry.backupProfileIds !== nextIds) continue
              const nextEntry = { ...entry }
              const prevIds = prevRouteBackupsDraft.get(id)
              if (prevIds === undefined) delete nextEntry.backupProfileIds
              else nextEntry.backupProfileIds = prevIds
              if (Object.keys(nextEntry).length === 0) delete nextDraft[id]
              else nextDraft[id] = nextEntry
            }
            return nextDraft
          })
        }
        if (defaultBackups !== undefined) {
          setDefaultDraft((current: any) => {
            if (current.backupProfileIds !== defaultBackups) return current
            const nextDraft = { ...current }
            if (prevDefaultBackupsDraft === undefined) delete nextDraft.backupProfileIds
            else nextDraft.backupProfileIds = prevDefaultBackupsDraft
            return nextDraft
          })
        }
      },
    )
  }

  /** One preset control: draft first, then a debounced write to its own key. */
  const bindProfile = (name: string, field: string) => (value: unknown) => {
    editProfile(name, field, value)
    invalidateTests(routesBoundTo(overlayDrafts(configured, draft), name))
    save(
      `\u0000profile\u0000${name}\u0000${field}`,
      ['proxyProfiles', name, field],
      `${name}.${field}`,
      value,
      () => {
        setProfileDraft((current: any) => {
          const entry = current[name]
          if (entry === undefined || entry[field] === undefined) return current
          const nextEntry = { ...entry }
          delete nextEntry[field]
          const nextDraft = { ...current }
          if (Object.keys(nextEntry).length === 0) delete nextDraft[name]
          else nextDraft[name] = nextEntry
          return nextDraft
        })
      },
    )
  }

  /** Apply a parsed proxy URL to one named preset. */
  const applyProfileUrl = (name: string, parts: Record<string, unknown>): void => {
    setProfileDraft((current: any) => ({
      ...current,
      [name]: { ...current[name], ...parts },
    }))
    const bound = routesBoundTo(overlayDrafts(configured, draft), name)
    invalidateTests(bound)
    saveMany(
      `\u0000profile\u0000${name}\u0000*paste`,
      Object.keys(parts).map(field => ({
        op: 'set',
        path: ['proxyProfiles', name, field],
        value: parts[field],
      })),
      `${name}（粘贴 URL）`,
      () => {
        setProfileDraft((current: any) => {
          const value = current[name]
          if (value === undefined) return current
          const nextValue = { ...value }
          for (const field of Object.keys(parts)) delete nextValue[field]
          const next = { ...current }
          if (Object.keys(nextValue).length === 0) delete next[name]
          else next[name] = nextValue
          return next
        })
      },
    )
  }

  /**
   * Point one card at a preset, at the built-in default, or back at its own
   * fields.
   *
   * BOTH binding fields are always written, in ONE write.
   *
   * This is not tidiness: `profileId` wins over `useDefault`, so writing only
   * one of them leaves the file describing a binding the user did not pick.
   * Clearing `profileId` in the draft while persisting `useDefault: true` left
   * the saved file still naming the OLD preset, and the next check kept routing
   * through it — the reported "switch back to the working proxy, still
   * unreachable". `bindingFields` expresses the three states in one place.
   */
  const bindRouteProfile = (id: string) => (value: string) => {
    // `bindingFields` is the SHARED mapping the Host reasons with, imported
    // rather than re-spelled: a second copy is how the two halves drift into
    // writing a binding the other one does not read the same way.
    const fields = bindingFields(
      value === DEFAULT_PROFILE_BINDING
        ? { kind: 'default' }
        : value.length === 0
          ? { kind: 'own' }
          : { kind: 'profile', profileId: value },
    )
    edit(id, 'profileId', fields.profileId)
    edit(id, 'useDefault', fields.useDefault)
    invalidateTests([id])
    saveMany(
      `${id}\u0000*profile`,
      [
        { op: 'set', path: ['providers', id, 'profileId'], value: fields.profileId },
        { op: 'set', path: ['providers', id, 'useDefault'], value: fields.useDefault },
      ],
      `${id}.profileId`,
      () => {
        rollbackRouteField(id, 'profileId')
        rollbackRouteField(id, 'useDefault')
      },
    )
  }
  const socks5TlsControls = (
    prefix: string,
    proxyTls: boolean,
    proxyTlsRejectUnauthorized: boolean,
    onToggleTls: (enabled: boolean) => void,
    onToggleInsecure: (insecure: boolean) => void,
  ): unknown =>
    h(
      'div',
      {
        className: styles.tlsContainer,
        style: {
          margin: '8px 0 2px',
          padding: '10px 12px',
          borderRadius: '10px',
          border: '1px solid var(--dsw-alias-border-l1)',
          background: 'var(--dsw-alias-bg-layer-1)',
        },
        key: `${prefix}:socks5-tls`,
      },
      h(
        'label',
        { className: styles.toggle, style: S.toggle },
        h('input', {
          type: 'checkbox',
          role: 'switch',
          'aria-checked': proxyTls,
          'aria-label': t.proxyTls,
          checked: proxyTls,
          onChange: (event: any) => onToggleTls(event.target.checked === true),
        }),
        h('span', { style: { fontWeight: 500 } }, t.proxyTls),
      ),
      h(
        'p',
        { className: styles.hint, style: { ...S.hint, margin: '2px 0 0' } },
        t.proxyTlsHint,
      ),
      proxyTls
        ? h(
            'div',
            {
              style: {
                marginTop: '8px',
                paddingLeft: '10px',
                borderLeft: '2px solid var(--dsw-alias-border-l1)',
              },
            },
            h(
              'label',
              { className: styles.toggle, style: S.toggle },
              h('input', {
                type: 'checkbox',
                role: 'switch',
                'aria-checked': !proxyTlsRejectUnauthorized,
                'aria-label': t.proxyTlsInsecure,
                checked: !proxyTlsRejectUnauthorized,
                onChange: (event: any) => onToggleInsecure(event.target.checked === true),
              }),
              h('span', null, t.proxyTlsInsecure),
            ),
            !proxyTlsRejectUnauthorized
              ? h(
                  'div',
                  {
                    className: styles.securityWarningBox,
                    style: {
                      margin: '6px 0 0',
                      padding: '8px 12px',
                      borderRadius: '6px',
                      backgroundColor: 'var(--dsw-alias-state-warning-subtle, rgba(210, 153, 34, 0.12))',
                      border: '1px solid var(--dsw-alias-state-warning-border, rgba(210, 153, 34, 0.4))',
                      color: 'var(--dsw-alias-state-warning-primary, #d29922)',
                      fontSize: '11px',
                      lineHeight: '1.4',
                    },
                    role: 'alert',
                  },
                  t.proxyTlsInsecureWarning,
                )
              : null,
          )
        : null,
    )

  const failoverControls = (
    prefix: string,
    enableProxyFailover: boolean,
    backupProfileIds: string[],
    availableProfiles: string[],
    onToggleFailover: (enabled: boolean) => void,
    onChangeBackups: (ids: string[]) => void,
    profileProblem: (id: string) => string | undefined,
    primaryProfileId?: string,
  ): unknown => {
    // `profileView` deliberately omits an empty list, so this may arrive as
    // undefined even though the writer normalizes it to an array.
    const ids = Array.isArray(backupProfileIds) ? backupProfileIds : []
    const selectedIds = ids.filter(id => id.length > 0)
    const selectedIssues = selectedIds
      .map(id => {
        if (primaryProfileId !== undefined && id === primaryProfileId) {
          return `${id}: ${t.failoverPrimarySame}`
        }
        if (!availableProfiles.includes(id)) return `${id}: ${t.failoverMissing}`
        const why = profileProblem(id)
        return why === undefined ? undefined : `${id}: ${why}`
      })
      .filter((issue): issue is string => issue !== undefined)
    return h(
      'div',
      {
        className: styles.failoverContainer,
        style: {
          margin: '8px 0 2px',
          padding: '10px 12px',
          borderRadius: '10px',
          border: '1px solid var(--dsw-alias-border-l1)',
          background: 'var(--dsw-alias-bg-layer-1)',
        },
        key: `${prefix}:failover`,
      },
      h(
        'label',
        { className: styles.toggle, style: S.toggle },
        h('input', {
          type: 'checkbox',
          role: 'switch',
          'aria-checked': enableProxyFailover,
          'aria-label': t.enableProxyFailover,
          checked: enableProxyFailover,
          onChange: (event: any) => onToggleFailover(event.target.checked === true),
        }),
        h('span', { style: { fontWeight: 500 } }, t.enableProxyFailover),
      ),
      h(
        'p',
        { className: styles.hint, style: { ...S.hint, margin: '2px 0 0' } },
        t.enableProxyFailoverHint,
      ),
      enableProxyFailover
        ? h(
            'div',
            {
              style: {
                marginTop: '8px',
                paddingLeft: '10px',
                borderLeft: '2px solid var(--dsw-alias-border-l1)',
              },
            },
            h(
              'div',
              { style: { fontSize: '12px', fontWeight: 500, marginBottom: '6px' } },
              t.backupProfilesLabel,
            ),
            [0, 1, 2].map(index => {
              const currentId = ids[index] ?? ''
              const isPrimary = primaryProfileId !== undefined && currentId === primaryProfileId
              const missing = currentId.length > 0 && !isPrimary && !availableProfiles.includes(currentId)
              return h(
                'div',
                {
                  key: `${prefix}:standby-slot-${index}`,
                  style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' },
                },
                h(
                  'span',
                  { style: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', minWidth: '70px' } },
                  typeof t.backupProfileSlot === 'function' ? t.backupProfileSlot(index + 1) : `备用节点 ${index + 1}`,
                ),
                h(
                  'select',
                  {
                    className: styles.input,
                    style: { ...S.input, flex: 1, padding: '4px 8px', fontSize: '12px' },
                    'aria-label':
                      typeof t.backupProfileSlot === 'function'
                        ? t.backupProfileSlot(index + 1)
                        : `备用节点 ${index + 1}`,
                    value: currentId,
                    onChange: (event: any) => {
                      const nextVal = event.target.value
                      const copy = [...ids]
                      if (nextVal) {
                        copy[index] = nextVal
                      } else {
                        copy.splice(index, 1)
                      }
                      const filtered = copy.filter((id, idx, arr) => id && arr.indexOf(id) === idx).slice(0, 3)
                      onChangeBackups(filtered)
                    },
                  },
                  h('option', { value: '' }, t.profileNoneOption || '(无)'),
                  ...availableProfiles.map(p =>
                    h('option', { key: p, value: p }, p),
                  ),
                  isPrimary
                    ? h(
                        'option',
                        { key: `primary:${currentId}`, value: currentId },
                        `${currentId} (${t.failoverPrimarySame})`,
                      )
                    : missing
                      ? h(
                          'option',
                          { key: `missing:${currentId}`, value: currentId },
                          `${currentId}${t.failoverMissingOptionSuffix}`,
                        )
                      : null,
                ),
              )
            }),
            selectedIssues.length > 0
              ? h(
                  'p',
                  {
                    key: `${prefix}:failover-issues`,
                    style: { ...S.inheritWarning, margin: '4px 0 0' },
                    role: 'alert',
                  },
                  `${t.failoverSelectedIssuesPrefix}${selectedIssues.join('；')}`,
                )
              : null,
            enableProxyFailover && selectedIds.length === 0
              ? h(
                  'p',
                  {
                    key: `${prefix}:failover-empty`,
                    style: { ...S.inheritWarning, margin: '4px 0 0' },
                    role: 'alert',
                  },
                  t.failoverNoStandbyWarning,
                )
              : null,
          )
        : null,
    )
  }

  const defaultBlock = h(
    'div',
    { className: styles.defaultCard, style: S.defaultCard, key: 'default-proxy' },
    h(
      'header',
      { className: styles.cardHead, style: S.head },
      h(
        'div',
        { className: styles.cardTitles, style: S.titles },
        h('span', { className: styles.name, style: S.name }, t.defaultTitle),
      ),
      h(
        'span',
        {
          className: defaultComplete ? styles.pillOn : styles.pillOff,
          style: { ...S.pill, ...(defaultComplete ? S.pillOn : S.pillOff) },
        },
        defaultComplete ? t.complete : t.notConfigured,
      ),
    ),
    h('p', { className: styles.defaultLead, style: S.defaultLead }, t.defaultLead),
    h(
      'div',
      { style: S.testRow, key: 'default:quick-import' },
      quickImportSelect('default:quick-import', applyDefaultUrl),
    ),
    h(
      'div',
      { className: styles.formGrid, style: S.formGrid, key: 'default:form-grid' },
      field(
        t.protocol,
        h(
          'select',
          {
            className: styles.input,
            style: S.input,
            value: defaultView.protocol,
            onChange: (event: any) => bindDefault('protocol')(event.target.value),
          },
          ...PROTOCOLS.map(protocol =>
            h('option', { key: protocol, value: protocol }, protocol.toUpperCase()),
          ),
        ),
      ),
      field(
        t.host,
        h('input', {
          className: styles.input,
          style: S.input,
          placeholder: '127.0.0.1',
          value: defaultView.host,
          onChange: (event: any) => bindDefault('host')(event.target.value),
          // Same convenience as the cards: a full URL fills the whole block.
          onPaste: onProxyUrlPaste(applyDefaultUrl),
        }),
        defaultHostWhy ?? t.hostHint,
        defaultHostWhy !== undefined,
      ),
      field(
        t.port,
        h('input', {
          className: styles.input,
          style: S.input,
          type: 'number',
          min: 1,
          max: 65535,
          placeholder: '7890',
          value: defaultView.port === 0 ? '' : String(defaultView.port),
          onChange: (event: any) => {
            const parsed = Number.parseInt(event.target.value, 10)
            bindDefault('port')(Number.isNaN(parsed) ? 0 : parsed)
          },
        }),
      ),
      field(
        t.username,
        h('input', {
          className: styles.input,
          style: S.input,
          autoComplete: 'off',
          value: defaultView.username,
          onChange: (event: any) => bindDefault('username')(event.target.value),
        }),
      ),
      field(
        t.password,
        h(
          'div',
          { style: S.passwordControl },
          h('input', {
            className: styles.input,
            style: { ...S.input, paddingRight: '36px' },
            type: defaultPasswordVisible === true ? 'text' : 'password',
            autoComplete: 'off',
            value: defaultView.password,
            onChange: (event: any) => bindDefault('password')(event.target.value),
          }),
          passwordToggle(defaultPasswordVisible === true, toggleDefaultPassword),
        ),
        t.passwordHintProxy,
        false,
        true,
      ),
    ),
    defaultView.protocol === 'socks5'
      ? socks5TlsControls(
          'default',
          defaultView.proxyTls,
          defaultView.proxyTlsRejectUnauthorized,
          enabled => bindDefault('proxyTls')(enabled),
          insecure => bindDefault('proxyTlsRejectUnauthorized')(!insecure),
        )
      : null,
    profileEntries.length > 0
      ? failoverControls(
          'default',
          defaultView.enableProxyFailover,
          defaultView.backupProfileIds,
          profileEntries.map(e => e.name),
          enabled => bindDefault('enableProxyFailover')(enabled),
          ids => bindDefault('backupProfileIds')(ids),
          failoverProfileProblem,
        )
      : null,
    // Bulk opt-in, in ONE write: a per-card walk would rebuild the table N times.
    // Disabled while the default configuration is incomplete, because pointing every card at an
    // empty endpoint would just refuse them all.
    h(
      'div',
      { style: S.testRow, key: 'default:apply' },
      h(
        'button',
        {
          className: styles.testButton,
          style: S.testButton,
          type: 'button',
          disabled: !defaultComplete || rows.length === 0,
          onClick: applyDefaultToAll,
        },
        `${t.applyDefaultAll}（${rows.length}）`,
      ),
    ),
  )

  const storedTestUrl =
    typeof snapshot.value?.testUrl === 'string' ? snapshot.value.testUrl : DEFAULT_TEST_URL

  /**
   * The preset manager.
   *
   * Collapsed by default: a user with one proxy never needs it, and the block
   * otherwise competes with the default endpoint for attention. It always
   * lists the built-in default preset — that is what makes the top-level
   * `defaultProxy` discoverable as "just another preset" instead of a second
   * concept.
   */
  const profileManager = panel({
    key: 'profile-manager',
    summary: `${t.profileManagerTitle} (${profileEntries.length})`,
    lead: t.profileManagerLead,
    // Arriving on the presets tab opens the manager: the tab and the panel
    // share the same title, and a collapsed copy of it reads as an empty tab.
    open: activeTab === 'presets' || profileManagerOpen === true,
    onToggle: open => setProfileManagerOpen(open),
    children: [
    h(
      'div',
      { style: { ...S.testRow, alignItems: 'stretch' }, key: 'profile:add' },
      h('input', {
        className: styles.input,
        style: { ...S.input, flex: '1 1 160px', minWidth: '0' },
        placeholder: t.profileNamePlaceholder,
        value: newProfileName,
        'aria-label': t.profileNameLabel,
        onChange: (event: any) => setNewProfileName(event.target.value),
        // Enter is the obvious gesture in a one-field form; without it the user
        // has to reach for the button after typing, which is the same dead end
        // the native prompt left them in.
        onKeyDown: (event: any) => {
          if (event?.key !== 'Enter') return
          event.preventDefault?.()
          addProfile()
        },
      }),
      h(
        'button',
        {
          className: styles.testButton,
          style: { ...S.testButton, flex: 'none' },
          type: 'button',
          onClick: addProfile,
        },
        t.profileAdd,
      ),
    ),
    // The built-in preset is EDITED in the default block above (one source of
    // truth); here it is only listed, so the picker's options and this list
    // agree.
    h(
      'div',
      { key: 'profile:builtin', style: S.inheritNote },
      `${DEFAULT_PROFILE_LABEL} — ${endpointSummary(defaultView)}`,
    ),
    ...profileEntries.map(entry => {
      const bound = routesBoundTo(overlayDrafts(configured, draft), entry.name)
      const why = defaultProxyProblem(entry.value)
      return h(
        'div',
        {
          key: `profile:${entry.name}`,
          className: styles.profileCard,
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            padding: '12px 14px',
            border: '1px solid var(--dsw-alias-border-l1)',
            borderRadius: '10px',
            background: 'var(--dsw-alias-bg-layer-1)',
          },
        },
        h(
          'div',
          { style: S.head },
          h(
            'div',
            { style: S.titles },
            h('span', { style: S.name }, entry.name),
            h(
              'span',
              {
                className: why === undefined ? styles.pillOn : styles.pillOff,
                style: { ...S.pill, ...(why === undefined ? S.pillOn : S.pillOff) },
              },
              why === undefined ? t.complete : t.notConfigured,
            ),
          ),
          h(
            'div',
            { style: { display: 'flex', gap: '6px', flex: 'none' } },
            h(
              'button',
              {
                className: styles.testButton,
                style: { ...S.testButton, padding: '3px 8px', fontSize: '11px' },
                type: 'button',
                onClick: () => {
                  setRenamingProfile(entry.name)
                  setRenameDraft(entry.name)
                },
              },
              t.profileRename,
            ),
            h(
              'button',
              {
                className: styles.testButton,
                style: { ...S.testButton, padding: '3px 8px', fontSize: '11px' },
                type: 'button',
                onClick: () => deleteProfile(entry.name),
              },
              t.profileDelete,
            ),
          ),
        ),
        // The rename field, shown in place of the row title's edit gesture.
        // Inline rather than a modal, for the same reason the add field is
        // inline: the Desktop build has no `window.prompt`.
        renamingProfile !== entry.name
          ? null
          : h(
              'div',
              { style: { ...S.testRow, alignItems: 'stretch' }, key: `profile:${entry.name}:rename` },
              h('input', {
                className: styles.input,
                style: { ...S.input, flex: '1 1 160px', minWidth: '0' },
                value: renameDraft,
                placeholder: t.profileRenamePrompt,
                'aria-label': t.profileRenamePrompt,
                autoFocus: true,
                onChange: (event: any) => setRenameDraft(event.target.value),
                onKeyDown: (event: any) => {
                  if (event?.key === 'Escape') {
                    setRenamingProfile(undefined)
                    setRenameDraft('')
                    return
                  }
                  if (event?.key !== 'Enter') return
                  event.preventDefault?.()
                  renameProfile(entry.name)
                },
              }),
              h(
                'button',
                {
                  className: styles.testButton,
                  style: { ...S.testButton, flex: 'none' },
                  type: 'button',
                  onClick: () => renameProfile(entry.name),
                },
                t.profileRenameConfirm,
              ),
              h(
                'button',
                {
                  className: styles.testButton,
                  style: { ...S.testButton, flex: 'none' },
                  type: 'button',
                  onClick: () => {
                    setRenamingProfile(undefined)
                    setRenameDraft('')
                  },
                },
                t.cancel,
              ),
            ),
        bound.length === 0
          ? null
          : h('p', { style: S.inheritNote }, `${t.profileUsedBy}${bound.join('、')}`),
        h(
          'div',
          { style: S.testRow },
          quickImportSelect(`profile:${entry.name}:quick-import`, parts => {
            // One draft update and ONE write for the three transport fields, for
            // the same reason a pasted URL is applied in one go: a half-applied
            // fill can hit the credential guards between fields.
            setProfileDraft((current: any) => ({
              ...current,
              [entry.name]: { ...current[entry.name], ...parts },
            }))
            invalidateTests(bound)
            saveMany(
              `\u0000profile\u0000${entry.name}\u0000*quick`,
              Object.keys(parts).map(field => ({
                op: 'set',
                path: ['proxyProfiles', entry.name, field],
                value: (parts as Record<string, unknown>)[field],
              })),
              `${entry.name}（快捷导入）`,
              () => {
                setProfileDraft((current: any) => {
                  const value = current[entry.name]
                  if (value === undefined) return current
                  const nextValue = { ...value }
                  for (const field of Object.keys(parts)) delete nextValue[field]
                  const next = { ...current }
                  if (Object.keys(nextValue).length === 0) delete next[entry.name]
                  else next[entry.name] = nextValue
                  return next
                })
              },
            )
          }),
        ),
        h(
          'div',
          { className: styles.formGrid, style: S.formGrid },
          field(
            t.protocol,
            h(
              'select',
              {
                className: styles.input,
                style: S.input,
                value: entry.value.protocol,
                onChange: (event: any) => bindProfile(entry.name, 'protocol')(event.target.value),
              },
              ...PROTOCOLS.map(protocol =>
                h('option', { key: protocol, value: protocol }, protocol.toUpperCase()),
              ),
            ),
            undefined,
          ),
          field(
            t.host,
            h('input', {
              className: styles.input,
              style: S.input,
              placeholder: '127.0.0.1',
              value: entry.value.host,
              onChange: (event: any) => bindProfile(entry.name, 'host')(event.target.value),
              onPaste: onProxyUrlPaste(parts => applyProfileUrl(entry.name, parts)),
            }),
            entry.value.host.trim().length === 0 ? t.hostHint : proxyHostProblem(entry.value.host),
            entry.value.host.trim().length > 0 && proxyHostProblem(entry.value.host) !== undefined,
          ),
          field(
            t.port,
            h('input', {
              className: styles.input,
              style: S.input,
              type: 'number',
              min: 1,
              max: 65535,
              placeholder: '7891',
              value: entry.value.port === 0 ? '' : String(entry.value.port),
              onChange: (event: any) => {
                const parsed = Number.parseInt(event.target.value, 10)
                bindProfile(entry.name, 'port')(Number.isNaN(parsed) ? 0 : parsed)
              },
            }),
            undefined,
          ),
          field(
            t.username,
            h('input', {
              className: styles.input,
              style: S.input,
              autoComplete: 'off',
              value: entry.value.username,
              onChange: (event: any) => bindProfile(entry.name, 'username')(event.target.value),
            }),
            undefined,
          ),
          field(
            t.password,
            h(
              'div',
              { style: S.passwordControl },
              h('input', {
                className: styles.input,
                style: { ...S.input, paddingRight: '36px' },
                type: profilePasswordVisible[entry.name] === true ? 'text' : 'password',
                autoComplete: 'off',
                value: entry.value.password,
                onChange: (event: any) => bindProfile(entry.name, 'password')(event.target.value),
              }),
              passwordToggle(profilePasswordVisible[entry.name] === true, () =>
                toggleProfilePassword(entry.name),
              ),
            ),
            t.passwordHintProxy,
            false,
            true,
          ),
        ),
        entry.value.protocol === 'socks5'
          ? socks5TlsControls(
              `profile:${entry.name}`,
              entry.value.proxyTls,
              entry.value.proxyTlsRejectUnauthorized,
              enabled => bindProfile(entry.name, 'proxyTls')(enabled),
              insecure => bindProfile(entry.name, 'proxyTlsRejectUnauthorized')(!insecure),
            )
          : null,
        profileEntries.length > 1
          ? failoverControls(
              `profile:${entry.name}`,
              entry.value.enableProxyFailover,
              entry.value.backupProfileIds,
              profileEntries.map(e => e.name).filter(n => n !== entry.name),
              enabled => bindProfile(entry.name, 'enableProxyFailover')(enabled),
              ids => bindProfile(entry.name, 'backupProfileIds')(ids),
              failoverProfileProblem,
              entry.name,
            )
          : null,
      )
    }),
    ],
  })

  const storedLocalDirect = snapshot.value?.localDirect !== false
  const storedEnableFallbackDirect = snapshot.value?.enableFallbackDirect === true
  const storedRetryAttempts =
    typeof snapshot.value?.retryAttempts === 'number' ? snapshot.value.retryAttempts : 0
  const storedRetryBackoffBaseMs =
    typeof snapshot.value?.retryBackoffBaseMs === 'number' ? snapshot.value.retryBackoffBaseMs : 200
  const storedBypassAll =
    typeof snapshot.value?.bypassAll === 'boolean'
      ? snapshot.value.bypassAll
      : state.bypassAll === true
  const storedHeartbeatEnabled = snapshot.value?.heartbeatEnabled === true
  const storedHeartbeatInterval = typeof snapshot.value?.heartbeatInterval === 'number' ? snapshot.value.heartbeatInterval : 300
  const storedHeartbeatConsecutiveFails = typeof snapshot.value?.heartbeatConsecutiveFails === 'number' ? snapshot.value.heartbeatConsecutiveFails : 2
  /**
   * The split settings, read through the SHARED normalizer so this page and the
   * Host cannot disagree about what an unknown strategy means.
   */
  const storedSearchSplit = normalizeSearchSplitConfig({
    searchProxyStrategy: snapshot.value?.searchProxyStrategy,
    searchProxyProfileId: snapshot.value?.searchProxyProfileId,
  })
  const globalSearchStrategy: SearchProxyStrategy =
    typeof globalDraft.searchProxyStrategy === 'string'
      ? normalizeSearchSplitConfig({ searchProxyStrategy: globalDraft.searchProxyStrategy })
          .searchProxyStrategy
      : storedSearchSplit.searchProxyStrategy
  const globalSearchProfileId =
    typeof globalDraft.searchProxyProfileId === 'string'
      ? globalDraft.searchProxyProfileId.trim()
      : storedSearchSplit.searchProxyProfileId
  const globalBypassAll =
    typeof globalDraft.bypassAll === 'boolean'
      ? globalDraft.bypassAll
      : storedBypassAll
  const globalTestUrl = typeof globalDraft.testUrl === 'string' ? globalDraft.testUrl : storedTestUrl
  const globalHeartbeatEnabled = typeof globalDraft.heartbeatEnabled === 'boolean' ? globalDraft.heartbeatEnabled : storedHeartbeatEnabled
  const globalHeartbeatInterval = typeof globalDraft.heartbeatInterval === 'number' ? globalDraft.heartbeatInterval : storedHeartbeatInterval
  const globalHeartbeatConsecutiveFails = typeof globalDraft.heartbeatConsecutiveFails === 'number' ? globalDraft.heartbeatConsecutiveFails : storedHeartbeatConsecutiveFails
  const globalLocalDirect =
    typeof globalDraft.localDirect === 'boolean' ? globalDraft.localDirect : storedLocalDirect
  const globalEnableFallbackDirect =
    typeof globalDraft.enableFallbackDirect === 'boolean'
      ? globalDraft.enableFallbackDirect
      : storedEnableFallbackDirect
  const globalRetryAttempts =
    typeof globalDraft.retryAttempts === 'number'
      ? globalDraft.retryAttempts
      : storedRetryAttempts
  const globalRetryBackoffBaseMs =
    typeof globalDraft.retryBackoffBaseMs === 'number'
      ? globalDraft.retryBackoffBaseMs
      : storedRetryBackoffBaseMs
  const globalTestUrlHint = testUrlHint(globalTestUrl, t)

  // ---- N24: the split preview, resolved with the SAME resolver the Host uses.
  // Rendering the preview from a second implementation is how the page and the
  // proxy end up disagreeing about what "dedicated" will actually do.
  const searchProfileValue =
    globalSearchProfileId.length > 0 ? profileValueOf(globalSearchProfileId) : undefined
  const searchPresetExists = searchProfileValue !== undefined
  const searchPresetReady =
    searchProfileValue !== undefined && defaultProxyProblem(searchProfileValue) === undefined
  const searchCardView = view({ ...configured['web-search'], ...draft['web-search'] })
  const searchCardAvailable =
    searchCardView.enabled === true && cardProblemText(cardEndpoint(searchCardView)) === undefined
  const searchPlanPreview = resolveSearchPlan({
    strategy: globalSearchStrategy,
    profileId: globalSearchProfileId,
    cardAvailable: searchCardAvailable,
    presetExists: searchPresetExists,
    presetReady: searchPresetReady,
    bypassAll: globalBypassAll,
  })
  const searchPlanProblem = searchSplitProblem({
    strategy: globalSearchStrategy,
    profileId: globalSearchProfileId,
    presetExists: searchPresetExists,
    presetReady: searchPresetReady,
  })
  const searchPlanWarning = globalBypassAll ? undefined : searchPlanProblem
  const searchPlanText = ((): string => {
    if (globalBypassAll) return t.searchPlanBypass
    if (searchPlanPreview.kind === 'dedicated') {
      return `${t.searchPlanDedicated}${
        searchProfileValue === undefined ? '' : endpointSummary(searchProfileValue)
      }`
    }
    if (searchPlanPreview.kind === 'card') return t.searchPlanCard
    if (searchPlanPreview.kind === 'blocked') {
      return `${t.searchPlanBlocked}${searchPlanWarning ?? ''}`
    }
    return t.searchPlanDirect
  })()
  const searchStrategyHint =
    globalSearchStrategy === 'dedicated'
      ? t.searchStrategyDedicatedHint
      : globalSearchStrategy === 'direct'
        ? t.searchStrategyDirectHint
        : globalSearchStrategy === 'custom'
          ? t.searchStrategyCustomHint
          : t.searchStrategyInheritHint

  /**
   * Download the current configuration as JSON.
   *
   * The password question is asked EVERY time rather than remembered: an export
   * that silently started carrying credentials because of an earlier "yes" is
   * exactly the kind of sticky choice nobody expects. Default is "no".
   */
  const exportBackup = (): void => {
    const includePasswords =
      globalThis.window?.confirm?.(t.backupIncludePasswords) === true
    const document = buildBackup(
      {
        // Per ENTRY, not per dictionary: a draft carries only the fields the
        // user edited, so a name-level spread here wrote endpoint-less routes
        // (and presets) into the file while the page still looked correct.
        providers: overlayDrafts(configured, draft),
        proxyProfiles: overlayDrafts(storedProfiles, profileDraft),
        // One endpoint, so a field-level spread is exactly right: the draft's
        // keys override, the stored keys the user did not touch survive.
        defaultProxy: { ...storedDefault, ...defaultDraft },
        localDirect: globalLocalDirect,
        testUrl: globalTestUrl,
        // 1.1.0: the global switches are part of the configuration, so a backup
        // that omitted them would restore a machine whose heartbeat and search
        // routing silently came from the PREVIOUS state rather than the file.
        heartbeatEnabled: globalHeartbeatEnabled,
        heartbeatInterval: globalHeartbeatInterval,
        heartbeatConsecutiveFails: globalHeartbeatConsecutiveFails,
        searchProxyStrategy: globalSearchStrategy,
        searchProxyProfileId: globalSearchProfileId,
        enableFallbackDirect: globalEnableFallbackDirect,
        retryAttempts: globalRetryAttempts,
        retryBackoffBaseMs: globalRetryBackoffBaseMs,
      },
      { includePasswords },
    )
    try {
      const text = JSON.stringify(document, null, 2)
      const blob = new globalThis.Blob([text], { type: 'application/json' })
      const url = globalThis.URL.createObjectURL(blob)
      const anchor = globalThis.document.createElement('a')
      anchor.href = url
      anchor.download = backupFileName()
      anchor.click()
      globalThis.setTimeout(() => globalThis.URL.revokeObjectURL(url), 0)
      // `backupWithPasswords` / `backupWithoutPasswords` are complete sentences;
      // a separate "exported" prefix used to be referenced here without ever
      // being defined, so the note rendered as "undefined已导出备份…".
      setSavedNote(includePasswords ? t.backupWithPasswords : t.backupWithoutPasswords)
    } catch (error: any) {
      setSavedNote(undefined)
      setSaveError({ label: t.backupExport, message: String(error?.message ?? error) })
    }
  }

  /**
   * Read, validate, confirm, then overwrite in ONE write.
   *
   * A file is parsed and checked BEFORE the user is asked to confirm, so the
   * prompt never appears for a file that cannot be applied. The whole restore is
   * a single `mutate` call, which is what makes a revision conflict fail the
   * restore instead of leaving half of it in place.
   */
  const importBackupFile = async (file: any): Promise<void> => {
    let text: string
    try {
      text = await file.text()
    } catch (error: any) {
      setSaveError({ label: t.backupImport, message: String(error?.message ?? error) })
      return
    }
    const parsed = parseBackup(text)
    if (!parsed.ok) {
      setSavedNote(undefined)
      setSaveError({ label: t.backupImport, message: parsed.error })
      return
    }
    const counts = backupCounts(parsed.document)
    const confirmed = globalThis.window?.confirm?.(
      `${t.backupConfirm}${counts.providers}${t.backupConfirmProviders}${counts.profiles}${t.backupConfirmProfiles}${t.backupConfirmSettings}`,
    )
    if (confirmed !== true) return
    try {
      await enqueueWrite(() => writeConfig(ctx, backupOps(parsed.document)))
      setSaveError(undefined)
      setSavedNote(`${t.backupRestored}${counts.providers}`)
      // The restored values must show immediately: the settings store may not
      // republish within this render, so every draft layer is cleared.
      setDraft({})
      setDefaultDraft({})
      setProfileDraft({})
      setGlobalDraft({})
      // A self-check result belongs to the configuration it was measured on
      // (the README promises it disappears with that configuration). A restore
      // replaces the configuration wholesale, so every result — live, pending,
      // or in flight — must go with it: leaving them would show the PREVIOUS
      // endpoint's latency, status and exit IP as evidence for the restored one.
      invalidateTests(rows.map(row => row.id))
      setTests({})
    } catch (error: any) {
      setSavedNote(undefined)
      setSaveError({ label: t.backupImport, message: String(error?.message ?? error) })
    }
  }

  const backupBlock = h(
    'div',
    { style: S.backupBar, key: 'backup' },
    h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '0' } },
      h('span', { style: { ...S.name, fontSize: '12px' } }, t.backupTitle),
      h('span', { style: S.defaultLead }, t.backupLead),
    ),
    h(
      'div',
      { style: { ...S.testRow, flex: 'none' } },
    h(
      'button',
      {
        className: styles.testButton,
        style: S.testButton,
        type: 'button',
        onClick: exportBackup,
      },
      t.backupExport,
    ),
    h(
      'label',
      {
        className: `${styles.testButton} ${styles.fileButton}`,
        style: { ...S.testButton, display: 'inline-flex', alignItems: 'center' },
        key: 'backup:import',
      },
      t.backupImport,
      // Visually hidden but still FOCUSABLE, unlike `display: none`: the label
      // is clickable either way, but only a focusable input can be reached with
      // Tab and opened with Enter/Space. `aria-label` gives it a name of its own
      // because the visible text belongs to the wrapping label element.
      h('input', {
        className: styles.fileInput,
        style: S.fileInput,
        type: 'file',
        accept: 'application/json,.json',
        'aria-label': t.backupImport,
        onChange: (event: any) => {
          const file = event?.target?.files?.[0]
          if (file !== undefined) void importBackupFile(file)
          // Allow the same file to be chosen twice in a row.
          if (event?.target !== undefined) event.target.value = ''
        },
      }),
    ),
    ),
  )

  const globalBlock = panel({
    key: 'global-settings',
    summary: t.globalTitle,
    lead: t.globalLead,
    // The tab IS this panel now, so arriving on it must show the controls
    // instead of asking for a second click on a collapsed header.
    open: activeTab === 'global',
    children: [
    h(
      'label',
      { className: styles.field, style: S.field },
      h('span', { className: styles.label, style: S.label }, t.testUrl),
      h('input', {
        className: styles.input,
        style: S.input,
        value: globalTestUrl,
        onChange: (event: any) => bindGlobal('testUrl')(event.target.value),
      }),
      globalTestUrlHint === undefined
        ? h('span', { className: styles.hint, style: S.hint }, t.testUrlHint)
        : h(
            'span',
            {
              className: styles.hint,
              style: {
                ...S.hint,
                ...(globalTestUrl === '' ? {} : { color: 'var(--dsw-alias-state-error-primary, #f85149)' }),
              },
            },
            globalTestUrlHint,
          ),
    ),
    h(
      'div',
      { style: S.testRow },
      h(
        'button',
        {
          className: styles.testButton,
          style: S.testButton,
          type: 'button',
          onClick: () => bindGlobal('testUrl')(DEFAULT_TEST_URL),
        },
        t.restoreDefaultTestUrl,
      ),
    ),
    h(
      'label',
      { className: styles.toggle, style: S.toggle },
      h('input', {
        type: 'checkbox',
        role: 'switch',
        'aria-checked': globalLocalDirect,
        'aria-label': t.localDirect,
        checked: globalLocalDirect,
        onChange: (event: any) => bindGlobal('localDirect')(event.target.checked === true),
      }),
      h('span', null, t.localDirect),
    ),
    h(
      'p',
      { className: styles.hint, style: { ...S.hint, margin: '2px 0 0' } },
      globalLocalDirect ? t.localDirectOnHint : t.localDirectOffHint,
    ),
    h(
      'label',
      { className: styles.toggle, style: { ...S.toggle, marginTop: '8px' } },
      h('input', {
        type: 'checkbox',
        role: 'switch',
        'aria-checked': globalEnableFallbackDirect,
        'aria-label': t.enableFallbackDirect,
        checked: globalEnableFallbackDirect,
        onChange: (event: any) => bindGlobal('enableFallbackDirect')(event.target.checked === true),
      }),
      h('span', null, t.enableFallbackDirect),
    ),
    h(
      'p',
      { className: styles.hint, style: { ...S.hint, margin: '2px 0 0' } },
      globalEnableFallbackDirect ? t.enableFallbackDirectOnHint : t.enableFallbackDirectOffHint,
    ),
    globalEnableFallbackDirect
      ? h(
          'div',
          {
            className: styles.securityWarningBox,
            style: {
              margin: '6px 0 0',
              padding: '8px 12px',
              borderRadius: '6px',
              backgroundColor: 'var(--dsw-alias-state-warning-subtle, rgba(210, 153, 34, 0.12))',
              border: '1px solid var(--dsw-alias-state-warning-border, rgba(210, 153, 34, 0.4))',
              color: 'var(--dsw-alias-state-warning-primary, #d29922)',
              fontSize: '12px',
              lineHeight: '1.5',
            },
            role: 'alert',
          },
          t.fallbackSecurityWarning,
        )
      : null,
    h(
      'label',
      { className: styles.toggle, style: { ...S.toggle, marginTop: '8px' } },
      h('input', {
        type: 'checkbox',
        role: 'switch',
        'aria-checked': globalHeartbeatEnabled,
        'aria-label': t.heartbeatEnable,
        checked: globalHeartbeatEnabled,
        onChange: (event: any) => bindGlobal('heartbeatEnabled')(event.target.checked === true),
      }),
      h('span', null, t.heartbeatEnable),
    ),
    h(
      'p',
      { className: styles.hint, style: { ...S.hint, margin: '2px 0 0' } },
      globalHeartbeatEnabled ? t.heartbeatEnableOnHint : t.heartbeatEnableOffHint,
    ),
    globalHeartbeatEnabled
      ? h(
          'div',
          { style: { display: 'flex', gap: '16px', marginTop: '8px', flexWrap: 'wrap' } },
          h(
            'label',
            { className: styles.field, style: { ...S.field, flex: '1 1 200px' } },
            h('span', { className: styles.label, style: S.label }, t.heartbeatInterval),
            h(
              'select',
              {
                className: styles.input,
                style: S.input,
                value: String(globalHeartbeatInterval),
                onChange: (event: any) => bindGlobal('heartbeatInterval')(Number(event.target.value) || 300),
                'aria-label': t.heartbeatInterval,
              },
              h('option', { value: '60' }, t.heartbeatInterval60),
              h('option', { value: '300' }, t.heartbeatInterval300),
              h('option', { value: '900' }, t.heartbeatInterval900),
              h('option', { value: '1800' }, t.heartbeatInterval1800),
            ),
          ),
          h(
            'label',
            { className: styles.field, style: { ...S.field, flex: '1 1 200px' } },
            h('span', { className: styles.label, style: S.label }, t.heartbeatConsecutiveFails),
            h('input', {
              className: styles.input,
              style: S.input,
              type: 'number',
              min: 1,
              max: 10,
              value: globalHeartbeatConsecutiveFails,
              onChange: (event: any) => {
                const parsed = Number.parseInt(event.target.value, 10)
                bindGlobal('heartbeatConsecutiveFails')(
                  Number.isNaN(parsed) ? 2 : Math.max(1, Math.min(10, parsed)),
                )
              },
              'aria-label': t.heartbeatConsecutiveFails,
            }),
            h('span', { className: styles.hint, style: S.hint }, t.heartbeatConsecutiveFailsHint),
          ),
        )
      : null,
    h(
      'div',
      { className: styles.searchSplitBox, style: S.searchSplitBox, key: 'search-split' },
      h('span', { style: S.searchSplitTitle }, t.searchSplitTitle),
      // A RADIO GROUP, not a select: all four strategies have consequences that
      // belong on screen (dedicated can REFUSE calls, direct skips a proxy the
      // user configured), and a collapsed dropdown hides three of them. Native
      // radios also give the group one tab stop with arrow-key navigation,
      // which is exactly what `role="radiogroup"` promises.
      h(
        'div',
        {
          className: styles.radioGroup,
          style: S.radioGroup,
          role: 'radiogroup',
          // Named by the visible field label rather than the box header, so what a
          // screen reader announces matches what a sighted user reads beside the
          // options.
          'aria-labelledby': 'dsh-proxy-split-label',
          'aria-describedby': 'dsh-proxy-split-hint dsh-proxy-split-plan',
          key: 'search-strategy',
        },
        h(
          'span',
          { className: styles.label, style: S.label, id: 'dsh-proxy-split-label' },
          t.searchStrategy,
        ),
        ...([
          ['inherit', t.searchStrategyInherit],
          ['dedicated', t.searchStrategyDedicated],
          ['direct', t.searchStrategyDirect],
          ['custom', t.searchStrategyCustom],
        ] as const).map(([value, label]) =>
          h(
            'label',
            {
              key: `strategy:${value}`,
              className:
                globalSearchStrategy === value ? styles.radioOptionActive : styles.radioOption,
              style:
                globalSearchStrategy === value
                  ? { ...S.radioOption, ...S.radioOptionActive }
                  : S.radioOption,
            },
            h('input', {
              type: 'radio',
              name: 'dsh-proxy-search-strategy',
              value,
              checked: globalSearchStrategy === value,
              onChange: () => bindGlobal('searchProxyStrategy')(value),
            }),
            h('span', null, label),
          ),
        ),
      ),
      h(
        'p',
        {
          className: styles.hint,
          style: { ...S.hint, margin: '2px 0 0' },
          id: 'dsh-proxy-split-hint',
        },
        searchStrategyHint,
      ),
      globalSearchStrategy === 'dedicated'
        ? h(
            'label',
            { className: styles.field, style: S.field, key: 'search-profile' },
            h('span', { className: styles.label, style: S.label }, t.searchProfile),
            h(
              'select',
              {
                className: styles.input,
                style: S.input,
                value: globalSearchProfileId,
                onChange: (event: any) => bindGlobal('searchProxyProfileId')(event.target.value),
                'aria-label': t.searchProfile,
                'aria-describedby': 'dsh-proxy-split-plan',
              },
              h('option', { value: '' }, t.searchProfileOwnEndpoint),
              ...profileEntries.map(entry =>
                h(
                  'option',
                  { value: entry.name, key: `search-profile-${entry.name}` },
                  `${entry.name} · ${endpointSummary(entry.value)}`,
                ),
              ),
              // A stored binding whose preset was deleted must stay visible:
              // silently showing the first preset would misreport what the Host
              // is about to do, which is to REFUSE the call.
              globalSearchProfileId.length > 0 && !searchPresetExists
                ? h(
                    'option',
                    { value: globalSearchProfileId, key: 'search-profile-missing' },
                    `${globalSearchProfileId}${t.searchProfileMissingOptionSuffix}`,
                  )
                : null,
            ),
          )
        : null,
      h(
        'p',
        {
          className: styles.hint,
          style: {
            ...S.hint,
            margin: '2px 0 0',
            ...(searchPlanWarning === undefined
              ? {}
              : { color: 'var(--dsw-alias-state-error-primary, #f85149)' }),
          },
          // Announced when it changes: the resolved chain is the answer to "what
          // did I just pick", and a broken binding is an alert, not a footnote.
          role: searchPlanWarning === undefined ? 'status' : 'alert',
          id: 'dsh-proxy-split-plan',
        },
        `${t.searchPlanPrefix}${searchPlanText}`,
      ),
    ),
    h(
      'div',
      { className: styles.searchSplitBox, style: S.searchSplitBox, key: 'retry-settings' },
      h('span', { style: S.searchSplitTitle }, t.retryTitle),
      h(
        'div',
        { style: { display: 'flex', gap: '16px', marginTop: '8px', flexWrap: 'wrap' } },
        h(
          'label',
          { className: styles.field, style: { ...S.field, flex: '1 1 200px' } },
          h('span', { className: styles.label, style: S.label }, t.retryAttempts),
          h('input', {
            className: styles.input,
            style: S.input,
            type: 'number',
            min: 0,
            max: 3,
            value: globalRetryAttempts,
            onChange: (event: any) => {
              const parsed = Number.parseInt(event.target.value, 10)
              bindGlobal('retryAttempts')(Number.isNaN(parsed) ? 0 : Math.max(0, Math.min(3, parsed)))
            },
            'aria-label': t.retryAttempts,
          }),
          h('span', { className: styles.hint, style: S.hint }, t.retryAttemptsHint),
        ),
        h(
          'label',
          { className: styles.field, style: { ...S.field, flex: '1 1 200px' } },
          h('span', { className: styles.label, style: S.label }, t.retryBackoffBaseMs),
          h('input', {
            className: styles.input,
            style: S.input,
            type: 'number',
            min: 0,
            max: 5000,
            step: 50,
            value: globalRetryBackoffBaseMs,
            onChange: (event: any) => {
              const parsed = Number.parseInt(event.target.value, 10)
              bindGlobal('retryBackoffBaseMs')(Number.isNaN(parsed) ? 200 : Math.max(0, parsed))
            },
            'aria-label': t.retryBackoffBaseMs,
          }),
          h('span', { className: styles.hint, style: S.hint }, t.retryBackoffBaseMsHint),
        ),
      ),
    ),
  ],
  })

  const routeStateOf = (row: ProviderRow): 'proxied' | 'direct' | 'rejected' => {
    const route = view({ ...configured[row.id], ...draft[row.id] })
    const recorded = problems[row.id]
    const state = cardEndpoint(route)
    const problemText = recorded !== undefined
      ? recorded
      : route.enabled
        ? cardProblemText(state)
        : undefined
    if (route.enabled && problemText !== undefined) return 'rejected'
    if (route.enabled) return 'proxied'
    return 'direct'
  }

  const query = filter.trim().toLowerCase()
  const matchedKeywordRows =
    query.length === 0
      ? rows
      : rows.filter(row => `${row.id} ${row.name}`.toLowerCase().includes(query))

  const countActive = matchedKeywordRows.filter(r => routeStateOf(r) === 'proxied').length
  const countDirect = matchedKeywordRows.filter(r => routeStateOf(r) === 'direct').length
  const countRejected = matchedKeywordRows.filter(r => routeStateOf(r) === 'rejected').length
  const batchIds = matchedKeywordRows.filter(r => routeStateOf(r) === 'proxied').map(r => r.id)

  const shown = matchedKeywordRows.filter(row => {
    if (statusFilter === 'all') return true
    return routeStateOf(row) === statusFilter
  })

  /**
   * The list toolbar: status chips, search, bulk test and the view switch.
   *
   * All four act on the SAME list, so they live in one bordered block directly
   * above it. They used to be two loose rows placed after every page-level
   * panel, which put the controls four blocks away from what they control.
   */
  const listToolbar =
    rows.length === 0
      ? null
      : h(
          'div',
          { style: S.toolbar, key: 'list-toolbar' },
          h(
            'div',
            { className: styles.chipRow, style: S.chipRow, key: 'status-chips' },
            ([
              { id: 'all', label: `${t.filterStatusAll} (${matchedKeywordRows.length})` },
              { id: 'proxied', label: `${t.filterStatusProxied} (${countActive})` },
              { id: 'direct', label: `${t.filterStatusDirect} (${countDirect})` },
              { id: 'rejected', label: `${t.filterStatusRejected} (${countRejected})` },
            ] as const).map(({ id, label }) =>
              h(
                'button',
                {
                  key: id,
                  type: 'button',
                  className: statusFilter === id ? styles.chipActive : styles.chip,
                  style: {
                    ...S.chip,
                    ...(statusFilter === id ? S.chipActive : {}),
                  },
                  // Selection is a STATE, not a decoration: `aria-pressed`
                  // makes exactly one chip self-describing to assistive tech,
                  // and it is what the regression test reads instead of
                  // trusting a colour.
                  'aria-pressed': statusFilter === id,
                  onClick: () => {
                    setStatusFilter(id)
                    writeViewPrefs({ statusFilter: id })
                  },
                },
                label,
              ),
            ),
          ),
          h(
            'div',
            { className: styles.toolbarRow, style: S.toolbarRow, key: 'list-actions' },
            h('input', {
              className: styles.input,
              style: { ...S.input, flex: '1 1 180px', minWidth: '0' },
              placeholder: t.filterPlaceholder,
              'aria-label': t.filterLabel,
              value: filter,
              onChange: (event: any) => setFilter(event.target.value),
            }),
            h(
              'button',
              {
                className: styles.testButton,
                style: { ...S.testButton, flex: 'none', whiteSpace: 'nowrap' },
                type: 'button',
                'aria-label': t.batchTest,
                disabled: batchIds.length === 0 || batchProgress !== null,
                onClick: runBatchTest,
              },
              batchProgress !== null
                ? `${t.batchTesting} (${batchProgress.done}/${batchProgress.total})`
                : `${t.batchTest} (${batchIds.length})`,
            ),
            h(
              'button',
              {
                className: styles.testButton,
                style: { ...S.testButton, flex: 'none', whiteSpace: 'nowrap' },
                type: 'button',
                'aria-label': viewMode === 'card' ? t.switchToCompact : t.switchToCard,
                'aria-pressed': viewMode === 'compact',
                onClick: () =>
                  setViewMode((m: 'card' | 'compact') => {
                    const next = m === 'card' ? 'compact' : 'card'
                    // Written where the STATE changes, not in an effect: the
                    // map callback sees the same `next` the state receives, so
                    // storage can never disagree with what is on screen.
                    writeViewPrefs({ viewMode: next })
                    return next
                  }),
              },
              viewMode === 'card' ? t.viewCompact : t.viewCard,
            ),
          ),
        )

  // The empty slot answers three different questions: still loading, the read
  // failed, or truly nothing to show. Only the last is the empty message.
  // With saved cards present, a failed first read is reported above them instead.
  const catalogueStatus = rows.length === 0
    ? state.pending
      ? { text: t.catalogueLoading, error: false }
      : state.error !== undefined
        ? { text: `${t.catalogueError}${state.error}`, error: true }
        : undefined
    : undefined
  const catalogueNotice =
    state.error !== undefined && rows.length > 0
      ? h(
          'p',
          { key: 'catalogue-error', style: S.inheritWarning },
          `${t.catalogueStale}${state.error}`,
        )
      : null

  const missingCards = visibleMissing.map(id =>
    h(
      'section',
      {
        key: `missing:${id}`,
        'data-missing-provider': id,
        'data-provider': id,
        className: styles.missingProviderCard,
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          padding: '10px',
          border: '1px dashed var(--dsw-alias-separator-secondary, rgba(128, 128, 128, 0.35))',
          borderRadius: '8px',
          color: 'var(--dsw-alias-label-secondary)',
        },
      },
      h('strong', null, `${t.missingProviderTitle}：${id}`),
      h('span', { style: S.hint }, t.missingProviderHint),
      h(
        'div',
        { style: { display: 'flex', gap: '6px' } },
        h(
          'button',
          {
            type: 'button',
            className: styles.testButton,
            style: S.testButton,
            onClick: () => setDismissedMissing((current: Record<string, boolean>) => ({ ...current, [id]: true })),
          },
          t.close,
        ),
        h(
          'button',
          {
            type: 'button',
            className: styles.testButton,
            style: S.testButton,
            onClick: () => deleteMissingProvider(id),
          },
          t.missingDelete,
        ),
      ),
    ),
  )

  // ALWAYS an array: a single element is not iterable, and spreading one threw
  // "Spread syntax requires ...iterable[Symbol.iterator]" on an empty list.
  const body: unknown[] = shown.length === 0
    ? [
        h(
          'p',
          {
            className: styles.empty,
            key: 'empty',
            style: {
              margin: '0',
              padding: '16px',
              border: '1px dashed var(--dsw-alias-border-l1)',
              borderRadius: '8px',
              fontSize: '12px',
              textAlign: 'center',
              color: catalogueStatus?.error === true
                ? 'var(--dsw-alias-state-error-primary, #f85149)'
                : 'var(--dsw-alias-state-idle-primary)',
              ...(catalogueStatus?.error === true ? { fontWeight: '500' } : {}),
            },
          },
          catalogueStatus?.text ?? (query.length > 0 ? t.noMatch : t.empty),
        ),
      ]
    : shown.map(row => {
        // The MERGED value, so a just-typed value shows immediately.
        const route = view({ ...configured[row.id], ...draft[row.id] })
        // The endpoint controls are editable whether or not the route is on: the
        // point of the self-check below is to verify a setting BEFORE switching
        // it on, which is impossible if the fields can only be typed into while
        // traffic is already flowing through them. `enabled` gates routing only.
        // The line exists only once a route has actually carried a request, so an
        // ENABLED route with no record yet says so — otherwise a missing line is
        // indistinguishable from the feature not existing. A disabled route stays
        // silent: it cannot have a record, and saying so on every off card is noise.
        const lastText = lastUseText(row.id) ?? (route.enabled ? t.noRecord : undefined)
        const result = tests[row.id]
        // Rule entries that can never match: flagged under the input instead of
        // failing silently — a dead `onlyHosts` entry means fail-closed sends
        // the traffic DIRECT while the user believes it is proxied.
        const onlyDead = deadRuleEntries(route.onlyHosts)
        const bypassDead = deadRuleEntries(route.bypassHosts)
        // Entries 1.2.0 reads differently than 1.1.x did (a trailing or doubled
        // dot, a repeated `*.`). They DO match now, so they are not dead — but a
        // silent change of meaning is the very thing this release exists to stop,
        // so the field says how each one was read.
        const ruleHintOf = (hint: string, dead: string[], raw: string): [string, boolean] => {
          if (dead.length > 0) return [`${t.ruleDeadHint}${dead.join('、')}`, true]
          const reinterpreted = reinterpretedRuleEntries(raw)
          if (reinterpreted.length > 0) {
            return [`${t.ruleReinterpretedHint}${reinterpreted.join('、')}`, false]
          }
          return [hint, false]
        }
        const [onlyHostsHint, onlyHostsHintError] = ruleHintOf(
          t.onlyHostsHint,
          onlyDead,
          route.onlyHosts,
        )
        const [bypassHostsHint, bypassHostsHintError] = ruleHintOf(
          t.bypassHostsHint,
          bypassDead,
          route.bypassHosts,
        )
        const hostTemplate = providerHostTemplate(row.id)
        const useDefault = route.useDefault === true
        const boundProfile = route.profileId.trim()
        const endpointState = cardEndpoint(route)
        // Whether this card has an endpoint worth checking: an inheriting card
        // depends on the shared default being configured, an own-endpoint card on
        // its host and port being complete. Mirrors the Host's own build gate.
        const endpointStored = endpointState.complete
        const showTest = route.enabled || endpointStored
        // The Host's recorded problem is authoritative (it also covers dispatcher
        // construction); until the next catalogue poll, the shared predicate can
        // already prove the common endpoint mistakes. An unused route is never
        // "rejected" — it has not asked for anything yet.
        const problemText = ((): string | undefined => {
          const recorded = problems[row.id]
          if (recorded !== undefined) return recorded
          return route.enabled ? cardProblemText(endpointState) : undefined
        })()
        const rejected = route.enabled && problemText !== undefined
        // Built once and either rendered (this route carries its own address) or
        // replaced by a one-line note (it inherits the shared default), so a card
        // can never show an input that does not apply to it.
        const endpointFields = [
          field(
            t.protocol,
            h(
              'select',
              {
                className: styles.input,
                style: S.input,
                value: route.protocol,
                onChange: (event: any) => bind(row.id, 'protocol')(event.target.value),
              },
              ...PROTOCOLS.map(protocol =>
                h('option', { key: protocol, value: protocol }, protocol.toUpperCase()),
              ),
            ),
            route.protocol === 'socks5' ? t.socks5Hint : undefined,
          ),
          field(
            t.host,
            h('input', {
              className: styles.input,
              style: S.input,
              placeholder: '127.0.0.1',
              value: route.host,
              onChange: (event: any) => bind(row.id, 'host')(event.target.value),
              // A pasted full proxy URL fills every transport field at once.
              onPaste: onProxyUrlPaste(parts => applyCardUrl(row.id, parts)),
            }),
            t.hostHint,
          ),
          field(
            t.port,
            h('input', {
              className: styles.input,
              style: S.input,
              type: 'number',
              min: 1,
              max: 65535,
              placeholder: '7890',
              value: route.port === 0 ? '' : String(route.port),
              onChange: (event: any) => {
                const parsed = Number.parseInt(event.target.value, 10)
                bind(row.id, 'port')(Number.isNaN(parsed) ? 0 : parsed)
              },
            }),
          ),
          field(
            t.username,
            h('input', {
              className: styles.input,
              style: S.input,
              autoComplete: 'off',
              value: route.username,
              onChange: (event: any) => bind(row.id, 'username')(event.target.value),
            }),
          ),
          // Every transport accepts a password: SOCKS5 hands it to
          // Socks5ProxyAgent as an option, HTTP/HTTPS embed it in the proxy URL
          // userinfo (undici turns that into Proxy-Authorization). It is stored on
          // the route, so it lands in the settings file with the rest of the
          // config; the diagnostics only ever surface a credential-free origin.
          field(
            t.password,
            h(
              'div',
              { style: S.passwordControl },
              h('input', {
                className: styles.input,
                style: { ...S.input, paddingRight: '36px' },
                type: passwordVisible[row.id] === true ? 'text' : 'password',
                autoComplete: 'off',
                value: route.password,
                onChange: (event: any) => bind(row.id, 'password')(event.target.value),
              }),
              passwordToggle(passwordVisible[row.id] === true, () => togglePassword(row.id)),
            ),
            route.protocol === 'socks5' ? t.passwordHint : t.passwordHintProxy,
            false,
            true,
          ),
        ]
        // The pill describes the ROUTE, never provider availability: a saved
        // route can outlive the Host directory, and whether that directory lists
        // it must not make the proxy switch read as "offline" or "proxied".
        //
        // Under the emergency bypass the route is still CONFIGURED but nothing
        // crosses the proxy, so "proxied" would be a lie the user acts on: the
        // pill says bypassed instead, which is also what the self-check reports
        // (`viaProxy: false`) now that the Host builds the table with `bypassAll`.
        const pill = rejected
          ? { className: styles.pillRejected, style: { ...S.pill, ...S.pillRejected }, text: t.rejected }
          : route.enabled && globalBypassAll
            ? {
                className: styles.pillOff,
                style: { ...S.pill, ...S.pillBypass },
                // `bypassedDirect` already said exactly this in both languages and
                // was never wired to anything; reusing it keeps one wording.
                text: t.bypassedDirect,
              }
            : route.enabled
              ? { className: styles.pillOn, style: { ...S.pill, ...S.pillOn }, text: t.on }
              : { className: styles.pillLive, style: { ...S.pill, ...S.pillLive }, text: t.off }
        const cardSection = h(
          'section',
          {
            className: rejected ? styles.cardRejected : route.enabled ? styles.cardActive : styles.card,
            style: rejected
              ? { ...S.card, ...S.cardRejected }
              : route.enabled
                ? { ...S.card, ...S.cardActive }
                : S.card,
            key: row.id,
          },
          h(
            'header',
            { className: styles.cardHead, style: S.head },
            h(
              'div',
              { className: styles.cardTitles, style: S.titles },
              h('span', { className: styles.name, style: S.name }, row.name),
              h('span', { className: styles.id, style: S.id }, row.id),
              // N24: the reserved search card says which chain its next call
              // takes; the strategy may have moved search traffic off this card.
              RESERVED_PROVIDER_IDS.has(row.id)
                ? h(
                    'span',
                    {
                      className: styles.searchBadge,
                      style: {
                        ...S.searchBadge,
                        ...(searchTraffic.plan === 'blocked' ? S.inheritWarning : {}),
                      },
                      key: `${row.id}:search-badge`,
                    },
                    `${t.trafficSearchTag} ${searchBadgeText}`,
                  )
                : null,
              // A disabled route can never have hits, so "0" there would only add
              // noise; the count shows once the route is on (or has counted).
              route.enabled || (hits[row.id] ?? 0) > 0
                ? h(
                    'span',
                    { style: S.hits },
                    `${t.hitCountPrefix}${hits[row.id] ?? 0}${t.hitCountSuffix}`,
                  )
                : null,
              lastUse[row.id]?.failoverProfileId
                ? h(
                    'span',
                    {
                      className: styles.searchBadge,
                      style: {
                        ...S.searchBadge,
                        color: 'var(--dsw-alias-state-warning-primary, #d29922)',
                        borderColor: 'var(--dsw-alias-state-warning-border, rgba(210, 153, 34, 0.4))',
                        backgroundColor: 'var(--dsw-alias-state-warning-subtle, rgba(210, 153, 34, 0.12))',
                      },
                      key: `${row.id}:failover-badge`,
                    },
                    typeof t.standbyTakingOverBadge === 'function'
                      ? t.standbyTakingOverBadge(lastUse[row.id]!.failoverProfileId)
                      : `${lastUse[row.id]!.failoverProfileId}（备用接管中）`,
                  )
                : null,
              heartbeatBadge(row.id, route.enabled),
              globalHeartbeatEnabled && route.enabled && heartbeat[row.id]?.status === 'unreachable'
                ? h(
                    'span',
                    { style: { ...S.hits, color: 'var(--dsw-alias-state-warning-primary, #d29922)' } },
                    heartbeat[row.id]?.lastSuccessAt
                      ? `${t.lastSuccessPrefix}${relativeTime(heartbeat[row.id]!.lastSuccessAt!, t)}`
                      : t.neverConnected,
                  )
                : heartbeatProbeHint(row.id, route.enabled),
              // The last-use line. A failure takes the error colour, same rule as
              // a failed self-check: it is an answer, not decoration.
              lastText === undefined
                ? null
                : h(
                    'span',
                    {
                      style: {
                        ...S.hits,
                        ...(lastUse[row.id]?.failoverProfileId !== undefined ? S.fallbackWarning : lastUse[row.id]?.fallback === true ? S.fallbackWarning : lastUse[row.id]?.ok === false ? S.inheritWarning : {}),
                      },
                    },
                    lastText,
                  ),
            ),
            h('span', { className: pill.className, style: pill.style }, pill.text),
          ),
          // README promise: while the emergency bypass is on, EVERY card head says
          // so. The dashboard banner explains the mode; this one answers the
          // question a user actually asks while looking at one provider — "is
          // THIS card going through its proxy right now?"
          globalBypassAll && route.enabled
            ? h(
                'div',
                {
                  className: styles.bypassAlertBanner,
                  style: { ...S.bypassAlertBanner, ...S.cardBypassBanner },
                  role: 'alert',
                  key: `${row.id}:bypass`,
                },
                `${t.bypassCardBannerTitle} ${t.bypassCardBannerText}`,
              )
            : null,
          // The two route-level controls, on ONE row and in ONE shape: each is
          // a label over its control. They were a bare `label` (checkbox) next to
          // a two-column `field` (picker), so the card's own row looked like two
          // unrelated widgets stacked.
          h(
            'div',
            { className: styles.controlRow, style: S.controlRow, key: `${row.id}:controls` },
            h(
              'label',
              { style: S.controlCell },
              h('span', { className: styles.label, style: S.label }, t.enableLabel),
              h(
                'span',
                { className: styles.toggle, style: { ...S.toggle, paddingTop: '0' } },
                h('input', {
                  type: 'checkbox',
                  checked: route.enabled,
                  onChange: (event: any) =>
                    bind(row.id, 'enabled')(event.target.checked === true),
                }),
                h('span', { style: { fontSize: '12px' } }, t.useProxy),
              ),
            ),
            // Which endpoint this card takes.
            //
            // Always a picker, never a checkbox: the decision has three possible
            // shapes (own fields / the built-in default / a named preset), and a
            // checkbox can only express the first two. Every option carries the
            // address it will use, because "预设: 香港专线" alone does not tell a
            // user which port it points at.
            h(
              'label',
              { style: S.controlCell, key: `${row.id}:profile` },
              h('span', { className: styles.label, style: S.label }, t.profileBinding),
              h(
                'select',
                {
                  className: styles.input,
                  style: S.input,
                  value: boundProfile.length > 0 ? boundProfile : useDefault ? DEFAULT_PROFILE_BINDING : '',
                  onChange: (event: any) => {
                    const value = String(event.target.value)
                    // Every branch writes BOTH binding fields.
                    //
                    // `profileId` wins over `useDefault` when both are present,
                    // so clearing one in the draft while persisting the other
                    // left the disk holding the OLD preset id: picking "default
                    // preset" then still routed through the previous preset, and
                    // picking "custom fields" still routed through a preset.
                    // Two drafts + one write is the only shape with no such
                    // half-applied window.
                    bindRouteProfile(row.id)(value)
                  },
                },
                h('option', { key: 'own', value: '' }, t.profileBindingOwn),
                h(
                  'option',
                  { key: 'default', value: DEFAULT_PROFILE_BINDING },
                  `${t.profileBindingPrefix}${DEFAULT_PROFILE_LABEL.replace(
                    ' (Default)',
                    '',
                  )} (${endpointAddress(defaultView)})`,
                ),
                ...profileEntries.map(entry =>
                  h(
                    'option',
                    { key: entry.name, value: entry.name },
                    `${t.profileBindingPrefix}${entry.name} (${endpointAddress(entry.value)})`,
                  ),
                ),
                // A route may still point at a preset that was deleted while this
                // page was open. Without an option for it the select would render
                // blank, which reads as "no choice made".
                boundProfile.length > 0 && !profileEntries.some(entry => entry.name === boundProfile)
                  ? h(
                      'option',
                      { key: `missing:${boundProfile}`, value: boundProfile },
                      `${t.profileBindingPrefix}${boundProfile}${t.profileMissingOption}`,
                    )
                  : null,
              ),
            ),
          ),
          problemText !== undefined
            ? h('p', { key: `${row.id}:problem`, style: S.inheritWarning, role: 'alert' }, problemText)
            : boundProfile.length > 0
              ? h(
                  'p',
                  { key: `${row.id}:profile-note`, style: S.inheritNote },
                  `${t.inheritingProfile}${boundProfile}：${endpointSummary(endpointState.endpoint ?? {})}`,
                )
              : useDefault
              ? h(
                  'p',
                  { key: `${row.id}:inherit`, style: S.inheritNote },
                  `${t.inheritingDefault}${defaultOrigin}`,
                )
              : null,
          boundProfile.length > 0 || useDefault || profileEntries.length === 0
            ? failoverNote(route)
            : null,
          ...(useDefault || boundProfile.length > 0
            ? []
            : [
                h(
                  'div',
                  { style: S.testRow, key: `${row.id}:quick-import` },
                  quickImportSelect(`${row.id}:quick-import`, parts => applyCardUrl(row.id, parts)),
                ),
                h('div', { className: styles.formGrid, style: S.formGrid, key: `${row.id}:form-grid` }, ...endpointFields),
                route.protocol === 'socks5'
                  ? socks5TlsControls(
                      row.id,
                      route.proxyTls,
                      route.proxyTlsRejectUnauthorized,
                      enabled => bind(row.id, 'proxyTls')(enabled),
                      insecure => bind(row.id, 'proxyTlsRejectUnauthorized')(!insecure),
                    )
                  : null,
                profileEntries.length > 0
                  ? failoverControls(
                      row.id,
                      route.enableProxyFailover,
                      route.backupProfileIds,
                      profileEntries.map(e => e.name),
                      enabled => bind(row.id, 'enableProxyFailover')(enabled),
                      ids => bind(row.id, 'backupProfileIds')(ids),
                      failoverProfileProblem,
                    )
                  : null,
              ]),
          // The self-check is offered whenever there is something to check: an
          // enabled route (the Host's table carries it, and a rejected one still
          // reports WHY), or a disabled one whose endpoint is already complete —
          // the Host builds that one for the check alone. A disabled route with
          // no endpoint has nothing to test and would only answer "not enabled".
          showTest
            ? h(
                'div',
                { style: S.testRow, key: `${row.id}:test` },
                // A check on a route that is still off is a trial run, and it says
                // so — otherwise the result reads as though the route were live.
                route.enabled ? null : h('span', { style: S.testResult }, t.testDisabledNote),
                h(
                  'button',
                  {
                    className: styles.testButton,
                    style: S.testButton,
                    type: 'button',
                    'aria-label': `${t.testButton} ${row.name || row.id}`,
                    disabled: result?.pending === true,
                    onClick: () => runTest(row.id),
                  },
                  result?.pending === true ? t.testRunning : t.testButton,
                ),
                result?.pending === false
                  ? h(
                      'div',
                      { style: S.testResult },
                      result.ok === true
                        ? [
                            // The band colour belongs to the LATENCY alone. The
                            // status sits beside it in the plain label colour:
                            // colouring the whole line made a successful check
                            // over 1500 ms read as a failure.
                            h(
                              'span',
                              { key: 'lat', style: { color: latencyColor(result.ms) } },
                              `✓ ${typeof result.ms === 'number' ? result.ms : '—'} ms`,
                            ),
                            typeof result.status === 'number'
                              ? h(
                                  'span',
                                  { key: 'status' },
                                  `HTTP ${result.status}`,
                                )
                              : null,
                            result.ip === undefined
                              ? null
                              : h(
                                  'span',
                                  { key: 'ip', style: { display: 'inline-flex', alignItems: 'center', gap: '3px' } },
                                  `${t.exitIpLabel}${result.ip}`,
                                  copyButton(`${row.id}:ip`, result.ip, t.copy),
                                ),
                            result.direct === true
                              ? h('span', { key: 'direct' }, t.directLabel)
                              : null,
                            result.cached === true
                              ? h('span', { key: 'cached' }, t.cachedLabel)
                              : null,
                            result.target === undefined
                              ? null
                              : h(
                                  'span',
                                  {
                                    key: 'target',
                                    style: {
                                      flexBasis: '100%',
                                      fontSize: '11px',
                                      color: 'var(--dsw-alias-label-secondary)',
                                      wordBreak: 'break-all',
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '3px',
                                    },
                                  },
                                  `${t.testTargetLabel}${result.target}${targetSourceSuffix(result, t)}`,
                                  copyButton(`${row.id}:target`, result.target, t.copy),
                                ),
                          ]
                        : [
                            h(
                              'span',
                              { key: 'err', style: { ...S.testFailure, display: 'inline-flex', alignItems: 'center', gap: '3px' } },
                              `✗ ${result.error}`,
                              copyButton(`${row.id}:err`, String(result.error), t.copy),
                            ),
                            typeof result.status === 'number'
                              ? h('span', { key: 'status' }, `HTTP ${result.status}`)
                              : null,
                            result.target === undefined
                              ? null
                              : h(
                                  'span',
                                  {
                                    key: 'target',
                                    style: {
                                      flexBasis: '100%',
                                      fontSize: '11px',
                                      color: 'var(--dsw-alias-label-secondary)',
                                      wordBreak: 'break-all',
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '3px',
                                    },
                                  },
                                  `${t.testTargetLabel}${result.target}${targetSourceSuffix(result, t)}`,
                                  copyButton(`${row.id}:target`, result.target, t.copy),
                                ),
                          ],
                    )
                  : null,
                // Promote this card's endpoint to the shared default. Offered only
                // when the card carries its OWN endpoint: an inheriting card would
                // just be copying the default onto itself.
                endpointStored && !useDefault && boundProfile.length === 0
                  ? h(
                      'button',
                      {
                        className: styles.testButton,
                        style: S.testButton,
                        type: 'button',
                        onClick: () => promoteToDefault(row.id),
                      },
                      t.setAsDefault,
                    )
                  : null,
              )
            : null,
          // Target-host rules, collapsed so the common case stays one short card.
          h(
            'details',
            { style: S.advanced, key: `${row.id}:rules` },
            h('summary', { style: S.advancedSummary }, t.advanced),
            field(
              t.onlyHosts,
              h('input', {
                className: styles.input,
                style: S.input,
                placeholder: 'api.example.com',
                value: route.onlyHosts,
                onChange: (event: any) => bind(row.id, 'onlyHosts')(event.target.value),
              }),
              onlyHostsHint,
              onlyHostsHintError,
            ),
            // The official-upstream pill. Offered only for a provider whose id
            // maps to a known template: a button that guessed a hostname for an
            // arbitrary relay would be worse than no button at all.
            hostTemplate === undefined
              ? null
              : h(
                  'div',
                  { style: S.chipRow, key: `${row.id}:host-template` },
                  h(
                    'button',
                    {
                      className: styles.chip,
                      style: S.chip,
                      type: 'button',
                      title: hostTemplate.hosts,
                      onClick: () =>
                        bind(row.id, 'onlyHosts')(
                          appendHostRules(route.onlyHosts, hostTemplate.hosts),
                        ),
                    },
                    `${t.loadHostTemplate}${hostTemplate.label}: ${hostTemplate.hosts}`,
                  ),
                ),
            field(
              t.bypassHosts,
              h('input', {
                className: styles.input,
                style: S.input,
                placeholder: 'localhost',
                value: route.bypassHosts,
                onChange: (event: any) => bind(row.id, 'bypassHosts')(event.target.value),
              }),
              bypassHostsHint,
              bypassHostsHintError,
            ),
            // The self-check target: empty uses the top-level testUrl, set makes
            // this card's Test request this URL — a real upstream proves the whole
            // path, not just the proxy hop.
            field(
              t.testTarget,
              h('input', {
                className: styles.input,
                style: S.input,
                placeholder: 'https://api.example.com',
                value: route.testTarget,
                onChange: (event: any) => bind(row.id, 'testTarget')(event.target.value),
              }),
              t.testTargetHint,
            ),
          ),
        )

        const isExpanded = expandedCards[row.id] === true
        /**
         * The endpoint line for the compact row, in the same words the card
         * uses: which source it came from, then the resolved address.
         */
        const failoverProfileId = lastUse[row.id]?.failoverProfileId
        const activeTakeover = typeof failoverProfileId === 'string' && failoverProfileId.length > 0
        const compactFailover = effectiveFailoverOf(route)
        let endpointText =
          endpointState.missingProfile !== undefined
            ? `${t.profileBindingPrefix}${endpointState.missingProfile}${t.profileMissingOption}`
            : boundProfile.length > 0
              ? `${t.profileBindingPrefix}${boundProfile}: ${endpointSummary(endpointState.endpoint ?? {})}`
              : useDefault
                ? `${t.useDefault}: ${defaultOrigin}`
                // Lower-case, matching the resolved-endpoint wording above so the
                // same address never appears in two spellings on one page.
                : `${route.protocol === 'socks5' && route.proxyTls ? 'socks5s' : route.protocol}://${route.host || '—'}:${route.port || '—'}`
        if (activeTakeover) {
          const primaryName = boundProfile.length > 0 ? boundProfile : (useDefault ? (isZh ? '默认' : 'Default') : (row.name || row.id))
          endpointText = typeof t.failoverStandbyTakingOver === 'function'
            ? t.failoverStandbyTakingOver(primaryName, failoverProfileId)
            : `${primaryName}（主） / ${failoverProfileId}（备用接管中）`
        }
        const compactRowElement = h(
          'section',
          {
            className: rejected ? styles.compactRowRejected : route.enabled ? styles.compactRowActive : styles.compactRow,
            style: rejected
              ? { ...S.compactRow, ...S.compactRowRejected }
              : route.enabled
                ? { ...S.compactRow, ...S.compactRowActive }
                : S.compactRow,
            key: `compact:${row.id}`,
          },
          // Row 1 — who this is and which proxy actually carries it. The
          // endpoint shown is the RESOLVED one, so a preset-bound row never
          // claims an address it will not use.
          h(
            'div',
            { style: S.compactLine, key: `compact:${row.id}:info` },
            h('span', { className: styles.name, style: { ...S.name, maxWidth: '160px' } }, row.name),
            h('span', { className: styles.id, style: S.id }, row.id),
            RESERVED_PROVIDER_IDS.has(row.id)
              ? h(
                  'span',
                  {
                    className: styles.searchBadge,
                    style: {
                      ...S.searchBadge,
                      ...(searchTraffic.plan === 'blocked' ? S.inheritWarning : {}),
                    },
                    key: `compact:${row.id}:search-badge`,
                  },
                  `${t.trafficSearchTag} ${searchBadgeText}`,
                )
              : null,
            h(
              'span',
              {
                style: {
                  ...S.compactEndpoint,
                  ...(endpointState.missingProfile !== undefined || endpointState.why !== undefined
                    ? { color: 'var(--dsw-alias-state-error-primary, #f85149)' }
                    : {}),
                },
                title: endpointText,
              },
              endpointText,
            ),
            compactFailover.resolved.enabled &&
            (compactFailover.valid.length === 0 || compactFailover.skipped.length > 0)
              ? h(
                  'span',
                  {
                    className: styles.heartbeatWarningBadge,
                    style: S.heartbeatWarningBadge,
                    key: `compact:${row.id}:failover-warning`,
                  },
                  t.failoverNeedsAttention,
                )
              : null,
            heartbeatBadge(row.id, route.enabled),
            heartbeatProbeHint(row.id, route.enabled),
            lastText === undefined
              ? null
              : h(
                  'span',
                  {
                    style: {
                      ...S.compactEndpoint,
                      ...(lastUse[row.id]?.failoverProfileId !== undefined ? S.fallbackWarning : lastUse[row.id]?.fallback === true ? S.fallbackWarning : lastUse[row.id]?.ok === false ? S.inheritWarning : {}),
                    },
                  },
                  lastText,
                ),
          ),
          // Row 2 — everything actionable, including the endpoint source. The
          // source picker lives here rather than in row 1 because it is a
          // CONTROL: putting it among the read-only facts made the row look
          // uniform while one element was silently editable.
          h(
            'div',
            { style: S.compactActions, key: `compact:${row.id}:actions` },
            h(
              'label',
              {
                style: { display: 'inline-flex', alignItems: 'center', gap: '6px', flex: 'none' },
              },
              h('input', {
                type: 'checkbox',
                checked: route.enabled,
                onChange: (event: any) => bind(row.id, 'enabled')(event.target.checked === true),
              }),
              h('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' } }, t.useProxy),
            ),
            h(
              'select',
              {
                className: styles.input,
                style: { ...S.input, flex: '0 1 190px', minWidth: '120px', padding: '3px 6px' },
                'aria-label': t.profileBinding,
                value: boundProfile.length > 0 ? boundProfile : useDefault ? DEFAULT_PROFILE_BINDING : '',
                onChange: (event: any) => bindRouteProfile(row.id)(String(event.target.value)),
              },
              h('option', { key: 'own', value: '' }, t.profileBindingOwn),
              h(
                'option',
                { key: 'default', value: DEFAULT_PROFILE_BINDING },
                `${t.profileBindingPrefix}${DEFAULT_PROFILE_LABEL.replace(' (Default)', '')} (${endpointAddress(defaultView)})`,
              ),
              ...profileEntries.map(entry =>
                h(
                  'option',
                  { key: entry.name, value: entry.name },
                  `${t.profileBindingPrefix}${entry.name} (${endpointAddress(entry.value)})`,
                ),
              ),
              boundProfile.length > 0 && !profileEntries.some(entry => entry.name === boundProfile)
                ? h(
                    'option',
                    { key: `missing:${boundProfile}`, value: boundProfile },
                    `${t.profileBindingPrefix}${boundProfile}${t.profileMissingOption}`,
                  )
                : null,
            ),
            h('span', { className: pill.className, style: pill.style }, pill.text),
            showTest
              ? h(
                  'button',
                  {
                    className: styles.testButton,
                    style: { ...S.testButton, padding: '3px 8px', fontSize: '11px' },
                    type: 'button',
                    'aria-label': `${t.testButton} ${row.name || row.id}`,
                    disabled: result?.pending === true,
                    onClick: () => runTest(row.id),
                  },
                  result?.pending === true ? t.testRunning : t.testButton,
                )
              : null,
            h(
              'button',
              {
                className: styles.testButton,
                style: { ...S.testButton, padding: '3px 8px', fontSize: '11px' },
                type: 'button',
                onClick: () => setExpandedCards((curr: any) => ({ ...curr, [row.id]: !curr[row.id] })),
              },
              isExpanded ? t.collapseDetails : t.expandDetails,
            ),
          ),
          // Row 3 — the self-check outcome, on its OWN line.
          //
          // Kept out of the control line so a running or failing check can never
          // shift the picker or the buttons under the cursor, and so a long
          // failure message has the full width instead of being squeezed
          // between two controls. It appears only when there is something to
          // report: an always-present empty row is just extra height.
          result === undefined || result.ok === undefined
            ? null
            : h(
                'div',
                { style: S.compactResultLine, key: `compact:${row.id}:result` },
                result.pending === true
                  ? h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, t.testRunning)
                  : result.ok === true
                    ? [
                        h(
                          'span',
                          { key: 'lat', style: { color: latencyColor(result.ms), fontWeight: '500' } },
                          `✓ ${result.ms ?? '—'} ms`,
                        ),
                        typeof result.status === 'number'
                          ? h('span', { key: 'status' }, `HTTP ${result.status}`)
                          : null,
                        result.ip === undefined
                          ? null
                          : h(
                              'span',
                              { key: 'ip', style: { display: 'inline-flex', alignItems: 'center', gap: '3px' } },
                              `${t.exitIpLabel}${result.ip}`,
                              copyButton(`${row.id}:compact:ip`, String(result.ip), t.copy),
                            ),
                        result.direct === true ? h('span', { key: 'direct' }, t.directLabel) : null,
                        result.cached === true ? h('span', { key: 'cached' }, t.cachedLabel) : null,
                      ]
                    : [
                        h(
                          'span',
                          {
                            key: 'err',
                            style: { ...S.testFailure, display: 'inline-flex', alignItems: 'center', gap: '3px' },
                          },
                          `✗ ${result.error}`,
                          copyButton(`${row.id}:compact:err`, String(result.error), t.copy),
                        ),
                        typeof result.status === 'number'
                          ? h('span', { key: 'status' }, `HTTP ${result.status}`)
                          : null,
                      ],
              ),
        )

        if (viewMode === 'compact') {
          return isExpanded
            ? h('div', { key: `compact-wrap:${row.id}` }, compactRowElement, cardSection)
            : compactRowElement
        }
        return cardSection
      })
  body.unshift(...missingCards)

  const effectiveConfigured = Object.fromEntries(
    rows.map(row => [row.id, view({ ...configured[row.id], ...draft[row.id] })]),
  )
  const effectiveProblems: Record<string, string | undefined> = { ...problems }
  for (const row of rows) {
    const route = effectiveConfigured[row.id]
    if (route?.enabled && !effectiveProblems[row.id]) {
      const state = cardEndpoint(route)
      const err = cardProblemText(state)
      if (err) effectiveProblems[row.id] = err
    }
  }
  const coverage = calculateCoverage(rows, effectiveConfigured, effectiveProblems, isZh)
  // Heartbeat is strictly opt-in. Turning it off stops the probes but deliberately
  // keeps the recorded history, so without this gate the red banner and badges would
  // outlive the toggle forever, rendered from a stale snapshot. Only render alerts
  // while the global switch is on.
  const unreachable = globalHeartbeatEnabled
    ? countUnreachableProviders(rows, effectiveConfigured, heartbeat)
    : { count: 0, unreachableIds: [] as string[] }
  const hasUnreachable = unreachable.count > 0
  const failoverRows = globalBypassAll
    ? []
    : rows.filter(
        row =>
          effectiveConfigured[row.id]?.enabled === true &&
          effectiveProblems[row.id] === undefined &&
          typeof lastUse[row.id]?.failoverProfileId === 'string' &&
          lastUse[row.id]!.failoverProfileId!.length > 0,
      )
  const metrics = calculateObservabilityMetrics({ isZh, lastUse, tests, heartbeat })
  const successRate = metrics
  const avgLatency = metrics
  const totalHits = calculateTotalHits(hits)
  // N24: the same forwarded-request total, classified. The two halves add up to
  // `totalHits`, so the split explains the number instead of contradicting it.
  const trafficSplit = calculateTrafficSplit(hits, searchTraffic, isZh)

  const resetHits = () => {
    globalThis.fetch?.('/dsh-provider-proxy/reset-hits', { method: 'POST' }).catch(() => {})
    setState((current: any) => ({
      ...current,
      hits: {},
      search:
        current.search === undefined
          ? undefined
          : {
              ...current.search,
              hits: 0,
              proxied: 0,
              direct: 0,
              failed: 0,
              lastAt: undefined,
              ok: undefined,
              code: undefined,
            },
    }))
  }

  const dashboardBar = h(
    'div',
    {
      key: 'dashboard-container',
      role: 'region',
      'aria-label': t.dashboardAriaLabel,
      className: styles.dashboardContainer,
      style: S.dashboardContainer,
    },
    h(
      'div',
      { className: styles.dashboardHeaderRow, style: S.dashboardHeaderRow },
      h(
        'div',
        { className: styles.dashboardTitleWrap, style: S.dashboardTitleWrap },
        h(
          'svg',
          {
            width: 10,
            height: 10,
            viewBox: '0 0 10 10',
            style: { flexShrink: 0, display: 'inline-block', verticalAlign: 'middle', marginRight: '2px' },
            className: globalBypassAll ? styles.dashboardPulseDotWarning : (hasUnreachable ? styles.dashboardPulseDotError : styles.dashboardPulseDot),
            'aria-hidden': 'true',
          },
          h('circle', {
            cx: 5,
            cy: 5,
            r: 4.5,
            fill: globalBypassAll ? 'rgba(210, 153, 34, 0.25)' : (hasUnreachable ? 'rgba(248, 81, 73, 0.25)' : 'rgba(35, 134, 54, 0.25)'),
          }),
          h('circle', {
            cx: 5,
            cy: 5,
            r: 3,
            fill: globalBypassAll ? 'var(--dsw-alias-state-warning-primary, #d29922)' : (hasUnreachable ? 'var(--dsw-alias-state-error-primary, #f85149)' : 'var(--dsw-alias-state-success-primary, #238636)'),
          }),
        ),
        h('span', { className: styles.dashboardTitle, style: S.dashboardTitle }, t.dashboardTitle),
      ),
      h(
        'label',
        {
          className: `${styles.bypassToggle}${globalBypassAll ? ` ${styles.bypassToggleActive}` : ''}`,
          style: globalBypassAll ? { ...S.bypassToggle, ...S.bypassToggleActive } : S.bypassToggle,
        },
        h('input', {
          type: 'checkbox',
          role: 'switch',
          'aria-checked': globalBypassAll,
          'aria-label': t.bypassAllToggle,
          checked: globalBypassAll,
          onChange: (event: any) => bindGlobal('bypassAll')(event.target.checked === true),
        }),
        h('span', null, t.bypassAllToggle),
      ),
    ),
    globalBypassAll
      ? h(
          'div',
          { className: styles.bypassAlertBanner, role: 'alert', style: S.bypassAlertBanner },
          h(
            'svg',
            {
              width: 16,
              height: 16,
              viewBox: '0 0 24 24',
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 2,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
              style: { flexShrink: 0 },
              'aria-hidden': 'true',
            },
            h('path', { d: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z' }),
            h('line', { x1: 12, y1: 9, x2: 12, y2: 13 }),
            h('line', { x1: 12, y1: 17, x2: 12.01, y2: 17 }),
          ),
          h('div', null, h('strong', null, t.bypassAllBannerTitle), ' ', t.bypassAllBannerText),
        )
      : null,
    hasUnreachable
      ? h(
          'div',
          { className: styles.heartbeatAlertBanner, role: 'alert', style: S.heartbeatAlertBanner },
          h(
            'svg',
            {
              width: 16,
              height: 16,
              viewBox: '0 0 24 24',
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 2,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
              style: { flexShrink: 0 },
              'aria-hidden': 'true',
            },
            h('path', { d: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z' }),
            h('line', { x1: 12, y1: 9, x2: 12, y2: 13 }),
            h('line', { x1: 12, y1: 17, x2: 12.01, y2: 17 }),
          ),
          h(
            'div',
            null,
            h('strong', null, `${t.heartbeatAlertPrefix}：${unreachable.count} ${t.heartbeatAlertCountUnit}`),
            ' ',
            `(${unreachable.unreachableIds.map(id => rows.find(r => r.id === id)?.name || id).join(', ')})`,
          ),
        )
      : null,
    failoverRows.length > 0
      ? h(
          'div',
          {
            className: styles.failoverAlertBanner,
            role: 'alert',
            style: S.failoverAlertBanner,
            key: 'failover-alert',
          },
          h(
            'svg',
            {
              width: 16,
              height: 16,
              viewBox: '0 0 24 24',
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 2,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
              style: { flexShrink: 0 },
              'aria-hidden': 'true',
            },
            h('path', { d: 'M17 1l4 4-4 4' }),
            h('path', { d: 'M3 11V9a4 4 0 0 1 4-4h14' }),
            h('path', { d: 'M7 23l-4-4 4-4' }),
            h('path', { d: 'M21 13v2a4 4 0 0 1-4 4H3' }),
          ),
          h(
            'div',
            null,
            h(
              'strong',
              null,
              `${t.failoverAlertPrefix}：${failoverRows.length} ${t.failoverAlertCountUnit}`,
            ),
            ' ',
            `(${failoverRows.map(row => row.name || row.id).join(', ')})`,
          ),
        )
      : null,
    // N24: a `dedicated` binding the Host cannot honour refuses every search
    // call. That is a deliberate, user-visible failure state, and the page has
    // to say so — a silent zero in the search column would read as "unused".
    searchTraffic.plan === 'blocked' && globalBypassAll !== true
      ? h(
          'div',
          { className: styles.searchAlertBanner, role: 'alert', style: S.searchAlertBanner, key: 'search-alert' },
          h(
            'svg',
            {
              width: 16,
              height: 16,
              viewBox: '0 0 24 24',
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 2,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
              style: { flexShrink: 0 },
              'aria-hidden': 'true',
            },
            h('path', { d: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z' }),
            h('line', { x1: 12, y1: 9, x2: 12, y2: 13 }),
            h('line', { x1: 12, y1: 17, x2: 12.01, y2: 17 }),
          ),
          h(
            'div',
            null,
            h('strong', null, t.searchAlertBlockedTitle),
            ' ',
            t.searchAlertBlockedText,
            searchTraffic.problem === undefined ? null : ` (${searchTraffic.problem})`,
          ),
        )
      : null,
    h(
      'div',
      {
        className: styles.dashboardGrid,
        style: S.dashboardGrid,
        key: 'dashboard-grid',
      },
      h(
        'div',
        {
          className: `${styles.metricCard} ${styles.metricCardCoverage}`,
          style: S.metricCard,
          key: 'metric-coverage',
        },
        h(
          'div',
          { className: styles.metricHead, style: S.metricHead },
          h(
            'div',
            { className: styles.metricHeadTitle, style: S.metricHeadTitle },
            h(
              'svg',
              {
                width: 13,
                height: 13,
                viewBox: '0 0 24 24',
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: 2,
                strokeLinecap: 'round',
                strokeLinejoin: 'round',
                style: { opacity: 0.75, flexShrink: 0 },
                'aria-hidden': 'true',
              },
              h('circle', { cx: 6, cy: 6, r: 3 }),
              h('circle', { cx: 6, cy: 18, r: 3 }),
              h('line', { x1: 9, y1: 6, x2: 21, y2: 6 }),
              h('line', { x1: 9, y1: 18, x2: 21, y2: 18 }),
              h('line', { x1: 6, y1: 9, x2: 6, y2: 15 }),
            ),
            h('span', null, t.metricCoverageTitle),
          ),
        ),
        h(
          'div',
          { className: styles.metricValue, style: S.metricValue },
          h(
            'svg',
            {
              width: 8,
              height: 8,
              viewBox: '0 0 8 8',
              style: { flexShrink: 0, display: 'inline-block', verticalAlign: 'middle' },
              className: `${styles.statusDot} ${coverage.proxied > 0 ? styles.statusDotActive : styles.statusDotIdle}`,
              'aria-hidden': 'true',
            },
            h('circle', {
              cx: 4,
              cy: 4,
              r: 3.5,
              fill: coverage.proxied > 0 ? 'var(--dsw-alias-state-success-primary, #238636)' : 'var(--dsw-alias-state-idle-primary, #8c959f)',
            }),
          ),
          h('span', null, coverage.formatted),
        ),
        h(
          'div',
          { className: styles.metricSub, style: S.metricSub },
          isZh
            ? (coverage.proxied === 0 ? '所有路由直连' : `已覆盖 ${coverage.proxied} 个服务`)
            : (coverage.proxied === 0 ? 'Direct connection' : `${coverage.proxied} proxied`),
        ),
      ),
      h(
        'div',
        {
          className: `${styles.metricCard} ${styles.metricCardSuccess}`,
          style: S.metricCard,
          key: 'metric-success-rate',
        },
        h(
          'div',
          { className: styles.metricHead, style: S.metricHead },
          h(
            'div',
            { className: styles.metricHeadTitle, style: S.metricHeadTitle },
            h(
              'svg',
              {
                width: 13,
                height: 13,
                viewBox: '0 0 24 24',
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: 2,
                strokeLinecap: 'round',
                strokeLinejoin: 'round',
                style: { opacity: 0.75, flexShrink: 0 },
                'aria-hidden': 'true',
              },
              h('path', { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z' }),
              h('path', { d: 'm9 12 2 2 4-4' }),
            ),
            h('span', null, t.metricSuccessRateTitle),
          ),
        ),
        h('div', { className: styles.metricValue, style: S.metricValue }, h('span', null, successRate.formatted)),
        h(
          'div',
          { className: styles.metricSub, style: S.metricSub },
          isZh
            ? (successRate.rate === 100 ? '链路状态健康' : '存在调用异常记录')
            : (successRate.rate === 100 ? 'All routes healthy' : 'Issues detected'),
        ),
      ),
      h(
        'div',
        {
          className: `${styles.metricCard} ${styles.metricCardLatency}`,
          style: S.metricCard,
          key: 'metric-latency',
        },
        h(
          'div',
          { className: styles.metricHead, style: S.metricHead },
          h(
            'div',
            { className: styles.metricHeadTitle, style: S.metricHeadTitle },
            h(
              'svg',
              {
                width: 13,
                height: 13,
                viewBox: '0 0 24 24',
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: 2,
                strokeLinecap: 'round',
                strokeLinejoin: 'round',
                style: { opacity: 0.75, flexShrink: 0 },
                'aria-hidden': 'true',
              },
              h('polygon', { points: '13 2 3 14 12 14 11 22 21 10 12 10 13 2' }),
            ),
            h('span', null, t.metricLatencyTitle),
          ),
        ),
        h('div', { className: styles.metricValue, style: S.metricValue }, h('span', null, avgLatency.formatted)),
        h(
          'div',
          { className: styles.metricSub, style: S.metricSub },
          isZh
            ? (avgLatency.averageMs !== null ? (avgLatency.averageMs < 300 ? '连通响应迅速' : '代理延迟适中') : '等待连接测试')
            : (avgLatency.averageMs !== null ? (avgLatency.averageMs < 300 ? 'Fast response' : 'Moderate ping') : 'Awaiting test'),
        ),
      ),
      h(
        'div',
        {
          className: `${styles.metricCard} ${styles.metricCardHits}`,
          style: S.metricCard,
          key: 'metric-hits',
        },
        h(
          'div',
          { className: styles.metricHead, style: S.metricHead },
          h(
            'div',
            { className: styles.metricHeadTitle, style: S.metricHeadTitle },
            h(
              'svg',
              {
                width: 13,
                height: 13,
                viewBox: '0 0 24 24',
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: 2,
                strokeLinecap: 'round',
                strokeLinejoin: 'round',
                style: { opacity: 0.75, flexShrink: 0 },
                'aria-hidden': 'true',
              },
              h('line', { x1: 18, y1: 20, x2: 18, y2: 10 }),
              h('line', { x1: 12, y1: 20, x2: 12, y2: 4 }),
              h('line', { x1: 6, y1: 20, x2: 6, y2: 14 }),
            ),
            h('span', null, t.metricHitsTitle),
          ),
        ),
        h(
          'div',
          { className: styles.metricValue, style: S.metricValue },
          h('span', null, totalHits.formatted),
          h(
            'button',
            {
              className: styles.resetHitsButton,
              style: S.resetHitsButton,
              type: 'button',
              onClick: resetHits,
              title: t.resetHitsHint,
              'aria-label': t.resetHitsHint,
            },
            t.resetHits,
          ),
        ),
        h(
          'div',
          { className: styles.metricSub, style: S.metricSub },
          isZh
            ? `会话累计 · ${trafficSplit.formatted}`
            : `This session · ${trafficSplit.formatted}`,
        ),
      ),
    ),
  )

  /**
   * The page used to be one long scroll: default proxy → presets → advanced
   * settings → backup → provider list. Every section stayed mounted, so the
   * provider list ended up several screens below the thing the user came for,
   * and the diagnostics panel was the only way to see where one section ended
   * and the next began.
   *
   * Tabs show one section at a time. The dashboard stays ABOVE the tabs: it
   * summarises the runtime health of every route, which is not a setting and
   * must remain visible whichever tab is open.
   *
   * Inactive panels are rendered with `hidden` rather than unmounted. Drafts,
   * self-check results and the current filter live in this component's state, so
   * they survive a tab switch either way — but a hidden panel also keeps its own
   * scroll position, and the content is small enough that keeping it mounted
   * costs nothing.
   */
  const tabDefinitions = [
    { id: 'providers', label: t.tabProviders },
    { id: 'presets', label: t.tabPresets },
    { id: 'global', label: t.tabGlobal },
    { id: 'backup', label: t.tabBackup },
  ] as const
  const tabIds = ['providers', 'presets', 'global', 'backup'] as const
  const selectTab = (id: (typeof tabIds)[number]): void => {
    setActiveTab(id)
    writeViewPrefs({ tab: id })
  }
  const moveTab = (current: (typeof tabIds)[number], key: string): void => {
    const index = tabIds.indexOf(current)
    let next = index
    if (key === 'ArrowRight') next = (index + 1) % tabIds.length
    else if (key === 'ArrowLeft') next = (index - 1 + tabIds.length) % tabIds.length
    else if (key === 'Home') next = 0
    else if (key === 'End') next = tabIds.length - 1
    else return
    if (next === index) return
    selectTab(tabIds[next])
  }
  const tabBar = h(
    'div',
    {
      className: styles.tabBar,
      style: S.tabBar,
      role: 'tablist',
      'aria-label': t.tabsAriaLabel,
      key: 'tabs',
    },
    ...tabDefinitions.map(tab =>
      h(
        'button',
        {
          key: tab.id,
          type: 'button',
          role: 'tab',
          id: `dsh-proxy-tab-${tab.id}`,
          'aria-selected': activeTab === tab.id,
          'aria-controls': `dsh-proxy-panel-${tab.id}`,
          tabIndex: activeTab === tab.id ? 0 : -1,
          className: activeTab === tab.id ? styles.tabActive : styles.tab,
          style: activeTab === tab.id ? { ...S.tab, ...S.tabActive } : S.tab,
          onClick: () => {
            selectTab(tab.id)
          },
          onKeyDown: (event: any) => moveTab(tab.id, event?.key),
        },
        tab.label,
      ),
    ),
  )
  const tabPanel = (id: (typeof tabDefinitions)[number]['id'], children: unknown[]) =>
    h(
      'div',
      {
        key: `panel-${id}`,
        id: `dsh-proxy-panel-${id}`,
        role: 'tabpanel',
        'aria-labelledby': `dsh-proxy-tab-${id}`,
        hidden: activeTab !== id,
        className: styles.tabPanel,
        style: S.tabPanel,
      },
      ...children,
    )

  return h(
    'div',
    { className: styles.root, style: S.root },
    h('p', { className: styles.lead, style: { margin: '0 0 4px', fontSize: '12px', lineHeight: '1.6', color: 'var(--dsw-alias-label-secondary)' } }, t.lead),
    dashboardBar,
    saveError === undefined
      ? null
      : h(
          'div',
          {
            role: 'alert',
            key: 'save-error',
            style: {
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: '10px',
              padding: '8px 10px',
              border: '1px solid var(--dsw-alias-state-error-primary, #f85149)',
              borderRadius: '8px',
              background: 'var(--dsw-alias-bg-layer-1)',
              color: 'var(--dsw-alias-state-error-primary, #f85149)',
              fontSize: '12px',
              fontWeight: '500',
              wordBreak: 'break-all',
            },
          },
          h('span', null, `${t.saveFailedPrefix}${saveError.label} — ${saveError.message}`),
          h(
            'button',
            {
              className: styles.testButton,
              style: { ...S.testButton, flex: 'none' },
              type: 'button',
              onClick: () => setSaveError(undefined),
            },
            t.close,
          ),
        ),
    // Page-level settings, as one group: they apply to the whole page, not to
    // one provider. Each block now has its own tab; the provider list is the
    // landing tab because that is what this page exists to configure.
    tabBar,
    tabPanel('providers', [
      catalogueNotice,
      listToolbar,
      ...body,
    ]),
    tabPanel('presets', [
      defaultBlock,
      profileManager,
    ]),
    tabPanel('global', [globalBlock]),
    tabPanel('backup', [backupBlock]),
    panel({
      key: 'diag',
      summary:
        problemCount === 0 ? t.diagnostics : `${t.diagnostics} (${problemCount})`,
      children: [
      h(
        'ul',
        { className: styles.diagList, style: { margin: '6px 0 0', paddingLeft: '18px' } },
        ...(problemCount === 0 && diagnostics.length === 0 && savedNote === undefined
          ? [h('li', { key: 'none' }, t.diagPending)]
          : [
              ...problemLines,
              ...(catalogueMismatchLine === undefined ? [] : [catalogueMismatchLine]),
              ...(savedNote === undefined ? [] : [h('li', { key: 'saved' }, savedNote)]),
              ...diagnostics.map((line, index) => h('li', { key: `d${index}` }, line)),
            ]),
      ),
      ],
    }),
  )
}

const EN = {
  lead: 'Route selected model providers through your own forward proxy. Other providers stay direct. Requests to loopback or private addresses (localhost, 127.x, private ranges) go direct by default; set the top-level localDirect to false to proxy them instead — a forward proxy normally cannot reach your own machine.',
  empty: 'No providers found yet.',
  catalogueLoading: 'Loading providers…',
  catalogueError: 'Could not load the provider list: ',
  catalogueStale: 'Could not load the provider list; showing the saved configuration: ',
  useProxy: 'Use a proxy for this provider',
  useDefault: 'Use the default proxy',
  defaultTitle: 'Default proxy',
  defaultLead: 'One endpoint, reused by every provider that turns on "Use the default proxy". The status only reports configuration completeness; use the Test button on a card to verify reachability.',
  inheritingDefault: 'Using the default proxy: ',
  defaultMissing: 'The default proxy configuration is incomplete, so this provider is not proxied: ',
  filterLabel: 'Filter',
  filterPlaceholder: 'Filter by name or id…',
  filterStatusAll: 'All',
  filterStatusProxied: 'Proxied',
  filterStatusDirect: 'Direct',
  filterStatusRejected: 'Rejected',
  noMatch: 'No provider matches the filter.',
  setAsDefault: 'Set as the default proxy',
  applyDefaultAll: 'Use the default proxy for all providers',
  protocol: 'Type',
  host: 'IP / host',
  port: 'Port',
  username: 'Username',
  password: 'Password',
  showPassword: 'Show',
  hidePassword: 'Hide',
  confirmPromoteToDefault:
    'The default proxy is already in use by one or more providers. Replace it with this card\'s endpoint?',
  hostHint: 'IP or domain only; paste full URL supported',
  passwordHint: 'Sent to the SOCKS5 proxy for authentication; stored with this setting.',
  passwordHintProxy: 'Sent to the proxy as an authentication password; stored with this setting.',
  hitCountPrefix: '',
  hitCountSuffix: ' proxied',
  recentOk: 'last ok ',
  recentFail: 'last failure ',
  recentStarted: 'last call ',
  noRecord: 'no proxied request yet',
  justNow: 'just now',
  minutesAgo: ' min ago',
  hoursAgo: ' h ago',
  daysAgo: ' d ago',
  viewCard: 'Card view',
  viewCompact: 'Compact view',
  expandDetails: 'Edit',
  collapseDetails: 'Collapse',
  batchTest: 'Test active',
  batchTesting: 'Testing',
  testButton: 'Test',
  testRunning: 'Testing…',
  testDisabledNote: 'Not enabled — test only: ',
  testFailed: 'Test failed',
  exitIpLabel: 'exit IP ',
  directLabel: 'direct (not through the proxy)',
  cachedLabel: 'cached',
  testTargetLabel: 'Target: ',
  targetSourceRoute: " (this card's own target)",
  targetSourceUpstream: " (this provider's real upstream)",
  targetSourceTestUrl: ' (global self-check URL)',
  globalTitle: 'Global settings (advanced)',
  globalLead: 'These fields are saved with the plugin rather than per provider. Leave testUrl empty to use the built-in default; comma/space separated candidates are tried in order and only the first 5 are used. localDirect is on by default; turn it off only when the proxy itself is a loopback or private target.',
  testUrl: 'Self-check URL',
  testUrlHint: 'Comma/space separated; http(s) URLs in the order they should be tried.',
  testUrlEmptyHint: 'Empty means the Host uses its built-in default URL.',
  testUrlInvalidHint: 'Some candidates are not absolute http(s) URLs. They are saved, but those checks will fail.',
  testUrlTooManyHint: 'More than 5 candidates are listed; only the first 5 take effect.',
  restoreDefaultTestUrl: 'Restore default',
  localDirect: 'Loopback / private targets go direct',
  localDirectOnHint: 'On: localhost, 127.x and private ranges bypass the proxy.',
  localDirectOffHint: 'Off: loopback/private targets also use the proxy. Enable only when the proxy itself is the target.',
  enableFallbackDirect: 'Auto-fallback to direct on proxy failure',
  enableFallbackDirectOnHint: 'On: automatically falls back to direct connection if the proxy is unreachable.',
  enableFallbackDirectOffHint: 'Off (default): fail-closed. Errors immediately on proxy failure to prevent IP leaks.',
  fallbackSecurityWarning: '[Notice] When enabled, requests will automatically fallback to direct connection if the proxy is unreachable, which may expose your real IP address to the target service.',
  fallbackAlert: '[Warning: Proxy down, degraded to direct]',
  enableProxyFailover: 'Active-Standby Failover',
  enableProxyFailoverHint: 'Automatically try standby preset nodes in order when the primary proxy cannot be reached.',
  backupProfilesLabel: 'Standby Proxy Nodes (Failover in order, up to 3):',
  backupProfileSlot: (n: number) => `Standby Node ${n}`,
  failoverAlert: (id: string) => `[Failover: last request served by standby ${id}]`,
  failoverStandbyTakingOver: (primary: string, standby: string) => `${primary} (Primary) / last served by ${standby}`,
  standbyTakingOverBadge: (id: string) => `${id} (last request served by standby)`,
  failoverMissing: 'preset missing',
  failoverMissingOptionSuffix: ' (missing preset)',
  failoverDuplicate: 'duplicate',
  failoverPrimarySame: 'same as primary',
  failoverSourceOwn: 'this card',
  failoverSourceDefault: 'default proxy',
  failoverSourceProfile: 'preset ',
  failoverNoUsable: 'no usable standby node',
  failoverNeedsAttention: 'Standby chain issue',
  failoverNoStandbyWarning: 'Failover is on, but no standby node is selected.',
  failoverSelectedIssuesPrefix: 'Standby issues: ',
  failoverChainText: (chain: string, source: string, inherited: boolean, skipped: string) =>
    `Standby chain: ${chain}${inherited ? ` (inherited from ${source})` : ''}${skipped ? `; skipped: ${skipped}` : ''}`,
  failoverConfiguredOff: (chain: string) =>
    `Standby nodes are configured, but failover is off: ${chain}`,
  failoverAlertPrefix: 'Failover takeover',
  failoverAlertCountUnit: 'provider(s) last used a standby proxy',
  retryCountSuffix: (n: number) => ` · retried ${n}`,
  dashboardAriaLabel: 'Runtime Dashboard',
  metricCoverageTitle: 'Proxy Coverage',
  metricSuccessRateTitle: 'Success Rate',
  metricLatencyTitle: 'Average Latency',
  metricHitsTitle: 'Total Requests',
  resetHits: 'Reset',
  resetHitsHint: 'Reset hit counts for all providers',
  heartbeatEnable: 'Enable background heartbeat monitoring',
  heartbeatEnableOnHint: 'On: Periodically sends lightweight probes to enabled providers to detect outages early.',
  heartbeatEnableOffHint: 'Off (default): Zero unsolicited traffic; no background probes.',
  heartbeatInterval: 'Probe interval',
  heartbeatInterval60: '60s (1 min)',
  heartbeatInterval300: '300s (5 min, default)',
  heartbeatInterval900: '900s (15 min)',
  heartbeatInterval1800: '1800s (30 min)',
  heartbeatConsecutiveFails: 'Unreachable threshold (consecutive failures)',
  heartbeatConsecutiveFailsHint: 'Trigger unreachable alert after this many consecutive failures (default 2)',
  heartbeatAlertPrefix: 'Unreachable Alert',
  heartbeatAlertCountUnit: 'proxy node(s) unreachable',
  heartbeatUnreachableTag: 'Heartbeat Unreachable',
  heartbeatProbeFailing: 'Probe failing',
  retryTitle: 'Request Retry (N29)',
  retryAttempts: 'Retry Attempts',
  retryAttemptsHint: 'Number of times to retry requests failing during connection establishment, or idempotent requests returning 502/503/504 (0-3, default 0: off).',
  retryBackoffBaseMs: 'Base Backoff (ms)',
  retryBackoffBaseMsHint: 'Base delay for Full Jitter exponential backoff in milliseconds (default 200).',
  searchSplitTitle: 'Search traffic split',
  searchStrategy: 'Search routing strategy',
  searchStrategyInherit: 'Inherit: follow the Web Search card',
  searchStrategyDedicated: 'Dedicated: bind one global search endpoint',
  searchStrategyDirect: 'Direct: never proxy search traffic',
  searchStrategyCustom: 'Custom: the Web Search card decides everything',
  searchStrategyInheritHint: 'Default. `web_search` follows the "Web Search" card below: its endpoint and its target-host rules. With that card off, search goes direct.',
  searchStrategyDedicatedHint: 'Search traffic always uses the bound preset. Leave the binding empty to use the endpoint typed on the "Web Search" card itself. If the binding is missing or unusable, search calls are REFUSED — never silently sent direct.',
  searchStrategyDirectHint: 'Search bypasses every proxy this plugin manages (useful when a search engine challenges proxied requests). Model traffic is unaffected.',
  searchStrategyCustomHint: 'Search is governed entirely by the "Web Search" card, including its only/bypass host rules. With that card off, search goes direct.',
  searchProfile: 'Search proxy preset',
  searchProfileOwnEndpoint: 'Use the "Web Search" card endpoint (no preset bound)',
  searchProfileMissingOptionSuffix: ' (missing preset — search will be refused)',
  searchPlanPrefix: 'Resolved: ',
  searchPlanCard: 'search follows the "Web Search" card',
  searchPlanDedicated: 'search uses its own proxy endpoint: ',
  searchPlanDirect: 'search goes direct, no proxy involved',
  searchPlanBypass: 'emergency bypass is ON — search goes direct regardless of this strategy',
  searchPlanBlocked: 'search calls will be REFUSED: ',
  searchAlertPrefix: 'Search Split Alert',
  searchAlertBlockedTitle: '[Search Split Refusing Calls]',
  searchAlertBlockedText: 'Search traffic is bound to a preset that is missing or unusable, so every search call is refused. Until this is fixed, model traffic still works. Pinning search to a broken route instead of silently leaking it direct is deliberate.',
  searchDirectCount: 'direct',
  searchFailedCount: 'refused/failed',
  searchBadgeCard: 'follows this card',
  searchBadgeDedicated: 'dedicated proxy',
  searchBadgeDirect: 'direct',
  searchBadgeBlocked: 'search refused',
  trafficReasoningTag: '[Reasoning]',
  trafficSearchTag: '[Search]',
  orphanPruned: 'Auto-removed default routes whose provider the Host no longer lists: ',
  orphanPrunedLabel: 'auto-prune',
  neverConnected: 'Never connected',
  lastSuccessPrefix: 'Last success: ',
  dashboardTitle: 'Runtime Health & Metrics',
  bypassAllToggle: 'Emergency Bypass All',
  bypassAllBannerTitle: '[Emergency Bypass Active]',
  bypassAllBannerText: 'All traffic is routed directly upstream, individual settings preserved. Remember to disable when done.',
  bypassCardBannerTitle: '[Emergency Bypass]',
  bypassCardBannerText: 'This provider\'s traffic is going DIRECT upstream right now; its proxy settings are kept.',
  bypassedDirect: 'Bypassed Direct',
  expandCard: 'Expand card details',
  collapseCard: 'Collapse card details',
  switchToCompact: 'Switch to compact view',
  switchToCard: 'Switch to card view',
  advanced: 'Advanced: target host rules',
  onlyHosts: 'Proxy only',
  onlyHostsHint: 'Comma/space separated; when set, only requests to these hosts are proxied (suffix match, * for all).',
  bypassHosts: 'Bypass',
  bypassHostsHint: 'Comma/space separated; requests to these hosts go direct, taking priority.',
  ruleDeadHint: 'These entries never match — use bare host names (no port, scheme or path); a wildcard must be `*` or start with `*.`: ',
  ruleReinterpretedHint:
    'Since 1.2.0 these entries are read differently (trailing/doubled dots are removed, repeated `*.` is collapsed) and do match: ',
  testTarget: 'Self-check target',
  testTargetHint: 'Empty uses the top-level testUrl; when set, this card\'s Test requests this URL instead — point it at a real upstream to verify the end-to-end path.',
  socks5Hint: 'SOCKS5 tunnels the connection; the proxy resolves the target host name.',
  on: 'proxied',
  rejected: 'config rejected',
  off: 'direct',
  complete: 'complete',
  notConfigured: 'not configured',
  diagnostics: 'Connection diagnostics',
  diagPending: '(collecting…)',
  catalogueMismatch: 'Saved but not listed by the Host catalogue: ',
  catalogueMismatchSuffix: '. Their proxy settings are kept.',
  missingProviderTitle: 'Missing from catalogue',
  missingProviderHint: 'This saved provider has no matching entry in the Host catalogue. It is not enabled; delete it or re-enable the corresponding plugin.',
  missingDelete: 'Delete',
  saveFailedPrefix: 'Save failed: ',
  sectionLabel: 'Provider Proxy',
  savedPrefix: 'Saved ',
  close: 'Close',
  copy: 'Copy',
  copied: 'Copied',
  profileManagerTitle: 'Proxy presets',
  profileManagerLead:
    'Named endpoints you can reuse across providers. The built-in "Default preset" is the default proxy block above; edit it there.',
  profileAdd: 'Add preset',
  profileRename: 'Rename',
  profileDelete: 'Delete',
  profileNameLabel: 'Preset name',
  profileNamePlaceholder: 'New preset name, e.g. HK-Proxy',
  profileNamePrompt: 'Name for the new proxy preset:',
  profileRenamePrompt: 'New name for this proxy preset:',
  profileRenameConfirm: 'Save name',
  cancel: 'Cancel',
  profileNameTaken: 'A preset with that name already exists.',
  profileDeleteConfirm: 'Delete this proxy preset?',
  profileDeleteInUse:
    'These providers are bound to this preset and will stop being proxied until they are rebound:\n',
  profileDeleteSearchInUse:
    'Web-search traffic is also split through this preset (searchProxyProfileId); search will be refused until another preset is bound.',
  profileDeleteFailoverInUse:
    'These routes or presets use it as a standby node; the reference will be removed:\n',
  profileDeleteDefaultLabel: 'default proxy',
  profileUsedBy: 'Used by: ',
  profileBinding: 'Endpoint',
  profileBindingOwn: 'Custom (this card)',
  profileBindingPrefix: 'Preset: ',
  inheritingProfile: 'Using preset ',
  profileMissing: 'The bound preset "',
  profileMissingSuffix: '" no longer exists, so this provider is not proxied.',
  profileMissingOption: ' (missing)',
  profileNoneOption: ' (None)',
  profileUnusable: 'The bound preset "',
  profileUnusableSuffix: '" is not usable, so this provider is not proxied: ',
  quickImport: 'Quick import…',
  quickImportEnv: 'From environment: ',
  quickImportEnvNone: 'From environment (none detected)',
  quickImportEnvCredentials: 'The environment variable also carried credentials; enter them below.',
  loadHostTemplate: 'Load official upstream hosts: ',
  backupExport: 'Back up configuration',
  backupImport: 'Restore configuration',
  backupIncludePasswords:
    'Include proxy passwords in the backup?\n\nOK = include, Cancel = leave every password empty.',
  backupWithPasswords: 'Exported backup (passwords included — store it safely)',
  backupWithoutPasswords: 'Exported backup (passwords omitted)',
  backupConfirm:
    'Restore this backup? The current configuration will be replaced.\n\nProviders: ',
  backupConfirmProviders: ', presets: ',
  backupConfirmProfiles: ' entry/entries.',
  backupConfirmSettings:
    '\n\nGlobal and HA settings (advanced endpoint rules, heartbeat monitoring, search split strategy, active-standby failover and request retries) are replaced too.',
  backupRestored: 'Restored from backup, providers: ',
  backupTitle: 'Backup and restore',
  backupLead: 'Save the whole proxy configuration to a JSON file, or load one back.',
  tabProviders: 'Providers',
  tabPresets: 'Proxy presets',
  tabGlobal: 'Global settings',
  tabBackup: 'Backup & restore',
  tabsAriaLabel: 'Settings sections',
  proxyTls: 'Enable TLS encrypted tunnel (SOCKS5 over TLS)',
  proxyTlsHint: 'Encrypts the connection to the SOCKS5 proxy server using TLS (socks5s).',
  proxyTlsInsecure: 'Allow self-signed certificates',
  proxyTlsInsecureWarning: '[Warning] TLS certificate validation is disabled. Vulnerable to MITM interception. Use only in trusted or testing networks.',
  enableLabel: 'Enabled',
}

const ZH = {
  lead: '让指定的 provider 走你自己的正向代理，其它 provider 保持直连。指向本机或内网地址（localhost、127.x、私有网段）的请求默认直连，顶层 localDirect 设为 false 时恢复走代理——正向代理通常够不到你自己的机器。',
  empty: '没有检测到任何 provider。',
  catalogueLoading: '正在读取 provider 列表…',
  catalogueError: '读取 provider 列表失败：',
  catalogueStale: 'provider 列表读取失败，下面显示的是已保存的配置：',
  useProxy: '为该 provider 启用代理',
  useDefault: '使用默认代理',
  defaultTitle: '默认代理',
  defaultLead: '为勾选「使用默认代理」的 provider 复用的端点，只填一次。状态只表示配置是否完整；代理是否可达请用卡片上的「测试」验证。',
  inheritingDefault: '使用默认代理：',
  defaultMissing: '顶层默认代理配置不完整，该 provider 不会走代理：',
  filterLabel: '过滤',
  filterPlaceholder: '按名称或 id 过滤…',
  filterStatusAll: '全部',
  filterStatusProxied: '走代理',
  filterStatusDirect: '直连',
  filterStatusRejected: '配置被拒',
  noMatch: '没有匹配的 provider。',
  setAsDefault: '设为默认代理',
  applyDefaultAll: '所有 provider 使用默认代理',
  protocol: '类型',
  host: 'IP / 主机',
  port: '端口',
  username: '用户名',
  password: '密码',
  showPassword: '显示',
  hidePassword: '隐藏',
  confirmPromoteToDefault: '已有 provider 正在使用默认代理。要用这张卡片的端点覆盖它吗？',
  hostHint: '仅限 IP 或域名，支持粘贴完整代理 URL',
  passwordHint: '仅作为 SOCKS5 认证口令发送给代理；随该设置一起保存。',
  passwordHintProxy: '作为代理认证口令发送给代理；随该设置一起保存。',
  hitCountPrefix: '已代理 ',
  hitCountSuffix: ' 次',
  recentOk: '最近成功 ',
  recentFail: '最近失败 ',
  recentStarted: '最近调用 ',
  noRecord: '尚无代理记录',
  justNow: '刚刚',
  minutesAgo: ' 分钟前',
  hoursAgo: ' 小时前',
  daysAgo: ' 天前',
  viewCard: '卡片视图',
  viewCompact: '紧凑视图',
  expandDetails: '编辑',
  collapseDetails: '收起',
  batchTest: '测试已启用',
  batchTesting: '正在测试',
  testButton: '测试',
  testRunning: '测试中…',
  testDisabledNote: '未启用，仅测试：',
  testFailed: '测试失败',
  exitIpLabel: '出口 IP ',
  directLabel: '直连（未经过代理）',
  cachedLabel: '缓存',
  testTargetLabel: '目标 ',
  targetSourceRoute: '（本卡片自检目标）',
  targetSourceUpstream: '（该 provider 的真实上游）',
  targetSourceTestUrl: '（全局自检地址）',
  globalTitle: '全局设置（高级）',
  globalLead: '这里的两项属于插件全局设置。testUrl 留空时 Host 使用内置默认值；多个候选用逗号或空格分隔，按顺序回退，只有前 5 个生效。localDirect 默认开启；只有代理本身就是本机或内网目标时才需要关闭。',
  testUrl: '自检地址',
  testUrlHint: '逗号或空格分隔；按顺序尝试的 http(s) URL。',
  testUrlEmptyHint: '留空时 Host 使用内置默认地址。',
  testUrlInvalidHint: '部分候选不是绝对的 http(s) URL。仍会保存，但这些候选会测试失败。',
  testUrlTooManyHint: '候选超过 5 个，只有前 5 个生效。',
  restoreDefaultTestUrl: '恢复默认',
  localDirect: '本机 / 内网目标直连',
  localDirectOnHint: '开启：localhost、127.x 与私有网段绕过代理。',
  localDirectOffHint: '关闭：本机 / 内网目标也走代理；仅在代理本身就是目标时使用。',
  enableFallbackDirect: '故障容灾自动降级直连',
  enableFallbackDirectOnHint: '开启：当代理网络中断或不可达时，自动回退至本机直连访问目标模型服务。',
  enableFallbackDirectOffHint: '关闭（默认）：严格阻断 (Fail-closed)，代理异常时直接报错，避免暴露真实出口 IP。',
  fallbackSecurityWarning: '[注意] 开启后，当代理不可达时将自动回退至本机直连网络，可能会向目标服务暴露你的真实出口 IP。',
  fallbackAlert: '[告警: 代理宕机，已降级直连]',
  enableProxyFailover: '主备代理多节点故障自动切换 (Failover)',
  enableProxyFailoverHint: '开启后，当主代理建连失败时自动按顺序尝试备用预设节点。',
  backupProfilesLabel: '备用代理预设节点（按顺序故障切换，最多 3 个）：',
  backupProfileSlot: (n: number) => `备用节点 ${n}`,
  failoverAlert: (id: string) => `[故障切换: 上次请求经备用节点 ${id}]`,
  failoverStandbyTakingOver: (primary: string, standby: string) => `${primary}（主） / 上次经 ${standby}`,
  standbyTakingOverBadge: (id: string) => `${id}（上次请求经备用接管）`,
  failoverMissing: '预设不存在',
  failoverMissingOptionSuffix: '（预设已缺失）',
  failoverDuplicate: '重复',
  failoverPrimarySame: '与主节点相同',
  failoverSourceOwn: '本卡',
  failoverSourceDefault: '默认代理',
  failoverSourceProfile: '预设 ',
  failoverNoUsable: '无可用备用节点',
  failoverNeedsAttention: '备用链异常',
  failoverNoStandbyWarning: '已开启故障切换，但还没有选择备用节点。',
  failoverSelectedIssuesPrefix: '备用链问题：',
  failoverChainText: (chain: string, source: string, inherited: boolean, skipped: string) =>
    `备用链：${chain}${inherited ? `（继承自${source}）` : ''}${skipped ? `；已跳过：${skipped}` : ''}`,
  failoverConfiguredOff: (chain: string) =>
    `已配置备用节点，但故障切换未开启：${chain}`,
  failoverAlertPrefix: '备用接管',
  failoverAlertCountUnit: '个 provider 的上次请求由备用节点承接',
  retryCountSuffix: (n: number) => ` · 重试 ${n} 次`,
  dashboardAriaLabel: '运行监控仪表盘',
  metricCoverageTitle: '代理覆盖率',
  metricSuccessRateTitle: '连通成功率',
  metricLatencyTitle: '近期平均延迟',
  metricHitsTitle: '累计转发请求量',
  resetHits: '重置',
  resetHitsHint: '重置所有 provider 的转发命中计数',
  heartbeatEnable: '启用后台心跳监测',
  heartbeatEnableOnHint: '开启：定时向已启用的 Provider 发送轻量探测请求，提前发现失效节点并告警。',
  heartbeatEnableOffHint: '关闭（默认）：遵循零额外流量原则，不进行后台探测。',
  heartbeatInterval: '探测周期',
  heartbeatInterval60: '60 秒 (1 分钟)',
  heartbeatInterval300: '300 秒 (5 分钟，默认)',
  heartbeatInterval900: '900 秒 (15 分钟)',
  heartbeatInterval1800: '1800 秒 (30 分钟)',
  heartbeatConsecutiveFails: '失联判定阈值 (连续失败次数)',
  heartbeatConsecutiveFailsHint: '连续失败达到该次数后触发失联预警（默认 2 次）',
  heartbeatAlertPrefix: '失联预警',
  heartbeatAlertCountUnit: '个代理节点连通中断',
  heartbeatUnreachableTag: '心跳失联',
  heartbeatProbeFailing: '探测失败',
  retryTitle: '请求级重试 (N29)',
  retryAttempts: '重试次数',
  retryAttemptsHint: '连接建立阶段失败的请求，或返回 HTTP 502/503/504 的幂等请求（GET/HEAD/PUT/DELETE/OPTIONS/TRACE）自动重试（0-3 次，默认 0：关闭）。',
  retryBackoffBaseMs: '退避基础延迟 (ms)',
  retryBackoffBaseMsHint: 'Full Jitter 指数退避的基础基准毫秒数（默认 200）。',
  searchSplitTitle: '搜索流量分流',
  searchStrategy: '搜索分流策略',
  searchStrategyInherit: '继承：沿用 Web 搜索卡片',
  searchStrategyDedicated: '独立：绑定一个全局搜索代理端点',
  searchStrategyDirect: '直连：搜索流量永不经过代理',
  searchStrategyCustom: '自定义：完全由 Web 搜索卡片决定',
  searchStrategyInheritHint: '默认。`web_search` 沿用下方「Web 搜索」卡片的端点与目标域名规则；该卡片未启用时搜索直连。',
  searchStrategyDedicatedHint: '搜索流量固定走绑定的代理预设；不绑定则使用「Web 搜索」卡片上直接填写的端点。绑定缺失或不可用时搜索请求会被拒绝，绝不悄悄改走直连。',
  searchStrategyDirectHint: '搜索流量绕过本插件管理的所有代理（搜索引擎对代理请求弹验证码时用得上）。推理流量不受影响。',
  searchStrategyCustomHint: '搜索流量完全交给「Web 搜索」卡片管辖，包括它的 only/bypass 域名规则；该卡片未启用时搜索直连。',
  searchProfile: '搜索代理预设',
  searchProfileOwnEndpoint: '使用「Web 搜索」卡片自带端点（未绑定预设）',
  searchProfileMissingOptionSuffix: '（预设已丢失——搜索将被拒绝）',
  searchPlanPrefix: '当前解析：',
  searchPlanCard: '搜索经由「Web 搜索」卡片路由',
  searchPlanDedicated: '搜索使用独立代理端点：',
  searchPlanDirect: '搜索直连，不经过任何代理',
  searchPlanBypass: '紧急全局直连已开启——搜索无视本策略一律直连',
  searchPlanBlocked: '搜索请求将被拒绝：',
  searchAlertPrefix: '搜索分流告警',
  searchAlertBlockedTitle: '[搜索分流正在拒绝请求]',
  searchAlertBlockedText: '搜索流量绑定的预设已丢失或不可用，因此每次搜索都会被拒绝；在修复前推理流量仍然正常。宁可拒绝也不悄悄改走直连，是这里刻意的选择。',
  searchDirectCount: '直连',
  searchFailedCount: '拒绝/失败',
  searchBadgeCard: '跟随本卡片',
  searchBadgeDedicated: '独立搜索代理',
  searchBadgeDirect: '直连',
  searchBadgeBlocked: '搜索被拒绝',
  trafficReasoningTag: '[推理]',
  trafficSearchTag: '[搜索]',
  orphanPruned: '已自动清理 Host 目录中不存在的保存配置：',
  orphanPrunedLabel: '自动清理',
  neverConnected: '未曾连通',
  lastSuccessPrefix: '上次成功: ',
  dashboardTitle: '运行监控与健康态势',
  bypassAllToggle: '全局紧急旁路 (Bypass All)',
  bypassAllBannerTitle: '[紧急旁路激活中]',
  bypassAllBannerText: '所有模型流量已全量绕过代理直连上游，单项配置仍完整保持。调试完毕后请及时关闭。',
  bypassCardBannerTitle: '[紧急旁路]',
  bypassCardBannerText: '该 provider 当前直连上游，代理配置仍完整保留；关闭旁路后立刻恢复。',
  bypassedDirect: '旁路直连中',
  expandCard: '展开卡片详情',
  collapseCard: '折叠卡片详情',
  switchToCompact: '切换至紧凑视图',
  switchToCard: '切换至卡片视图',
  advanced: '高级：目标域名规则',
  onlyHosts: '仅走代理',
  onlyHostsHint: '逗号或空格分隔；非空时只有匹配这些主机的请求走代理（后缀匹配，* 表示全部）。',
  bypassHosts: '直连',
  bypassHostsHint: '逗号或空格分隔；匹配这些主机的请求直连，优先于上一项。',
  ruleDeadHint: '以下条目永远匹配不上——规则只认主机名（不要带端口、协议前缀或路径），通配符只能是单独的 * 或以 *. 开头：',
  ruleReinterpretedHint:
    '以下条目在 1.2.0 起按不同方式解释（尾点 / 连续点被去掉，重复的 *. 被合并），并且确实会匹配：',
  testTarget: '自检目标',
  testTargetHint: '留空用顶层 testUrl；填写后该卡片的「测试」改为请求这个地址，可拿真实上游验证端到端路径。',
  socks5Hint: 'SOCKS5 会建立隧道，目标域名由代理端解析。',
  on: '走代理',
  rejected: '配置被拒',
  off: '直连',
  complete: '配置完整',
  notConfigured: '未配置',
  diagnostics: '连接诊断',
  diagPending: '（正在收集…）',
  catalogueMismatch: '已保存但未出现在 Host 目录中的 provider：',
  catalogueMismatchSuffix: '。代理配置仍会保留。',
  missingProviderTitle: '目录中缺失',
  missingProviderHint: '该已保存 provider 不在 Host 目录中：当前未启用，请删除该配置或重新启用对应插件。',
  missingDelete: '删除',
  saveFailedPrefix: '保存失败：',
  sectionLabel: 'Provider 代理',
  savedPrefix: '已保存 ',
  close: '关闭',
  copy: '复制',
  copied: '已复制',
  profileManagerTitle: '代理预设',
  profileManagerLead:
    '可被多个 provider 复用的命名端点。内置的「默认预设」就是上方「默认代理」区块，直接在那里编辑。',
  profileAdd: '添加预设',
  profileRename: '重命名',
  profileDelete: '删除',
  profileNameLabel: '预设名称',
  profileNamePlaceholder: '新预设名称，例如 HK-Proxy',
  profileNamePrompt: '新代理预设的名称：',
  profileRenamePrompt: '该代理预设的新名称：',
  profileRenameConfirm: '保存名称',
  cancel: '取消',
  profileNameTaken: '已存在同名预设。',
  profileDeleteConfirm: '确认删除该代理预设？',
  profileDeleteInUse: '以下 provider 绑定在该预设上，删除后将不再走代理，直到重新绑定：\n',
  profileDeleteSearchInUse:
    '搜索分流也绑定在该预设上（searchProxyProfileId），删除后搜索请求会被拒绝，直到重新绑定预设。',
  profileDeleteFailoverInUse: '以下路由或预设将该预设作为备用节点，删除后会移除该引用：\n',
  profileDeleteDefaultLabel: '默认代理',
  profileUsedBy: '被以下 provider 使用：',
  profileBinding: '端点来源',
  profileBindingOwn: '独立自定义配置',
  profileBindingPrefix: '预设：',
  inheritingProfile: '使用预设 ',
  profileMissing: '绑定的预设「',
  profileMissingSuffix: '」已不存在，该 provider 不会走代理。',
  profileMissingOption: '（已缺失）',
  profileNoneOption: '（无）',
  profileUnusable: '绑定的预设「',
  profileUnusableSuffix: '」不可用，该 provider 不会走代理：',
  quickImport: '常用客户端…',
  quickImportEnv: '从环境变量：',
  quickImportEnvNone: '从环境变量（未检测到）',
  quickImportEnvCredentials: '该环境变量还带了凭据，请在下方补填。',
  loadHostTemplate: '载入官方上游域名：',
  backupExport: '备份配置',
  backupImport: '恢复配置',
  backupIncludePasswords: '备份中是否包含代理密码？\n\n确定 = 包含；取消 = 所有密码字段留空。',
  backupWithPasswords: '已导出备份（包含密码，请妥善保管）',
  backupWithoutPasswords: '已导出备份（未包含密码）',
  backupConfirm: '确认用该备份覆盖当前配置？\n\nprovider：',
  backupConfirmProviders: '，预设：',
  backupConfirmProfiles: ' 个。',
  backupConfirmSettings: '\n\n全局与高可用设置（高级端点规则、心跳监测、搜索分流、主备切换与重试策略）也会一并被覆盖。',
  backupRestored: '已从备份恢复，provider：',
  backupTitle: '备份与恢复',
  backupLead: '把整份代理配置存成 JSON 文件，或从文件恢复。',
  tabProviders: 'Provider 列表',
  tabPresets: '代理预设',
  tabGlobal: '全局设置',
  tabBackup: '备份与恢复',
  tabsAriaLabel: '设置分区',
  proxyTls: '启用 TLS 加密隧道 (SOCKS5 over TLS)',
  proxyTlsHint: '对 SOCKS5 代理服务器建连启用 TLS 传输加密（socks5s / Proxy TLS）。',
  proxyTlsInsecure: '允许自签名证书（跳过证书验证）',
  proxyTlsInsecureWarning: '[安全警告] 已跳过代理证书校验，易受中间人劫持攻击。仅建议在内网测试或自签证书环境使用。',
  enableLabel: '启用',
}

/**
 * Pick the dictionary for this render.
 *
 * The shell's own locale dictionary wins when it carries a translated entry, so
 * the page follows the application language instead of second-guessing it.
 * Chinese is the fallback because that is the operator's language.
 */
function stringsFor(ctx: any): Record<string, any> {
  const language = localeOf(ctx)
  const bundled = language === 'en' ? EN : ZH
  const translated = ((): Record<string, string> | undefined => {
    try {
      const service = optionalService(ctx, 'locale')
      const bound = service?.bind?.('dshProviderProxy')
      const value = typeof bound === 'function' ? bound('title') : undefined
      if (typeof value === 'string' && value.length > 0) return { title: value } as never
    } catch {
      // no locale dictionary available
    }
    return undefined
  })()
  return { ...bundled, ...(translated ?? {}) }
}

/**
 * The client module system's resolver.
 *
 * The loader calls `factory(require)` and that parameter shadows Node's
 * `require` inside the emitted CJS, so this describes the module-table
 * resolver, not Node's.
 */
declare function require(specifier: string): unknown
