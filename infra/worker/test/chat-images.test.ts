// The images that a person attaches to a message of a cloud chat: kept in R2, given to the CLI once, shown again after a reload, and
// removed with their chat.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatImagesLike } from '../src/ports.ts';
import { claudeLines, harness, type Program, WS } from './fakes.ts';

const png = (size = 9): Uint8Array => {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xfe]);
  return bytes;
};
const MB = 1024 * 1024;

function store() {
  const kept = new Map<string, Uint8Array[]>();
  const images: ChatImagesLike = {
    typeOf: (image) => (image[0] === 0x89 ? 'image/png' : null),
    save: async (ws, chat, message, list) => void kept.set(`${ws} ${chat} ${message}`, list),
    read: async (ws, chat, message, index) => {
      const data = kept.get(`${ws} ${chat} ${message}`)?.[index];
      return data ? { mediaType: 'image/png', data } : null;
    },
    drop: async (ws, chat) => {
      for (const key of [...kept.keys()]) if (key.startsWith(`${ws} ${chat} `)) kept.delete(key);
    },
  };
  return { kept, images };
}
const message = (id: string, images: Uint8Array[], text = 'Look', chatId = 'chat-1') => ({
  chatId,
  messageId: id,
  text,
  images,
  userEmail: 'staff@example.com',
});
const answers = async ({ out }: { out: (line: string) => void }) => {
  for (const line of claudeLines('cli-1', 'I see it.')) out(line);
  return 0;
};

test('the CLI gets the images with the text, the chat has them as a self-hosted chat does, and they go with the chat', async () => {
  const { kept, images } = store();
  const h = harness({ deps: { chatImages: images } });
  h.container.programs = [answers];
  assert.equal((await h.workspace.sendMessage(message('m1', [png()]))).ok, true);
  await h.settle();
  assert.deepEqual(h.socket.of('user.message')[0]!.payload, {
    messageId: 'm1',
    text: 'Look',
    images: [{ mediaType: 'image/png', bytes: 9, stored: true }],
    userEmail: 'staff@example.com',
  });
  const run = h.container.execs.find(({ argv }) => argv[0] === 'claude')!;
  assert.equal(run.argv[run.argv.indexOf('--input-format') + 1], 'stream-json');
  const said = JSON.parse(run.stdin) as { message: { content: object[] } };
  const data = Buffer.from(png()).toString('base64');
  assert.deepEqual(said.message.content[0], { type: 'image', source: { type: 'base64', media_type: 'image/png', data } });

  // The next message has none: plain text again.
  assert.equal(await h.send('chat-1', 'And now?'), null);
  await h.settle();
  const next = h.container.execs.filter(({ argv }) => argv[0] === 'claude')[1]!;
  assert.ok(!next.argv.includes('--input-format') && next.stdin.includes('And now?') && !next.stdin.includes(data));

  const image = { chatId: 'chat-1', messageId: 'm1', index: 0 };
  assert.deepEqual(await h.workspace.chatImage(image), { ok: true, mediaType: 'image/png', data: png() });
  for (const other of [{ index: 1 }, { chatId: 'chat-2' }, { messageId: 'm2' }]) {
    const answer = await h.workspace.chatImage({ ...image, ...other });
    assert.ok(!answer.ok && answer.status === 404);
  }
  for (const bad of [{ index: -1 }, { index: 20 }, { index: 0.5 }, { chatId: '../x' }, { messageId: 'a/b' }]) {
    const answer = await h.workspace.chatImage({ ...image, ...bad });
    assert.ok(!answer.ok && answer.status === 400);
  }
  assert.deepEqual([...kept.keys()], [`${WS} chat-1 m1`]);
  assert.deepEqual(await h.workspace.purgeChat('chat-1'), { ok: true });
  await h.settle();
  assert.equal(kept.size, 0);
});

