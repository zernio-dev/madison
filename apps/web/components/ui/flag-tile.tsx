import Image from "next/image";
import { Globe, Phone } from "@/components/ui/icons";
import { flagSrc, hasFlag } from "@/components/website/v2/flags";
import { resolveCountryCode } from "@/libs/constants/countries";
import { cn } from "@/libs/design-system";

export type FlagTileSize = "sm" | "md" | "lg" | "xl";

const FLAG_TILE_SIZES: Record<FlagTileSize, { tile: string; glyph: string; px: number }> = {
  sm: { tile: "rounded-sm", glyph: "size-3", px: 12 },
  md: { tile: "rounded-sm look-v2:rounded-(--radius-item-lg)", glyph: "size-4", px: 16 },
  lg: { tile: "rounded-sm look-v2:rounded-(--radius-item-xl)", glyph: "size-6", px: 24 },
  xl: { tile: "rounded-md look-v2:rounded-(--radius-item-2xl)", glyph: "size-10", px: 40 },
};

/** A country's flag in the bordered square `PlatformTile` uses at the same size, accepting either an ISO code or a country name. */
export function FlagTile({ country, size = "md", className }: { country?: string | null; size?: FlagTileSize; className?: string }) {
  const { tile, glyph, px } = FLAG_TILE_SIZES[size];
  const code = resolveCountryCode(country);
  return (
    <span className={cn("inline-flex shrink-0 items-center justify-center border border-border p-0.5", tile, className)}>
      {!country ? (
        <Phone className={cn(glyph, "text-muted-foreground")} aria-hidden />
      ) : code && hasFlag(code) ? (
        <Image src={flagSrc(code)} alt="" width={px} height={px} className={glyph} />
      ) : (
        <Globe className={cn(glyph, "text-muted-foreground")} aria-hidden />
      )}
    </span>
  );
}
