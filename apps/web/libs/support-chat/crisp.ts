import { authClient } from '@/libs/auth/client';

/**
 * Crisp in the browser, for the support chat of the cloud app (components/shell/SupportChat.tsx). It loads when the person opens
 * the chat for the first time on a page, and not before: until then nothing about the person leaves the app. What Crisp gets is
 * in apps/web/README.md, "What the support chat gets".
 */
type Crisp = (typeof import('crisp-sdk-web'))['Crisp'];

/** The signed-in person, as the support team sees them: only their own name, email and role. `userId` stays in this browser. */
export type ChatPerson = { userId: string; name: string; email: string; role: 'owner' | 'member' };

/** Whose chat this browser holds. */
const PERSON_KEY = 'madison.support-chat.person';
/** Crisp's own cookies and stored items all start with this. */
const CRISP_PREFIX = 'crisp-client';

let loading: Promise<Crisp | null> | null = null;
/** The person that Crisp has on this page, from the start of the load. It keeps that person until the page loads again. */
let loadedFor: string | null = null;
let watching = false;
/** Whether this browser could store that person as the owner of the chat. */
let ownerStored = false;
let onOpened: (() => void) | null = null;

/** Before Crisp's script runs, or when an ad blocker stops it, `$crisp` is only the SDK's queue and has no `is`. */
const booted = () => typeof window.$crisp?.is === 'function';

const opened = () => booted() && window.$crisp.is('chat:opened') === true;

function clearStorage(storage: Storage): void {
  for (const key of Object.keys(storage)) if (key.startsWith(CRISP_PREFIX)) storage.removeItem(key);
}

/** Removes the chat from this browser, so that the next person on it never sees it: at the sign-out, and before another person's chat. */
export function forgetSupportChat(): void {
  try {
    clearStorage(window.localStorage);
    clearStorage(window.sessionStorage);
    window.localStorage.removeItem(PERSON_KEY);
  } catch {
    // No storage in this browser (a strict privacy setting): Crisp could not keep the chat there.
  }
  for (const cookie of document.cookie.split(';')) {
    const name = cookie.split('=')[0]!.trim();
    if (!name.startsWith(CRISP_PREFIX)) continue;
    // One of them has the host as its domain (`cookieDomain` below), the other has none.
    for (const domain of ['', `; domain=${window.location.hostname}`])
      document.cookie = `${name}=; expires=${new Date(0).toUTCString()}; path=/${domain}`;
  }
}

/** Whose chat this browser holds. */
function chatOwner(): string | null {
  try {
    return window.localStorage.getItem(PERSON_KEY);
  } catch {
    return null;
  }
}

/**
 * Removes the chat of an earlier person, whose session ended without a sign-out: each page of the app calls it, also when nobody
 * opens the chat, and another tab that still has that chat then loads again (`watchOtherTabs`).
 */
export function dropChatOfOthers(userId: string): void {
  const owner = chatOwner();
  if (owner && owner !== userId) forgetSupportChat();
}

/** Before Crisp loads: the chat in this browser is this person's, or it is removed. */
function claimChat(userId: string): void {
  if (chatOwner() !== userId) {
    forgetSupportChat();
    try {
      window.localStorage.setItem(PERSON_KEY, userId);
    } catch {
      // No storage: the chat lives in this page only.
    }
  }
  ownerStored = chatOwner() === userId;
}

/** Since Crisp loaded here, somebody signed out or another person took the chat over, in a second tab. */
const chatChangedHands = () => loadedFor !== null && ownerStored && chatOwner() !== loadedFor;

/** Who is signed in on this browser now: '' for nobody, null when the server does not answer. A page can be older than the sign-in. */
async function signedInUserId(): Promise<string | null> {
  try {
    const { data, error } = await authClient.getSession();
    return error ? null : (data?.user.id ?? '');
  } catch {
    return null;
  }
}

