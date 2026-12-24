// Ask about a conversation while it works. The answers live in App, keyed by conversation, so switching away cannot
// lose one or show it under another conversation.
import type { Dispatch, SetStateAction } from "react"
import { MessageCircleQuestion, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import { askSide } from "@/shared/actions"
import { local } from "@/shared/desk"

export interface Side { open?: boolean; draft?: string; pending?: boolean; asked?: string; answer?: string; asOf?: string; recorded?: boolean; error?: string; turn?: symbol }
export type Sides = Record<string, Side>

export function SideQuestion({ thread, working, sides, setSides, onSend }: {
  thread: string; working: boolean; sides: Sides; setSides: Dispatch<SetStateAction<Sides>>; onSend: (text: string) => Promise<boolean>
}) {
  const q = sides[thread] || {}
  const update = (patch: Side) => setSides((all) => ({ ...all, [thread]: { ...all[thread], ...patch } }))
  if (!working && !q.open) return null

  const ask = async () => {
    const question = q.draft?.trim()
    if (!question || q.pending) return
    const turn = Symbol()
    update({ turn, pending: true, asked: question, answer: "", error: "", recorded: false })
    const res = await askSide(thread, question)
    setSides((all) => all[thread]?.turn !== turn ? all : { ...all, [thread]: { ...all[thread], pending: false,
      ...(res.ok ? { answer: res.answer, asOf: res.asOf, draft: "" } : { error: res.message || "No answer came back. Try again." }) } })
  }

  return (
    <div className="shrink-0 border-t px-3 py-1 sm:px-5">
      <Button type="button" variant="ghost" size="xs" className="gap-1 text-muted-foreground" aria-expanded={!!q.open} aria-controls="desk-side"
        title="Ask about this conversation without interrupting it" onClick={() => update({ open: !q.open })}>
        {q.open ? <X className="size-3.5" /> : <MessageCircleQuestion className="size-3.5" />} {q.open ? "Close side question" : "Side question"}
      </Button>
      {q.open && (
        <section id="desk-side" aria-label="Side question" className="wm-scroll max-h-[38dvh] overflow-y-auto pt-1 pb-2">
          {q.answer && (
            <div role="status" className="mb-2 rounded-lg border-l-[3px] border-sky-500 bg-sky-500/8 px-3 py-2 text-sm">
              <p className="font-medium [overflow-wrap:anywhere]">{q.asked}</p>
              <p className="my-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{q.answer}</p>
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>{q.recorded ? "From the run's own record, no model asked" : "Answered by Haiku from this conversation"} · as of {local(q.asOf)}</span>
                {q.recorded && <button type="button" className="font-medium underline" onClick={async () => { if (await onSend(q.asked || "")) update({ open: false, answer: "" }) }}>Send to the agent instead</button>}
              </p>
            </div>
          )}
          <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void ask() }}>
            <textarea aria-label="Side question" rows={1} maxLength={2000} value={q.draft || ""} disabled={q.pending} placeholder="What is it waiting on?"
              className="min-w-0 flex-1 resize-y rounded-lg border bg-background px-2.5 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              onChange={(e) => update({ draft: e.target.value })}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void ask() } }} />
            <Button type="submit" size="sm" className="rounded-full" disabled={q.pending || !q.draft?.trim()}>{q.pending ? "Asking..." : "Ask Haiku"}</Button>
          </form>
          {q.error
            ? <p role="alert" className="mt-1 text-xs text-red-700 dark:text-red-300">{q.error}</p>
            : <p className="mt-1 text-xs text-muted-foreground">A separate Haiku call reads this conversation's recent messages and progress. It has no tools, and the run carries on undisturbed.</p>}
        </section>
      )}
    </div>
  )
}
