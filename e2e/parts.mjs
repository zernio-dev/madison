import { readdirSync } from 'node:fs';

/**
 * The parts of the browser suite: the one list. Each part runs on its own runner and stack (.github/workflows/e2e.yml), its files in
 * the order of their names. A new spec goes in one part: keep the parts about as long as each other (the list reporter prints each time).
 *
 * A spec needs nothing from the spec before it: each starts with `freshMadison`, or with a cloud of its own.
 *
 * @type {Record<string, string[]>}
 */
export const PARTS = {
  // The sign-in, the ad accounts, the session, and the volumes of an older version.
  'sign-in': [
    '01-sign-in.spec.ts',
    '02-happy-path.spec.ts',
    '03-edge-accounts.spec.ts',
    '04-edge-session.spec.ts',
    '04-plain-addresses.spec.ts',
    '05-looks.spec.ts',
    '05-update-notice.spec.ts',
    '06-old-volumes.spec.ts',
  ],
  // The connections, and the set-up in the browser and in the terminal.
  'set-up': [
    '07-connect-ads.spec.ts',
    '07-connections-ui.spec.ts',
    '08-chat-images.spec.ts',
    '08-claude-subscription.spec.ts',
    '08-company-name.spec.ts',
    '08-install-in-browser.spec.ts',
    '08-web-onboarding.spec.ts',
    // The last file of its part: it ends with the stack down and its volumes gone.
    '09-setup-side.spec.ts',
  ],
  // The walk through the screens (the artifact `screens`), the rules and the brain.
  screens: [
    '08-screens.spec.ts',
    '10-rules-edit.spec.ts',
    '11-brain-transfer.spec.ts',
    '11-rules-on-server.spec.ts',
    '12-starter-rules.spec.ts',
    '13-ask-madison.spec.ts',
    '13-rule-from-words.spec.ts',
  ],
  // The hosted Madison (`web-cloud` of e2e/compose.yaml).
  cloud: [
    '15-cloud-sign-in.spec.ts',
    '16-cloud-new-person.spec.ts',
    '17-cloud-zernio-user.spec.ts',
    '18-cloud-adopted-owner.spec.ts',
    '19-cloud-zernio-login.spec.ts',
    '20-cloud-zernio-billing.spec.ts',
  ],
  // The Zernio login of a self-hosted install, the whole onboarding for each model provider, and the walk through the errors.
  providers: ['09-zernio-login.spec.ts', '14-onboarding-providers.spec.ts', '19-errors.spec.ts'],
};

/**
 * The parts of the suite of cloud chats (e2e/cloud-chat), each on its own runner and Workers: the job `cloud-chat` of e2e.yml.
 * @type {Record<string, string[]>}
 */
export const CHAT_PARTS = {
  chats: [
    'addresses.spec.ts',
    'after-setup.spec.ts',
    'brain-step.spec.ts',
    'cloud-chat.spec.ts',
    'first-check.spec.ts',
    'long-chat.spec.ts',
    'model-need.spec.ts',
    'paste.spec.ts',
    'zernio-login.spec.ts',
  ],
  // The turns that work for minutes, or next to each other. They look for the containers of the whole computer: one part.
  turns: ['turns.spec.ts'],
};

/** Where the specs of `CHAT_PARTS` are. */
export const CHAT_FOLDER = new URL('./cloud-chat/', import.meta.url);

/** The specs that e2e/tests (or `folder`) has, also in a folder of it, as Playwright finds them. */
export const specFiles = (folder = new URL('./tests/', import.meta.url)) =>
  readdirSync(folder, { recursive: true }).filter((name) => /\.(spec|test)\.[cm]?[jt]sx?$/.test(name));

/**
 * What is wrong with the list, a line for each: a spec in no part or in two, or a name with no file.
 * @param {Record<string, string[]>} parts
 * @param {string[]} files
 */
export function problems(parts, files) {
  const listed = Object.values(parts).flat();
  return [...new Set([...files, ...listed])].sort().flatMap((file) => {
    const times = listed.filter((name) => name === file).length;
    if (!files.includes(file)) return [`${file} is in e2e/parts.mjs, and there is no such file`];
    if (times === 0) return [`${file} is in no part: add it to one in e2e/parts.mjs`];
    if (times > 1) return [`${file} is ${times} times in e2e/parts.mjs: it must be there once`];
    return [];
  });
}

/**
 * The parts that a run starts: all, or for a run of one file the part that has it.
 * @param {Record<string, string[]>} parts
 * @param {string} [file]
 */
export function partsFor(parts, file) {
  if (!file) return Object.keys(parts);
  const names = Object.keys(parts).filter((name) => parts[name].includes(file));
  if (names.length === 0) throw new Error(`${file} is not a file of e2e/tests`);
  return names;
}

// `node e2e/parts.mjs [file]` checks both lists, and prints the parts to start as JSON, for the matrix of e2e.yml. `--chats`: those of
// the cloud chats.
if (import.meta.main) {
  try {
    const wrong = [...problems(PARTS, specFiles()), ...problems(CHAT_PARTS, specFiles(CHAT_FOLDER))];
    if (wrong.length > 0) throw new Error(wrong.join('\n'));
    console.log(JSON.stringify(process.argv[2] === '--chats' ? partsFor(CHAT_PARTS) : partsFor(PARTS, process.argv[2])));
  } catch (error) {
    for (const line of error.message.split('\n')) console.error(`::error::${line}`);
    process.exit(1);
  }
}
