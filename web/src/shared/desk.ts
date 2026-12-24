// Data layer: polls the server's /api/state (an empty answer while nothing changed), groups messages into conversations,
// and loads the replies on screen together from /api/requests. A message's steps come from /api/request/<id> only while
// they are open. Writes live in actions.ts.
import DOMPurify from "dompurify"
import { marked } from "marked"
import { useEffect, useMemo, useRef, useState } from "react"

export type Status = "queued" | "running" | "done" | "failed" | "stopped" | "cancelled"

// `open` until the tool returns. `approx`: the CLI gave no time, so these are the seconds at which the server saw it.
export interface Step { tool?: string; detail?: string; say?: string; startedAt?: string; endedAt?: string; approx?: boolean; open?: boolean }
export interface Choice { model: string; effort: string }
export interface Link { url: string; label: string }

export interface Request {
  id: string
  thread: string
  text: string
  model: string
  provider?: "claude" | "openai"
  effort?: string // the level it ran at, when one was picked or Auto chose one
  stepCount?: number
  modelLabel?: string
  at: string
  startedAt?: string
  finishedAt?: string
  status: Status
  result?: string
  exitCode?: number | null
  durationMs?: number
  turns?: number
  tokens?: number
  outputTokens?: number
  contextTokens?: number
  contextWindow?: number
  runCostUsd?: number
  browserCalls?: number
  subagents?: number
  refused?: { tool: string; what?: string; rule?: string }[]
  needs?: string[]
  links?: Link[]
  lastStep?: Step | null
  stopRequested?: boolean
}

export interface Detail extends Request {
  steps?: Step[]; draft?: string; stderr?: string
  updates?: string[]; updateCount?: number // the agent's own sentences so far, newest last, and how many there are in all
  activity?: Step[] // the tool calls in progress
}

export interface State {
  generatedAt: string
  version: string
  requests: Request[] // newest first
  titles: Record<string, string>
  archived: Record<string, string>
  models: Record<string, string> // alias -> label, e.g. opus -> "Opus 5.5"
  providers: Record<string, "claude" | "openai"> // alias -> which CLI runs it
  chosenModel: string // the defaults for a new conversation
  chosenEffort: string
  choices: Record<string, Choice> // conversation -> what its next message runs with
  efforts: string[]
  defaultEffort: string // DESK_EFFORT, or empty for the CLI's own default
  permission: { confirm: "dialog" | "none" | "unavailable"; scopes: { id: string; label: string; path: string }[] }
  timeoutSeconds: number
  maxParallel: number
  workdir: string
  permissionMode: string
}

export interface Usage { tokens: number; output: number; cost: number; ms: number; model: string; ctx: number; window: number; pct: number | null }

export interface Thread {
  id: string
  title: string
  items: Request[] // oldest first
  first: Request
  last: Request
  chip: Request // the running reply, else the newest message
  active: boolean
  archived: boolean
  needs: { id: string; items: string[] } | null
  refused: number
  usage: Usage
  when: string
}

const ACTIVE = new Set<Status>(["queued", "running"])
export const isActive = (r: Request) => ACTIVE.has(r.status)

export function threadUsage(items: Request[]): Usage {
  const u: Usage = { tokens: 0, output: 0, cost: 0, ms: 0, model: "", ctx: 0, window: 0, pct: null }
  for (const r of items) { u.tokens += r.tokens || 0; u.output += r.outputTokens || 0; u.cost += r.runCostUsd || 0; u.ms += r.durationMs || 0 }
  const rev = [...items].reverse()
  u.model = rev.find((r) => r.modelLabel)?.modelLabel || ""
  const withCtx = rev.find((r) => r.contextTokens)
  if (withCtx) { u.ctx = withCtx.contextTokens || 0; u.window = rev.find((r) => r.contextWindow)?.contextWindow || 0 }
  u.pct = u.ctx && u.window ? Math.round((100 * u.ctx) / u.window) : null
  return u
}

