import type { R2BucketLike, R2ObjectBodyLike, R2ObjectLike, R2PutCondition } from '../r2';

/** An R2 bucket in memory, with R2's conditional writes: `etagMatches`, and `If-None-Match: *` for a create. */
export class FakeR2 implements R2BucketLike {
  objects = new Map<string, { data: Uint8Array; etag: string; uploaded: Date; customMetadata?: Record<string, string> }>();
  /** Every key a call named, to check that a store stays in its prefix. */
  touched: string[] = [];
  /** Called before a put: a test can change the bucket under a store, or make a put fail. */
  beforePut: ((key: string) => void) | null = null;
  /** Called before each key of a delete: it can fail, or never end. */
  beforeDelete: ((key: string) => void | Promise<void>) | null = null;
  /** Called after a put: R2 can keep the bytes and still answer with an error. */
  afterPut: ((key: string) => void) | null = null;
  private version = 0;

  private meta(key: string): R2ObjectLike | null {
    const found = this.objects.get(key);
    return found
      ? {
          key,
          size: found.data.length,
          etag: found.etag,
          uploaded: found.uploaded,
          ...(found.customMetadata ? { customMetadata: found.customMetadata } : {}),
        }
      : null;
  }

  async head(key: string) {
    this.touched.push(key);
    return this.meta(key);
  }

  async get(key: string, options?: { range: { offset: number; length: number } }): Promise<R2ObjectBodyLike | null> {
    this.touched.push(key);
    const found = this.objects.get(key);
    const meta = this.meta(key);
    if (!found || !meta) return null;
    const { offset, length } = options?.range ?? { offset: 0, length: found.data.length };
    if (options && (offset >= found.data.length || length <= 0)) throw new Error('The requested range is not satisfiable');
    const copy = found.data.slice(offset, offset + length);
    return { ...meta, body: new Blob([copy]).stream(), arrayBuffer: async () => copy.buffer };
  }

  async put(
    key: string,
    value: Uint8Array | string | ReadableStream<Uint8Array>,
    options?: { onlyIf?: R2PutCondition; customMetadata?: Record<string, string> },
  ) {
    this.touched.push(key);
    this.beforePut?.(key);
    const sent = value instanceof ReadableStream ? new Uint8Array(await new Response(value).arrayBuffer()) : value;
    const now = this.objects.get(key);
    const condition = options?.onlyIf;
    if (condition instanceof Headers) {
      if (condition.get('if-none-match') === '*' && now) return null;
    } else if (condition && now?.etag !== condition.etagMatches) return null;
    this.version += 1;
    const data = typeof sent === 'string' ? new TextEncoder().encode(sent) : sent.slice();
    this.objects.set(key, {
      data,
      etag: `e${this.version}`,
      uploaded: new Date(1_700_000_000_000 + this.version * 1000),
      customMetadata: options?.customMetadata,
    });
    this.afterPut?.(key);
    return this.meta(key);
  }

  async delete(keys: string | string[]) {
    // As R2: at most 1,000 keys in one call.
    if (Array.isArray(keys) && keys.length > 1000) throw new Error('R2 deletes at most 1000 keys in one call');
    for (const key of Array.isArray(keys) ? keys : [keys]) {
      this.touched.push(key);
      await this.beforeDelete?.(key);
      this.objects.delete(key);
    }
  }

  async list({
    prefix,
    cursor,
    limit = 1000,
    include = [],
  }: {
    prefix: string;
    cursor?: string;
    limit?: number;
    include?: Array<'customMetadata'>;
  }) {
    this.touched.push(prefix);
    const keys = [...this.objects.keys()].filter((key) => key.startsWith(prefix)).sort();
    const start = cursor ? Number(cursor) : 0;
    const page = keys.slice(start, start + limit);
    const truncated = start + limit < keys.length;
    // As R2: a list gives the custom metadata only when `include` asks for it.
    const objects = page.map((key) => {
      const { customMetadata, ...meta } = this.meta(key)!;
      return include.includes('customMetadata') && customMetadata ? { ...meta, customMetadata } : meta;
    });
    return { objects, truncated, cursor: truncated ? String(start + limit) : undefined };
  }

  text(key: string): string | null {
    const found = this.objects.get(key);
    return found ? new TextDecoder().decode(found.data) : null;
  }

  seed(key: string, text: string) {
    this.version += 1;
    this.objects.set(key, { data: new TextEncoder().encode(text), etag: `e${this.version}`, uploaded: new Date(1_700_000_000_000) });
  }
}
