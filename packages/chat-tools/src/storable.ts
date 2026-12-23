/**
 * The JSON of `value` with no sign that Postgres refuses in a `jsonb`: a NUL, and half of a sign that takes two places (an emoji where a
 * long text was cut). Each becomes `\ufffd`, in a text and in a key. The first part of the pattern keeps `\\u0000`, which is a backslash
 * and a plain text.
 */
export const storableJson = (value: unknown): string =>
  JSON.stringify(value).replace(/(\\\\)|\\u(?:0000|d[89a-f][0-9a-f]{2})/g, (_, backslash?: string) => backslash ?? '\ufffd')

/** `value` as the web app has it after it was stored: what a card shows there, and what an answer to the card names. */
export const storable = <T>(value: T): T => JSON.parse(storableJson(value)) as T