test('a message of only an image runs; too many, too big or no image is refused, and nothing is kept', async () => {
  const { kept, images } = store();
  const h = harness({ deps: { chatImages: images } });
  h.container.programs = [answers];
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
  for (const bad of [Array.from({ length: 21 }, () => png()), [png(3 * MB), png(2 * MB)], [svg]]) {
    const answer = await h.workspace.sendMessage(message('m0', bad));
    assert.ok(!answer.ok && answer.status === 400);
  }
  assert.equal(kept.size, 0);
  assert.equal(h.socket.sent.length, 0);
  assert.equal((await h.workspace.sendMessage(message('m1', [png()], ''))).ok, true);
  await h.settle();
  assert.equal(h.socket.turns().at(-1), 'done');
});

test('the files of a message: the agent gets their list and no still of a video, and a new session gets the list again', async () => {
  const { kept, images } = store();
  const h = harness({ deps: { chatImages: images } });
  h.container.programs = [answers, answers, answers];
  const files = [
    { name: 'summer.mp4', type: 'video/mp4', size: 9, url: 'https://media.example.com/temp/1.mp4', until: null, image: 1 },
    { name: 'hat.png', type: 'image/png', size: 9, url: 'https://media.example.com/temp/2.png', until: null, image: 0 },
  ];
  const sent = await h.workspace.sendMessage({ ...message('m1', [png()], ''), stills: [png(12)], files });
  assert.equal(sent.ok, true);
  await h.settle();
  const payload = h.socket.of('user.message')[0]!.payload as { files: unknown; images: unknown[] };
  assert.deepEqual(payload.files, files);
  assert.equal(payload.images.length, 1);
  assert.equal([...kept.values()][0]!.length, 2);
  const textOf = (at: number) => h.container.execs.filter(({ argv }) => argv[0] === 'claude').at(at)!.stdin;
  const { content } = (JSON.parse(textOf(0)) as { message: { content: { type: string; text?: string }[] } }).message;
  assert.equal(content.filter(({ type }) => type === 'image').length, 1);
  assert.match(content.at(-1)!.text!, /"summer\.mp4" \(video[^]*https:\/\/media\.example\.com\/temp\/1\.mp4/);
  await h.workspace.sendMessage(message('m2', [], 'To edit'));
  await h.settle();
  assert.equal((await h.workspace.rewindChat({ chatId: 'chat-1', messageId: 'm2' })).ok, true);
  await h.workspace.sendMessage(message('m3', [], 'Make one ad for each video'));
  await h.settle();
  assert.ok(textOf(-1).includes('https://media.example.com/temp/1.mp4'));
});

test('a message of only an image in a new session still asks to look at it, after what was said before', async () => {
  const { images } = store();
  const h = harness({ deps: { chatImages: images } });
  h.container.programs = [answers, answers, answers];
  await h.workspace.sendMessage(message('m1', [], 'Hello'));
  await h.settle();
  await h.workspace.sendMessage(message('m2', [], 'To edit'));
  await h.settle();
  assert.equal((await h.workspace.rewindChat({ chatId: 'chat-1', messageId: 'm2' })).ok, true);
  await h.workspace.sendMessage(message('m3', [png()], '  '));
  await h.settle();
  const run = h.container.execs.filter(({ argv }) => argv[0] === 'claude').at(-1)!;
  const { content } = (JSON.parse(run.stdin) as { message: { content: { type: string; text?: string }[] } }).message;
  assert.match(content.find(({ type }) => type === 'text')!.text!, /Person: Hello[^]*the end of the history\.\]\n\nLook at the image\.$/);
});

test('a chat takes 5 MB of images in all, and another chat has its own room', async () => {
  const { images } = store();
  const h = harness({ deps: { chatImages: images } });
  h.container.programs = [answers];
  assert.equal((await h.workspace.sendMessage(message('m1', [png(4 * MB)]))).ok, true);
  await h.settle();
  const full = await h.workspace.sendMessage(message('m2', [png(2 * MB)]));
  assert.ok(!full.ok && full.status === 400 && full.message.includes('no room for more images'));
  assert.equal((await h.workspace.sendMessage(message('m3', [png(2 * MB)], 'Look', 'chat-2'))).ok, true);
  await h.settle();
});

