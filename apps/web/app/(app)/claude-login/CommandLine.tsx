'use client';

import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Copy, SquareCheck } from '@/components/ui/icons';

/** Where the command runs. The one of scripts/setup has the folder of Madison in it, except for a folder name that a shell can misread. */
function whereOf(command: string): string {
  if (command.startsWith('claude ')) return 'Run this in a terminal on the computer where Madison runs, as the user that runs Claude Code.';
  if (command.startsWith('scripts/')) return "Run this in Madison's folder, in a terminal on the computer where Madison runs.";
  return 'Run this in a terminal on the computer where Madison runs.';
}

/**
 * One command for the terminal, with what to do with it and a button that copies it. The page only shows it: nothing here runs it.
 * `follows`: the page watches for the login that the command makes (useSignInWatch), and says so.
 */
export function CommandLine({ command, follows }: { command: string; follows: boolean }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2_000);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () =>
    navigator.clipboard.writeText(command).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  return (
    <div className="space-y-2">
      <p className="text-sm text-foreground">
        {whereOf(command)}
        {follows ? ' This page goes on by itself.' : null}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {/* It wraps inside its box: on a phone it is longer than the screen, and it must not make the box wider. */}
        <code className="min-w-0 rounded-sm bg-muted px-2 py-1.5 font-mono text-xs text-foreground [overflow-wrap:anywhere]">
          {command}
        </code>
        <Button type="button" size="sm" variant="outline" onClick={() => void copy()}>
          {copied ? <SquareCheck aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </div>
  );
}
