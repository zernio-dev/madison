import type { DraftPill, TextPart } from './catalog-tokens';

const TOKEN_ATTRIBUTE = 'data-token';
const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
/** What a browser wraps a line in when it is left to handle Enter or a rich paste itself. */
const LINE_BLOCKS = new Set(['DIV', 'P']);

/** The pill hosts and line fillers this module made. A copy the browser made of one (a drag, its own undo) is not in here, so the field is rebuilt around it. */
const ownHosts = new WeakSet<Node>();
const fillers = new WeakSet<Node>();

interface Unit {
  node: Node;
  start: number;
  text: string;
  pill: boolean;
}

const isElement = (node: Node): node is HTMLElement => node.nodeType === ELEMENT_NODE;
const isLineBreak = (node: Node) => isElement(node) && node.tagName === 'BR';
/** A `<br>` alone in its line's block only keeps that empty line open: the block is the line. */
const holdsLineOpen = (br: Node) =>
  br.parentNode !== null && isElement(br.parentNode) && LINE_BLOCKS.has(br.parentNode.tagName) && br.parentNode.childNodes.length === 1;
const indexOf = (node: Node) => Array.prototype.indexOf.call(node.parentNode?.childNodes ?? [], node);

/**
 * The field's content in reading order, each piece with the text it stands for. A pill stands for its token whatever it shows,
 * and the `<br>` that ends the content stands for nothing: it only gives the last line a box for the caret.
 */
function unitsOf(root: HTMLElement): Unit[] {
  const units: Unit[] = [];
  let length = 0;
  const add = ({ node, text, pill = false }: { node: Node; text: string; pill?: boolean }) => {
    units.push({ node, start: length, text, pill });
    length += text.length;
  };
  const visit = (parent: Node) => {
    for (const node of parent.childNodes) {
      if (node.nodeType === TEXT_NODE) add({ node, text: (node as Text).data });
      if (!isElement(node)) continue;
      if (node.hasAttribute(TOKEN_ATTRIBUTE)) add({ node, text: node.getAttribute(TOKEN_ATTRIBUTE) ?? '', pill: true });
      else if (isLineBreak(node)) add({ node, text: fillers.has(node) || holdsLineOpen(node) ? '' : '\n' });
      else {
        if (LINE_BLOCKS.has(node.tagName) && length > 0) add({ node, text: '\n' });
        visit(node);
      }
    }
  };
  visit(root);
  const last = units.at(-1);
  if (last && isLineBreak(last.node)) last.text = '';
  return units;
}

function isNormal(root: HTMLElement): boolean {
  const children = [...root.childNodes];
  const last = children.pop();
  return last !== undefined && fillers.has(last) && children.every((node) => node.nodeType === TEXT_NODE || ownHosts.has(node));
}

/** The string the field holds, and which of its tokens are pills. */
export function readDraft(root: HTMLElement): { text: string; pills: DraftPill[] } {
  const units = unitsOf(root);
  return {
    text: units.map((unit) => unit.text).join(''),
    pills: units.filter((unit) => unit.pill).map((unit) => ({ start: unit.start, token: unit.text })),
  };
}

function shownParts(root: HTMLElement): Array<{ text: string; pill: boolean }> {
  const parts: Array<{ text: string; pill: boolean }> = [];
  for (const unit of unitsOf(root)) {
    const last = parts.at(-1);
    if (!unit.pill && last && !last.pill) last.text += unit.text;
    else if (unit.text) parts.push({ text: unit.text, pill: unit.pill });
  }
  return parts;
}

function newHost({ root, token }: { root: HTMLElement; token: string }): HTMLElement {
  const host = root.ownerDocument.createElement('span');
  host.setAttribute(TOKEN_ATTRIBUTE, token);
  host.setAttribute('contenteditable', 'false');
  ownHosts.add(host);
  return host;
}

function fillerOf(root: HTMLElement): Node {
  const kept = [...root.childNodes].find((node) => fillers.has(node));
  if (kept) return kept;
  const filler = root.ownerDocument.createElement('br');
  fillers.add(filler);
  return filler;
}

/**
 * Makes the field show `parts` and says whether it had to rebuild it. A field that already shows them is left alone: a rebuild
 * drops the selection and would end an IME's composition. Hosts are kept for the tokens that stay, so what is drawn in them stays.
 */
