#!/usr/bin/env node
// Stands in for the `claude` CLI in tests: reads the prompt from stdin and prints stream-json events like a real run.
// The prompt steers it: "sleep" keeps it running until killed, "fail" ends with an error result, "die" exits with no
// result. A side question (--safe-mode) is answered with what it was sent; "slow" makes it hang, "oldcli" refuses the flag.
import { readFileSync } from "node:fs"

const args = process.argv.slice(2)
const prompt = readFileSync(0, "utf8")
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
if (args.includes("--safe-mode")) {
  const { question, snapshot } = JSON.parse(prompt)
  if (question.includes("oldcli")) { process.stderr.write("error: unknown option '--safe-mode'\n"); process.exit(1) }
  if (question.includes("slow")) await new Promise((r) => setTimeout(r, 60000))
  process.stdout.write(JSON.stringify({ args, snapshot, cwd: process.cwd() }))
  process.exit(0)
}
if (args.includes("--system-prompt")) { process.stdout.write("Fake Title For Test\n"); process.exit(0) }
const session = flag("--session-id") || flag("--resume")
const model = `claude-${flag("--model")}-5-5`
const out = (e) => process.stdout.write(`${JSON.stringify({ session_id: session, ...e })}\n`)

out({ type: "system", subtype: "init", model })
const at = (s) => new Date(Date.now() + s * 1000).toISOString()
out({ type: "assistant", timestamp: at(-9), message: { id: "m0", model, content: [{ type: "thinking", thinking: "" }] } })
out({ type: "assistant", timestamp: at(-9), message: { id: "m0", model, content: [{ type: "thinking", thinking: "I'll look at the folder first." }] } })
out({ type: "assistant", timestamp: at(-8), message: { id: "m0", model, content: [{ type: "tool_use", id: "t0", name: "Read", input: { file_path: "/x/notes.md" } }] } })
out({ type: "user", timestamp: at(-5), message: { content: [{ type: "tool_result", tool_use_id: "t0", content: "secret file text" }] } })
out({ type: "stream_event", event: { type: "message_start", message: { id: "m1" } } })
out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Working on it" } } })
out({ type: "assistant", timestamp: at(-4), message: { id: "m1", model, usage: { input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 20 },
  content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls --token=hunter2", description: "List files" } }] } })
if (prompt.includes("die")) process.exit(3)
if (prompt.includes("sleep")) setInterval(() => {}, 1000)
else {
  const resumed = args.includes("--resume") ? "resumed" : "new"
  out({ type: "user", timestamp: at(-1), message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "a b" }] } })
  const text = prompt.includes("fail") ? "It broke." : `Done (${resumed}): ${prompt.trim()}${prompt.includes("showargs") ? ` ARGS ${args.filter((a) => !a.includes("\n")).join(" ")} END` : ""}\n\nSee https://example.com/pr/1.\n\n## What you need to do\n- Approve the PR\n- Sign in to the dashboard`
  out({ type: "result", subtype: "success", is_error: prompt.includes("fail"), result: text, num_turns: 2, duration_ms: 1500,
    total_cost_usd: 0.05, usage: { input_tokens: 200, output_tokens: 40 }, modelUsage: { [model]: { contextWindow: 200000 } },
    permission_denials: prompt.includes("refuse") ? [{ tool_name: "Bash", tool_input: { command: "rm -rf x" } }] : [] })
}
