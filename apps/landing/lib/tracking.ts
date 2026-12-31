/**
 * What the ads bring: the page visit and "Get started", through Zernio's site tag. It is on only when the build has
 * `NEXT_PUBLIC_ZERNIO_TRACKING_KEY`. Without it no page has this code, so a copy of this page measures nothing.
 *
 * In the EEA, the UK and Switzerland, and where the country is not known, the visitor chooses first. Before a yes nothing
 * loads and nothing is kept.
 */
const TAG_URL = 'https://edge.zernio-edge.com/z.js';

/** Answers `ask` or `open`, from the country that Vercel sees (vercel.json). The page itself stays a static file. */
export const REGION_PATH = '/visitor-region';
const REGION_WAIT_MS = 4_000;

/** A yes is a cookie of madison.sh and its hosts, for a year. */
const YES_COOKIE = 'madison_ads';
const YES_SECONDS = 365 * 24 * 60 * 60;
/** A no stays in this browser, and is not a cookie. */
const NO_KEY = 'madison-ads-declined';
/**
 * What Zernio's tag keeps: the visitor's cookie, and in the storage the visitor, the ad click ids and the visit. The tag removes
 * them after a no, but only when it is on the page: an ad blocker, or a visit from another country before, can leave them here.
 */
const VISITOR_COOKIE = '_zid';
const TAG_KEYS = ['_zid', '_zclk', '_zutm', '_zs', '_zst', '_zq'];

/** This visit's id, and "Get started": its way while it waits for the tag, then `SENT`. Kept only while the tag may run. */
const VISIT_KEY = 'madison-visit';
const STARTED_KEY = 'madison-started';
const SENT = 'sent';

export type Choice = 'yes' | 'no';
/** The ways to get started, with the name that the ad network gets. */
const WAYS = { cloud: 'Madison Cloud', install: 'Install command', github: 'GitHub' } as const;
export type Way = keyof typeof WAYS;

type Zernio = ((...args: unknown[]) => void) & { q?: unknown[]; pageViewEventId?: string };
/** `__zernioTracker` is true when the real tag runs. For a site that Zernio cannot read it serves a script that does nothing. */
type TrackedWindow = Window & { zernio?: Zernio; __zernioTracker?: boolean };

const SIGNALS = ['ad_storage', 'ad_user_data', 'ad_personalization', 'analytics_storage'];
/** The box asks for the measuring of ads, so a yes says nothing of personal ads. A no is a no to all. */
const consent = (state: 'granted' | 'denied') =>
  Object.fromEntries(SIGNALS.filter((signal) => state === 'denied' || signal !== 'ad_personalization').map((signal) => [signal, state]));

/** A storage that the browser closes (private mode, blocked site data) acts as an empty one. */
function storageOf(open: () => Storage) {
  const attempt = <T>(use: (storage: Storage) => T): T | null => {
    try {
      return use(open());
    } catch {
      return null;
    }
  };
  return {
    get: (key: string) => attempt((storage) => storage.getItem(key)),
    set: (key: string, value: string) => attempt((storage) => storage.setItem(key, value)),
    remove: (key: string) => attempt((storage) => storage.removeItem(key)),
  };
}

/** The address of a link as a way to get started, or null for any other link. */
export function wayOf(href: string, { appUrl, githubUrl }: { appUrl: string; githubUrl: string }): Way | null {
  const under = (base: string) => href === base || ['/', '?', '#'].some((next) => href.startsWith(base + next));
  if (under(appUrl)) return 'cloud';
  return under(githubUrl) ? 'github' : null;
}

/** Whether this visitor chooses first. Only a clear `open` says no: an error, an old copy or a page of another host asks. */
async function asksFirst(get: typeof fetch): Promise<boolean> {
  try {
    const res = await get(REGION_PATH, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(REGION_WAIT_MS) });
    return !res.ok || (await res.text()).trim() !== 'open';
  } catch {
    return true;
  }
}

