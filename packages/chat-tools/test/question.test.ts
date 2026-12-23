import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answersText, readQuestions } from '../src/index.ts'

const QUESTION = { question: 'Which budget?', header: 'Budget', options: [{ label: 'Low' }, { label: 'High', description: '50 a day' }] }

test('a question gets what the card needs: one choice, and a description that may be empty', () => {
  const read = readQuestions({ questions: [QUESTION] })
  assert.ok(read.ok)
  assert.deepEqual(read.questions, [
    {
      ...QUESTION,
      multiSelect: false,
      options: [
        { label: 'Low', description: '' },
        { label: 'High', description: '50 a day' },
      ],
    },
  ])
})

test('one to four questions, each with two to four choices that differ', () => {
  const wrong = [
    [],
    Array.from({ length: 5 }, (_, i) => ({ ...QUESTION, question: `Question ${i}?` })),
    [{ ...QUESTION, options: [{ label: 'Low' }] }],
    [{ ...QUESTION, options: [{ label: 'Low' }, { label: ' Low ' }] }],
    [QUESTION, QUESTION],
  ]
  for (const questions of wrong) assert.equal(readQuestions({ questions }).ok, false)
})

test('the model reads each question with its answer, also one that has none', () => {
  const questions = [QUESTION, { ...QUESTION, question: 'Which country?' }].map((q) => ({
    ...q,
    multiSelect: false,
    options: q.options.map((o) => ({ description: '', ...o })),
  }))
  assert.equal(
    answersText(questions, { 'Which budget?': 'Low' }),
    'Question: Which budget?\nAnswer: Low\n\nQuestion: Which country?\nAnswer: (no answer)',
  )
})
