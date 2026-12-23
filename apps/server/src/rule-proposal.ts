// The propose_rule tool (@madison/chat-tools) for the Claude Agent SDK.

import { tool } from '@anthropic-ai/claude-agent-sdk'
import { proposeRule, RULE_PROPOSAL_DESCRIPTION, RULE_PROPOSAL_TOOL_NAME, ruleProposalShape } from '@madison/chat-tools'

export const proposeRuleTool = () =>
  tool(RULE_PROPOSAL_TOOL_NAME, RULE_PROPOSAL_DESCRIPTION, ruleProposalShape, async (args) => proposeRule(args))
