"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { SearchX } from "@/components/ui/icons";
import { Button, mediumControlsInRow } from "@/components/ui/button";
import { RetryCallout } from "@/components/ui/callout";
import { useConfirm } from "@/components/ui/confirm-dialog";
import CopyIdChip from "@/components/ui/CopyIdChip";
import { EmptyState } from "@/components/ui/empty-state";
import { FieldGroup, FieldRow } from "@/components/ui/field-row";
import { Section } from "@/components/ui/section";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { DrawerHeader } from "@/components/ui/drawer-header";
import { Skeleton, SkeletonList } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { Tooltip } from "@/components/ui/tooltip";
import type { DetailViewAction, DetailViewContent, DetailViewField, DetailViewMedia, DetailViewProps, DetailViewSection, DetailViewSections } from "@/components/ui/detail-view-types";
import { FlagTile } from "@/components/ui/flag-tile";
import { RowActionsMenu } from "@/components/ui/list-view-parts";
import type { ListViewRowAction } from "@/components/ui/list-view-types";
import { PlatformTile } from "@/libs/platform-icons";
import { cn } from "@/libs/design-system";
import { StepTitle } from "@/components/ui/drawer-step";

export function present<T>(entries: Array<T | false | "" | null | undefined> | undefined): T[] {
  return (entries ?? []).filter((entry): entry is T => !!entry);
}

const DESTRUCTIVE_OUTLINE = "border-danger-border text-danger hover:bg-danger-subtle";

type ActionPlacement = "icon" | "text" | "footer";

function ActionButton({ action, placement }: { action: DetailViewAction; placement: ActionPlacement }) {
  if (action.render) return <>{action.render}</>;
  return <ActionControl action={action} placement={placement} />;
}

function ActionControl({ action, placement }: { action: DetailViewAction; placement: ActionPlacement }) {
  const confirm = useConfirm();
  const [running, setRunning] = useState(false);
  const Icon = action.icon;
  const iconOnly = placement === "icon" && !!Icon;

  const run = async () => {
    if (action.confirm) {
      const confirmed = await confirm({ ...action.confirm, tone: action.destructive ? "danger" : "default" });
      if (!confirmed) return;
    }
    setRunning(true);
    try {
      await action.onClick?.();
    } finally {
      setRunning(false);
    }
  };

  const variant = iconOnly ? "ghost" : action.primary ? "default" : "outline";
  const size = iconOnly ? "icon-sm" : "sm";
  const className = cn(action.destructive && (iconOnly ? "text-danger hover:bg-danger-subtle" : DESTRUCTIVE_OUTLINE));
  const content = iconOnly && Icon ? <Icon /> : <>{Icon && <Icon />}{action.label}</>;

  const button = action.href && !action.disabled ? (
    <Button asChild size={size} variant={variant} className={className} aria-label={iconOnly ? action.label : undefined}>
      <Link href={action.href}>{content}</Link>
    </Button>
  ) : (
    <Button size={size} variant={variant} className={className} disabled={action.disabled} loading={running} onClick={() => void run()} aria-label={iconOnly ? action.label : undefined}>
      {!(iconOnly && running) && content}
    </Button>
  );
  return iconOnly ? <Tooltip content={action.label}>{button}</Tooltip> : button;
}

function DetailMedia({ media }: { media: DetailViewMedia }) {
  if ("platform" in media) return <PlatformTile platform={media.platform} size="xl" />;
  if ("country" in media) return <FlagTile country={media.country} size="xl" />;
  return <PlatformTile platform="" glyph={media.icon} size="xl" />;
}

const toMenuAction = ({ label, icon, onClick, href, disabled, destructive, confirm }: DetailViewAction): ListViewRowAction => ({ label, icon, onClick, href, disabled, destructive, confirm });

function splitHeaderActions(content: DetailViewContent) {
  const fromFooter = content.footer?.placement === "bottom" ? [] : present(content.footer?.actions);
  const own = present(content.actions);
  const destructive = [...own, ...fromFooter].filter((action) => action.destructive);
  return {
    texts: [...own.filter((action) => !action.destructive && (action.primary || !action.icon)), ...fromFooter.filter((action) => !action.destructive)]
      .sort((a, b) => Number(!!b.primary) - Number(!!a.primary)),
    icons: own.filter((action) => !action.destructive && !action.primary && action.icon),
    menu: [...present(content.more), ...destructive],
  };
}

/**
 * The item at a glance: its picture on top, the name with its state, what it is, its id and chips, then its
 * text actions, the primary first and filled. Icon actions and "More actions" (secondary, then destructive) sit by the close tile.
 * A footer's actions join the text ones unless the footer stays at the bottom.
 */
