// Helpers for the page. Pure functions only (no components), so the component files stay Fast Refresh friendly.
import { statusLabel, type Link, type Request, type State, type Step, type Thread } from "@/shared/desk"

export type Tone = "sky" | "amber" | "pink" | "violet" | "neutral" | "green" | "red"

// Colour of a status label: "working" reads blue, "done" green, "failed" red.
export function statusTone(r: Request): { tone: Tone; live: boolean } {
  switch (statusLabel(r)) {
    case "working": return { tone: "sky", live: true }
    case "done": return { tone: "green", live: false }
    case "failed": case "stopped": return { tone: "red", live: false }
    default: return { tone: "neutral", live: false }
  }
}

export const ctxTone = (pct: number | null) => (pct ?? 0) >= 90 ? "text-red-600 dark:text-red-400 font-semibold" : (pct ?? 0) >= 70 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"
export const ctxBar = (pct: number | null) => (pct ?? 0) >= 90 ? "bg-red-500" : (pct ?? 0) >= 70 ? "bg-amber-500" : "bg-sky-500"

// "mcp__claude-in-chrome__navigate" reads better as "claude-in-chrome / navigate".
export function shortTool(tool: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(tool)
  return m ? `${m[1].replace(/^claude_ai_/, "")} / ${m[2]}` : tool
}

// A tool call in plain words, for the line that says what a run is doing now.
export function doing({ tool = "", detail = "" }: Step): string {
  const file = detail.split("/").pop() || detail
  switch (tool) {
    case "Bash": return detail || "Running a command"
    case "Agent": case "Task": return `Helper agent: ${detail || "working"}`
    case "Read": return `Reading ${file}`
    case "Edit": case "Write": case "MultiEdit": case "NotebookEdit": return `Editing ${file}`
    case "Grep": case "Glob": return `Searching files for ${detail}`
    case "WebSearch": return `Searching the web: ${detail}`
    case "WebFetch": return `Opening ${detail}`
  }
  if (tool.startsWith("mcp__")) return `Using ${shortTool(tool).replace(" / ", ": ").replace(/_/g, " ")}`
  return `${tool}${detail ? `: ${detail}` : ""}`
}

export function clock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  return s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

// How long a finished step took, in ms, or null when that is not known.
export const took = (s: Step) => s.startedAt && s.endedAt ? Math.max(0, Date.parse(s.endedAt) - Date.parse(s.startedAt)) : null

// Why a queued message has not started: the earlier reply it waits for, else a free run slot.
export function queuedWhy(t: Thread, r: Request, slots: number): string {
  const before = t.items.slice(0, t.items.findIndex((x) => x.id === r.id))
  if (before.some((x) => x.status === "running" || x.status === "queued")) return "Starts when the reply above finishes; a conversation answers one message at a time."
  return `Waiting its turn; it starts when one of the ${slots} run slots frees up.`
}

export function runTime(ms: number): string {
  const mins = Math.round(ms / 60000)
  return mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${Math.max(1, mins)} min`
}

export function sumOf(t: Thread, key: "turns" | "browserCalls" | "subagents") {
  return t.items.reduce((a, r) => a + (r[key] || 0), 0)
}

const HINTS: Record<string, string> = { fable: "most capable", opus: "deepest", sonnet: "balanced", haiku: "quick" }
export function modelOptions(models: Record<string, string>, providers: Record<string, string> = {}) {
  const of = (provider: string) => Object.entries(models).filter(([value]) => (providers[value] || "claude") === provider)
    .map(([value, label]) => ({ value, label: `${label}${HINTS[value] ? ` (${HINTS[value]})` : ""}` }))
  return [{ label: "Claude (Claude Code)", options: of("claude") }, { label: "OpenAI (Codex)", options: of("openai") }].filter((g) => g.options.length)
}
const EFFORT_NAMES: Record<string, string> = { default: "Default", auto: "Auto", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" }
export const effortName = (key: string) => EFFORT_NAMES[key] || key
export const effortOptions = (s: State) => [{ label: "Effort", options: s.efforts.map((value) => ({
  value, label: value === "default" && s.defaultEffort ? `Default (${effortName(s.defaultEffort).toLowerCase()})` : effortName(value),
})) }]
export const EFFORT_HELP = "How hard the model thinks; higher is slower and uses more. Default is Claude Code's or Codex's own setting (or DESK_EFFORT). Auto uses Low for a quick status or time question or a short summary, and Default for everything else."

export const modelName = (models: Record<string, string>, key: string) => models[key] || key

// The newest reply that ran on a model, for "your next message uses another model".
export const lastModelRun = (t: Thread) => [...t.items].reverse().find((r) => r.finishedAt && r.model)

export const IDEAS = [
  "Summarise what changed in my projects' git history this week, with links.",
  "Find every TODO in this folder and group them by how urgent they look.",
  "Review the open pull request on my main repo and list anything risky.",
  "Draft a short status update from my last few days of commits.",
]

// Every link the replies mentioned, newest first, each once.
export function allLinks(t: Thread): Link[] {
  const seen = new Set<string>()
  const out: Link[] = []
  for (const r of [...t.items].reverse()) for (const l of r.links || []) if (!seen.has(l.url)) { seen.add(l.url); out.push(l) }
  return out
}
