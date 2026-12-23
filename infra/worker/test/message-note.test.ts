// What a person picks in the `/` and `@` menus reaches the model as a note ahead of the message, as self-hosted.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WORK_DIR } from '../src/config.ts';
import { claudeLines, harness, type Harness } from './fakes.ts';

const answers = async ({ out }: { out: (line: string) => void }) => {
  for (const line of claudeLines('cli-1', 'Done.')) out(line);
  return 0;
};
/** A sandbox whose folder has `there`; what was looked up goes to `asked`. */
function withFiles(h: Harness, there: string[], asked: string[][] = []): void {
  h.container.helper = (argv) => {
    const at = argv.findIndex((arg) => arg.includes('for path; do'));
    if (at < 0) return undefined;
    assert.equal(argv[at + 2], WORK_DIR);
    const paths = argv.slice(at + 3);
    asked.push(paths);
    return { code: 0, out: new TextEncoder().encode(paths.filter((path) => there.includes(path)).join('\n')) };
  };
}
const prompts = (h: Harness) => h.container.execs.filter(({ argv }) => argv[0] === 'claude').map(({ stdin }) => stdin);

test('a skill, a tool, files and a record of the menus come as a note before the message; other words with a slash or an at sign do not', async () => {
  const h = harness();
  const asked: string[][] = [];
  withFiles(h, ['.claude/skills/ad-copy/SKILL.md', 'knowledge/products/shoes.md', 'assets/brand/logo.svg', 'knowledge/tools.md'], asked);
  h.container.programs = [answers];
  const alert = `alert/${'a'.repeat(24)}`;
  const text = `/ad-copy /render_chart /etc/passwd /nothing @products/shoes, @assets/brand/logo.svg. @knowledge/tools.md @${alert} @knowledge/../../etc/passwd @anna /ask_question`;
  await h.send('chat-1', text);
  await h.settle();
  const [prompt] = prompts(h);
  assert.ok(prompt!.endsWith(`Their message follows as typed.]\n\n${text}`));
  const lines = prompt!.split('\n').filter((line) => line.startsWith('- '));
  assert.deepEqual(
    lines.map((line) => line.split(':')[0]),
    [
      '- Command /ad-copy',
      '- Command /render_chart',
      '- Reference @products/shoes',
      '- Reference @assets/brand/logo.svg',
      '- Reference @knowledge/tools.md',
      `- Reference @${alert}`,
    ],
  );
  assert.match(lines[0]!, /Read `\.claude\/skills\/ad-copy\/SKILL\.md` and follow it/);
  assert.match(lines[3]!, /image\/svg\+xml/);
  assert.ok(asked.flat().every((path) => !path.includes('..')));
  // The chat keeps the message as typed.
  assert.ok(h.socket.texts().includes(`user: ${text}`));
});

test('a message with no such name asks the sandbox nothing, and a look-up that fails leaves the message as it is', async () => {
  const h = harness();
  const asked: string[][] = [];
  withFiles(h, [], asked);
  h.container.programs = [answers];
  await h.send('chat-1', 'How is spend?');
  await h.settle();
  assert.deepEqual(asked, []);
  h.container.helper = (argv) => (argv.some((arg) => arg.includes('for path; do')) ? { code: 1 } : undefined);
  await h.send('chat-1', '/ad-copy please');
  await h.settle();
  const [first, second] = prompts(h);
  assert.equal(first, 'How is spend?');
  assert.ok(second!.endsWith('/ad-copy please') && !second!.includes('[Note from'));
});
