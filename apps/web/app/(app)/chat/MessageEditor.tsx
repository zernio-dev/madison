'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

/**
 * A sent message, open for editing. Saving removes it and everything below it, then sends the new text; until the
 * chat has gone back, nothing is removed, and a refusal keeps the editor open with the text as typed.
 */
export function MessageEditor({
  text: sent,
  imageCount,
  onCancel,
  onSave,
}: {
  text: string;
  imageCount: number;
  onCancel: () => void;
  /** Resolves false when the chat could not go back; the error shows elsewhere. */
  onSave: (text: string) => Promise<boolean>;
}) {
  const [text, setText] = useState(sent);
  const [saving, setSaving] = useState(false);
  const ready = text.trim().length > 0;
  const save = async () => {
    if (!ready || saving) return;
    setSaving(true);
    const done = await onSave(text.trim());
    if (!done) setSaving(false);
  };
  return (
    <form
      aria-label="Edit message"
      className="ml-auto flex w-full max-w-xl flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Textarea
        aria-label="Message text"
        value={text}
        autoFocus
        rows={Math.min(10, Math.max(3, text.split('\n').length))}
        disabled={saving}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel();
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void save();
          }
        }}
      />
      <p className="text-[11px] text-muted-foreground">
        Saving removes this message and every message below it, then sends the new text.
        {imageCount > 0 ? ` ${imageCount === 1 ? 'Its image is' : 'Its images are'} not sent again.` : ''}
      </p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!ready || saving}>
          {saving ? 'Saving…' : 'Save and send'}
        </Button>
      </div>
    </form>
  );
}
