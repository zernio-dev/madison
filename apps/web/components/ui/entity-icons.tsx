"use client";

/**
 * Shared brand & entity icons for AI assistants, referrers, devices, browsers, and operating systems.
 *
 * Single source of truth across tables, filter dropdowns, journey rails, and detail drawers:
 * - Reuses `PlatformIcon` / `PlatformTile` from `@/libs/platform-icons` for ad networks, social platforms, and major web tools.
 * - Uses properly licensed Simple Icons (`react-icons/si`), Font Awesome brands (`react-icons/fa6`), and local brand marks already in the repo.
 * - No hotlinked images, no raw hex colours or dark-mode overrides (monochrome `currentColor` marks adapt to both themes).
 */

import type { ComponentType, ReactNode } from "react";
import {
  SiAndroid,
  SiApple,
  SiArc,
  SiBaidu,
  SiBrave,
  SiClaude,
  SiDuckduckgo,
  SiEcosia,
  SiFirefox,
  SiGithub,
  SiGithubcopilot,
  SiGooglechrome,
  SiGooglegemini,
  SiLinux,
  SiMedium,
  SiMeta,
  SiNextdotjs,
  SiOpenai,
  SiOpera,
  SiPerplexity,
  SiPoe,
  SiProducthunt,
  SiSafari,
  SiSamsung,
  SiSubstack,
  SiVivaldi,
  SiYcombinator,
} from "react-icons/si";
import { FaEdge, FaWindows } from "react-icons/fa6";
import { Globe, Monitor, Smartphone, Sparkles, Tablet } from "@/components/ui/icons";
import { isPlatformType, PlatformIcon, PlatformTile, type PlatformType } from "@/libs/platform-icons";
import { cn } from "@/libs/design-system";

type EntityIconSize = "xs" | "sm" | "md" | "lg";

const SIZE_CLASSES: Record<EntityIconSize, string> = {
  xs: "size-3",
  sm: "size-3.5",
  md: "size-4",
  lg: "size-5",
};

const TILE_SIZES = {
  sm: { radius: "rounded-sm", box: "size-3", glyph: "size-3" },
  md: { radius: "rounded-sm look-v2:rounded-(--radius-item-lg)", box: "size-4", glyph: "size-3.5" },
} as const;

type TileSurface = "transparent" | "drawer";
const DRAWER_SURFACE = "relative bg-background look-v2:bg-popover";

type IconGlyph = ComponentType<{ className?: string; "aria-hidden"?: boolean }>;

function IconTileFrame({
  size,
  surface,
  className,
  children,
}: {
  size: keyof typeof TILE_SIZES;
  surface: TileSurface;
  className?: string;
  children: ReactNode;
}) {
  const { radius, box } = TILE_SIZES[size];
  const surfaceClass = surface === "drawer" ? DRAWER_SURFACE : undefined;
  return (
    <span className={cn("inline-flex shrink-0 items-center justify-center border border-border p-0.5", radius, surfaceClass, className)}>
      <span className={cn(box, "flex items-center justify-center")}>{children}</span>
    </span>
  );
}

function EntityLabel({
  icon,
  label,
  gap = "sm",
  className,
}: {
  icon: ReactNode;
  label: ReactNode;
  gap?: "sm" | "md";
  className?: string;
}) {
  return (
    <span className={cn("inline-flex min-w-0 max-w-full items-center", gap === "md" ? "gap-2" : "gap-1.5", className)}>
      {icon}
      <span className="min-w-0 truncate">{label}</span>
    </span>
  );
}

