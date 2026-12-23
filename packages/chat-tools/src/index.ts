// Madison's own tools of a chat, as far as they need no program and no database: what the model reads (name, description, input) and
// the check of a call. The agent service wraps them for the Claude Agent SDK (apps/server/src/tools.ts). No Node import here: the
// cloud Worker bundles this package too.

export { type ActionToolName, CHAT_TOOLS, type ChatToolName, inputSchemaOf, isActionTool, type ShownToolName, STANDS_FOR } from './cloud.ts'
export { CHART_DESCRIPTION, CHART_TOOL_NAME, chartShape, chartSpec, checkChartSpec, renderChart } from './chart.ts'
export {
  checkRuleProposal,
  proposeRule,
  ruleProposal,
  RULE_PROPOSAL_DESCRIPTION,
  RULE_PROPOSAL_TOOL_NAME,
  ruleProposalShape,
} from './rule-proposal.ts'
export { answersText, type Question, QUESTION_DESCRIPTION, QUESTION_TOOL_NAME, questionShape, readQuestions } from './question.ts'
export { PLAN_DESCRIPTION, PLAN_MODE_REFUSAL, PLAN_TOOL_NAME, planShape, readPlan } from './plan.ts'
export {
  publishedAnswer,
  readReport,
  type Report,
  REPORT_DESCRIPTION,
  REPORT_EVENT,
  REPORT_TOOL_NAME,
  reportShape,
  unknownReport,
} from './report.ts'
export {
  type Command,
  MEDIA_TYPES,
  messageTokens,
  type Picked,
  productFile,
  RECORD_KINDS,
  recordRef,
  type RecordRef,
  type Reference,
  skillFile,
  tokenNote,
} from './tokens.ts'
export { siteLeftOut, siteRefusal, sitesLine, sitesNamed, sitesOfRun } from './routine-sites.ts'
export { STEP_FAILED, type ToolResult } from './result.ts'
export { storable, storableJson } from './storable.ts'
export {
  cleanTitle,
  RULE_DRAFT_FAILED,
  RULE_DRAFT_LATE,
  RULE_DRAFT_PROMPT,
  RULE_WORDS_MAX,
  type RuleDraftAnswer,
  ruleDraftAnswer,
  ruleDraftMessage,
  type RuleDraftRequest,
  ruleDraftSchema,
  TITLE_PROMPT,
  titlePrompt,
} from './small-turns.ts'
export {
  AGENT_ACTION_DESCRIPTIONS,
  AGENT_ACTION_SHAPES,
  actionAnswer,
  AGENT_READ_TOOL_NAMES,
  frameMark,
  AGENT_WRITE_TOOL_NAMES,
  type AgentToolName,
  checkHint,
  inputProblem,
  UNATTENDED_MARK,
} from './agent-actions.ts'
