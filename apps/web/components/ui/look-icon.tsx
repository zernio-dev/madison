import { forwardRef, type ComponentType, type SVGProps } from "react";
import type { LucideIcon, LucideProps } from "lucide-react";

type PixelIcon = ComponentType<SVGProps<SVGSVGElement>>;

/**
 * `current` (Lucide) today and `pixel` (pixelarticons) under the new look, drawn as one <svg>: the pixel glyph is
 * a nested <svg>, and app/globals.css picks which one shows. One element, so it still works as a Radix `asChild`
 * child and keeps `ref`, `size`, `strokeWidth` and the `LucideIcon` type every caller already uses.
 */
export function lookIcon(current: LucideIcon, pixel: PixelIcon): LucideIcon {
  const Current = current;
  const Pixel = pixel;
  const LookIcon = forwardRef<SVGSVGElement, Omit<LucideProps, "ref">>(({ children, ...props }, ref) => (
    <Current ref={ref} data-look-icon="" {...props}>
      {children}
      <Pixel data-pixel="" width={24} height={24} stroke="none" />
    </Current>
  ));
  LookIcon.displayName = current.displayName;
  return LookIcon;
}
