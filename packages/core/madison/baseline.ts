export interface BaselineStats {
  median: number;
  mad: number;
  n: number;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

export function medianAndMad(values: number[]): BaselineStats {
  const center = median(values);
  return { median: center, mad: median(values.map((v) => Math.abs(v - center))), n: values.length };
}
