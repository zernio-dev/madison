import type { ReactNode } from 'react';

export function ReportSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h4 className="mb-2.5 text-sm font-medium text-foreground">{title}</h4>
      {children}
    </section>
  );
}

export function BulletSection({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <ReportSection title={title}>
      <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-foreground marker:text-muted-foreground">
        {items.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
    </ReportSection>
  );
}
