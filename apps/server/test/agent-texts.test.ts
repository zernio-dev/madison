// Madison's default texts for a Madison that lacks some of her tools (src/agent-texts.ts), as a cloud chat or a job does: no text on a missing
// tool stays, and no rule that must hold everywhere goes with it.

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AGENT_ACTION_DESCRIPTIONS, AGENT_ACTION_SHAPES, CHAT_TOOLS, inputSchemaOf, isActionTool, STANDS_FOR } from '@madison/chat-tools'
import { AGENT_READ_TOOLS, AGENT_WRITE_TOOLS } from '../src/agent-actions.ts'
import { cloudNote, fitDefaults, fitText, missingTools, NAMED_TOOLS, PLAN_TOOL, QUESTION_TOOL } from '../src/agent-texts.ts'
import { MADISON_TOOLS, WEB_FETCH_TOOL_ID } from '../src/tools.ts'

const DEFAULTS = fileURLToPath(new URL('../../../defaults', import.meta.url))
const files = new Map(
  readdirSync(DEFAULTS, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(DEFAULTS.length + 1))
    .map((path) => [path, readFileSync(join(DEFAULTS, path), 'utf8')] as const),
)
const shortName = (id: string) => id.split('__').at(-1)!

test('the list of tools that a Madison may lack has every tool of the madison server', () => {
  const own = [...MADISON_TOOLS, ...AGENT_READ_TOOLS, ...AGENT_WRITE_TOOLS, WEB_FETCH_TOOL_ID].map(shortName)
  assert.deepEqual(
    [...new Set(own)].filter((name) => !(NAMED_TOOLS as readonly string[]).includes(name)),
    [],
  )
})

test('with every tool there, the defaults are what they are', () => {
  assert.deepEqual(fitDefaults(files, NAMED_TOOLS), files)
})

for (const [who, has, gone] of [
  ['a cloud chat', CHAT_TOOLS, []],
  ['a chat with web_fetch only', ['web_fetch'], ['skills/charts/SKILL.md']],
  ['a job', [], ['skills/charts/SKILL.md']],
] as const) {
  test(`${who}: no default names a tool that is not there, and only the skill on such a tool goes`, () => {
    const fitted = fitDefaults(files, has)
    assert.deepEqual(
      [...files.keys()].filter((path) => !fitted.has(path)),
      [...gone],
    )
    for (const [path, text] of fitted)
      for (const name of missingTools(has)) assert.ok(!new RegExp(`\\b${name}\\b`).test(text), `${path} names ${name}`)
    // The skills keep their steps: a text on a tool is a small part of any other file.
    for (const [path, text] of fitted)
      if (path.startsWith('skills/'))
        assert.ok(text.length > files.get(path)!.length * 0.85, `${path}: ${text.length} of ${files.get(path)!.length}`)
  })

  test(`${who}: every safety rule of the guidelines stays, word for word`, () => {
    const safety = (text: string) => /\n## Safety\n([\s\S]*?)\n## /.exec(text)![1]!
    const path = 'knowledge/guidelines.md'
    assert.equal(safety(fitDefaults(files, has).get(path)!), safety(files.get(path)!))
  })
}

test('a cloud chat reads of no tool or action that it does not have', () => {
  for (const name of CHAT_TOOLS.filter(isActionTool)) {
    const text = `${AGENT_ACTION_DESCRIPTIONS[name]} ${JSON.stringify(inputSchemaOf(AGENT_ACTION_SHAPES[name]))}`
    for (const missing of missingTools(CHAT_TOOLS)) assert.ok(!text.includes(missing), `${name} names ${missing}`)
  }
  assert.match(
    `${AGENT_ACTION_DESCRIPTIONS.edit_alert} ${JSON.stringify(inputSchemaOf(AGENT_ACTION_SHAPES.edit_alert))}`,
    /review it again in a background job.*"review"/s,
  )
})

