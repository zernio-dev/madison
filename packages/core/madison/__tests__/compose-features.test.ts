import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

type Compose = { services: Record<string, { environment?: Record<string, string> }> };

const compose = parse(readFileSync(join(__dirname, '../../../../compose.yaml'), 'utf8'), { merge: true }) as Compose;

// MADISON_AUTH=local is what makes an install a self-hosted one (install-mode.ts): each service that decides on it must have it.
describe('compose.yaml', () => {
  it.each(['web', 'scheduler', 'agent'])('sets MADISON_AUTH=local on the %s service', (service) => {
    expect(compose.services[service]?.environment?.MADISON_AUTH).toBe('local');
  });
});

// The classifier is optional and only the scheduler asks it: the key reaches that service when it is set, and no other one.
describe('compose.yaml and the classifier key', () => {
  it('passes CLASSIFIER_API_KEY to the scheduler only, empty when it is not set', () => {
    expect(compose.services.scheduler?.environment?.CLASSIFIER_API_KEY).toBe('${CLASSIFIER_API_KEY:-}');
    for (const [name, service] of Object.entries(compose.services))
      if (name !== 'scheduler') expect({ name, key: service.environment?.CLASSIFIER_API_KEY }).toEqual({ name, key: undefined });
  });
});
