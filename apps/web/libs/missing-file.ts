/** What a page tells the script below when it is alive: from then on it loads again only when an error page took its place. */
export const PAGE_OPENED = 'madison:page-opened';
/** What Madison's error page tells the script: the text of the error that took the page's place. */
export const PAGE_BROKE = 'madison:page-broke';

/**
 * Repairs a page when one of the app's own script or style files did not load while the page opened. In the first seconds after a
 * deploy, a new page can ask for a new file at a place that still has the old version (a 404).
 *
 * - A missing style file is put in again, and the page stays: nothing that the person has in it is lost.
 * - A missing script file loads the page again: without it the page shows an error, or its buttons do nothing.
 *
 * Both have at most three tries, after 1, 4 and 12 seconds. The tab remembers the loads for 30 minutes after the last one, so there is
 * no loop, also when a file takes minutes to fail. A tab that cannot remember never loads again. Then the person sees the error page,
 * as without this script.
 *
 * It never loads a page again after the person touched it (a click, a key, text, a file dropped in it, a click in a frame), when a field
 * holds something (a password manager fills it with no key and no click), for a file of another host, or when the app does not answer in
 * 10 seconds or is too busy to. After the page opened well (PAGE_OPENED), only an error page in its
 * place (PAGE_BROKE) counts.
 *
 * A browser tells of a missing script in four ways, and each has its gap. The element of the file has an `error` event, but an inline
 * script runs only after the style files, so it can miss that one: the browser's list of loaded files has the 404 then, but not in
 * Safari. A failed `import()` that no error page of Madison caught is an error of the window. One that an error page caught is known to
 * that page only.
 *
 * Before a try it reads the files past the browser's cache: Safari keeps the 404 of a file over a reload. Its error names no file, and an
 * error page can take the place of the head, so the files are collected at the start too. A 404 there does not stop the
 * new load: the page itself can be the old one, and only a new load gives the new one.
 *
 * It is text, for an inline script in the head (app/layout.tsx): a file of its own could be the missing one.
 */
export const LOAD_AGAIN_SCRIPT = `(function () {
  var KEY = 'madison-load-again', WAITS = [1000, 4000, 12000], MEMORY = 30 * 60000, ANSWER = 10000;
  var opened = false, broke = false, touched = false, waiting = false, leaving = false, files = [];
  function ownFile(address) {
    try {
      var url = new URL(address, location.href);
      return url.origin === location.origin && url.pathname.indexOf('/_next/static/') === 0;
    } catch (e) { return false; }
  }
  function collect(file) {
    if (file && files.indexOf(file) < 0) files.push(file);
  }
  function collectAll() {
    document.querySelectorAll('link[rel="stylesheet"], link[rel="modulepreload"], script[src]').forEach(function (element) {
      var file = element.href || element.src;
      if (ownFile(file)) collect(file);
    });
  }
  function read(files, then) {
    var late = false;
    setTimeout(function () { late = true; }, ANSWER);
    Promise.all(files.map(function (file) {
      return fetch(file, { cache: 'no-cache' }).then(function (answer) {
        return answer.arrayBuffer().then(function () { return answer.status; });
      });
    })).then(function (statuses) { if (!late) then(statuses); }, function () {});
  }
  function filled() {
    return Array.prototype.some.call(document.querySelectorAll('input, textarea'), function (field) {
      // A box with no value of its own says "on", and its default is empty.
      if (field.type === 'checkbox' || field.type === 'radio') return field.checked !== field.defaultChecked;
      return field.value !== field.defaultValue;
    });
  }
  function stays() { return touched || (opened && !broke) || filled(); }
  function triesBefore() {
    var last = JSON.parse(sessionStorage.getItem(KEY));
    return last && Date.now() - last.at < MEMORY ? last.tries : 0;
  }
  function loadAgain() {
    if (stays()) return;
    try {
      var tries = triesBefore() + 1;
      sessionStorage.setItem(KEY, JSON.stringify({ tries: tries, at: Date.now() }));
      if (triesBefore() !== tries) return;
      leaving = true;
      location.reload();
    } catch (e) {}
  }
  function missing(file) {
    if (stays() || waiting) return;
    var tries;
    try { tries = triesBefore(); } catch (e) { return; }
    if (tries >= WAITS.length) return;
    waiting = true;
    setTimeout(function () {
      waiting = false;
      if (stays()) return;
      waiting = true;
      collectAll();
      collect(file);
      read(files, function (statuses) {
        var busy = statuses.some(function (status) { return status === 429 || status >= 500; });
        if (!busy) loadAgain();
      });
    }, WAITS[tries]);
  }
  function styleAgain(link) {
    var tries = link.madisonTries || 0;
    if (link.madisonAgain || tries >= WAITS.length) return;
    link.madisonAgain = true;
    setTimeout(function () {
      read([link.href], function () {
        var next = link.cloneNode();
        next.madisonTries = tries + 1;
        link.after(next);
      });
    }, WAITS[tries]);
  }
  function failedImport(text) {
    if (!/dynamically imported module|Importing a module script failed|ChunkLoadError|Failed to load chunk/.test(text)) return false;
    var address = /https?:[^\\s)]+/.exec(text);
    if (address && !ownFile(address[0])) return false;
    missing(address && address[0]);
    return true;
  }
  function look() {
    try {
      performance.getEntriesByType('resource').forEach(function (entry) {
        if (entry.responseStatus >= 400 && /[.]js$/.test(entry.name) && ownFile(entry.name)) missing(entry.name);
      });
    } catch (e) {}
  }
  function touch() {
    touched = true;
    // Once: it stops every request of the page, also a message that is on its way.
    if (leaving) { leaving = false; window.stop(); }
  }
  ['click', 'pointerdown', 'keydown', 'input', 'drop'].forEach(function (type) {
    addEventListener(type, function (event) { if (event.isTrusted) touch(); }, true);
  });
  addEventListener('blur', function () {
    setTimeout(function () {
      if (document.activeElement && document.activeElement.tagName === 'IFRAME') touch();
    });
  });
  addEventListener('${PAGE_OPENED}', function () { opened = true; });
  addEventListener('${PAGE_BROKE}', function (event) {
    var before = broke;
    broke = true;
    if (!failedImport(String(event.detail))) broke = before;
  });
  addEventListener('error', function (event) {
    var from = event.target;
    if (!from.tagName) return void failedImport(String(event.message));
    if (from.tagName === 'SCRIPT' && ownFile(from.src)) missing(from.src);
    if (from.tagName !== 'LINK' || !ownFile(from.href)) return;
    if (from.rel === 'stylesheet') styleAgain(from);
    if (from.rel === 'modulepreload') missing(from.href);
  }, true);
  addEventListener('load', function () {
    look();
    document.querySelectorAll('link[rel="stylesheet"]').forEach(function (link) {
      if (!link.sheet && ownFile(link.href)) styleAgain(link);
    });
  });
  collectAll();
  look();
})();`;