test('images of a turn whose session was not saved take no room', async () => {
  const { images } = store();
  const h = harness({ deps: { chatImages: images } });
  h.container.programs = [answers, answers];
  h.backups.failBackup = true;
  assert.equal((await h.workspace.sendMessage(message('m1', [png(4 * MB)]))).ok, true);
  await h.settle();
  h.backups.failBackup = false;
  assert.equal((await h.workspace.sendMessage(message('m2', [png(4 * MB)]))).ok, true);
  await h.settle();
  const full = await h.workspace.sendMessage(message('m3', [png(2 * MB)]));
  assert.ok(!full.ok && full.message.includes('no room'));
});

test('images that cannot be saved in time: the message is refused and sent again; a second copy never removes those of the first', async () => {
  const { kept, images } = store();
  let save: ChatImagesLike['save'] = () => new Promise(() => {});
  const h = harness({ deps: { chatImages: { ...images, save: (...args) => save(...args) }, imageMs: 20 } });
  h.container.programs = [answers];
  const slow = await h.workspace.sendMessage(message('m1', [png()]));
  assert.ok(!slow.ok && slow.status === 503 && slow.message.includes('could not save your image'));
  assert.equal(h.socket.sent.length, 0);

  // The same message twice at once: the first is saved and runs, the second one's save fails.
  let saves = 0;
  save = async (...args) => {
    if (saves++ > 0) return new Promise(() => {});
    return images.save(...args);
  };
  const both = await Promise.all([h.workspace.sendMessage(message('m1', [png()])), h.workspace.sendMessage(message('m1', [png()]))]);
  assert.deepEqual(both[0], both[1]);
  assert.equal(both[0]!.ok, true);
  await h.settle();
  assert.equal(h.socket.of('user.message').length, 1);
  assert.equal(kept.size, 1);
});

test('a chat is deleted for good only with its images, and not while a save of it goes on', async () => {
  const { kept, images } = store();
  let end!: () => void;
  const late = new Promise<void>((resolve) => (end = resolve));
  let drop: ChatImagesLike['drop'] = images.drop;
  const save: ChatImagesLike['save'] = async (...args) => {
    await late;
    await images.save(...args);
  };
  const h = harness({ deps: { chatImages: { ...images, save, drop: (...args) => drop(...args) }, imageMs: 20 } });
  assert.equal((await h.workspace.sendMessage(message('m1', [png()]))).ok, false);
  const early = await h.workspace.purgeChat('chat-1');
  assert.ok(!early.ok && early.status === 409);
  end();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(kept.size, 1);

  for (const fails of [() => Promise.reject(new Error('R2 is down')), () => new Promise<void>(() => {})]) {
    drop = fails;
    const failed = await h.workspace.purgeChat('chat-1');
    assert.ok(!failed.ok && failed.status === 503 && failed.message.includes('could not delete this chat'));
  }
  let gone!: () => void;
  drop = async (...args) => {
    await new Promise<void>((resolve) => (gone = resolve));
    await images.drop(...args);
  };
  const purged = h.workspace.purgeChat('chat-1');
  const meanwhile = await h.workspace.sendMessage(message('m2', []));
  assert.ok(!meanwhile.ok && meanwhile.status === 409 && meanwhile.message.includes('being deleted'));
  gone();
  assert.deepEqual(await purged, { ok: true });
  assert.equal(kept.size, 0);
});