/**
 * Turns off Crisp's live view (the support team sees the person's page) and its preview of text that is not sent yet. Crisp has no
 * setting for a page, but it does neither when the browser says "Do Not Track". A setting of the shared Crisp website can overrule
 * that: `data-browsing-ignore` on the app's <body> then still masks the text of each page, and Crisp masks form fields itself.
 */
function noLiveView(): void {
  Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true });
}

/** A Crisp that runs cannot change its person. The page loads again, as the person who is signed in now. */
const reloadPage = () => window.location.reload();

/** A sign-out or another person in a second tab ends the chat of this tab too. */
function watchOtherTabs(): void {
  if (watching) return;
  watching = true;
  window.addEventListener('storage', (event) => {
    if ((event.key === PERSON_KEY || event.key === null) && chatChangedHands()) reloadPage();
  });
  // A page that the Back button brings back got no events while it was away.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && chatChangedHands()) reloadPage();
  });
}

function load(websiteId: string, person: ChatPerson): Promise<Crisp | null> {
  loadedFor ??= person.userId;
  loading ??= import('crisp-sdk-web')
    .then(({ ChatboxColors, Crisp }) => {
      noLiveView();
      claimChat(person.userId);
      watchOtherTabs();
      // The cookie is for this host alone. By default Crisp sets it for the whole site, and the public site would show this chat.
      Crisp.configure(websiteId, { cookieDomain: window.location.hostname });
      // Madison's black, on this page only: the shared Crisp website keeps its own colour.
      Crisp.setColorTheme(ChatboxColors.Black);
      Crisp.session.setSegments(['madison']);
      Crisp.session.setData({ source: 'madison-cloud', role: person.role });
      if (person.email) Crisp.user.setEmail(person.email);
      if (person.name) Crisp.user.setNickname(person.name);
      // No bubble in the app: it would cover the chat's Send button. The account menu opens the chat.
      Crisp.chat.hide();
      Crisp.chat.onChatClosed(() => Crisp.chat.hide());
      // On a very slow network the chat can open after `openCrisp` gave up and hid it.
      Crisp.chat.onChatOpened(() => {
        Crisp.chat.show();
        onOpened?.();
      });
      return Crisp;
    })
    .catch(() => {
      loading = null;
      return null;
    });
  return loading;
}

const wait = (ms: number) => new Promise<null>((resolve) => window.setTimeout(() => resolve(null), ms));

/** Crisp's script has this long to run. An ad blocker makes no error, so time is the only sign. */
const BOOT_MS = 5_000;
/** Once it runs, the chat still loads its window on the first open: up to 9 seconds on a slow phone network. */
const OPEN_MS = 10_000;

/**
 * Opens the chat, with the id of the error that the person asks about. The answer is false when it did not open in time. It can
 * still open after that: `whenOpened` is called each time that the chat opens.
 */
export async function openCrisp(
  websiteId: string,
  person: ChatPerson,
  details: { errorId?: string } = {},
  whenOpened: () => void = () => {},
): Promise<boolean> {
  const signedIn = await Promise.race([signedInUserId(), wait(BOOT_MS)]);
  if (signedIn === null) return false;
  if (signedIn !== person.userId || (loadedFor && loadedFor !== person.userId) || chatChangedHands()) {
    reloadPage();
    return false;
  }
  onOpened = whenOpened;
  // The app's own file with the SDK can hang too.
  const Crisp = await Promise.race([load(websiteId, person), wait(BOOT_MS)]);
  if (!Crisp) return false;
  // Always set: Crisp keeps the data of the session, and an old error must not stay on a later question.
  Crisp.session.setData({ error_id: details.errorId ?? 'none' });
  Crisp.chat.show();
  Crisp.chat.open();
  const start = Date.now();
  while (!opened() && Date.now() - start < (booted() ? OPEN_MS : BOOT_MS)) {
    await wait(200);
  }
  if (opened()) return true;
  Crisp.chat.hide();
  return false;
}
