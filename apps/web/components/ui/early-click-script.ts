/**
 * Clicks made before hydration. On a slow laptop or phone a server-drawn button shows for seconds before React attaches
 * its handler (a "New connection" button on a slow CPU), and a click in that window used to do nothing.
 * EARLY_CLICK_SCRIPT, for the head of the page, catches a click on a `data-early-click` element that React has not hydrated
 * yet, queues its id and marks the button pending (its spinner shows through CSS); `useEarlyClick` (early-click.ts) runs the action once
 * the page can act on it. Clicks after hydration go to React as usual.
 */
export const EARLY_CLICK_ATTR = "data-early-click";
export const EARLY_CLICK_PENDING_ATTR = "data-early-pending";
/** A click older than this is dropped, not run: the user has long stopped waiting for it. */
export const EARLY_CLICK_MAX_WAIT_MS = 15_000;
/** Fired on window when a press lands in the queue, for a page that is already live (the press began before it was). */
export const EARLY_CLICK_EVENT = "early-click";

declare global {
  interface Window {
    /** Queued pre-hydration clicks: the button's id and when it was clicked (Date.now()). */
    __earlyClicks?: { id: string; at: number }[];
    /** Ids whose page has committed (useEarlyClick is mounted): React takes their clicks. */
    __earlyClickLive?: Record<string, boolean>;
  }
}

// Plain ES5, runs from the server HTML before any bundle. React's own props on the element are no sign it can take the
// click: hydration sets them while it renders, before it commits, and a click in between is lost. So the page says when it
// is live: useEarlyClick marks its id once committed. A press also counts without its click event: while the page is busy
// hydrating the layout can move between pointerdown and pointerup, so the browser fires no click at all (seen on a
// slow CPU: the pointerup came seconds after the pointerdown, on another element, and no click). A pointerup near the pointerdown
// counts as the click; a press that moves away (a scroll, a drag) does not. A press that began before the page went live
// counts even if it ends after (the page committed while the browser held the pointer events): the live hook hears of it
// through EARLY_CLICK_EVENT. The hook runs the action once however many entries one press leaves. A tap or a key
// anywhere else (a mouse press drops it at once), before or after the page went live, means the user moved on: the waiting click is dropped, so the
// drawer never opens over what they turned to. Scrolling while waiting is not moving on: a touch that moves (a swipe), a
// press the browser takes over for scrolling (pointercancel), a tap on something still loading (aria-busy) and the scrolling
// keys keep the click (a touch-screen user pressed the loading table while the page loaded, and the click they were
// waiting for was dropped).
export const EARLY_CLICK_SCRIPT = `(function(){
var q=window.__earlyClicks=window.__earlyClicks||[];
var live=window.__earlyClickLive=window.__earlyClickLive||{};
var down=null,away=null;
var SCROLL_KEYS={ArrowUp:1,ArrowDown:1,ArrowLeft:1,ArrowRight:1,PageUp:1,PageDown:1,Home:1,End:1,Shift:1,Control:1,Alt:1,Meta:1};
function target(e){
if(e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return null;
var t=e.target,b=t&&t.closest?t.closest("[${EARLY_CLICK_ATTR}]"):null;
if(!b||b.disabled)return null;
var id=b.getAttribute("${EARLY_CLICK_ATTR}");
return live[id]?null:id;
}
function queue(id){
q.push({id:id,at:Date.now()});
var all=document.querySelectorAll("[${EARLY_CLICK_ATTR}]");
for(var i=0;i<all.length;i++)if(all[i].getAttribute("${EARLY_CLICK_ATTR}")===id){all[i].setAttribute("${EARLY_CLICK_PENDING_ATTR}","");all[i].setAttribute("aria-busy","true");}
try{window.dispatchEvent(new CustomEvent("${EARLY_CLICK_EVENT}",{detail:id}));}catch(x){}
}
function outside(t){return !(t&&t.closest&&t.closest("[${EARLY_CLICK_ATTR}]"));}
function dropQueue(){
if(!q.length)return;
q.splice(0,q.length);
var marked=document.querySelectorAll("[${EARLY_CLICK_PENDING_ATTR}]");
for(var i=0;i<marked.length;i++){marked[i].removeAttribute("${EARLY_CLICK_PENDING_ATTR}");marked[i].removeAttribute("aria-busy");}
}
document.addEventListener("pointerdown",function(e){
if(e.isPrimary===false)return;
var id=target(e);down=id?{id:id,x:e.clientX,y:e.clientY}:null;
var elsewhere=outside(e.target)&&!(e.target.closest&&e.target.closest("[aria-busy=true]"));
if(elsewhere&&e.pointerType==="mouse"){dropQueue();away=null;return;}
away=elsewhere?{x:e.clientX,y:e.clientY}:null;
},true);
document.addEventListener("keydown",function(e){if(SCROLL_KEYS[e.key]||(e.key===" "&&e.target===document.body))return;if(outside(e.target))dropQueue();},true);
document.addEventListener("pointercancel",function(){down=null;away=null;},true);
document.addEventListener("pointerup",function(e){
if(e.isPrimary===false)return;
var d=down,a=away;down=null;away=null;
if(a&&Math.abs(e.clientX-a.x)<=10&&Math.abs(e.clientY-a.y)<=10)dropQueue();
if(!d||Math.abs(e.clientX-d.x)>10||Math.abs(e.clientY-d.y)>10)return;
queue(d.id);
},true);
document.addEventListener("click",function(e){var id=target(e);if(id)queue(id);},true);
})();`;
