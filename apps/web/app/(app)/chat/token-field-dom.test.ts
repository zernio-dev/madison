// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CatalogEntry, TextPart } from './catalog-tokens';
import { offsetOf, pillHosts, positionAt, readDraft, readSelection, settleCaret, showDraft, writeCaret } from './token-field-dom';

const entry = (token: string): CatalogEntry => ({
  token,
  kind: 'skill',
  title: token.slice(1),
  description: '',
  group: '',
  mediaType: null,
});
const text = (value: string): TextPart => ({ text: value, entry: null });
const pill = (token: string): TextPart => ({ text: token, entry: entry(token) });

let root: HTMLDivElement;
/** `"text"` for a text node, `[token]` for a pill, `<br>` for the filler. */
const dom = () =>
  [...root.childNodes].map((node) =>
    node.nodeType === 3
      ? JSON.stringify(node.textContent)
      : (node as HTMLElement).dataset.token
        ? `[${(node as HTMLElement).dataset.token}]`
        : `<${node.nodeName.toLowerCase()}>`,
  );
const show = (...parts: TextPart[]) => showDraft({ root, parts });
const offsetAt = (node: Node, offset: number) => offsetOf({ root, node, offset });
const caretAt = (node: Node, offset: number) => document.getSelection()?.collapse(node, offset);

beforeEach(() => {
  root = document.createElement('div');
  document.body.append(root);
});
afterEach(() => root.remove());

describe('showDraft', () => {
  it('builds text, one host per pill and a filler line that ends the field', () => {
    expect(show(pill('/keyword-audit'), text(' for '), pill('@products/gravel-bikes'))).toBe(true);

    expect(dom()).toEqual(['[/keyword-audit]', '" for "', '[@products/gravel-bikes]', '<br>']);
    expect(pillHosts(root).map((host) => [host.getAttribute('contenteditable'), host.childNodes.length])).toEqual([
      ['false', 0],
      ['false', 0],
    ]);
  });

  it('gives an empty field its filler line, so it has a line to put the caret on', () => {
    expect(show()).toBe(true);
    expect(dom()).toEqual(['<br>']);
    expect(readDraft(root)).toEqual({ text: '', pills: [] });
  });

  it('touches nothing when the field already shows the parts, also after the browser split or grew a text node', () => {
    show(text('hello '), pill('/keyword-audit'));
    const before = [...root.childNodes];
    (root.firstChild as Text).appendData('there ');
    root.insertBefore(document.createTextNode('and '), root.childNodes[1]);

    expect(show(text('hello there and '), pill('/keyword-audit'))).toBe(false);
    expect([...root.childNodes].filter((node) => before.includes(node))).toEqual(before);
  });

  it('keeps the host of a token that stays, so what is drawn in it stays, and makes one for a new token', () => {
    show(pill('/keyword-audit'), text(' x'));
    const [kept] = pillHosts(root);
    kept.append('drawn');

    expect(show(text('a '), pill('@products/gravel-bikes'), text('\n'), pill('/keyword-audit'), text(' x'))).toBe(true);

    expect(dom()).toEqual(['"a "', '[@products/gravel-bikes]', '"\\n"', '[/keyword-audit]', '" x"', '<br>']);
    expect(pillHosts(root)[1]).toBe(kept);
    expect(kept.textContent).toBe('drawn');
  });

  it('turns a pill back into text and text into a pill', () => {
    show(pill('/chart'), text('s'));
    expect(show(text('/charts'))).toBe(true);
    expect(dom()).toEqual(['"/charts"', '<br>']);

    expect(show(pill('/charts'), text(' '))).toBe(true);
    expect(dom()).toEqual(['[/charts]', '" "', '<br>']);
  });

  it("reads the browser's own empty line as one line, also at the end", () => {
    root.innerHTML = 'a<div><br></div><div>b</div>';
    expect(readDraft(root).text).toBe('a\n\nb');
    root.innerHTML = 'a<div><br></div>';
    expect(readDraft(root).text).toBe('a\n');
    root.innerHTML = 'a<br><br>b';
    expect(readDraft(root).text).toBe('a\n\nb');
  });

  it('rebuilds a field the browser left in another shape: its own line blocks, a copy of a pill, a lost filler', () => {
    show(text('one'));
    root.innerHTML = 'one<div>two</div>';
    expect(readDraft(root).text).toBe('one\ntwo');
    expect(show(text('one\ntwo'))).toBe(true);
    expect(dom()).toEqual(['"one\\ntwo"', '<br>']);

    show(pill('/keyword-audit'));
    root.insertBefore(pillHosts(root)[0].cloneNode(true), root.firstChild);
    expect(readDraft(root).text).toBe('/keyword-audit/keyword-audit');
    expect(show(text('/keyword-audit/keyword-audit'))).toBe(true);
    expect(dom()).toEqual(['"/keyword-audit/keyword-audit"', '<br>']);

    root.lastChild?.remove();
    expect(show(text('/keyword-audit/keyword-audit'))).toBe(true);
    expect(dom()).toEqual(['"/keyword-audit/keyword-audit"', '<br>']);
  });
});