test('images that no CLI got take no room of the chat; with no key nothing is kept', async () => {
  const { kept, images } = store();
  let key: string | null = null;
  const h = harness({ deps: { chatImages: images, hasModelKey: async () => key !== null } });
  h.container.programs = [answers];
  assert.equal((await h.workspace.sendMessage(message('m1', [png(3 * MB)]))).ok, true);
  assert.equal(kept.size, 0);
  assert.deepEqual((h.socket.of('user.message')[0]!.payload as { images: object[] }).images, [{ mediaType: 'image/png', bytes: 3 * MB }]);
  key = 'typed';
  assert.equal((await h.workspace.sendMessage(message('m2', [png(3 * MB)]))).ok, true);
  await h.settle();
  assert.equal(h.socket.turns().at(-1), 'done');
  assert.equal((await h.workspace.sendMessage(message('m3', [png(3 * MB)]))).ok, false);
});

test('the images of a message count for what the chats of a workspace may store in one day', async () => {
  const { images } = store();
  const h = harness({ deps: { chatImages: images, storedPerDay: MB } });
  h.container.programs = [answers];
  assert.equal((await h.workspace.sendMessage(message('m1', [png(MB)]))).ok, true);
  await h.settle();
  assert.match((await h.send('chat-2', 'More'))!, /It starts again at 2027-01-16 00:00 UTC\. Write to/);
});

test('a save that fails counts too: what it wrote before may stay', async () => {
  const { images } = store();
  const h = harness({
    deps: { chatImages: { ...images, save: () => Promise.reject(new Error('R2 is down')) }, storedPerDay: MB },
  });
  h.container.programs = [answers];
  const failed = await h.workspace.sendMessage(message('m1', [png(MB)]));
  assert.ok(!failed.ok && failed.status === 503);
  assert.match((await h.send('chat-2', 'More'))!, /It starts again at 2027-01-16 00:00 UTC\. Write to/);
});

const prompt = ({ stdin }: { stdin: string }) => {
  const { content } = (JSON.parse(stdin) as { message: { content: { type: string; text?: string; source?: { data: string } }[] } }).message;
  return {
    images: content.flatMap(({ source }) => (source ? [source.data] : [])),
    text: content.find(({ type }) => type === 'text')!.text!,
  };
};
const marked = (mark: number, size = 9) => {
  const image = png(size);
  image[8] = mark;
  return image;
};
const base64 = (image: Uint8Array) => Buffer.from(image).toString('base64');

test('a chat whose session was not kept gets its stored images again, once, before those of the new message', async () => {
  const { images } = store();
  const h = harness({ deps: { chatImages: images } });
  h.container.programs = [answers, answers, answers];
  h.backups.failBackup = true;
  await h.workspace.sendMessage(message('m1', [marked(1), marked(2)], 'Two'));
  await h.settle();
  h.backups.failBackup = false;
  await h.workspace.sendMessage(message('m2', [marked(3)], 'One more'));
  await h.settle();
  await h.workspace.sendMessage(message('m3', [marked(4)], 'The last'));
  await h.settle();
  const [, second, third] = h.container.execs.filter(({ argv }) => argv[0] === 'claude').map(prompt);
  assert.deepEqual(second!.images, [marked(1), marked(2), marked(3)].map(base64));
  assert.match(second!.text, /Person: Two\n\[Image 1, 2 of this prompt\]\n/);
  assert.match(
    second!.text,
    /\[Madison: the first 2 images of this prompt are from earlier in this chat\. The others came with the new message\.\]/,
  );
  assert.match(second!.text, /One more$/);
  // The saved session has them now: they are not sent again, and all count for the chat.
  assert.deepEqual(third!.images, [base64(marked(4))]);
  assert.doesNotMatch(third!.text, /Image 1/);
  assert.equal(h.sql.exec("SELECT bytes FROM chat_image_bytes WHERE chat_id = 'chat-1'").toArray()[0]!.bytes, 4 * 9);
});

