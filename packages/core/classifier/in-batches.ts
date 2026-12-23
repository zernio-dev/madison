const MAX_PARALLEL = 6;

export async function inBatches<T>(items: T[], run: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += MAX_PARALLEL) {
    await Promise.all(items.slice(i, i + MAX_PARALLEL).map(run));
  }
}