// Conversations newest first, messages oldest first inside one.
export function group(state: State): Thread[] {
  const map = new Map<string, Request[]>()
  for (const r of [...state.requests].reverse()) {
    if (!map.has(r.thread)) map.set(r.thread, [])
    map.get(r.thread)!.push(r)
  }
  return [...map.entries()].map(([id, items]) => {
    const last = items[items.length - 1]
    const chip = items.find((r) => r.status === "running") || last
    const finished = [...items].reverse().find((r) => r.status === "done" || r.status === "failed")
    const needs = finished?.needs?.length ? { id: finished.id, items: finished.needs } : null
    return {
      id, items, first: items[0], last, chip, needs,
      title: state.titles[id] || items[0].text,
      active: items.some(isActive),
      archived: !!state.archived[id],
      refused: finished?.refused?.length || 0,
      usage: threadUsage(items),
      when: last.finishedAt || last.startedAt || last.at,
    }
  }).sort((a, b) => String(b.when).localeCompare(String(a.when)))
}

export function statusLabel(r: Request): string {
  return ({ queued: "queued", running: "working", done: "done", failed: "failed", stopped: "stopped", cancelled: "cancelled" } as Record<string, string>)[r.status] || r.status
}

export const fmtTok = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n || 0)

export function ago(iso?: string, now = Date.now()): string {
  if (!iso) return ""
  const s = Math.max(0, (now - Date.parse(iso)) / 1000)
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} d ago`
}

export const local = (iso?: string) => iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""

export function duration(ms?: number): string {
  if (!ms) return ""
  return ms >= 120000 ? `${Math.round(ms / 60000)} min` : `${Math.max(1, Math.round(ms / 1000))} s`
}

// Replies are Markdown written by the agent; render and sanitise them. Finished replies never change, so the HTML is
// cached by text and a poll does not re-parse every visible reply.
const MD_CACHE = new Map<string, string>()
function cached(key: string, make: () => string): string {
  let html = MD_CACHE.get(key)
  if (html === undefined) {
    html = make()
    if (MD_CACHE.size > 600) MD_CACHE.delete(MD_CACHE.keys().next().value as string)
    MD_CACHE.set(key, html)
  }
  return html
}

export function markdownHtml(text: string): string {
  return cached(`b:${text || ""}`, () =>
    DOMPurify.sanitize(marked.parse(text || "", { async: false, gfm: true, breaks: false }) as string, { ADD_ATTR: ["target"] }))
}

export function inlineMarkdownHtml(text: string): string {
  return cached(`i:${text || ""}`, () => DOMPurify.sanitize(marked.parseInline(text || "", { async: false, gfm: true }) as string))
}

// Keep the previous object for every message that did not change, so components (and React.memo) skip their work.
function sameJson(a: unknown, b: unknown) { return a === b || JSON.stringify(a) === JSON.stringify(b) }

function shareRequests(prev: State | null, next: State): State {
  if (!prev) return next
  const old = new Map(prev.requests.map((r) => [r.id, r]))
  return { ...next, requests: next.requests.map((r) => { const o = old.get(r.id); return o && sameJson(o, r) ? o : r }) }
}

function shareThreads(prev: Thread[], next: Thread[]): Thread[] {
  const old = new Map(prev.map((t) => [t.id, t]))
  return next.map((t) => {
    const o = old.get(t.id)
    if (!o || o.title !== t.title || o.archived !== t.archived || o.items.length !== t.items.length || o.items.some((r, i) => r !== t.items[i])) return t
    return o
  })
}

// Polls every second while anything is queued or running, else every 10 s, and at once after an action
// (the "desk-refresh" event from actions.ts). A hidden tab polls every 10 s.
export function useDesk() {
  const [state, setState] = useState<State | null>(null)
  const [error, setError] = useState<string | null>(null)
  const poll = useRef<() => Promise<void>>(async () => {})
  useEffect(() => {
    let stop = false
    let timer: ReturnType<typeof setTimeout>
    let busy = true
    let version = ""
    const tick = async () => {
      clearTimeout(timer)
      try {
        const res = await fetch(`/api/state?v=${version}`, { cache: "no-store" })
        if (!res.ok) throw new Error(`The server answered ${res.status}`)
        if (res.status !== 204) {
          const body = (await res.json()) as State
          // The page is read from disk and the server is not, so after an update the page can be ahead of it.
          if (!body.choices) throw new Error("This page is newer than the running server: restart Agent Desk")
          version = body.version
          busy = body.requests.some(isActive)
          if (!stop) setState((prev) => shareRequests(prev, body))
        }
        if (!stop) setError(null)
      } catch (e) {
        if (!stop) setError(e instanceof Error ? e.message : String(e))
      }
      if (!stop) timer = setTimeout(tick, document.hidden || !busy ? 10000 : 1000)
    }
    const now = () => { if (!stop) void tick() }
    poll.current = tick
    void tick()
    window.addEventListener("desk-refresh", now)
    document.addEventListener("visibilitychange", now)
    return () => { stop = true; clearTimeout(timer); window.removeEventListener("desk-refresh", now); document.removeEventListener("visibilitychange", now) }
  }, [])
  const last = useRef<Thread[]>([])
  const threads = useMemo(() => {
    const next = state ? shareThreads(last.current, group(state)) : []
    last.current = next
    return next
  }, [state])
  return { state, threads, error, poll }
}

const BATCH = 40 // the most messages the server sends in one call

// The full reply, or the live sentences and draft, of a conversation's newest `recent` messages (the ones on screen) and
// any still running; running ones refresh every second. Older messages fall back to their list row.
export function useDetails(thread: Thread | undefined, recent: number) {
  const [details, setDetails] = useState<Record<string, Detail>>({})
  const cache = useRef<Record<string, Detail>>({})
  const threadRef = useRef(thread)
  threadRef.current = thread
  // Restart only when a message is added or changes status, not on every poll, so slow fetches are not dropped.
  const sig = thread ? `${thread.id}|${thread.items.slice(-recent).map((r) => `${r.id}:${r.status}`).join(",")}` : ""
  useEffect(() => {
    const t = threadRef.current
    if (!t) return
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      const now = threadRef.current || t
      const wanted = now.items.filter((r, i) => i >= now.items.length - recent || isActive(r))
        .filter((r) => {
          const had = cache.current[r.id]
          return r.status !== "queued" && !(had && had.status === r.status && !isActive(r) && sameJson(had.needs, r.needs))
        })
      for (let i = 0; i < wanted.length; i += BATCH) {
        try {
          const res = await fetch(`/api/requests?ids=${wanted.slice(i, i + BATCH).map((r) => r.id).join(",")}`, { cache: "no-store" })
          for (const d of ((await res.json()) as { requests: Detail[] }).requests) cache.current[d.id] = d
          if (alive) setDetails({ ...cache.current })
        } catch { /* keep the list rows; the next load tries again */ }
      }
      if (alive && (threadRef.current || t).items.some((r) => r.status === "running")) timer = setTimeout(load, 1000)
    }
    setDetails({ ...cache.current })
    void load()
    return () => { alive = false; clearTimeout(timer) }
  }, [sig, recent])
  return details
}

// Everything about one message, steps included, while something on screen shows it; a running one refreshes.
export function useFullDetail(id: string, open: boolean, running: boolean) {
  const [detail, setDetail] = useState<Detail | null>(null)
  useEffect(() => {
    if (!open) return
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      let got = false
      try {
        const res = await fetch(`/api/request/${id}`, { cache: "no-store" })
        got = res.ok
        const d = got ? ((await res.json()) as Detail) : null
        if (alive && d) setDetail(d)
      } catch { /* tried again below */ }
      if (alive && (running || !got)) timer = setTimeout(load, got ? 1000 : 3000)
    }
    void load()
    return () => { alive = false; clearTimeout(timer) }
  }, [id, open, running])
  return detail
}

// Conversations matching a search, or null while the box is empty: id -> an excerpt. Searched on the server, which has
// the whole replies.
export function useSearch(query: string) {
  const q = query.trim()
  const [found, setFound] = useState<{ q: string; matches: Map<string, string> } | null>(null)
  useEffect(() => {
    if (!q) return
    const stop = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, { cache: "no-store", signal: stop.signal })
        const body = (await res.json()) as { matches: { thread: string; excerpt: string }[] }
        setFound({ q, matches: new Map(body.matches.map((m) => [m.thread, m.excerpt])) })
      } catch { /* typing went on, or the server is away; the last results stay */ }
    }, 180)
    return () => { clearTimeout(timer); stop.abort() }
  }, [q])
  return q ? { matches: found?.matches || null, pending: found?.q !== q } : null
}

export type Filter = "all" | "active" | "needs" | "archived"
export function filterThreads(threads: Thread[], filter: Filter): Thread[] {
  if (filter === "archived") return threads.filter((t) => t.archived)
  const open = threads.filter((t) => !t.archived)
  if (filter === "active") return open.filter((t) => t.active)
  if (filter === "needs") return open.filter((t) => !!t.needs)
  return open
}
