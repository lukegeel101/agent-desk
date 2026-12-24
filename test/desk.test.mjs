import assert from "node:assert/strict"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, it } from "node:test"

import { loadConfig } from "../server/config.mjs"
import { createDesk } from "../server/index.mjs"
import { addPermissions, confirmKind } from "../server/permissions.mjs"
import { linksFrom, LogReader, modelLabel, needsFromReply, Progress, ruleFor } from "../server/progress.mjs"
import { routineQuestion, statusQuestion } from "../server/questions.mjs"

const FAKE = join(import.meta.dirname, "fake-claude.mjs")
const FAKE_CODEX = join(import.meta.dirname, "fake-codex.mjs")

describe("progress", () => {
  it("labels models", () => {
    assert.equal(modelLabel("claude-opus-5-5"), "Opus 5.5")
    assert.equal(modelLabel("claude-haiku-4-5-20251001"), "Haiku 4.5")
    assert.equal(modelLabel("other"), "other")
  })
  it("reads the to-do list from a reply", () => {
    assert.deepEqual(needsFromReply("Done.\n\n## What you need to do\n1. Sign in\n2. Approve\n   the PR\n\n## Notes\n- not this"), ["Sign in", "Approve the PR"])
    assert.deepEqual(needsFromReply("**What you need to do**\n- Nothing"), [])
    assert.deepEqual(needsFromReply("No section here.\n- item"), [])
  })
  it("collects links once", () => {
    assert.deepEqual(linksFrom("See https://a.com/x. And (https://a.com/x) https://b.org"), [
      { url: "https://a.com/x", label: "a.com/x" }, { url: "https://b.org", label: "b.org" }])
  })
  it("streams the draft and ignores subagent text", () => {
    const p = new Progress()
    p.feed(JSON.stringify({ type: "stream_event", event: { type: "message_start" } }))
    p.feed(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hi" } } }))
    p.feed(JSON.stringify({ type: "stream_event", parent_tool_use_id: "x", event: { type: "content_block_delta", delta: { type: "text_delta", text: "sub" } } }))
    p.feed("not json")
    assert.equal(p.out().draft, "Hi")
  })
  it("suggests a rule for a refused action", () => {
    assert.equal(ruleFor("Bash", { command: "npm test" }), "Bash(npm test)")
    assert.equal(ruleFor("Bash", { command: "echo $(whoami)" }), "")
    assert.equal(ruleFor("Bash", { command: "npm test 2>&1 | tail -5" }), "")
    assert.equal(ruleFor("mcp__linear__save_issue", {}), "mcp__linear__save_issue")
    assert.equal(ruleFor("Write", { file_path: "/x" }), "")
  })
  it("reads a Codex run: steps, reply, tokens, and a notice that is not a failure", () => {
    const p = new Progress()
    for (const e of [
      { type: "thread.started", thread_id: "abc" },
      { type: "item.completed", item: { id: "i0", type: "error", message: "only a notice" } },
      { type: "item.started", item: { id: "i1", type: "command_execution", command: "/bin/zsh -lc 'ls -la'" } },
      { type: "item.completed", item: { id: "i1", type: "command_execution", command: "/bin/zsh -lc 'ls -la'" } },
      { type: "item.completed", item: { id: "i2", type: "agent_message", text: "All done" } },
      { type: "turn.completed", usage: { input_tokens: 900, output_tokens: 100 } },
    ]) p.feed(JSON.stringify(e))
    const o = p.out()
    assert.equal(o.session, "abc")
    assert.deepEqual(o.steps.map(({ tool, detail, say }) => say || [tool, detail]), [["Bash", "'ls -la'"], "All done"])
    assert.equal(o.steps[0].startedAt, undefined) // nobody watched it, so its times are unknown, not made up
    assert.deepEqual([o.updates, o.draft], [["All done"], ""])
    assert.deepEqual([o.result.text, o.result.isError, o.usage.tokens, o.usage.outputTokens], ["All done", false, 1000, 100])
  })
})

describe("live sentences and tool times", () => {
  const say = (id, type, text, extra) => JSON.stringify({ type: "assistant", message: { id, content: [type === "text" ? { type, text } : { type, thinking: text }] }, ...extra })
  const event = (e, extra) => JSON.stringify({ type: "stream_event", event: e, ...extra })
  const delta = (text) => event({ type: "content_block_delta", delta: { type: "text_delta", text } })
  const start = (id) => event({ type: "message_start", message: { id } })

  it("keeps the main agent's sentences, and never empty thinking or a helper agent's", () => {
    const p = new Progress()
    p.feed(say("a", "thinking", ""))
    p.feed(say("a", "thinking", "First I read it."))
    p.feed(say("a", "thinking", "First I read it."))
    p.feed(say("h", "thinking", "helper talk", { parent_tool_use_id: "x" }))
    p.feed(say("b", "text", "Now I fix it."))
    p.feed(say("c", "thinking", 7))
    const o = p.out()
    assert.deepEqual([o.updates, o.updateCount], [["First I read it.", "Now I fix it."], 2])
    assert.ok(o.steps.some((s) => s.say === "First I read it.")) // still readable once the run is over
  })
  it("never shows a sentence twice while it is also the draft", () => {
    const p = new Progress()
    p.feed(start("m")); p.feed(delta("One."))
    p.feed(say("m", "text", "One."))
    assert.deepEqual([p.out().updates, p.out().updateCount, p.out().draft], [[], 0, "One."])
    p.feed(say("m", "thinking", "Two."))
    assert.deepEqual([p.out().updates, p.out().draft], [["One.", "Two."], ""])
    p.feed(delta("Three.")); p.feed(say("m", "text", "Three."))
    assert.deepEqual([p.out().updates, p.out().draft], [["One.", "Two."], "Three."])
    p.feed(start("n"))
    assert.deepEqual(p.out().updates, ["One.", "Two.", "Three."])
  })
  it("keeps the newest 30 sentences with their count, and closes a code fence it cuts", () => {
    const p = new Progress()
    for (let i = 0; i < 40; i++) p.feed(say(`m${i}`, "text", `s${i}`))
    assert.deepEqual([p.out().updates.length, p.out().updates[0], p.out().updateCount], [30, "s10", 40])
    p.feed(say("z", "text", `\`\`\`\n${"x".repeat(13000)}`))
    assert.match(p.out().updates.at(-1), /…\n```$/)
  })
  it("times the main agent's tool calls from the events, and lists the ones in progress", () => {
    const p = new Progress()
    const use = (id, extra) => JSON.stringify({ type: "assistant", timestamp: "2026-01-01T00:00:00Z", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command: "npm test" } }] }, ...extra })
    p.feed(use("a")); p.feed(use("b")); p.feed(use("c", { parent_tool_use_id: "a" }))
    p.feed(JSON.stringify({ type: "user", timestamp: "2026-01-01T00:00:09Z", message: { content: [{ type: "tool_result", tool_use_id: "a" }] } }), "2027-01-01T00:00:00Z")
    assert.deepEqual(p.out().activity, [{ tool: "Bash", detail: "npm test", startedAt: "2026-01-01T00:00:00Z", approx: undefined }])
    assert.equal(p.out().steps[0].endedAt, "2026-01-01T00:00:09Z")
    assert.equal(p.seenTimes(), null)
    p.feed(JSON.stringify({ type: "result", result: "ok" }))
    assert.deepEqual([p.out().activity, p.out().steps[1].open], [[], true])
  })
  it("reads a character split between two reads, and survives an event of an unknown shape", () => {
    const dir = mkdtempSync(join(tmpdir(), "desk-log-"))
    const file = join(dir, "x.jsonl")
    const line = Buffer.from(`${JSON.stringify({ type: "assistant", message: { content: 5 } })}\n${say("a", "text", "café ✓")}\n`)
    const cutAt = line.indexOf(Buffer.from("✓")) + 1
    const reader = new LogReader(file)
    writeFileSync(file, line.subarray(0, cutAt)); reader.read()
    appendFileSync(file, line.subarray(cutAt))
    assert.deepEqual(reader.read().out().updates, ["café ✓"])
    assert.equal(new LogReader(dir).read().out().stepCount, 0) // unreadable (a folder): no throw, tried again next time
    rmSync(dir, { recursive: true, force: true })
  })
  it("recognises only a whole status or routine question", () => {
    for (const t of ["Any update?", "status", "How's it going?", "what is it waiting on", "Please give me a status update.", "are you done yet?"]) assert.ok(statusQuestion(t), t)
    for (const t of ["any update? also deploy it", "update the readme", "status of the Acme deal", "fix the status page", "is it safe to delete?", ""]) assert.ok(!statusQuestion(t), t)
    assert.ok(routineQuestion("What time is it?") && routineQuestion("Summarize this: a short note about lunch"))
    assert.ok(!routineQuestion("Summarize the repository"))
  })
})

describe("desk end to end with a fake claude", () => {
  let dir, server, base, desk
  const asked = [] // what the confirmation dialog was asked, and what "the person at the screen" answers
  let answer = true
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "desk-"))
    process.env.CODEX_HOME = join(dir, "codex-home") // the fake codex writes its session files here
    const config = loadConfig({ DESK_DATA: dir, DESK_CLAUDE: FAKE, DESK_WORKDIR: dir, DESK_MAX_PARALLEL: "2", DESK_PORT: "1",
      DESK_CODEX: FAKE_CODEX, CODEX_HOME: join(dir, "codex-home"), DESK_OPENAI_MODELS: "gpt-test=GPT Test", DESK_CLAUDE_HOME: join(dir, "claude-home") })
    const made = createDesk(config, { confirm: async (message) => { asked.push(message); return answer } })
    server = made.server
    desk = made.desk
    desk.recover()
    await new Promise((r) => server.listen(0, "127.0.0.1", r))
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(() => { desk.stopAll(); server.close(); rmSync(dir, { recursive: true, force: true }) })

  const post = (path, body, headers = { "X-Desk": "1" }) =>
    fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) })
  const state = async () => (await fetch(`${base}/api/state`)).json()
  async function until(check, ms = 8000) {
    const end = Date.now() + ms
    for (;;) {
      const s = await state()
      if (check(s)) return s
      if (Date.now() > end) throw new Error(`timed out: ${JSON.stringify(s.requests.map((r) => r.status))}`)
      await new Promise((r) => setTimeout(r, 50))
    }
  }

  it("refuses writes without the X-Desk header", async () => {
    assert.equal((await post("/api/send", { text: "hi" }, {})).status, 403)
  })

  it("runs a message, resumes the session for a follow-up, and titles the conversation", async () => {
    const sent = await (await post("/api/send", { text: "first task", model: "opus" })).json()
    assert.equal(sent.ok, true)
    let s = await until((s) => s.requests.find((r) => r.id === sent.id)?.status === "done")
    let r = s.requests.find((x) => x.id === sent.id)
    assert.match(r.result, /Done \(new\): first task/)
    assert.equal(r.modelLabel, "Opus 5.5")
    assert.deepEqual(r.needs, ["Approve the PR", "Sign in to the dashboard"])
    assert.equal(r.links[0].url, "https://example.com/pr/1")
    assert.equal(r.tokens, 240)
    assert.equal(r.contextWindow, 200000)
    await until((s) => s.titles[sent.thread] === "Fake Title For Test")

    const d = await (await fetch(`${base}/api/request/${sent.id}`)).json()
    assert.deepEqual(d.steps.map((s) => s.say || s.detail), ["I'll look at the folder first.", "/x/notes.md", "List files"])
    assert.equal(Math.round((Date.parse(d.steps[1].endedAt) - Date.parse(d.steps[1].startedAt)) / 1000), 3)
    assert.equal(r.stepCount, 3)

    const follow = await (await post("/api/send", { text: "second", model: "haiku", thread: sent.thread })).json()
    s = await until((s) => s.requests.find((r) => r.id === follow.id)?.status === "done")
    assert.match(s.requests.find((x) => x.id === follow.id).result, /Done \(resumed\): second/)

    assert.equal((await (await post("/api/needs-done", { id: sent.id })).json()).ok, true)
    s = await state()
    assert.equal(s.requests.find((x) => x.id === sent.id).needs, undefined)
  })

  it("reports failures, refusals and runs that end without a reply", async () => {
    const a = await (await post("/api/send", { text: "fail refuse" })).json()
    const b = await (await post("/api/send", { text: "die" })).json()
    const s = await until((s) => ["failed"].includes(s.requests.find((r) => r.id === a.id)?.status)
      && s.requests.find((r) => r.id === b.id)?.status === "failed")
    assert.equal(s.requests.find((r) => r.id === a.id).result, "It broke.")
    assert.match(s.requests.find((r) => r.id === b.id).result, /without a reply/)
    const d = await (await fetch(`${base}/api/request/${a.id}`)).json()
    assert.equal(d.refused[0].tool, "Bash")
  })

  it("queues a follow-up behind a running reply and stops on request", async () => {
    const a = await (await post("/api/send", { text: "sleep please" })).json()
    const b = await (await post("/api/send", { text: "after", thread: a.thread })).json()
    let s = await until((s) => s.requests.find((r) => r.id === a.id)?.lastStep?.tool === "Bash")
    assert.equal(s.requests.find((r) => r.id === b.id).status, "queued")
    assert.equal(s.requests.find((r) => r.id === a.id).lastStep.tool, "Bash")
    assert.equal((await (await post("/api/stop", { id: a.id })).json()).ok, true)
    s = await until((s) => s.requests.find((r) => r.id === a.id)?.status === "stopped"
      && s.requests.find((r) => r.id === b.id)?.status === "done")
  })

  it("offers OpenAI models, runs one through codex, and hands the conversation over on a switch", async () => {
    let s = await state()
    assert.equal(s.models["gpt-test"], "GPT Test")
    assert.deepEqual([s.providers.opus, s.providers["gpt-test"]], ["claude", "openai"])

    const a = await (await post("/api/send", { text: "alpha task", model: "sonnet" })).json()
    await until((s) => s.requests.find((r) => r.id === a.id)?.status === "done")
    const b = await (await post("/api/send", { text: "beta task", model: "gpt-test", thread: a.thread })).json()
    s = await until((s) => s.requests.find((r) => r.id === b.id)?.status === "done")
    let r = s.requests.find((x) => x.id === b.id)
    assert.equal(r.provider, "openai")
    assert.equal(r.modelLabel, "GPT Test")
    assert.deepEqual([r.tokens, r.outputTokens, r.contextTokens, r.contextWindow], [5050, 50, 2600, 260000])
    assert.equal(r.runCostUsd, undefined)
    const full = (await (await fetch(`${base}/api/request/${b.id}`)).json())
    assert.match(full.result, /^Codex new \[exec --json --skip-git-repo-check --model gpt-test -c sandbox_mode='workspace-write' -\]/)
    assert.match(full.result, /You are running inside Agent Desk/) // a new Codex session reads the desk's rules
    assert.match(full.result, /answered by another model[\s\S]*alpha task[\s\S]*Done \(new\): alpha task[\s\S]*new message:\nbeta task/)
    assert.equal(full.steps[0].tool, "Bash")

    // A second OpenAI message resumes the Codex session and repeats nothing.
    const c = await (await post("/api/send", { text: "gamma task", model: "gpt-test", thread: a.thread })).json()
    await until((s) => s.requests.find((r) => r.id === c.id)?.status === "done")
    const third = (await (await fetch(`${base}/api/request/${c.id}`)).json()).result
    assert.match(third, /^Codex resumed \[exec resume .* 0a1b2c3d-0000-7000-8000-00000000c0de -\] saw: gamma task$/)

    // Back on Claude: its own session resumes, and it is told what Codex did meanwhile.
    const d = await (await post("/api/send", { text: "delta task", model: "sonnet", thread: a.thread })).json()
    await until((s) => s.requests.find((r) => r.id === d.id)?.status === "done")
    const fourth = (await (await fetch(`${base}/api/request/${d.id}`)).json()).result
    assert.match(fourth, /^Done \(resumed\): Earlier in this conversation/)
    assert.match(fourth, /beta task[\s\S]*gamma task[\s\S]*new message:\ndelta task/)
    assert.match(fourth, /do not redo that work\.\n\nUser:\nbeta task/) // starts at what Claude has not seen, not at alpha

    const e = await (await post("/api/send", { text: "codexfail", model: "gpt-test" })).json()
    s = await until((s) => s.requests.find((r) => r.id === e.id)?.status === "failed")
    assert.equal(s.requests.find((r) => r.id === e.id).result, "The model refused.")
  })

  const answered = async (id) => { await until((s) => s.requests.find((r) => r.id === id)?.status === "done"); return (await (await fetch(`${base}/api/request/${id}`)).json()) }
  const json = async (path, body) => (await post(path, body)).json()

  it("sends a running reply's sentences and current tool, and answers 204 while nothing changes", async () => {
    const a = await json("/api/send", { text: "sleep a while", model: "opus" })
    await until((s) => s.requests.find((r) => r.id === a.id)?.lastStep?.tool === "Bash")
    const [live] = (await (await fetch(`${base}/api/requests?ids=${a.id},nope,constructor`)).json()).requests
    assert.deepEqual([live.updates, live.updateCount, live.draft], [["I'll look at the folder first."], 1, "Working on it"])
    assert.equal(live.activity[0].detail, "List files")
    assert.ok(live.activity[0].startedAt)
    assert.equal(live.steps, undefined)

    const s = await state()
    assert.equal((await fetch(`${base}/api/state?v=${s.version}`)).status, 204)
    await json("/api/title", { thread: a.thread, title: "Sleeper" })
    assert.equal((await fetch(`${base}/api/state?v=${s.version}`)).status, 200)

    // Side questions: from the record for a status question, from the helper otherwise. Neither touches the queue.
    const before = readFileSync(join(dir, "state.json"), "utf8")
    const ask = (question, status) => json("/api/side-question", { thread: a.thread, question, status })
    const quick = await ask("Any update?", true)
    assert.equal(quick.recorded, true)
    assert.match(quick.answer, /Working for[\s\S]*Now: Bash, List files[\s\S]*Latest update: Working on it/)
    assert.deepEqual(await ask("Deploy it", true), { ok: true, send: true })
    const full = JSON.parse((await ask("What is it doing with the notes?")).answer)
    assert.equal(full.args[full.args.indexOf("--tools") + 1], "")
    assert.ok(full.args.includes("--no-session-persistence") && !full.args.includes("--resume"))
    assert.equal(full.snapshot.messages[0].waitingOn[0].tool, "Bash")
    assert.deepEqual(full.snapshot.messages[0].recentTools, [{ tool: "Read", state: "returned" }, { tool: "Bash", state: "running" }])
    assert.doesNotMatch(JSON.stringify(full.snapshot), /hunter2|secret file text|List files|notes\.md/)
    assert.equal(existsSync(full.cwd), false)
    assert.match((await ask("oldcli")).message, /claude update/)
    const progress = desk.progress
    desk.progress = () => { throw new Error("disk trouble") }
    assert.match((await ask("first try")).message, /disk trouble/) // and the next one still gets its turn
    desk.progress = progress
    const slow = ask("slow one")
    await new Promise((r) => setTimeout(r, 100))
    assert.match((await ask("second")).message, /Another side question/)
    desk.side.stop()
    assert.equal((await slow).ok, false)
    assert.equal((await json("/api/side-question", { thread: "constructor", question: "x" })).ok, false)
    assert.equal((await post("/api/side-question", { thread: a.thread, question: "x" }, {})).status, 403)
    assert.equal(readFileSync(join(dir, "state.json"), "utf8"), before)

    await post("/api/stop", { id: a.id })
    await until((s) => s.requests.find((r) => r.id === a.id)?.status === "stopped")
    assert.deepEqual(await ask("Any update?", true), { ok: true, send: true }) // idle: the agent answers
    const stopped = await (await fetch(`${base}/api/request/${a.id}`)).json()
    assert.equal(stopped.steps[0].say, "I'll look at the folder first.")
  })

  it("keeps model and effort picks to their own conversation", async () => {
    const a = await json("/api/send", { text: "pick one showargs", model: "opus", effort: "high" })
    const b = await json("/api/send", { text: "pick two showargs", model: "haiku" })
    const [ra, rb] = [await answered(a.id), await answered(b.id)]
    assert.match(ra.result, /--effort high/)
    assert.equal(ra.effort, "high")
    assert.doesNotMatch(rb.result, /--effort/)
    assert.equal(rb.effort, undefined)

    await json("/api/model", { model: "sonnet", thread: a.thread })
    await json("/api/effort", { effort: "auto", thread: a.thread })
    let s = await state()
    assert.deepEqual(s.choices[a.thread], { model: "sonnet", effort: "auto" })
    assert.deepEqual(s.choices[b.thread], { model: "haiku", effort: "default" })
    const c = await json("/api/send", { text: "showargs, then deploy", thread: a.thread }) // no model named: the pick applies
    const rc = await answered(c.id)
    assert.match(rc.result, /--model sonnet/)
    assert.doesNotMatch(rc.result, /--effort/)
    const d = await json("/api/send", { text: "any update?", thread: a.thread })
    assert.equal((await answered(d.id)).effort, "low") // Auto, for a routine question

    const chosen = s.chosenModel
    await json("/api/effort", { effort: "max" })
    s = await state()
    assert.deepEqual([s.chosenEffort, s.chosenModel], ["max", chosen])
    assert.equal(s.choices[b.thread].effort, "default")
    await json("/api/effort", { effort: "default" })
    for (const bad of ["ultra", "high' -c x='y", "constructor", null]) assert.equal((await json("/api/effort", { effort: bad })).ok, false)
    assert.equal((await json("/api/model", { model: "constructor" })).ok, false)
    assert.equal((await json("/api/model", { model: "opus", thread: "nope" })).ok, false)

    // A picked level replaces one in DESK_EXTRA_ARGS; the default leaves it alone.
    const extra = desk.config.extraArgs
    desk.config.extraArgs = ["--chrome", "--effort", "low"]
    const row = (id) => desk.args(desk.store.find(id)).join(" ")
    assert.match(row(a.id), /--effort high .*--chrome$/)
    assert.match(row(b.id), /--chrome --effort low$/)
    desk.config.extraArgs = extra
  })

  it("times a Codex run's steps while it runs, and keeps those times", async () => {
    const a = await json("/api/send", { text: "codexwait", model: "gpt-test", effort: "xhigh" })
    const s = await until((s) => s.requests.find((r) => r.id === a.id)?.lastStep?.startedAt)
    assert.equal(s.requests.find((r) => r.id === a.id).lastStep.approx, true)
    const d = await answered(a.id)
    assert.match(d.result, /model_reasoning_effort='xhigh'/)
    const took = Date.parse(d.steps[0].endedAt) - Date.parse(d.steps[0].startedAt)
    assert.ok(took > 1000 && took < 5000, `${took}`)
    rmSync(desk.store.toolsFile(a.id))
    const old = new LogReader(desk.store.runFile(a.id)).read().out()
    assert.equal(old.steps[0].startedAt, undefined) // read again later: unknown rather than made up
  })

  it("searches titles, messages and whole replies, archived ones too", async () => {
    const find = async (q) => (await (await fetch(`${base}/api/search?q=${encodeURIComponent(q)}`)).json()).matches
    const a = await json("/api/send", { text: "the zebra ledger", model: "opus" })
    await answered(a.id)
    await json("/api/title", { thread: a.thread, title: "Stripes" })
    await json("/api/archive", { thread: a.thread })
    assert.deepEqual((await find("ZEBRA dashboard stripes")).map((m) => m.thread), [a.thread])
    assert.match((await find("zebra"))[0].excerpt, /the zebra ledger/)
    assert.deepEqual([await find("zebra unicorn"), await find("  ")], [[], []])
  })

  it("opens a state file from before picks and efforts existed", () => {
    const old = mkdtempSync(join(tmpdir(), "desk-old-"))
    writeFileSync(join(old, "state.json"), JSON.stringify({ requests: [
      { id: "aaaaaa", thread: "t1", text: "x", model: "haiku", status: "done", at: "2026-01-01T00:00:00Z", result: "ok" },
      { id: "bbbbbb", thread: "t2", text: "y", model: "retired-model", status: "done", at: "2026-01-01T00:00:00Z", result: "ok" },
    ], titles: {}, needsDone: {}, archived: {}, model: "opus" }))
    const { desk: d } = createDesk(loadConfig({ DESK_DATA: old, DESK_CLAUDE: FAKE, DESK_CODEX: "/nonexistent" }))
    const s = d.snapshot()
    assert.deepEqual(s.choices, { t1: { model: "haiku", effort: "default" }, t2: { model: "opus", effort: "default" } })
    assert.equal(d.detail("aaaaaa").stepCount, 0)
    rmSync(old, { recursive: true, force: true })
  })

  it("adds permission rules only after the on-screen confirmation, with a backup", async () => {
    const file = join(dir, ".claude", "settings.json")
    const userFile = join(dir, "claude-home", "settings.json")
    mkdirSync(join(dir, ".claude"), { recursive: true })
    writeFileSync(file, JSON.stringify({ env: { KEEP: "1" }, permissions: { allow: ["Bash(ls *)"] } }))
    const add = async (body) => (await post("/api/permissions", body)).json()

    assert.match((await add({ rules: ["not a rule!"], scope: "project" })).message, /does not look like a rule/)
    assert.match((await add({ rules: ["Bash(*)"], scope: "project" })).message, /switch the safety check off/)
    assert.equal(asked.length, 0) // nothing invalid reaches the dialog

    answer = false
    let res = await add({ rules: ["Bash(npm test *)"], scope: "project" })
    assert.equal(res.ok, false)
    assert.match(res.message, /not confirmed/)
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).permissions.allow, ["Bash(ls *)"])

    answer = true
    res = await add({ rules: ["Bash(npm test *)", "Bash(ls *)"], autoMode: ["Pushing to my own feature branches is approved."], scope: "project" })
    assert.equal(res.ok, true)
    assert.match(asked.at(-1), /Bash\(npm test \*\)/)
    assert.doesNotMatch(asked.at(-1), /Bash\(ls \*\)/) // already there, so not asked about again
    const saved = JSON.parse(readFileSync(file, "utf8"))
    assert.deepEqual(saved.permissions.allow, ["Bash(ls *)", "Bash(npm test *)"])
    assert.equal(saved.env.KEEP, "1")
    assert.deepEqual(JSON.parse(readFileSync(userFile, "utf8")).autoMode.allow, ["Pushing to my own feature branches is approved."])
    assert.equal(readdirSync(join(dir, ".claude")).filter((n) => n.startsWith("settings.json.bak-desk-")).length, 1)

    const before = asked.length
    assert.match((await add({ rules: ["Bash(npm test *)"], scope: "project" })).message, /already there/)
    assert.equal(asked.length, before)
    // "This desk's runs only" is the default: kept in the desk's data folder and passed to every Claude run.
    const first = desk.store.requests[0]
    assert.equal(desk.args(first).includes("--settings"), false)
    assert.equal((await add({ rules: ["Bash(./scripts/check.sh)"] })).ok, true)
    const args = desk.args(first)
    assert.deepEqual(JSON.parse(readFileSync(args[args.indexOf("--settings") + 1], "utf8")).permissions.allow, ["Bash(./scripts/check.sh)"])
    assert.match((await add({ rules: ["Read"], scope: "local" })).message, /trusted/)
    assert.equal((await post("/api/permissions", { rules: ["Edit"], scope: "local" }, {})).status, 403)
    assert.deepEqual(JSON.parse(readFileSync(join(dir, ".claude", "settings.local.json"), "utf8")).permissions.allow, ["Read"])
  })

  it("renames and archives conversations", async () => {
    const s = await state()
    const thread = s.requests[0].thread
    assert.equal((await (await post("/api/title", { thread, title: "  My   title " })).json()).ok, true)
    assert.equal((await post("/api/archive", { thread })).status, 200)
    const after = await state()
    assert.equal(after.titles[thread], "My title")
    assert.ok(after.archived[thread])
  })
})

describe("permission confirmation", () => {
  it("is a dialog on macOS, needs zenity on Linux, and never writes when it cannot ask", async () => {
    const dir = mkdtempSync(join(tmpdir(), "desk-perm-"))
    const config = { permissionConfirm: "dialog", claudeHome: join(dir, "home"), workdir: dir, data: join(dir, "data") }
    assert.equal(confirmKind(config, "darwin"), "dialog")
    assert.equal(confirmKind(config, "linux", () => false), "unavailable")
    assert.equal(confirmKind(config, "linux", () => true), "dialog")
    assert.equal(confirmKind({ ...config, permissionConfirm: "none" }, "linux", () => false), "none")
    const res = await addPermissions(config, { rules: ["Read"], scope: "user" }, { kindOfConfirm: "unavailable" })
    assert.equal(res.ok, false)
    assert.equal(existsSync(join(dir, "home", "settings.json")), false)
    const none = await addPermissions(config, { rules: ["Read"], kind: "deny", scope: "user" }, { kindOfConfirm: "none" })
    assert.equal(none.ok, true)
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "home", "settings.json"), "utf8")).permissions.deny, ["Read"])
    rmSync(dir, { recursive: true, force: true })
  })
})

describe("config", () => {
  it("hides OpenAI models when the Codex CLI is missing or switched off", () => {
    assert.deepEqual(Object.keys(loadConfig({ DESK_CODEX: "/nonexistent/codex", DESK_OPENAI_MODELS: "gpt-x" }).models), ["fable", "opus", "sonnet", "haiku"])
    assert.deepEqual(Object.keys(loadConfig({ DESK_CODEX: FAKE_CODEX, DESK_OPENAI_MODELS: "off" }).models), ["fable", "opus", "sonnet", "haiku"])
    assert.equal(loadConfig({ DESK_CODEX: FAKE_CODEX, DESK_OPENAI_MODELS: "gpt-x=GPT X" }).models["gpt-x"].label, "GPT X")
  })
  it("refuses a reachable host without a token", () => {
    assert.throws(() => loadConfig({ DESK_HOST: "0.0.0.0" }), /DESK_TOKEN/)
  })
})