test('images that have no room or cannot be read are left out, the oldest first, and the history says so', async () => {
  const { images } = store();
  let broken = '';
  const read: ChatImagesLike['read'] = async (...args) => {
    if (args[2] === broken) throw new Error('the storage does not answer');
    return images.read(...args);
  };
  const h = harness({ deps: { chatImages: { ...images, read } } });
  h.container.programs = [answers, answers, answers, answers];
  h.backups.failBackup = true;
  await h.workspace.sendMessage(message('m1', [marked(1, 3 * MB)], 'Big'));
  await h.settle();
  await h.workspace.sendMessage(message('m2', [marked(2, 2 * MB)], 'Middle'));
  await h.settle();
  await h.workspace.sendMessage(message('m3', [marked(3)], 'Small'));
  await h.settle();
  broken = 'm2';
  await h.workspace.sendMessage(message('m4', [], 'And now?'));
  await h.settle();
  const [, , third, fourth] = h.container.execs.filter(({ argv }) => argv[0] === 'claude').map(prompt);
  assert.deepEqual(
    third!.images.map((data) => data.length),
    [marked(2, 2 * MB), marked(3)].map((image) => base64(image).length),
  );
  assert.match(third!.text, /Person: Big\n\[1 image that you cannot see any more\]\n[^]*Person: Middle\n\[Image 1 of this prompt\]\n/);
  assert.deepEqual(fourth!.images, [base64(marked(3))]);
  assert.match(fourth!.text, /Person: Middle\n\[1 image that you cannot see any more\]\n[^]*Person: Small\n\[Image 1 of this prompt\]\n/);
  assert.match(fourth!.text, /the first image of this prompt is from earlier in this chat\. The new message has none\.\]\n\nAnd now\?$/);
  assert.ok(h.logs.some((line) => line.includes('an image of its history is left out')));
});

test('the image of a message that a person edited away does not come back', async () => {
  const { images } = store();
  const h = harness({ deps: { chatImages: images } });
  h.container.programs = [answers, answers, answers];
  await h.workspace.sendMessage(message('m1', [marked(1)], 'First'));
  await h.settle();
  await h.workspace.sendMessage(message('m2', [marked(2)], 'To edit'));
  await h.settle();
  assert.equal((await h.workspace.rewindChat({ chatId: 'chat-1', messageId: 'm2' })).ok, true);
  await h.workspace.sendMessage(message('m3', [], 'Edited'));
  await h.settle();
  const last = prompt(h.container.execs.filter(({ argv }) => argv[0] === 'claude').at(-1)!);
  assert.deepEqual(last.images, [base64(marked(1))]);
});

