/** Spend per click, a click-less spend counting as one click so an hour that bought nothing still has a price. */
export const costPerClick = ({ spend, clicks }: { spend: number; clicks: number }) => spend / Math.max(clicks, 1);
