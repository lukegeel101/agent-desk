// A run's steps, how long each took and any error output. They are fetched only once the panel is opened.
import { useState } from "react"
import { ChevronsUpDown } from "lucide-react"

import { useFullDetail, type Request, type Step } from "@/shared/desk"
import { clock, doing, shortTool, took } from "./lib"

const LONGEST = 3
const WORTH_NAMING_MS = 5000

export function RunDetails({ r, count }: { r: Request; count?: number }) {
  const [open, setOpen] = useState(false)
  const running = r.status === "running"
  const d = useFullDetail(r.id, open, running)
  const n = count ?? d?.stepCount
  const title = running ? `Steps so far${n === undefined ? "" : ` (${n})`}` : n === undefined ? "Steps taken" : `${n} step${n === 1 ? "" : "s"} taken`
  return (
    <div className="flex w-full flex-col gap-1.5">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex w-fit items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">
        <ChevronsUpDown className="size-3.5" /> {title}
      </button>
      {open && (
        <div className="wm-scroll max-h-72 overflow-auto rounded-md border border-border/70 px-3 py-2">
          {d ? <Steps steps={d.steps || []} total={d.stepCount || 0} running={running} /> : <p className="text-xs text-muted-foreground">Loading...</p>}
        </div>
      )}
    </div>
  )
}

function Steps({ steps, total, running }: { steps: Step[]; total: number; running: boolean }) {
  if (!steps.length) return <p className="text-xs text-muted-foreground">{running ? "None yet." : "No steps were recorded."}</p>
  const hidden = total - steps.length
  const longest = steps.map((s) => ({ s, ms: took(s) || 0 })).filter((x) => x.ms >= WORTH_NAMING_MS).sort((a, b) => b.ms - a.ms).slice(0, LONGEST)
  return (
    <>
      {longest.length > 0 && (
        <p className="mb-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          <span className="font-medium text-foreground">Took longest:</span>{" "}
          {longest.map(({ s, ms }, i) => <span key={i}>{i > 0 && " · "}{doing(s)} <b className="font-semibold tabular-nums">{s.approx && "≈ "}{clock(ms)}</b></span>)}
        </p>
      )}
      <ol className="list-decimal space-y-0.5 pl-5 text-xs" start={hidden + 1}>
        {hidden > 0 && <li className="list-none text-muted-foreground italic">...{hidden} earlier steps not shown</li>}
        {steps.map((s, i) => s.tool
          ? (
            <li key={i}>
              <span className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className="font-mono text-sky-700 dark:text-sky-300">{shortTool(s.tool)}</span> {s.detail}</span>
                <Took s={s} running={running} />
              </span>
            </li>
          )
          : <li key={i} className="text-muted-foreground italic [overflow-wrap:anywhere]">{s.say}</li>)}
      </ol>
    </>
  )
}

function Took({ s, running }: { s: Step; running: boolean }) {
  const ms = took(s)
  if (ms !== null) return <span className="shrink-0 text-muted-foreground tabular-nums" title={s.approx ? "Approximate: the CLI reports no times, so this is when the desk saw it start and end" : undefined}>{s.approx && "≈ "}{clock(ms)}</span>
  if (s.open) return <span className="shrink-0 text-muted-foreground italic">{running ? "in progress" : "still going when the run ended"}</span>
  return null
}
