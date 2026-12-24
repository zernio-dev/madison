import { ErrorCircle, TriangleAlert } from '@/components/ui/icons';
import { cn } from '@/libs/design-system';

/**
 * The marks in front of a line that has the colour of the text around it. An error has a full circle, which no other notice has, and
 * a warning a triangle. Both stand in the text, so a line keeps its place in a row or a sentence.
 */
const MARK = 'mr-1 inline size-[1.1em] shrink-0 align-[-0.15em] text-foreground';

export const ErrorMark = ({ className }: { className?: string }) => <ErrorCircle aria-hidden data-mark="error" className={cn(MARK, className)} />;
export const WarningMark = ({ className }: { className?: string }) => <TriangleAlert aria-hidden data-mark="warning" className={cn(MARK, className)} />;

/** One line that warns. */
export const WarningText = ({ children, className }: { children: string; className?: string }) => (
  <p className={cn('min-w-0 break-words text-foreground', className)}>
    <WarningMark />
    {children}
  </p>
);