test('old images leave room for the next one, and stay out after a turn that failed', async () => {
  const { images } = store();
  const h = harness({ deps: { chatImages: images } });
  h.container.programs = [answers, answers, async () => 1, answers, answers];
  h.backups.failBackup = true;
  await h.workspace.sendMessage(message('m1', [marked(1, 2 * MB)], 'One'));
  await h.settle();
  await h.workspace.sendMessage(message('m2', [marked(2, 2 * MB)], 'Two'));
  await h.settle();
  // Two images of 2 MB would leave 1 MB: only the newest comes again.
  await h.workspace.sendMessage(message('m3', [], 'It fails'));
  await h.settle();
  assert.equal(h.socket.turns().at(-1), 'error');
  await h.workspace.sendMessage(message('m4', [], 'Again'));
  await h.settle();
  h.backups.failBackup = false;
  await h.workspace.sendMessage(message('m5', [], 'And now?'));
  await h.settle();
  const runs = h.container.execs.filter(({ argv }) => argv[0] === 'claude');
  assert.deepEqual(prompt(runs[2]!).images.length, 1);
  assert.ok(prompt(runs[2]!).images[0] === base64(marked(2, 2 * MB)));
  // Plain text: no image.
  assert.match(runs[3]!.stdin, /^\[Madison: the conversation[^]*Person: Two\n\[1 image that you cannot see any more\][^]*Again$/);
  // Nor later: the model may have refused it.
  assert.doesNotMatch(runs[4]!.stdin, /"type":"image"/);
  assert.equal((await h.workspace.sendMessage(message('m6', [marked(3, 2 * MB)], 'One more'))).ok, true);
  await h.settle();
});

type Ctx = Parameters<Program>[0];
/** A `result` line of Claude Code for a turn that failed. */
const fails = (session: string, status: number | null, result: string, subtype = 'success') =>
  JSON.stringify({ type: 'result', subtype, is_error: true, api_error_status: status, session_id: session, result });
/**
 * A model that refuses each session that has the image `marked(7)`, as a provider does with one that it cannot read. `first`: what the run
 * that brings that image does before the model reads it.
 */
function refuses(first?: (ctx: Ctx, session: string) => Promise<number>) {
  const runs: string[] = [];
  const bad = new Set<string>();
  const program: Program = async (ctx) => {
    const { exec, out } = ctx;
    const after = (flag: string) => (exec.argv.includes(flag) ? exec.argv[exec.argv.indexOf(flag) + 1]! : null);
    const session = (after('--resume') ?? after('--session-id'))!;
    if (exec.stdin.includes(base64(marked(7)))) {
      bad.add(session);
      if (first && bad.size === 1) {
        runs.push('ended before');
        return first(ctx, session);
      }
    }
    runs.push(bad.has(session) ? 'refused' : 'ok');
    const lines = claudeLines(session, 'I see it.');
    if (!bad.has(session)) {
      for (const line of lines) out(line);
      return 0;
    }
    out(lines[0]!);
    out(fails(session, 400, 'Could not process image'));
    return 1;
  };
  return { runs, program };
}

for (const kept of [true, false])
  test(`an image that the model refuses fails one turn only, also after an edit (saved sessions: ${kept})`, async () => {
    const { images } = store();
    const h = harness({ deps: { chatImages: images } });
    const { runs, program } = refuses();
    h.container.programs = Array.from({ length: 9 }, () => program);
    h.backups.failBackup = !kept;
    const send = async (id: string, list: Uint8Array[] = []) => {
      assert.equal((await h.workspace.sendMessage(message(id, list, id))).ok, true);
      await h.settle();
    };
    await send('m1', [marked(1)]);
    await send('m2', [marked(7)]);
    await send('m3');
    assert.equal((await h.workspace.rewindChat({ chatId: 'chat-1', messageId: 'm3' })).ok, true);
    await send('m4');
    await send('m5', [marked(2)]);
    await send('m6');
    assert.deepEqual(runs, ['ok', 'refused', 'ok', 'ok', 'ok', 'ok']);
  });

test('an error that is not about an image keeps the session and its images', async () => {
  const { images } = store();
  const h = harness({ deps: { chatImages: images } });
  h.container.programs = [
    async ({ out }) => {
      out(claudeLines('cli-1', '')[0]!);
      out(
        JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: true,
          api_error_status: 529,
          session_id: 'cli-1',
          result: 'Overloaded',
        }),
      );
      return 1;
    },
    answers,
  ];
  await h.workspace.sendMessage(message('m1', [marked(1)], 'One'));
  await h.settle();
  assert.equal(h.socket.turns().at(-1), 'error');
  await h.workspace.sendMessage(message('m2', [], 'Two'));
  await h.settle();
  const last = h.container.execs.filter(({ argv }) => argv[0] === 'claude').at(-1)!;
  assert.equal(last.argv[last.argv.indexOf('--resume') + 1], 'cli-1');
});