// Simple Icons CC0 path for DeepSeek (added after react-icons 5.5.0).
function DeepSeekGlyph({ className, "aria-hidden": ariaHidden }: { className?: string; "aria-hidden"?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden={ariaHidden}>
      <path d="M23.748 4.651c-.254-.124-.364.113-.512.233-.051.04-.094.09-.137.137-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.155-.708-.311-.955-.65-.172-.24-.219-.509-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.094.172.187.129.323-.082.28-.18.553-.266.833-.055.179-.137.218-.328.14a5.5 5.5 0 0 1-1.737-1.179c-.857-.828-1.631-1.743-2.597-2.46a12 12 0 0 0-.689-.47c-.985-.957.13-1.743.387-1.836.27-.098.094-.433-.778-.428-.872.003-1.67.295-2.687.685a3 3 0 0 1-.465.136 9.6 9.6 0 0 0-2.883-.101c-1.885.21-3.39 1.1-4.497 2.622C.082 8.776-.231 10.854.152 13.02c.403 2.284 1.568 4.175 3.36 5.653 1.857 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.132-.284 4.994-1.86.47.234.962.328 1.78.398.629.058 1.235-.031 1.705-.129.735-.155.684-.836.418-.961-2.155-1.004-1.682-.595-2.112-.926 1.095-1.295 2.768-3.598 3.284-6.733.05-.346.115-.834.108-1.114-.004-.171.035-.238.23-.257a4.2 4.2 0 0 0 1.545-.475c1.397-.763 1.96-2.016 2.093-3.517.02-.23-.004-.467-.247-.588M11.58 18.168c-2.088-1.642-3.101-2.183-3.52-2.16-.39.024-.32.472-.234.763.09.288.207.487.371.74.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.168-1.361-.801-2.5-1.86-3.301-3.306-.775-1.393-1.225-2.888-1.299-4.482-.02-.385.094-.522.477-.592a4.7 4.7 0 0 1 1.53-.038c2.131.311 3.946 1.264 5.467 2.774.868.86 1.525 1.887 2.202 2.89.72 1.066 1.494 2.082 2.48 2.915.348.291.626.513.892.677-.802.09-2.14.109-3.055-.615zm1.001-6.44a.306.306 0 0 1 .415-.287.3.3 0 0 1 .113.074.3.3 0 0 1 .086.214c0 .17-.136.307-.308.307a.303.303 0 0 1-.306-.307m3.11 1.596c-.2.081-.4.151-.591.16a1.25 1.25 0 0 1-.798-.254c-.274-.23-.47-.358-.551-.758a1.7 1.7 0 0 1 .015-.588c.07-.327-.007-.537-.238-.727-.188-.156-.426-.199-.689-.199a.6.6 0 0 1-.254-.078.253.253 0 0 1-.114-.358 1 1 0 0 1 .192-.21c.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.392.451.462.576.685.915.176.264.336.536.446.848.066.194-.02.353-.25.45" />
    </svg>
  );
}

// Simple Icons CC0 path for Mistral AI (added after react-icons 5.5.0).
function MistralGlyph({ className, "aria-hidden": ariaHidden }: { className?: string; "aria-hidden"?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden={ariaHidden}>
      <path d="M17.143 3.429v3.428h-3.429v3.429h-3.428V6.857H6.857V3.43H3.43v13.714H0v3.428h10.286v-3.428H6.857v-3.429h3.429v3.429h3.429v-3.429h3.428v3.429h-3.428v3.428H24v-3.428h-3.43V3.429z" />
    </svg>
  );
}

// Grok mark from `public/agents/grok-bot-logo.svg`, flattened to one even-odd path so it inherits `currentColor`.
function GrokGlyph({ className, "aria-hidden": ariaHidden }: { className?: string; "aria-hidden"?: boolean }) {
  return (
    <svg viewBox="245 245 980 980" fill="currentColor" className={className} aria-hidden={ariaHidden}>
      <path
        fillRule="evenodd"
        d="M 735 353 A 382 382 0 1 0 735 1117 A 382 382 0 1 0 735 353 Z M 757.2 545.3 L 791.2 622.3 A 38 38 0 0 1 860.8 591.7 L 826.8 514.7 A 38 38 0 0 1 757.2 545.3 Z M 910.3 503.6 L 958.3 589.6 A 34 34 0 0 1 1017.7 556.4 L 969.7 470.4 A 34 34 0 0 1 910.3 503.6 Z"
      />
    </svg>
  );
}

type AiAssistantId = "chatgpt" | "claude" | "perplexity" | "gemini" | "copilot" | "meta_ai" | "deepseek" | "grok" | "mistral" | "poe";

const AI_ASSISTANT_GLYPHS: Record<AiAssistantId, IconGlyph> = {
  chatgpt: SiOpenai,
  claude: SiClaude,
  perplexity: SiPerplexity,
  gemini: SiGooglegemini,
  copilot: SiGithubcopilot,
  meta_ai: SiMeta,
  deepseek: DeepSeekGlyph,
  grok: GrokGlyph,
  mistral: MistralGlyph,
  poe: SiPoe,
};

