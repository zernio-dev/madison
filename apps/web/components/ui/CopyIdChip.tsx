"use client";

/**
 * A small inline pill that shows an id and copies all of it to the clipboard on a click. It is safe inside a clickable row: it
 * stops propagation.
 */

import React, { useState } from "react";
import { Copy, SquareCheck } from "@/components/ui/icons";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/libs/utils/cn";

interface Props {
  /** The full id to copy. The chip displays a truncated form by default. */
  id: string;
  /**
   * When true (default), display only the last 6 chars of the id to keep
   * the chip narrow. Hover/click still copies the full id. Pass false
   * (e.g. in the canvas toolbar) when the surface has space for the full
   * string and the user wants to see it at a glance.
   */
  truncate?: boolean;
  /**
   * Optional short label rendered before the id in muted gray (e.g.
   * `"ID"`). Helps disambiguate the chip when multiple ids live near
   * each other (workflow id vs execution id).
   */
  label?: string;
  /** Optional class to override sizing/spacing for compact surfaces. */
  className?: string;
  /**
   * `inline` drops the pill for table cells: the full id ellipsised by CSS,
   * with the copy icon revealed on hover (always shown where there is no hover,
   * i.e. touch screens). `truncate` and `label` do not apply; `className` wins
   * over the default mono styling, so a phone number can keep its text font.
   * `badge` is an outline label chip (`Badge`) led by the copy icon, beside other chips on a card; it shows `label` and `display`.
   */
  variant?: "chip" | "inline" | "badge";
  /** Inline and badge: what to show instead of the raw value, e.g. a formatted phone number that copies as E.164. */
  display?: React.ReactNode;
  /** What the id is, e.g. "account ID": names the button "Copy account ID <full id>" for screen readers, whatever it shows. */
  copyLabel?: string;
  /** Inline: keep the copy icon visible at every width instead of revealing it on hover, for values the reader is meant to copy (e.g. setup steps). */
  showCopyIcon?: boolean;
  /** Inline: render in the body font instead of monospace (for emails, phone numbers, URLs). */
  mono?: boolean;
}

export default function CopyIdChip({
  id,
  truncate = true,
  label,
  className = "",
  variant = "chip",
  display: inlineDisplay,
  copyLabel,
  showCopyIcon = false,
  mono = true,
}: Props) {
  const ariaLabel = copyLabel ? `Copy ${copyLabel} ${id}` : undefined;
  const [copied, setCopied] = useState(false);

  /**
   * Click handler. `e.stopPropagation()` is critical — the chip is
   * frequently dropped inside list rows whose own onClick opens a
   * drawer. Without stopPropagation, copying the id would also trigger
   * the row navigation, which is jarring.
   */
  const onClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    try {
      await navigator.clipboard.writeText(id);
      toast.success("Copied");
      setCopied(true);
      // Snap the icon back after a beat so a second click is obviously
      // available (and so the chip doesn't read as a permanently
      // "completed" state).
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Older browsers / iframes without clipboard permission: a
      // textarea and execCommand, kept inline because it's a 4-line fallback the user will almost never hit.
      const textArea = document.createElement("textarea");
      textArea.value = id;
      document.body.appendChild(textArea);
      textArea.select();
      try {
        document.execCommand("copy");
        toast.success("Copied");
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      } catch {
        toast.error("Couldn't copy");
      } finally {
        document.body.removeChild(textArea);
      }
    }
  };

  // Truncation rule: last 6 chars are usually distinctive enough on an
  // ObjectId because the suffix is a counter — same form Zernio
  // shows for post ids, profile ids, etc.
  const display = truncate && id.length > 8 ? `…${id.slice(-6)}` : id;

  if (variant === "badge") {
    return (
      <button type="button" onClick={onClick} title={`Click to copy ${id}`} className="group/copyid inline-flex min-w-0 max-w-full rounded-sm transition-opacity active:opacity-70 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background">
        {/* The classic look sizes no icon in a Badge: keep the copy icon text-sized, with a gap before the label (look-v2 already does). */}
        <Badge variant="outline" className={cn("min-w-0 max-w-full gap-1.5 font-mono transition-colors group-hover/copyid:text-foreground [&_svg]:size-3.5 look-v2:[&_svg]:size-4 [&_svg]:shrink-0 look-v2:gap-0.5", className)}>
          {copied ? <SquareCheck aria-hidden className="text-foreground" /> : <Copy aria-hidden />}
          {label && <span className="mr-1 shrink-0 font-sans text-muted-foreground">{label}</span>}
          <span className="min-w-0 truncate">{inlineDisplay ?? display}</span>
        </Badge>
      </button>
    );
  }

  if (variant === "inline") {
    return (
      <button
        type="button"
        onClick={onClick}
        title={`Click to copy ${id}`}
        aria-label={ariaLabel}
        className={cn("group/copyid inline-flex min-w-0 max-w-50 items-center gap-1.5 rounded-sm text-xs look-v2:text-sm text-foreground/80 transition-opacity hover:text-foreground active:opacity-70 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring", mono ? "font-mono" : "font-sans", className)}
      >
        <span className="min-w-0 truncate">{inlineDisplay ?? id}</span>
        {copied ? (
          <SquareCheck aria-hidden className="size-3.5 look-v2:size-4 shrink-0 text-foreground" />
        ) : (
          <Copy aria-hidden className={cn("size-3.5 look-v2:size-4 shrink-0 text-muted-foreground", !showCopyIcon && "opacity-0 transition-opacity group-hover/copyid:opacity-100 max-sm:opacity-100 [@media(hover:none)]:opacity-100")} />
        )}
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      title={`Click to copy ${id}`}
      className={cn("inline-flex min-w-0 max-w-full items-center gap-1 whitespace-nowrap rounded-sm bg-muted px-1.5 py-0.5 font-mono text-2xs text-muted-foreground transition-colors look-v2:text-sm hover:bg-muted/80 hover:text-foreground active:bg-foreground/10 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring", className)}
    >
      {label && <span className="shrink-0 text-muted-foreground/70">{label}</span>}
      <span className="min-w-0 truncate">{display}</span>
      {copied ? (
        <SquareCheck className="size-3 shrink-0 look-v2:size-4 text-foreground" />
      ) : (
        <Copy className="size-3 shrink-0 look-v2:size-4 opacity-70" />
      )}
    </button>
  );
}