export function createTracking({ win, siteKey, get }: { win: TrackedWindow; siteKey: string; get: typeof fetch }) {
  const local = storageOf(() => win.localStorage);
  const visit = storageOf(() => win.sessionStorage);
  let running = false;
  /** A no came while the tag's script was on its way: `held` keeps the tag from starting, and `skipped` is a script that came meanwhile. */
  let loading = false;
  let held = false;
  let skipped = false;
  /** The choice that this page acts on. Another tab can change it (`sync`), and a browser may give no storage to read it from. */
  let decided: Choice | null = null;
  let id: string | null = null;
  let started: Way | typeof SENT | null = null;

  const writeCookie = (name: string, value: string, seconds: number) => {
    const { hostname, protocol } = win.location;
    const secure = protocol === 'https:' ? '; Secure' : '';
    const write = (domain: string) => {
      win.document.cookie = `${name}=${value}; path=/; max-age=${seconds}; SameSite=Lax${domain && `; domain=${domain}`}${secure}`;
    };
    write(/^(www\.)?madison\.sh$/.test(hostname) ? 'madison.sh' : '');
    if (seconds > 0) return;
    // The tag puts its cookie on the widest domain that the browser takes, and only the same domain removes it.
    const parts = hostname.split('.');
    for (let i = 0; i < parts.length - 1; i++) write(parts.slice(i).join('.'));
  };

  const choice = (): Choice | null => {
    if (local.get(NO_KEY) !== null) return 'no';
    return win.document.cookie.split('; ').includes(`${YES_COOKIE}=yes`) ? 'yes' : decided;
  };

  const visitId = (): string | null => {
    id ??= visit.get(VISIT_KEY) ?? win.crypto.randomUUID?.() ?? null;
    if (id) visit.set(VISIT_KEY, id);
    return id;
  };

  const forget = () => {
    writeCookie(VISITOR_COOKIE, '', 0);
    for (const key of TAG_KEYS) local.remove(key);
    visit.remove(VISIT_KEY);
    visit.remove(STARTED_KEY);
    id = null;
  };

  /** Sends the "Get started" that waits. Until the tag runs it stays in the visit, and the next page of the visit sends it. */
  const sendStarted = () => {
    if (!running || choice() === 'no') return;
    // Before the tag runs, its calls are only in this page, and a click that leaves the page loses them.
    const live = win.__zernioTracker === true;
    const kept = visit.get(STARTED_KEY);
    const way = started === SENT || kept === SENT ? SENT : kept && Object.hasOwn(WAYS, kept) ? (kept as Way) : started;
    if (!way) return;
    started = live ? SENT : way;
    visit.set(STARTED_KEY, started);
    if (!live || way === SENT) return;
    const visitNow = visitId();
    // The tag drops properties of its caller, but keeps the items: the way goes as one.
    win.zernio?.('track', 'Lead', { ...(visitNow ? { eventId: `${visitNow}-start` } : {}), items: [{ id: way, name: WAYS[way] }] });
  };

  /** `saidYes` is false where nobody has to choose. The tag then has no word of the visitor, and Zernio goes by the country. */
  const run = (saidYes: boolean) => {
    const loaded = win.zernio !== undefined && !skipped;
    // After a no that held the tag, the old queue still has that no: the tag would forget the ad click when it reads it.
    const fresh = win.zernio === undefined || held;
    if (held) win.__zernioTracker = false;
    held = false;
    skipped = false;
    if (fresh) {
      const queue: Zernio = (...args) => void (queue.q ??= []).push(args);
      win.zernio = queue;
      // The tag sends the page visit by itself. With one id for the visit, a reload is not a second one.
      const visitNow = visitId();
      if (visitNow) queue.pageViewEventId = `${visitNow}-visit`;
    }
    running = true;
    if (saidYes) win.zernio?.('consent', consent('granted'));
    sendStarted();
    if (loaded) return;
    const script = win.document.createElement('script');
    script.async = true;
    script.src = `${TAG_URL}?s=${encodeURIComponent(siteKey)}`;
    loading = true;
    script.onload = () => {
      loading = false;
      if (held) skipped = true;
      else sendStarted();
    };
    win.document.head.append(script);
  };

  const stop = () => {
    running = false;
    // The tag sends the page visit when it starts, before it reads the no. It does not start where another one runs.
    if (loading) held = win.__zernioTracker = true;
    win.zernio?.('consent', consent('denied'));
    forget();
    if (started !== SENT) started = null;
  };

  /** Acts on a choice that is in the browser. */
  const obey = (next: Choice) => {
    decided = next;
    if (next === 'yes') run(true);
    else stop();
  };

  return {
    /** Loads the tag when it may load. The answer is true when the visitor must choose first. */
    async start(): Promise<boolean> {
      if (this.sync()) return false;
      const ask = await asksFirst(get);
      // The visitor may have chosen while the question was out: in the footer, or in another tab.
      if (this.sync() || decided) return false;
      if (ask) forget();
      else run(false);
      return ask;
    },

    /** Reads the choice again, which another tab may have changed. True when it is a new one for this page. */
    sync(): boolean {
      const now = choice();
      if (!now || now === decided) return false;
      obey(now);
      return true;
    },

    choose(next: Choice): void {
      if (next === 'yes') {
        local.remove(NO_KEY);
        writeCookie(YES_COOKIE, 'yes', YES_SECONDS);
      } else {
        local.set(NO_KEY, '1');
        writeCookie(YES_COOKIE, '', 0);
      }
      obey(next);
    },

    /** Counts "Get started" once for a visit, with the way that came first. One before the choice waits in this page for a yes. */
    getStarted(way: Way): void {
      if (choice() === 'no') return;
      started ??= way;
      sendStarted();
    },
  };
}