export function showDraft({ root, parts }: { root: HTMLElement; parts: TextPart[] }): boolean {
  const wanted = parts.filter((part) => part.text);
  const shown = shownParts(root);
  const same =
    shown.length === wanted.length &&
    shown.every((part, index) => part.text === wanted[index].text && part.pill === (wanted[index].entry !== null));
  if (same && isNormal(root)) return false;
  const spare = pillHosts(root);
  const nodes = wanted.map((part) => {
    if (!part.entry) return root.ownerDocument.createTextNode(part.text);
    const kept = spare.findIndex((host) => host.getAttribute(TOKEN_ATTRIBUTE) === part.text);
    return kept === -1 ? newHost({ root, token: part.text }) : spare.splice(kept, 1)[0];
  });
  root.replaceChildren(...nodes, fillerOf(root));
  return true;
}

/** The pills' host elements, in the order they stand in the field. Each is empty until something is drawn into it. */
export function pillHosts(root: HTMLElement): HTMLElement[] {
  return [...root.childNodes].filter((node): node is HTMLElement => ownHosts.has(node));
}

/** Where a DOM position falls in the field's string. A position inside a pill counts as right after it. */
export function offsetOf({ root, node, offset }: { root: HTMLElement; node: Node; offset: number }): number {
  const units = unitsOf(root);
  const range = root.ownerDocument.createRange();
  for (const unit of units) {
    if (unit.node === node && node.nodeType === TEXT_NODE) return unit.start + Math.min(offset, unit.text.length);
    if (unit.pill && unit.node.contains(node)) return unit.start + unit.text.length;
    range.setStart(unit.node.parentNode ?? root, indexOf(unit.node));
    range.collapse(true);
    if (range.comparePoint(node, offset) <= 0) return unit.start;
  }
  const last = units.at(-1);
  return last ? last.start + last.text.length : 0;
}

/** The DOM position of an offset in the field's string: inside the text that touches it, else between the pills around it. */
export function positionAt({ root, offset }: { root: HTMLElement; offset: number }): { node: Node; offset: number } {
  const units = unitsOf(root);
  const inText = units.find((unit) => unit.node.nodeType === TEXT_NODE && offset >= unit.start && offset <= unit.start + unit.text.length);
  if (inText) return { node: inText.node, offset: offset - inText.start };
  const next = units.find((unit) => unit.start >= offset && unit.node.parentNode);
  return next?.node.parentNode
    ? { node: next.node.parentNode, offset: indexOf(next.node) }
    : { node: root, offset: root.childNodes.length };
}

export interface DraftSelection {
  start: number;
  end: number;
  /** The end that moves when the selection is extended. */
  focus: number;
}

/** Null when the selection is not in the field. */
export function readSelection(root: HTMLElement): DraftSelection | null {
  const selection = root.ownerDocument.getSelection();
  if (!selection?.anchorNode || !selection.focusNode || !root.contains(selection.anchorNode) || !root.contains(selection.focusNode))
    return null;
  const anchor = offsetOf({ root, node: selection.anchorNode, offset: selection.anchorOffset });
  const focus = offsetOf({ root, node: selection.focusNode, offset: selection.focusOffset });
  return { start: Math.min(anchor, focus), end: Math.max(anchor, focus), focus };
}

export function writeCaret({ root, offset }: { root: HTMLElement; offset: number }): void {
  const position = positionAt({ root, offset });
  root.ownerDocument.getSelection()?.collapse(position.node, position.offset);
}

/**
 * A caret after the filler or inside a pill is moved to where typing belongs. A browser does not put it there itself, but a click
 * below the last line can (Firefox), and text typed after the filler would read as a line of its own.
 */
export function settleCaret(root: HTMLElement): void {
  const selection = root.ownerDocument.getSelection();
  const node = selection?.anchorNode;
  if (!selection?.isCollapsed || !node || !root.contains(node)) return;
  const filler = [...root.childNodes].findIndex((child) => fillers.has(child));
  const afterFiller = node === root && filler !== -1 && selection.anchorOffset > filler;
  const inPill = pillHosts(root).some((host) => host.contains(node));
  if (afterFiller || inPill) writeCaret({ root, offset: offsetOf({ root, node, offset: selection.anchorOffset }) });
}
