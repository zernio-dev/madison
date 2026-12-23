// Madison's stand-in for Zernio's signed-out tracker: callout.tsx only needs its Reload action.
// A signed-out reload of a page of the app lands on the login page, so a plain reload is enough.
export function reloadKeepingWayBack(): void {
  window.location.reload();
}