const AI_ASSISTANT_HOST_PATTERNS: ReadonlyArray<[RegExp, AiAssistantId]> = [
  [/(?:^|\.)(?:chatgpt|openai)\.com$/, "chatgpt"],
  [/(?:^|\.)(?:claude\.ai|anthropic\.com)$/, "claude"],
  [/(?:^|\.)perplexity\.ai$/, "perplexity"],
  [/(?:^|\.)(?:gemini|bard)\.google\.com$/, "gemini"],
  [/(?:^|\.)copilot\.microsoft\.com$/, "copilot"],
  [/(?:^|\.)meta\.ai$/, "meta_ai"],
  [/(?:^|\.)deepseek\.com$/, "deepseek"],
  [/(?:^|\.)(?:grok\.com|x\.ai)$/, "grok"],
  [/(?:^|\.)mistral\.ai$/, "mistral"],
  [/(?:^|\.)poe\.com$/, "poe"],
];

const AI_ASSISTANT_NAME_PATTERNS: ReadonlyArray<[RegExp, AiAssistantId]> = [
  [/\b(?:chatgpt|openai)\b/, "chatgpt"],
  [/\b(?:claude|anthropic)\b/, "claude"],
  [/\bperplexity\b/, "perplexity"],
  [/\bgemini\b/, "gemini"],
  [/\bcopilot\b/, "copilot"],
  [/\bmeta ai\b/, "meta_ai"],
  [/\bdeepseek\b/, "deepseek"],
  [/\b(?:grok|xai)\b/, "grok"],
  [/\bmistral\b/, "mistral"],
  [/\bpoe\b/, "poe"],
];

const normalizeTokens = (value: string) => value.trim().toLowerCase().replace(/[_-]+/g, " ");

