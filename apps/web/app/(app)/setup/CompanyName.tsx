'use client';

import type { FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { WaitStatus } from '@/components/ui/wait-status';
import { useWait } from '@/hooks/use-wait';

import { saveCompanyName } from './connect-api';
import { SETUP_KEY } from './use-setup';

/**
 * Asks for the name of the company, once, on the first-run page. It shows while madison.yaml still has the example company; after the save
 * the answer of the page says the name is set, this field is gone, and the name is at the top of the page. The name can change later in madison.yaml.
 */
export function CompanyName() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const { waiting: saving, problem, run } = useWait();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
    if (!name) return;
    const lookAgain = () => queryClient.invalidateQueries({ queryKey: SETUP_KEY });
    const saved = await run(async () => {
      await saveCompanyName(name);
      await lookAgain();
      // The layout has the name at the top.
      router.refresh();
    }, 'The name is not saved. Try again.');
    // A save with no answer can still be done.
    if (!saved) void lookAgain();
  }

  return (
    <div role="group" aria-label="Your company">
      <form onSubmit={save} className="space-y-2">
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
          <Button type="submit" loading={saving}>
            {saving ? 'Saving…' : 'Save name'}
          </Button>
        </div>
        {saving ? <WaitStatus /> : null}
      </form>
    </div>
  );
}
