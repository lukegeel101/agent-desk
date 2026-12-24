// All state lives in one JSON file, written atomically (temp file, then rename) after every change.
// Each run's raw event stream goes to runs/<id>.jsonl and its error output to runs/<id>.err. runs/<id>.tools.json holds
// tool times only for a run whose events carried none (Codex).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const EMPTY = () => ({ requests: [], titles: {}, needsDone: {}, archived: {}, model: "", effort: "", threadPicks: {} })

export class Store {
  constructor(dir) {
    this.dir = dir
    this.runs = join(dir, "runs")
    mkdirSync(this.runs, { recursive: true })
    this.file = join(dir, "state.json")
    this.state = EMPTY()
    if (existsSync(this.file)) this.state = { ...EMPTY(), ...JSON.parse(readFileSync(this.file, "utf8")) }
  }

  save() {
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.state))
    renameSync(tmp, this.file)
  }

  get requests() { return this.state.requests } // oldest first
  find(id) { return this.state.requests.find((r) => r.id === id) }
  thread(id) { return this.state.requests.filter((r) => r.thread === id) }

  // Conversations in which every word appears, newest first, each with a short excerpt around the first word. It reads
  // titles, messages and whole replies, archived conversations included.
  search(query, limit = 200) {
    const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 12)
    if (!words.length) return []
    const threads = new Map()
    for (const r of this.state.requests) {
      if (!threads.has(r.thread)) threads.set(r.thread, [String(this.state.titles[r.thread] || "")])
      threads.get(r.thread).push(String(r.text || ""), String(r.result || ""))
    }
    const found = []
    for (const [thread, texts] of [...threads].reverse()) {
      const lower = texts.map((t) => t.toLowerCase())
      if (!words.every((w) => lower.some((t) => t.includes(w)))) continue
      const i = lower.findIndex((t, n) => n > 0 && t.includes(words[0]))
      let excerpt = ""
      if (i > 0) {
        const at = lower[i].indexOf(words[0])
        const from = Math.max(0, at - 50)
        excerpt = `${from ? "…" : ""}${texts[i].slice(from, at + 90).replace(/[*`#]+/g, "").replace(/\s+/g, " ").trim()}${at + 90 < texts[i].length ? "…" : ""}`
      }
      found.push({ thread, excerpt })
      if (found.length >= limit) break
    }
    return found
  }

  add(request) { this.state.requests.push(request); this.save(); return request }
  update(id, patch) {
    const r = this.find(id)
    if (r) { Object.assign(r, patch); this.save() }
    return r
  }

  runFile(id) { return join(this.runs, `${id}.jsonl`) }
  toolsFile(id) { return join(this.runs, `${id}.tools.json`) }
  errFile(id) { return join(this.runs, `${id}.err`) }
}
