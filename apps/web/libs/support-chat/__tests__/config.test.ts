import { describe, expect, it } from 'vitest';

import { supportChatId } from '../config';

const ID = '00000000-0000-4000-8000-000000000000';

describe('supportChatId', () => {
  it.each([
    ['the cloud with an id', { MADISON_MODE: 'cloud', CRISP_WEBSITE_ID: ` ${ID} ` }, ID],
    ['the cloud with no id', { MADISON_MODE: 'cloud' }, null],
    ['the cloud with an empty id', { MADISON_MODE: 'cloud', CRISP_WEBSITE_ID: ' ' }, null],
    ['a self-hosted install, also with an id', { MADISON_AUTH: 'local', CRISP_WEBSITE_ID: ID }, null],
    ['local login in cloud mode', { MADISON_AUTH: 'local', MADISON_MODE: 'cloud', CRISP_WEBSITE_ID: ID }, null],
    ['the single hosted install', { CRISP_WEBSITE_ID: ID }, null],
    ['a wrong mode', { MADISON_MODE: 'clouds', CRISP_WEBSITE_ID: ID }, null],
  ])('%s', (_name, settings, expected) => {
    expect(supportChatId(settings)).toBe(expected);
  });
});
