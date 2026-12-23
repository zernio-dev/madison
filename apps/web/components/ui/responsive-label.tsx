/**
 * Shows `shortLabel` in place of `label` below `sm`; screen readers always read `label`. The short label is CSS
 * `content`, not a text node, so the element's text (the analytics tool's text capture, copy-paste) is `label` alone, not both.
 */
export function ResponsiveLabel({ label, shortLabel }: { label: string; shortLabel?: string }) {
  if (!shortLabel) return <>{label}</>;
  return (
    <>
      <span aria-hidden data-short-label={shortLabel} className="before:content-[attr(data-short-label)] sm:hidden" />
      <span className="max-sm:sr-only">{label}</span>
    </>
  );
}