describe('readDraft', () => {
  it('reads a pill as its token whatever is drawn in it, and says where each pill starts', () => {
    show(text('ask '), pill('@products/gravel-bikes'), text(' and\n'), pill('/keyword-audit'));
    pillHosts(root)[0].append('Gravel bikes');

    expect(readDraft(root)).toEqual({
      text: 'ask @products/gravel-bikes and\n/keyword-audit',
      pills: [
        { start: 4, token: '@products/gravel-bikes' },
        { start: 31, token: '/keyword-audit' },
      ],
    });
  });

  it('reads a line break the field ends in, and not the filler after it', () => {
    show(text('one\n'));
    expect(dom()).toEqual(['"one\\n"', '<br>']);
    expect(readDraft(root).text).toBe('one\n');
  });

  it('reads a <br> the browser put in the middle as a line break, and the one it left at the end as nothing', () => {
    root.innerHTML = 'one<br>two<br>';
    expect(readDraft(root).text).toBe('one\ntwo');
  });

  it('reads text typed after the filler as part of the last line', () => {
    show(text('one'));
    root.append('two');
    expect(readDraft(root).text).toBe('onetwo');
  });
});

describe('offsetOf and positionAt', () => {
  beforeEach(() => {
    show(pill('/keyword-audit'), text(' for '), pill('@products/gravel-bikes'), pill('@assets/brand/logo.svg'));
  });

  it('counts a position in text from the start of the string', () => {
    const between = root.childNodes[1];
    expect(offsetAt(between, 0)).toBe(14);
    expect(offsetAt(between, 3)).toBe(17);
    expect(offsetAt(between, 5)).toBe(19);
  });

  it("counts a position between the field's children: before a pill, after it, before the filler, after the filler", () => {
    expect(offsetAt(root, 0)).toBe(0);
    expect(offsetAt(root, 1)).toBe(14);
    expect(offsetAt(root, 2)).toBe(19);
    expect(offsetAt(root, 3)).toBe(41);
    expect(offsetAt(root, 4)).toBe(63);
    expect(offsetAt(root, 5)).toBe(63);
  });

  it('counts a position inside a pill as right after it', () => {
    const host = pillHosts(root)[0];
    host.innerHTML = '<span>Keyword audit</span>';
    expect(offsetAt(host.firstChild?.firstChild as Node, 4)).toBe(14);
    expect(offsetAt(host, 0)).toBe(14);
  });

  it('puts an offset in the text that touches it', () => {
    const between = root.childNodes[1];
    expect(positionAt({ root, offset: 14 })).toEqual({ node: between, offset: 0 });
    expect(positionAt({ root, offset: 16 })).toEqual({ node: between, offset: 2 });
    expect(positionAt({ root, offset: 19 })).toEqual({ node: between, offset: 5 });
  });

  it('puts an offset no text touches between the pills: at the start, between two, before the filler', () => {
    expect(positionAt({ root, offset: 0 })).toEqual({ node: root, offset: 0 });
    expect(positionAt({ root, offset: 41 })).toEqual({ node: root, offset: 3 });
    expect(positionAt({ root, offset: 63 })).toEqual({ node: root, offset: 4 });
  });

  it('puts the end of a field that ends in a line break after that break, where the new line starts', () => {
    show(text('one\n'));
    expect(positionAt({ root, offset: 4 })).toEqual({ node: root.firstChild, offset: 4 });
  });

  it('maps every offset to a position that counts back to it', () => {
    show(text('a '), pill('/keyword-audit'), text('\nb'), pill('@products/gravel-bikes'));
    const pills = readDraft(root).pills;
    const insidePill = (offset: number) => pills.some((one) => offset > one.start && offset < one.start + one.token.length);
    for (let offset = 0; offset <= readDraft(root).text.length; offset++) {
      if (insidePill(offset)) continue;
      const position = positionAt({ root, offset });
      expect(offsetAt(position.node, position.offset)).toBe(offset);
    }
  });
});

describe('the selection', () => {
  beforeEach(() => {
    show(text('ask '), pill('@products/gravel-bikes'), text(' now'));
  });

  it('is read as offsets of the string, with the end that moves', () => {
    document.getSelection()?.setBaseAndExtent(root.childNodes[2], 2, root.childNodes[0], 1);
    expect(readSelection(root)).toEqual({ start: 1, end: 28, focus: 1 });
  });

  it('is nothing while it is outside the field', () => {
    document.getSelection()?.removeAllRanges();
    expect(readSelection(root)).toBeNull();
    caretAt(document.body, 0);
    expect(readSelection(root)).toBeNull();
  });

  it('is written as a caret at an offset', () => {
    writeCaret({ root, offset: 26 });
    expect(readSelection(root)).toEqual({ start: 26, end: 26, focus: 26 });
    expect(document.getSelection()?.anchorNode).toBe(root.childNodes[2]);
  });

  it('is moved out of a pill and from behind the filler, to where typing belongs', () => {
    const host = pillHosts(root)[0];
    host.append('Gravel bikes');
    caretAt(host.firstChild as Node, 3);
    settleCaret(root);
    expect([document.getSelection()?.anchorNode, document.getSelection()?.anchorOffset]).toEqual([root.childNodes[2], 0]);

    caretAt(root, root.childNodes.length);
    settleCaret(root);
    expect([document.getSelection()?.anchorNode, document.getSelection()?.anchorOffset]).toEqual([root.childNodes[2], 4]);
  });

  it('is left alone anywhere else, and while it is a range', () => {
    caretAt(root, 1);
    settleCaret(root);
    expect([document.getSelection()?.anchorNode, document.getSelection()?.anchorOffset]).toEqual([root, 1]);

    document.getSelection()?.setBaseAndExtent(root, 0, root, root.childNodes.length);
    settleCaret(root);
    expect(document.getSelection()?.focusOffset).toBe(root.childNodes.length);
  });
});
