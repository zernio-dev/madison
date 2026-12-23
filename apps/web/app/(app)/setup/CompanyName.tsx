'use client';

import type { FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { WaitStatus } from '@/components/ui/wait-status';
import { useWait } from '@/hooks/use-wait';

import { saveCompanyName } from './connect-api';
import { SETUP_KEY } from './use-setup';

/**
 * Asks for the name of the company, once, on the first-run page. It shows while madison.yaml still has the example company; after the save
 * the answer of the page says the name is set, and this card is gone. The name can change later in madison.yaml.
 */
export function CompanyName() {
  const queryClient = useQueryClient();
  const { waiting: saving, problem, run } = useWait();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
    if (!name) return;
    const lookAgain = () => queryClient.invalidateQueries({ queryKey: SETUP_KEY });
    const saved = await run(async () => {
      await saveCompanyName(name);
      await lookAgain();
    }, 'The name is not saved. Try again.');
    // A save with no answer can still be done.
    if (!saved) void lookAgain();
  }

  return (
    <Card padding="md" role="group" aria-label="Your company">
      <form onSubmit={save} className="space-y-2">
        <h2 className="type-section-title">Your company</h2>
        {problem ? <Callout tone="danger">{problem}</Callout> : null}
        <Label htmlFor="company-name">Company name</Label>
        <div className="flex flex-wrap gap-2">
          <Input
            id="company-name"
            name="name"
            autoComplete="organization"
            required
            maxLength={80}
            disabled={saving}
            className="min-w-0 flex-1"
          />
          <Button type="submit" size="sm" loading={saving}>
            {saving ? 'Saving…' : 'Save name'}
          </Button>
        </div>
        {saving ? <WaitStatus /> : null}
      </form>
    </Card>
  );
}
