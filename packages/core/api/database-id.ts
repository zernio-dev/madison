// Ids keep the BSON ObjectId layout (4-byte seconds, 5-byte per-process random,
// 3-byte counter) because rows migrated from the old database already use it and
// callers sort on `id` to get insertion order.
//
// The random parts are drawn on the first id, not at load: some runtimes refuse a program whose
// module scope asks for random values, and every Drizzle schema file reaches this module.
let processUnique: string | undefined;
let counter: number | undefined;

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function secondsHex(seconds: number): string {
  return (seconds >>> 0).toString(16).padStart(8, '0');
}

export function newDatabaseId(): string {
  processUnique ??= toHex(crypto.getRandomValues(new Uint8Array(5)));
  return databaseIdWith(processUnique);
}

/** A new id with `middle` (10 hex characters) in the place of the process's own part, for a row that must be known by it again. */
export function databaseIdWith(middle: string): string {
  if (!/^[a-f0-9]{10}$/.test(middle)) throw new Error('databaseIdWith: the middle part must be 10 hex characters');
  counter = ((counter ?? crypto.getRandomValues(new Uint32Array(1))[0]) + 1) % 0xffffff;
  return secondsHex(Math.floor(Date.now() / 1000)) + middle + counter.toString(16).padStart(6, '0');
}

// Strict 24-hex on purpose: a looser check let 12-char slugs through and turned
// the intended 400 into a confusing 404.
export function isValidObjectId(id: string | null | undefined): boolean {
  return !!id && /^[a-f0-9]{24}$/i.test(id);
}
