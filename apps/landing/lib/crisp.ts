/**
 * The support chat (Crisp). It is on only when the build has `NEXT_PUBLIC_CRISP_WEBSITE_ID`. Without the id nothing of Crisp
 * loads and the footer has no chat link, so a copy of this page ships with no chat.
 */
const CRISP_ID = process.env.NEXT_PUBLIC_CRISP_WEBSITE_ID?.trim() ?? '';

export const CHAT_ON = CRISP_ID !== '';

type Crisp = (typeof import('crisp-sdk-web'))['Crisp'];

let loading: Promise<Crisp | null> | null = null;
let openRequested = false;
let bubbleInTheWay = false;
let hiddenByUs = false;
let onOpened: (() => void) | null = null;

/** Before Crisp's script runs, or when an ad blocker stops it, `$crisp` is only the SDK's queue and has no `is`. */
const booted = () => typeof window.$crisp?.is === 'function';

const opened = () => booted() && window.$crisp.is('chat:opened') === true;

/**
 * Hides the closed chat's bubble while it is in the way, and shows it after. An open chat stays. It shows only what it hid:
 * Crisp's own settings may hide the bubble too (on phones, when the team is away), and a `show` would undo them.
 */
function placeBubble(Crisp: Crisp): void {
  if (!booted() || opened()) return;
  if (bubbleInTheWay && window.$crisp.is('chat:visible')) {
    hiddenByUs = true;
    Crisp.chat.hide();
  } else if (!bubbleInTheWay && hiddenByUs) {
    hiddenByUs = false;
    Crisp.chat.show();
  }
}

/** Crisp says that a chat is open until the end of its closing animation. */
const CLOSING_MS = 500;

/** Loads Crisp once. A load that fails says nothing to the visitor, and the next call tries again. */
export function loadChat(): Promise<Crisp | null> {
  if (!CHAT_ON) return Promise.resolve(null);
  loading ??= import('crisp-sdk-web').then(
    ({ ChatboxColors, Crisp }) => {
      // The cookie is for this host (www) and not for the whole site, which is Crisp's default.
      Crisp.configure(CRISP_ID, { cookieDomain: window.location.hostname });
      // Madison's black, on this page only.
      Crisp.setColorTheme(ChatboxColors.Black);
      // The support team sees where the visitor writes from.
      Crisp.session.setSegments(['madison']);
      Crisp.session.setData({ source: 'madison-landing' });
      Crisp.session.onLoaded(() => {
        // Crisp opens again a chat that was left open on an earlier visit. Here it opens only when the visitor asks.
        if (!openRequested && opened()) Crisp.chat.close();
        placeBubble(Crisp);
      });
      Crisp.chat.onChatOpened(() => {
        // The bubble may have been hidden while the chat was still opening.
        if (hiddenByUs) Crisp.chat.show();
        hiddenByUs = false;
        onOpened?.();
      });
      Crisp.chat.onChatClosed(() => {
        window.setTimeout(() => placeBubble(Crisp), CLOSING_MS);
      });
      return Crisp;
    },
    () => {
      loading = null;
      return null;
    },
  );
  return loading;
}

/** Whether the closed chat's bubble would cover a button now. */
export function setBubbleInTheWay(inTheWay: boolean): void {
  bubbleInTheWay = inTheWay;
  void loading?.then((Crisp) => {
    if (Crisp) placeBubble(Crisp);
  });
}

/** Crisp's script has this long to run. An ad blocker makes no error, so time is the only sign. */
const BOOT_MS = 5_000;
/** Once it runs, the chat still loads its window on the first open: up to 9 seconds on a slow phone network. */
const OPEN_MS = 10_000;

/**
 * Opens the chat. The answer is false when it did not open in time, for example behind an ad blocker. On a very slow network it
 * can still open after that: `whenOpened` is called each time that the chat opens.
 */
export async function openChat(whenOpened: () => void): Promise<boolean> {
  openRequested = true;
  onOpened = whenOpened;
  const Crisp = await loadChat();
  if (!Crisp) return false;
  hiddenByUs = false;
  Crisp.chat.show();
  Crisp.chat.open();
  const start = Date.now();
  while (!opened() && Date.now() - start < (booted() ? OPEN_MS : BOOT_MS)) {
    await new Promise((resolve) => window.setTimeout(resolve, 200));
  }
  // When it did not open, the bubble must not stay over the footer's links.
  placeBubble(Crisp);
  return opened();
}