test('a skill that is about a missing tool is left out, and one that is not stays', () => {
  const skill = (description: string) => `---\ndescription: ${description}\n---\n\nDo the work.\n`
  const made = new Map([
    ['skills/draw/SKILL.md', skill('Draw it with `render_chart`.')],
    ['skills/read/SKILL.md', skill('Read a page.')],
  ])
  assert.deepEqual([...fitDefaults(made, ['web_fetch']).keys()], ['skills/read/SKILL.md'])
  assert.deepEqual([...fitDefaults(made, ['web_fetch', 'render_chart']).keys()], [...made.keys()])
})

test('one more tool in the list brings its texts back, and its skill', () => {
  const fitted = fitDefaults(files, ['web_fetch', 'render_chart'])
  assert.equal(fitted.get('skills/charts/SKILL.md'), files.get('skills/charts/SKILL.md'))
  assert.match(fitted.get('knowledge/guidelines.md')!, /get a chart \(`render_chart`/)
  assert.match(fitted.get('knowledge/INDEX.md')!, /`charts`/)
  assert.doesNotMatch(fitted.get('knowledge/tools.md')!, /propose_rule/)
})

test("the cloud's question and plan tools stand for those that the texts name", () => {
  assert.deepEqual(STANDS_FOR, { [QUESTION_TOOL.cloud]: QUESTION_TOOL.named, [PLAN_TOOL.cloud]: PLAN_TOOL.named })
  assert.match(fitDefaults(files, CHAT_TOOLS).get('knowledge/tools.md')!, /ExitPlanMode/)
  assert.match(fitDefaults(files, CHAT_TOOLS).get('knowledge/guidelines.md')!, /Ask with AskUserQuestion\./)
  assert.doesNotMatch(fitDefaults(files, ['web_fetch']).get('knowledge/guidelines.md')!, /AskUserQuestion/)
})

test('a text is cut by rows and sentences; headings, code and frontmatter stay', () => {
  const text = [
    '---',
    'title: render_chart',
    '---',
    '# About `render_chart`',
    '| tool | what |',
    '| `render_chart` | draws |',
    '| `web_fetch` | reads. Then `render_chart` draws it. Good. |',
    '| A picture | none: `render_chart` |',
    '- Say it short. Draw it with `render_chart`. Then stop.',
    '- Use `render_chart`.',
    '`render_chart` takes a spec. It answers in words.',
    '```',
    'render_chart()',
    '```',
    'render_charts is another word.',
  ].join('\n')
  assert.equal(
    fitText(text, ['render_chart']),
    [
      '---',
      'title: render_chart',
      '---',
      '# About `render_chart`',
      '| tool | what |',
      '| `web_fetch` | reads. Good. |',
      '- Say it short. Then stop.',
      '```',
      'render_chart()',
      '```',
      'render_charts is another word.',
    ].join('\n'),
  )
})

test('the note of the cloud says what is there: the tools by name, what is kept, and how to ask', () => {
  const chat = cloudNote({ kind: 'chat', tools: ['web_fetch'] })
  assert.match(chat, /`web_fetch`\. There are no others/)
  assert.match(chat, /staged after your answer/)
  assert.match(chat, /write the question at the end of your answer/)
  const asks = cloudNote({ kind: 'chat', tools: CHAT_TOOLS })
  assert.match(asks, /Where a text says AskUserQuestion, use `ask_question`\./)
  assert.doesNotMatch(asks, /no tool that asks/)
  assert.match(asks, /Where a text says ExitPlanMode, use `propose_plan`\./)
  assert.match(cloudNote({ kind: 'chat-plan', tools: CHAT_TOOLS }), /in plan mode: read and plan, and change nothing\./)
  const job = cloudNote({ kind: 'job', tools: [] })
  assert.match(job, /nothing that you write in a file is kept/)
  assert.doesNotMatch(job, /staged after/)
})
