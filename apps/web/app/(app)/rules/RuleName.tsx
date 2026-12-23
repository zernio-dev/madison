import type { MadisonPlatform } from '@madison/core/madison/config';
import { PlatformTile } from '@/libs/platform-icons';
import { MADISON_PLATFORM_ICONS, MADISON_PLATFORM_LABELS } from '../platform';

/**
 * Madison's own rules carry a number and their network in Zernio (`5 - (Google) Cost per click spiked in the last hour`), so that
 * they sort and differ in Zernio's list. Here the tile shows the network: the person reads the plain name.
 */
export const plainRuleName = (name: string) => name.replace(/^\d+ - \((?:Google|Meta)\) /, '');

/**
 * A rule, check or changed item named after its platform's tile, the first thing every row of the Rules page shows. A row cuts a long
 * name; with `wrap` (the opened rule) it goes on to more lines.
 */
export function RuleName({ name, platform, wrap = false }: { name: string; platform: MadisonPlatform; wrap?: boolean }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span role="img" aria-label={MADISON_PLATFORM_LABELS[platform]} title={MADISON_PLATFORM_LABELS[platform]} className="shrink-0">
        <PlatformTile platform={MADISON_PLATFORM_ICONS[platform]} size="md" />
      </span>
      <span className={wrap ? 'min-w-0 font-medium break-words' : 'truncate font-medium'}>{plainRuleName(name)}</span>
    </span>
  );
}