function extractHost(input: string): string {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return "";
  try {
    const withScheme = /^https?:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
    return new URL(withScheme).hostname.replace(/^www\./, "");
  } catch {
    return trimmed.replace(/^www\./, "").split(/[/?#]/)[0] ?? "";
  }
}

function aiAssistantFromHost(host: string): AiAssistantId | null {
  if (!host) return null;
  for (const [pattern, key] of AI_ASSISTANT_HOST_PATTERNS) {
    if (pattern.test(host)) return key;
  }
  return null;
}

/** Normalizes an AI assistant id, display name, or referrer hostname to its canonical assistant key. */
function aiAssistantKey(input: string | null | undefined): AiAssistantId | null {
  if (!input) return null;
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed in AI_ASSISTANT_GLYPHS) return trimmed as AiAssistantId;
  // URLs and hostnames match only against their host, never path or query words (e.g. google.com/search?q=chatgpt).
  if (/:\/\/|[/?#]/.test(trimmed) || /^[a-z0-9.-]+\.[a-z]{2,}$/.test(trimmed)) {
    return aiAssistantFromHost(extractHost(trimmed));
  }
  const normalized = normalizeTokens(trimmed);
  for (const [pattern, key] of AI_ASSISTANT_NAME_PATTERNS) {
    if (pattern.test(normalized)) return key;
  }
  return null;
}

/** Brand mark for an AI assistant (ChatGPT, Claude, Perplexity, Gemini, Copilot, Meta AI, DeepSeek, Grok, Mistral, Poe). */
export function AiAssistantIcon({
  assistant,
  size = "sm",
  className,
}: {
  assistant: string | null | undefined;
  size?: EntityIconSize;
  className?: string;
}) {
  const key = aiAssistantKey(assistant);
  const Glyph = key ? AI_ASSISTANT_GLYPHS[key] : Sparkles;
  return <Glyph className={cn(SIZE_CLASSES[size], "shrink-0", !key && "text-muted-foreground", className)} aria-hidden />;
}

/** Bordered square tile matching `PlatformTile` and `FlagTile`, for journey rails and breakdown tables. */
export function AiAssistantTile({
  assistant,
  size = "md",
  surface = "transparent",
  className,
}: {
  assistant: string | null | undefined;
  size?: keyof typeof TILE_SIZES;
  surface?: TileSurface;
  className?: string;
}) {
  const key = aiAssistantKey(assistant);
  if (key === "chatgpt") {
    return <PlatformTile platform="openaiads" size={size} className={cn(surface === "drawer" && DRAWER_SURFACE, className)} />;
  }
  const Glyph = key ? AI_ASSISTANT_GLYPHS[key] : Sparkles;
  return (
    <IconTileFrame size={size} surface={surface} className={className}>
      <Glyph className={cn(TILE_SIZES[size].glyph, key ? "text-foreground" : "text-muted-foreground")} aria-hidden />
    </IconTileFrame>
  );
}

export function NextjsTile({ size = "md", className }: { size?: keyof typeof TILE_SIZES; className?: string }) {
  return (
    <IconTileFrame size={size} surface="transparent" className={className}>
      <SiNextdotjs className={cn(TILE_SIZES[size].glyph, "text-foreground")} aria-hidden />
    </IconTileFrame>
  );
}

/** AI assistant brand mark paired with its accessible text label. */
export function AiAssistantLabel({
  assistant,
  label,
  size = "sm",
  tile = false,
  className,
}: {
  assistant: string | null | undefined;
  label: string;
  size?: EntityIconSize;
  tile?: boolean;
  className?: string;
}) {
  return (
    <EntityLabel
      icon={tile ? <AiAssistantTile assistant={assistant} /> : <AiAssistantIcon assistant={assistant} size={size} />}
      label={label}
      gap={tile ? "md" : "sm"}
      className={className}
    />
  );
}

// ─── Referrers (reuses AiAssistantIcon + PlatformIcon + search/publishing marks) ───

const PLATFORM_REFERRER_PATTERNS: ReadonlyArray<[RegExp, PlatformType]> = [
  [/(?:^|\.)(?:facebook|fb)\.com$|^facebook$|^meta$|^messenger$|^audience_network$/, "facebook"],
  [/(?:^|\.)instagram\.com$|^instagram$/, "instagram"],
  [/(?:^|\.)(?:twitter|x)\.com$|^t\.co$|^twitter$|^x$/, "twitter"],
  [/(?:^|\.)linkedin\.com$|^lnkd\.in$|^linkedin$/, "linkedin"],
  [/(?:^|\.)(?:youtube\.com|youtu\.be)$|^youtube$/, "youtube"],
  [/(?:^|\.)tiktok\.com$|^tiktok$/, "tiktok"],
  [/(?:^|\.)reddit\.com$|^redd\.it$|^reddit$/, "reddit"],
  [/(?:^|\.)pinterest\.[a-z.]+$|^pin\.it$|^pinterest$/, "pinterest"],
  [/(?:^|\.)bsky\.app$|^bluesky$/, "bluesky"],
  [/(?:^|\.)threads\.(?:net|com)$|^threads$/, "threads"],
  [/(?:^|\.)snapchat\.com$|^snapchat$/, "snapchat"],
  [/(?:^|\.)(?:whatsapp\.com|wa\.me)$|^whatsapp$/, "whatsapp"],
  [/(?:^|\.)(?:t\.me|telegram\.org)$|^telegram$/, "telegram"],
  [/(?:^|\.)(?:discord\.com|discord\.gg)$|^discord$/, "discord"],
  [/(?:^|\.)slack\.com$|^slack$/, "slack"],
  [/(?:^|\.)google\.[a-z.]+$|^google$/, "google"],
  [/(?:^|\.)(?:bing|msn|microsoft|outlook|live)\.com$|^bing$|^microsoft$/, "microsoft"],
  [/(?:^|\.)shopify\.com$|^shopify$/, "shopify"],
  [/(?:^|\.)wordpress\.(?:com|org)$|^wordpress$|^woocommerce$/, "wordpress"],
  [/(?:^|\.)webflow\.(?:com|io)$|^webflow$/, "webflow"],
  [/(?:^|\.)wix\.com$|^wix$/, "wix"],
  [/(?:^|\.)stripe\.com$|^stripe$/, "stripe"],
  [/(?:^|\.)hubspot\.com$|^hubspot$/, "hubspot"],
  [/(?:^|\.)salesforce\.com$|^salesforce$/, "salesforce"],
  [/(?:^|\.)amazon\.[a-z.]+$|^amazon$/, "amazonads"],
];

const EXTRA_REFERRER_PATTERNS: ReadonlyArray<[RegExp, IconGlyph]> = [
  [/(?:^|\.)duckduckgo\.com$|^duckduckgo$/, SiDuckduckgo],
  [/(?:^|\.)baidu\.com$|^baidu$/, SiBaidu],
  [/(?:^|\.)ecosia\.org$|^ecosia$/, SiEcosia],
  [/(?:^|\.)github\.com$|^github$/, SiGithub],
  [/(?:^|\.)medium\.com$|^medium$/, SiMedium],
  [/(?:^|\.)substack\.com$|^substack$/, SiSubstack],
  [/(?:^|\.)producthunt\.com$|^producthunt$/, SiProducthunt],
  [/^news\.ycombinator\.com$|^hacker\s?news$/, SiYcombinator],
];

type ResolvedReferrer =
  | { kind: "assistant"; assistant: AiAssistantId }
  | { kind: "platform"; platform: PlatformType }
  | { kind: "glyph"; Glyph: IconGlyph }
  | null;

function resolveReferrer(input: string | null | undefined): ResolvedReferrer {
  if (!input) return null;
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return null;
  if (isPlatformType(trimmed)) return { kind: "platform", platform: trimmed };
  const isUrlOrHost = /:\/\/|[/?#]/.test(trimmed) || /^[a-z0-9.-]+\.[a-z]{2,}$/.test(trimmed);
  const host = extractHost(trimmed);
  if (!host) return null;
  const assistant = isUrlOrHost ? aiAssistantFromHost(host) : aiAssistantKey(trimmed);
  if (assistant) return { kind: "assistant", assistant };
  for (const [pattern, platform] of PLATFORM_REFERRER_PATTERNS) {
    if (pattern.test(host)) return { kind: "platform", platform };
  }
  for (const [pattern, Glyph] of EXTRA_REFERRER_PATTERNS) {
    if (pattern.test(host)) return { kind: "glyph", Glyph };
  }
  return null;
}

/** Inline icon for a referrer URL, hostname, or platform/source name (AI assistants, social/ad networks, search engines). */
export function ReferrerIcon({
  referrer,
  size = "sm",
  className,
}: {
  referrer: string | null | undefined;
  size?: EntityIconSize;
  className?: string;
}) {
  const resolved = resolveReferrer(referrer);
  if (resolved?.kind === "assistant") return <AiAssistantIcon assistant={resolved.assistant} size={size} className={className} />;
  if (resolved?.kind === "platform") return <PlatformIcon platform={resolved.platform} brand className={cn(SIZE_CLASSES[size], "shrink-0", className)} />;
  if (resolved?.kind === "glyph") {
    const { Glyph } = resolved;
    return <Glyph className={cn(SIZE_CLASSES[size], "shrink-0", className)} aria-hidden />;
  }
  return <Globe className={cn(SIZE_CLASSES[size], "shrink-0 text-muted-foreground", className)} aria-hidden />;
}

/** Bordered square tile for a referrer on a journey rail, falling back to a touch-kind glyph when no brand matches. */
export function ReferrerTile({
  referrer,
  fallbackGlyph,
  size = "md",
  surface = "transparent",
  className,
}: {
  referrer: string | null | undefined;
  fallbackGlyph?: ComponentType<{ className?: string }>;
  size?: keyof typeof TILE_SIZES;
  surface?: TileSurface;
  className?: string;
}) {
  const surfaceClass = surface === "drawer" ? DRAWER_SURFACE : undefined;
  const resolved = resolveReferrer(referrer);
  if (resolved?.kind === "assistant") return <AiAssistantTile assistant={resolved.assistant} size={size} surface={surface} className={className} />;
  if (resolved?.kind === "platform") return <PlatformTile platform={resolved.platform} size={size} className={cn(surfaceClass, className)} />;
  if (resolved?.kind === "glyph") {
    const { Glyph } = resolved;
    return (
      <IconTileFrame size={size} surface={surface} className={className}>
        <Glyph className={cn(TILE_SIZES[size].glyph, "text-foreground")} aria-hidden />
      </IconTileFrame>
    );
  }
  return <PlatformTile platform="" glyph={fallbackGlyph ?? Globe} size={size} className={cn(surfaceClass, className)} />;
}

// ─── Devices, Browsers, and OS families ───

type BrowserId = "edge" | "brave" | "arc" | "vivaldi" | "opera" | "samsung" | "firefox" | "chrome" | "safari";

const BROWSER_GLYPHS: Record<BrowserId, IconGlyph> = {
  edge: FaEdge,
  brave: SiBrave,
  arc: SiArc,
  vivaldi: SiVivaldi,
  opera: SiOpera,
  samsung: SiSamsung,
  firefox: SiFirefox,
  chrome: SiGooglechrome,
  safari: SiSafari,
};

const BROWSER_PATTERNS: ReadonlyArray<[RegExp, BrowserId]> = [
  [/\bedge\b|\bedg(?:a|ios)?\b/, "edge"],
  [/\bbrave\b/, "brave"],
  [/\barc\b/, "arc"],
  [/\bvivaldi\b/, "vivaldi"],
  [/\bopera\b|\bopr\b/, "opera"],
  [/\bsamsung\b/, "samsung"],
  [/\bfirefox\b|\bfxios\b/, "firefox"],
  [/\bchrome\b|\bchromium\b|\bcrios\b/, "chrome"],
  [/\bsafari\b/, "safari"],
];

type OsId = "apple" | "android" | "windows" | "linux";

const OS_GLYPHS: Record<OsId, IconGlyph> = {
  apple: SiApple,
  android: SiAndroid,
  windows: FaWindows,
  linux: SiLinux,
};

const OS_PATTERNS: ReadonlyArray<[RegExp, OsId]> = [
  [/\b(?:ios|ipados|iphone|ipad|ipod|macos|mac os|os x|macintosh)\b/, "apple"],
  [/\bandroid\b/, "android"],
  [/\bwindows\b|\bwin32\b|\bwin64\b/, "windows"],
  [/\b(?:linux|ubuntu|debian|fedora|arch|chromeos)\b/, "linux"],
];

function matchId<T extends string>(input: string | null | undefined, patterns: ReadonlyArray<[RegExp, T]>): T | null {
  if (!input) return null;
  const normalized = normalizeTokens(input);
  if (!normalized) return null;
  for (const [pattern, id] of patterns) {
    if (pattern.test(normalized)) return id;
  }
  return null;
}

/** Browser family icon (Chrome, Safari, Firefox, Edge, Opera, Brave, Arc, Vivaldi, Samsung Internet). */
function BrowserIcon({
  browser,
  size = "sm",
  className,
}: {
  browser: string | null | undefined;
  size?: EntityIconSize;
  className?: string;
}) {
  const id = matchId(browser, BROWSER_PATTERNS);
  if (id) {
    const Glyph = BROWSER_GLYPHS[id];
    return <Glyph className={cn(SIZE_CLASSES[size], "shrink-0", className)} aria-hidden />;
  }
  return <Globe className={cn(SIZE_CLASSES[size], "shrink-0 text-muted-foreground", className)} aria-hidden />;
}

/** Browser icon paired with its accessible text label. */
export function BrowserLabel({
  browser,
  label,
  size = "sm",
  className,
}: {
  browser: string | null | undefined;
  label?: string;
  size?: EntityIconSize;
  className?: string;
}) {
  return <EntityLabel icon={<BrowserIcon browser={browser} size={size} />} label={label ?? browser} className={className} />;
}

/** Device / OS family icon: OS-branded when the device names an OS (iPhone, Android, macOS, Windows), else Phone / Tablet / Desktop. */
function DeviceIcon({
  device,
  size = "sm",
  className,
}: {
  device: string | null | undefined;
  size?: EntityIconSize;
  className?: string;
}) {
  const normalized = normalizeTokens(device ?? "");
  const osId = matchId(normalized, OS_PATTERNS);
  if (osId) {
    const Glyph = OS_GLYPHS[osId];
    return <Glyph className={cn(SIZE_CLASSES[size], "shrink-0", className)} aria-hidden />;
  }
  if (/\b(?:tablet|ipad)\b/.test(normalized)) return <Tablet className={cn(SIZE_CLASSES[size], "shrink-0 text-muted-foreground", className)} aria-hidden />;
  if (/\b(?:mobile|phone|smartphone)\b/.test(normalized)) return <Smartphone className={cn(SIZE_CLASSES[size], "shrink-0 text-muted-foreground", className)} aria-hidden />;
  return <Monitor className={cn(SIZE_CLASSES[size], "shrink-0 text-muted-foreground", className)} aria-hidden />;
}

/** Device / OS icon paired with its accessible text label. */
export function DeviceLabel({
  device,
  label,
  size = "sm",
  className,
}: {
  device: string | null | undefined;
  label?: string;
  size?: EntityIconSize;
  className?: string;
}) {
  return <EntityLabel icon={<DeviceIcon device={device} size={size} />} label={label ?? device} className={className} />;
}
