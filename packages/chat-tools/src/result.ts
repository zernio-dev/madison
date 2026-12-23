/** What a tool answers the model, as MCP has it: text, and `isError` for a call to fix or one that did not work. */
export type ToolResult = { isError?: boolean; content: { type: 'text'; text: string }[] }

export const answer = (text: string): ToolResult => ({ content: [{ type: 'text', text }] })
export const failure = (text: string): ToolResult => ({ isError: true, content: [{ type: 'text', text }] })

/** What a person reads of a step that failed: what went wrong is for Madison, and for the log. */
export const STEP_FAILED = 'This step did not work. Madison knows why and can try another way.'

/** An input is told with at most this many problems: enough to fix it, not one line for each of 500 rows. */
const MAX_LINES = 20

/** The problems of an input, one readable line each; `what` names the input itself. */
export function problemLines(issues: readonly { path: PropertyKey[]; message: string }[], what: string): string {
  const lines = issues.slice(0, MAX_LINES).map(({ path, message }) => `${path.map(String).join('.') || what}: ${message}`)
  if (issues.length > MAX_LINES) lines.push(`and ${issues.length - MAX_LINES} more`)
  return lines.join('\n')
}
