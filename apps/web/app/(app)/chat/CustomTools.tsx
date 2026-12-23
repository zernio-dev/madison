'use client';

import { Wrench } from '@/components/shell/madison-icons';
import { PromptInputButton } from '@/components/ai-elements/prompt-input';

/** The tools Madison has of its own, named in the tooltip of a composer button; nothing until a session reports some. */
export function CustomTools({ tools }: { tools: string[] }) {
  if (tools.length === 0) return null;
  const label = tools.length === 1 ? '1 custom tool' : `${tools.length} custom tools`;
  const content = (
    <div className="space-y-1.5 text-left">
      <p className="font-medium">{label}</p>
      <ul className="list-disc space-y-0.5 pl-4">
        {tools.map((tool) => (
          <li key={tool}>{tool}</li>
        ))}
      </ul>
    </div>
  );
  return (
    <PromptInputButton aria-label={`${label}: ${tools.join(', ')}`} tooltip={{ content }}>
      <Wrench className="size-4" /> <span className="max-sm:sr-only">Tools</span>
    </PromptInputButton>
  );
}