/** `onBack` draws it as a step's header: the back arrow before the title. */
export function DetailHeader({ content, tabs, onBack }: { content: DetailViewContent; tabs?: ReactNode; onBack?: () => void }) {
  const { texts, icons, menu } = splitHeaderActions(content);
  const hasChips = !!content.id || !!content.chips;
  const tools = icons.length + menu.length > 0 && (
    <>
      {icons.map((action) => <ActionButton key={action.label} action={action} placement="icon" />)}
      {menu.length > 0 && <RowActionsMenu label="More actions" actions={menu.map(toMenuAction)} />}
    </>
  );
  return (
    <DrawerHeader
      picture={content.media ? <DetailMedia media={content.media} /> : content.leading}
      inStep={!!onBack}
      title={onBack ? <StepTitle onBack={onBack}>{content.title}</StepTitle> : content.title}
      status={content.status && <StatusPill {...content.status} className={cn("shrink-0", content.status.className)} />}
      description={content.subtitle}
      chips={hasChips && (
        <>
          {content.id && <CopyIdChip variant="badge" id={content.id.value} label={content.id.label ?? "ID"} truncate={!content.id.full} />}
          {content.chips}
        </>
      )}
      actions={texts.length > 0 && (
        <div className={cn("contents", mediumControlsInRow)}>
          {texts.map((action) => <ActionButton key={action.label} action={action} placement="text" />)}
        </div>
      )}
      tools={tools}
      tabs={tabs}
    />
  );
}

/** `inStep`: a drawer step's placeholder, with plain heading tags since the drawer's own Radix title already labels the dialog. */
export function HeaderPlaceholder({ label, loading, inStep }: { label: string; loading: boolean; inStep?: boolean }) {
  const Title = inStep ? "h2" : SheetTitle;
  const Description = inStep ? "p" : SheetDescription;
  return (
    <div className="shrink-0 border-b border-border px-(--sheet-gutter) py-(--sheet-padding)">
      <Title className="sr-only">{label}</Title>
      <Description className="sr-only">{label}</Description>
      <div className="flex min-h-(--size-control-sm) items-center gap-2 pr-(--sheet-close-room)">
        {loading && <Skeleton className="h-4 w-40" />}
        {loading && <Skeleton className="h-4 w-14" />}
      </div>
    </div>
  );
}

export function DetailFooter({ footer }: { footer: NonNullable<DetailViewContent["footer"]> }) {
  const actions = present(footer.actions);
  const destructive = actions.filter((action) => action.destructive);
  const safe = actions.filter((action) => !action.destructive);
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-2 border-t border-border px-(--sheet-gutter) py-3 look-v2:py-2", mediumControlsInRow)}>
      {destructive.map((action) => <ActionButton key={action.label} action={action} placement="footer" />)}
      {footer.meta && <p className="min-w-0 flex-1 type-caption">{footer.meta}</p>}
      {safe.length > 0 && (
        <div className="ml-auto flex max-w-full flex-wrap items-center gap-2">
          {safe.map((action) => <ActionButton key={action.label} action={action} placement="footer" />)}
        </div>
      )}
    </div>
  );
}

function fieldValue(field: DetailViewField) {
  if (field.copy === undefined) return field.value;
  return <CopyIdChip id={field.copy} variant="inline" display={isEmptyValue(field.value) ? undefined : field.value} className="max-w-full" />;
}

const isEmptyValue = (value: ReactNode) => value === null || value === undefined || value === false || value === "";

function shownFields(section: DetailViewSection): DetailViewField[] {
  return present(section.fields).filter((field) => field.copy !== undefined || !isEmptyValue(field.value));
}

function SectionBody({ section }: { section: DetailViewSection }) {
  const fields = shownFields(section);
  return (
    <div className="min-w-0 space-y-4 look-v2:space-y-2">
      {fields.length > 0 && (
        <FieldGroup>
          {fields.map((field, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- items have no stable id to key on
            <FieldRow key={index} label={field.label} icon={field.icon} description={field.description}>
              {fieldValue(field)}
            </FieldRow>
          ))}
        </FieldGroup>
      )}
      {section.content}
    </div>
  );
}

export function DetailSections({ sections }: { sections: DetailViewSections | undefined }) {
  return (
    <>
      {present(sections).map((section, index) => {
        const key = section.id ?? index;
        if (!section.title) return shownFields(section).length > 0 || section.content ? <SectionBody key={key} section={section} /> : null;
        return (
          <Section key={key} title={section.title} description={section.description} actions={section.actions}>
            <SectionBody section={section} />
          </Section>
        );
      })}
    </>
  );
}

/** The body when it cannot show the item: loading, failed, or gone. Null when the item can render. */
export function DetailBodyState<Item>({ props, hasItem }: { props: DetailViewProps<Item>; hasItem: boolean }) {
  if (props.loading) return <SkeletonList count={5} />;
  if (props.error) {
    return <RetryCallout onRetry={props.onRetry}>{props.error}</RetryCallout>;
  }
  if (hasItem) return null;
  return (
    <EmptyState
      size="section"
      icon={SearchX}
      title={props.notFound?.title ?? "Not found"}
      message={props.notFound?.message ?? "It may have been deleted, or the link is out of date."}
    />
  );
}