test('an image that is too big does not keep the older, smaller ones out', async () => {
  const { images } = store();
  const h = harness({ deps: { chatImages: images } });
  h.container.programs = [answers, answers, answers];
  h.backups.failBackup = true;
  await h.workspace.sendMessage(message('m1', [marked(1)], 'Small'));
  await h.settle();
  await h.workspace.sendMessage(message('m2', [marked(2, 3 * MB)], 'Big'));
  await h.settle();
  await h.workspace.sendMessage(message('m3', [], 'And now?'));
  await h.settle();
  const last = h.container.execs.filter(({ argv }) => argv[0] === 'claude').at(-1)!;
  assert.deepEqual(prompt(last).images, [base64(marked(1))]);
});

for (const [why, end] of [
  ['the model is too busy', 'busy'],
  ['the person presses Stop', 'stop'],
] as const)
  test(`a bad image whose first turn ends before the model reads it (${why}): one refused turn, and the chat goes on`, async () => {
    const { images } = store();
    const h = harness({ deps: { chatImages: images } });
    let up!: () => void;
    const started = new Promise<void>((resolve) => (up = resolve));
    const { runs, program } = refuses(async ({ out, killed }, session) => {
      out(claudeLines(session, '')[0]!);
      if (end === 'busy') {
        out(fails(session, 529, 'Overloaded'));
        return 1;
      }
      setTimeout(up, 5);
      return killed;
    });
    h.container.programs = Array.from({ length: 9 }, () => program);
    const send = async (id: string, list: Uint8Array[] = []) =>
      assert.equal((await h.workspace.sendMessage(message(id, list, id))).ok, true);
    await send('m1');
    await h.settle();
    await send('m2', [marked(7)]);
    if (end === 'stop') {
      await started;
      h.workspace.interruptChat('chat-1');
    }
    await h.settle();
    for (const id of ['m3', 'm4', 'm5']) {
      await send(id);
      await h.settle();
    }
    assert.deepEqual(runs, ['ok', 'ended before', 'refused', 'ok', 'ok']);
    assert.equal(h.socket.texts().filter((text) => text.includes('goes on without the images')).length, 1);
  });

test('a restart right after the refusal: the image is not sent again', async () => {
  const { images } = store();
  const { runs, program } = refuses();
  const h = harness({ deps: { chatImages: images } });
  let saving!: () => void;
  const reached = new Promise<void>((resolve) => (saving = resolve));
  h.container.programs = [program, program];
  await h.workspace.sendMessage(message('m1', [], 'm1'));
  await h.settle();
  const own = h.workspace as unknown as { stageBrain: () => Promise<void> };
  own.stageBrain = () => (saving(), new Promise(() => {}));
  await h.workspace.sendMessage(message('m2', [marked(7)], 'm2'));
  await reached;
  const next = harness({
    deps: { sql: h.sql, chatImages: images, randomUUID: () => crypto.randomUUID(), randomHex: () => 'f'.repeat(64) },
  });
  next.container.programs = [program];
  await next.workspace.sendMessage(message('m3', [], 'm3'));
  await next.settle();
  assert.deepEqual(runs, ['ok', 'refused', 'ok']);
});

for (const [name, line, code] of [
  ['the CLI is killed', null, 137],
  ['the CLI reaches its own limit', 'error_max_turns', 1],
] as const)
  test(`a turn that fails after the model answered on the image (${name}) keeps the session and its images`, async () => {
    const { images } = store();
    const h = harness({ deps: { chatImages: images } });
    h.container.programs = [
      async ({ out }) => {
        for (const said of claudeLines('cli-1', 'A red cat.').slice(0, 2)) out(said);
        if (line) out(fails('cli-1', null, '', line));
        return code;
      },
      answers,
    ];
    await h.workspace.sendMessage(message('m1', [marked(1)], 'One'));
    await h.settle();
    assert.equal(h.socket.turns().at(-1), 'error');
    await h.workspace.sendMessage(message('m2', [], 'Two'));
    await h.settle();
    const last = h.container.execs.filter(({ argv }) => argv[0] === 'claude').at(-1)!;
    assert.equal(last.argv[last.argv.indexOf('--resume') + 1], 'cli-1');
  });
