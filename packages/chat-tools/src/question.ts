// The ask_question tool of a cloud chat: what AskUserQuestion is on a self-hosted install, for each agent program. The chat shows the
// same question card, the turn stops, and it goes on with the person's answers.

import { z } from 'zod'
import { failure, problemLines, type ToolResult } from './result.ts'

export const QUESTION_TOOL_NAME = 'ask_question'

export const questionShape = {
  questions: z
    .array(
      z.object({
        question: z.string().trim().min(1).max(1000).describe('The whole question, clear on its own, ending with a question mark'),
        header: z.string().trim().min(1).max(40).describe('A very short label of the question, such as "Budget"'),
        multiSelect: z.boolean().default(false).describe('true: the person may choose more than one option'),
        options: z
          .array(
            z.object({
              label: z.string().trim().min(1).max(200).describe('The choice, in a few words'),
              description: z.string().trim().max(1000).default('').describe('What the choice means or leads to'),
            }),
          )
          .min(2)
          .max(4)
          .describe('The choices. The card always adds a field for another answer: do not add an option for that'),
      }),
    )
    .min(1)
    .max(4),
}

const questionSpec = z.object(questionShape).superRefine(({ questions }, ctx) => {
  const seen = new Set<string>()
  for (const [i, { question, options }] of questions.entries()) {
    // The card gives an answer by the text of its question, and marks an option by its label.
    if (seen.has(question))
      ctx.addIssue({ code: 'custom', message: 'the same question is there twice', path: ['questions', i, 'question'] })
    seen.add(question)
    if (new Set(options.map(({ label }) => label)).size < options.length)
      ctx.addIssue({ code: 'custom', message: 'two options have the same label', path: ['questions', i, 'options'] })
  }
})

export type Question = z.infer<typeof questionSpec>['questions'][number]

/** The questions of a call, or the answer that tells the model what to fix. */
export function readQuestions(input: unknown): { ok: true; questions: Question[] } | { ok: false; answer: ToolResult } {
  const parsed = questionSpec.safeParse(input)
  if (parsed.success) return { ok: true, questions: parsed.data.questions }
  return { ok: false, answer: failure(`Invalid questions, fix them and call again:\n${problemLines(parsed.error.issues, 'questions')}`) }
}

/** The person's answers, as the model reads them when the turn goes on. */
export const answersText = (questions: readonly Question[], answers: Record<string, string>): string =>
  questions.map(({ question }) => `Question: ${question}\nAnswer: ${answers[question]?.trim() || '(no answer)'}`).join('\n\n')

export const QUESTION_DESCRIPTION = `Ask the person one to four questions on a card in the chat, each with two to four choices. The person picks a choice or types another answer.
Use it when an answer changes the result: a request that can mean two things (which account, which campaign, which language), or a choice that only the person can make. Do not ask what a sensible default answers: take the default and say which one you took. Put your recommended choice first and add "(Recommended)" to its label.
Your turn stops at this call and goes on when the person has answered, with the answers in the next message. So make it the last call of your turn, and write nothing after it.`
