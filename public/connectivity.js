// ---------- Offline warning (every page) ----------
//
// navigator.onLine only says whether there is a network at all: it stays true
// on Wi-Fi with no internet. So the Worker, which is what talks to YouTube, is
// also asked whether it can get out (GET /api/connectivity).

(() => {
  const CHECK_ONLINE_MS = 60000;
  const CHECK_OFFLINE_MS = 10000; // so the warning clears soon after reconnecting
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

  // The live region stays in the page so screen readers announce changes to it.
  const region = document.createElement('div');
  region.className = 'offline-region';
  region.setAttribute('role', 'status');
  document.body.appendChild(region);

  let offline = false;
  let timer = null;
  let latest = 0;

  function show(isOffline) {
    offline = isOffline;
    if (!isOffline) {
      region.textContent = '';
    } else if (!region.firstChild) {
      region.innerHTML =
        '<div class="offline-pill">' +
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" ' +
        'stroke-linecap="round" aria-hidden="true">' +
        '<path d="M2 9a15 15 0 0 1 20 0M5.5 12.5a10 10 0 0 1 13 0M9 16a5 5 0 0 1 6 0M12 19.5h.01M4 3l16 18"/></svg>' +
        "<span>It looks like you aren't connected to the internet</span></div>";
    }
    clearTimeout(timer);
    timer = setTimeout(check, offline ? CHECK_OFFLINE_MS : CHECK_ONLINE_MS);
  }

  async function check() {
    const id = ++latest;
    if (!navigator.onLine) return show(true);
    let isOffline;
    try {
      const res = await fetch('/api/connectivity', { cache: 'no-store' });
      const body = await res.json();
      isOffline = body.online === false;
    } catch {
      // No answer from Ariadne itself. Hosted, that means the connection is
      // gone; locally it more likely means the dev server stopped.
      isOffline = !isLocal;
    }
    if (id === latest) show(isOffline); // a newer check supersedes this one
  }

  // fetch rejects with "Failed to fetch" (or similar) when Ariadne can't be
  // reached; say that plainly wherever a page shows an api() error.
  const request = window.api;
  if (request) {
    window.api = async (...args) => {
      try {
        return await request(...args);
      } catch (err) {
        if (!(err instanceof TypeError)) throw err;
        check();
        throw new Error("Couldn't reach Ariadne. Check your connection and try again.");
      }
    };
  }

  window.addEventListener('offline', check);
  window.addEventListener('online', check);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) check();
  });
  // A failed Sync should raise the warning now, not at the next timed check.
  document.getElementById('sync-youtube')?.addEventListener('click', check);

  check();
})();
