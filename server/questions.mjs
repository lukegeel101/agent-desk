// Recognises a few whole messages by their wording. Anything longer or mixed ("any update? also deploy it") matches
// nothing, so it always takes the normal route to the agent.
const STATUS = new RegExp("^(?:" + [
  "any (?:updates?|news|progress)",
  "(?:quick )?(?:status|progress)(?: (?:update|report|check))?",
  "(?:can you )?(?:give me|show me) (?:a |the |an )?(?:quick |current |latest )?(?:status|update)(?: update)?",
  "update me",
  "where (?:are we|are you|do we stand|does (?:it|this) stand)",
  "how(?:'s| is) (?:it|this|that|the (?:run|build|task|test)) (?:going|doing|coming along)",
  "what(?:'s| is) (?:the )?(?:current |latest )?(?:status|progress)(?: (?:of|on) (?:it|this|that|the (?:run|build|task|test)))?",
  "what(?:'s| is) (?:it|this|the (?:run|build|task|test)) (?:doing|waiting (?:on|for))(?: (?:now|right now))?",
  "what are you (?:doing|waiting (?:on|for)|working on)(?: (?:now|right now))?",
  "(?:is|are) (?:it|this|that|you|the (?:run|build|task|test)) (?:still (?:running|working|going)|done|finished)(?: yet)?",
].join("|") + ")$", "i")
const CLOCK = /^(?:what(?:'s| is) (?:the )?(?:current )?(?:time|date)|what (?:time|day) is it(?: (?:now|today))?)$/i
const SUMMARY = /^summari[sz]e (?:this|the following)(?: (?:note|text|paragraph))?(?: in one sentence)?\s*:\s*[^\n]{8,500}$/i

const clean = (text) => String(text || "").trim().replace(/[?.!\s]+$/, "").replace(/’/g, "'").replace(/^please /i, "").trim()

export const statusQuestion = (text) => STATUS.test(clean(text))
// What the Auto effort answers at Low: a status or clock question, or a summary of a short text in the message itself.
export const routineQuestion = (text) => { const t = clean(text); return STATUS.test(t) || CLOCK.test(t) || SUMMARY.test(t) }
