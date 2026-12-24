import { Check } from './icons';

/** Beside the label of a key that is saved: a check mark, and nothing of the key. */
export function SavedMark() {
  return <Check aria-label="Saved" role="img" className="size-4 shrink-0 text-foreground" />;
}
