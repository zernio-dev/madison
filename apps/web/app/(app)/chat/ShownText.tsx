import type { ReactNode } from 'react';

/** Every sign that shows nothing or turns the direction of the text beside it. The Arabic number signs of `\p{Cf}` do show. */
const UNSEEN = /(?![\u0600-\u0605\u06DD\u0890\u0891\u08E2])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029]/gu;

const PICTURE = /\p{Extended_Pictographic}/u;
const RIGHT_TO_LEFT = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}]/u;
/** The marks of direction that show nothing and turn nothing past themselves. */
const DIRECTION = /[\u200E\u200F\u061C]/;
/** Scripts that write a joiner or a non-joiner between their letters. */
const JOINS =
  /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Mongolian}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Khmer}\p{Script=Myanmar}]/u;
/** Scripts with no space between words, which mark the place for a line break. */
const NO_SPACES = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** The parts of a text: as it is, or the codes of signs that do not show. */
type Part = { text: string } | { codes: string[] };

/** True for a sign that normal text needs at this place. */
function isNormal({ sign, before, after, at, fileStart, rightToLeft }: Place): boolean {
  if (sign === '\n' || sign === '\t') return true;
  // The end of a line of a file from Windows.
  if (sign === '\r') return after === '' || after === '\n';
  if (sign === '\uFEFF') return fileStart && at === 0;
  // One at a place: a row of them can carry a text.
  if (DIRECTION.test(sign)) return rightToLeft && !DIRECTION.test(before);
  if (sign === '\u200B') return NO_SPACES.test(before);
  if (sign === '\u200C') return JOINS.test(before);
  if (sign === '\u200D')
    return JOINS.test(before) || (PICTURE.test(after) && (PICTURE.test(before) || /[\uFE0F\p{Emoji_Modifier}]/u.test(before)));
  if (sign === '\uFE0E' || sign === '\uFE0F') return PICTURE.test(before) || (/[0-9#*]/.test(before) && after === '\u20E3');
  if (/[\uFE00-\uFE0D\u{E0100}-\u{E01EF}]/u.test(sign)) return /\p{Script=Han}/u.test(before);
  return /[\u180B-\u180F]/.test(sign) && /\p{Script=Mongolian}/u.test(before);
}

interface Place {
  sign: string;
  /** The characters beside it, empty at an end of the text. */
  before: string;
  after: string;
  at: number;
  fileStart: boolean;
  /** The whole text has letters of a script that goes from right to left. */
  rightToLeft: boolean;
}

function partsOf({ text, fileStart = false }: { text: string; fileStart?: boolean }): Part[] {
  const parts: Part[] = [];
  const rightToLeft = RIGHT_TO_LEFT.test(text);
  let from = 0;
  for (const match of text.matchAll(UNSEEN)) {
    const [sign] = match;
    const end = match.index + sign.length;
    const before = /.$/su.exec(text.slice(Math.max(0, match.index - 2), match.index))?.[0] ?? '';
    const after = text.length > end ? String.fromCodePoint(text.codePointAt(end)!) : '';
    if (isNormal({ sign, before, after, at: match.index, fileStart, rightToLeft })) continue;
    if (match.index > from) parts.push({ text: text.slice(from, match.index) });
    from = end;
    const code = `U+${sign.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;
    const last = parts.at(-1);
    if (last && 'codes' in last) last.codes.push(code);
    else parts.push({ codes: [code] });
  }
  if (from < text.length) parts.push({ text: text.slice(from) });
  return parts;
}

/**
 * A text that a person reads before they allow or publish it, with the code of each sign in it that does not show. `fileStart`: the
 * text is the start of a file, where a byte order mark is normal.
 */
export function ShownText({ text, fileStart }: { text: string; fileStart?: boolean }): ReactNode {
  return partsOf({ text, fileStart }).map((part, index) =>
    'text' in part ? (
      part.text
    ) : (
      <span key={index} className="mx-px whitespace-normal rounded-sm bg-foreground/10 px-1 font-mono text-[10px] text-foreground">
        {part.codes.join(' ')}
      </span>
    ),
  );
}
