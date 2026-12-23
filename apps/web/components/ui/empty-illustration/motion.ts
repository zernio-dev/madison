// Parts that only exist to move start hidden (sunk, off frame or transparent), so the drawing without motion stays the static one.
// Every loop ends on a frame identical to its first, which is why nothing fades out; loops run only while on screen.
export const EMPTY_ILLUSTRATION_MOTION = `
.empty-illustration [data-part="incoming"],
.empty-illustration [data-part="posts-fill"] { opacity: 0; }
.empty-illustration [data-part="action"] { transform: translateY(64px); }
.empty-illustration [data-part="envelope"] { opacity: 0; }
.empty-illustration [data-part="rise-1"] { --sink: 53.3px; }
.empty-illustration [data-part="rise-2"] { --sink: 43.9px; }
.empty-illustration [data-part="rise-3"] { --sink: 69.8px; }
.empty-illustration [data-part="rise-4"] { --sink: 60.4px; }
.empty-illustration [data-part^="rise-"] { transform: translateY(var(--sink)); }
.empty-illustration [data-part$="-floor"] { transform: none; opacity: 0; }
.empty-illustration [data-part="coin"] { opacity: 0; }
.empty-illustration [data-part="coin-fill"] { opacity: 0; }
.empty-illustration [data-part="coin-pile"] { transform-box: fill-box; transform-origin: center bottom; }
.empty-illustration [data-part="member"] { transform: translateY(43.5px); }
.empty-illustration [data-part="greet-1"] {  }
.empty-illustration [data-part="greet-2"] {  }
.empty-illustration [data-part="active-1"] { transform-box: fill-box; transform-origin: center bottom; }
.empty-illustration [data-part="active-2"] { transform-box: fill-box; transform-origin: center bottom; }
.empty-illustration [data-part="active-3"] { transform-box: fill-box; transform-origin: center bottom; }
.empty-illustration [data-part="account"] { opacity: 0; }
.empty-illustration [data-part="source"] { transform-box: fill-box; transform-origin: center bottom; }
.empty-illustration [data-part="endpoint-fill"] { opacity: 0; }
.empty-illustration [data-part="product"] { transform: translateY(93.2px); }
.empty-illustration [data-part="record"] { opacity: 0; }
.empty-illustration [data-part="bubble-fill"] { opacity: 0; }
.empty-illustration [data-part="socket-fill"] { opacity: 0; }

@keyframes empty-illustration-posts-slot {
  0%, 3% { transform: translateY(0); animation-timing-function: ease-out; }
  8% { transform: translateY(-3px); animation-timing-function: ease-in-out; }
  14%, 100% { transform: translateY(0); }
}
@keyframes empty-illustration-posts-fill {
  0%, 11% { opacity: 0; animation-timing-function: ease-out; }
  19%, 22% { opacity: 1; }
  22.1%, 100% { opacity: 0; }
}
@keyframes empty-illustration-incoming {
  0%, 21.9% { transform: translateY(-27.22px); opacity: 0; }
  22% { transform: translateY(-27.22px); opacity: 1; animation-timing-function: cubic-bezier(0.55, 0, 1, 0.45); }
  33% { transform: translateY(-11.42px); animation-timing-function: ease-out; }
  37% { transform: translateY(-13.2px); animation-timing-function: ease-in; }
  41%, 64% { transform: translateY(-11.42px); animation-timing-function: ease-in-out; }
  84%, 100% { transform: translateY(0); opacity: 1; }
}
@keyframes empty-illustration-pile {
  0%, 33% { transform: scaleY(1); animation-timing-function: ease-out; }
  35% { transform: scaleY(0.94); animation-timing-function: ease-in-out; }
  39% { transform: scaleY(1.02); animation-timing-function: ease-in-out; }
  43%, 100% { transform: scaleY(1); }
}
@keyframes empty-illustration-nudge {
  0%, 46% { transform: translate(0, 0); animation-timing-function: ease-out; }
  51% { transform: translate(6px, 3.46px); animation-timing-function: ease-in-out; }
  58%, 100% { transform: translate(0, 0); }
}
@keyframes empty-illustration-stack {
  0%, 64% { transform: translateY(0); animation-timing-function: ease-in-out; }
  84%, 100% { transform: translateY(11.42px); }
}
@keyframes empty-illustration-key {
  0%, 8% { transform: translate(0, 0); animation-timing-function: ease-out; }
  13% { transform: translate(-2.40px, 1.43px); animation-timing-function: ease-in-out; }
  38% { transform: translate(62.93px, -37.45px); animation-timing-function: ease-in-out; }
  44%, 66% { transform: translate(59.93px, -35.67px); animation-timing-function: ease-in-out; }
  92% { transform: translate(-1.20px, 0.71px); animation-timing-function: ease-out; }
  96%, 100% { transform: translate(0, 0); }
}
@keyframes empty-illustration-chat {
  0%, 15% { transform: translate(0, 0); animation-timing-function: ease-in-out; }
  31% { transform: translate(20.59px, -11.89px); animation-timing-function: ease-in-out; }
  37%, 58% { transform: translate(18.714px, -10.805px); animation-timing-function: ease-in-out; }
  74% { transform: translate(39.30px, -22.69px); animation-timing-function: ease-in-out; }
  80%, 100% { transform: translate(37.43px, -21.61px); }
}
@keyframes empty-illustration-envelope {
  0%, 10% { transform: translateY(0); opacity: 0; animation-timing-function: ease-out; }
  20% { transform: translateY(0); opacity: 1; animation-timing-function: ease-out; }
  26% { transform: translateY(-3px); animation-timing-function: ease-in; }
  32%, 46% { transform: translateY(0); animation-timing-function: ease-out; }
  52% { transform: translateY(-5px); animation-timing-function: cubic-bezier(0.55, 0, 1, 0.45); }
  70%, 100% { transform: translateY(95px); opacity: 1; }
}
@keyframes empty-illustration-trigger {
  0%, 5% { transform: translateY(0); animation-timing-function: ease-in; }
  10% { transform: translateY(2.5px); animation-timing-function: ease-out; }
  16%, 100% { transform: translateY(0); }
}
@keyframes empty-illustration-signal {
  0%, 12% { transform: translate(0, 0); animation-timing-function: ease-in; }
  30% { transform: translate(43.013px, 24.835px); animation-timing-function: ease-out; }
  42%, 100% { transform: translate(12px, 42.7px); }
}
@keyframes empty-illustration-action {
  0%, 42% { transform: translateY(64px); animation-timing-function: cubic-bezier(0.2, 0.8, 0.3, 1); }
  56% { transform: translateY(-3px); animation-timing-function: ease-in-out; }
  61%, 85% { transform: translateY(0); animation-timing-function: ease-in; }
  97%, 100% { transform: translateY(64px); }
}
@keyframes empty-illustration-rise {
  0%, 8% { transform: translateY(var(--sink)); animation-timing-function: cubic-bezier(0.2, 0.8, 0.3, 1); }
  32%, 70% { transform: translateY(0); animation-timing-function: ease-in; }
  86%, 100% { transform: translateY(var(--sink)); }
}

@keyframes empty-illustration-rise-floor {
  0%, 8% { opacity: 0; }
  8.1%, 86% { opacity: 1; }
  86.1%, 100% { opacity: 0; }
}

@keyframes empty-illustration-coin-slot {
  0%, 3% { transform: translateY(0); animation-timing-function: ease-out; }
  7% { transform: translateY(-3px); animation-timing-function: ease-in; }
  12%, 100% { transform: translateY(0); }
}
@keyframes empty-illustration-coin-fill {
  0%, 11% { opacity: 0; animation-timing-function: ease-out; }
  19%, 22% { opacity: 1; }
  22.1%, 100% { opacity: 0; }
}
@keyframes empty-illustration-coin {
  0%, 21.9% { transform: translateY(-32.5px); opacity: 0; }
  22% { transform: translateY(-32.5px); opacity: 1; animation-timing-function: cubic-bezier(0.55, 0, 1, 0.45); }
  33% { transform: translateY(-9.48px); animation-timing-function: ease-out; }
  37% { transform: translateY(-11.48px); animation-timing-function: ease-in; }
  41%, 64% { transform: translateY(-9.48px); opacity: 1; animation-timing-function: ease-in-out; }
  84%, 100% { transform: translateY(0); opacity: 1; }
}
@keyframes empty-illustration-coin-pile {
  0%, 33% { transform: scaleY(1); animation-timing-function: ease-out; }
  35% { transform: scaleY(0.94); animation-timing-function: ease-in-out; }
  39% { transform: scaleY(1.02); animation-timing-function: ease-in-out; }
  43%, 100% { transform: scaleY(1); }
}
@keyframes empty-illustration-coins {
  0%, 64% { transform: translateY(0); animation-timing-function: ease-in-out; }
  84%, 100% { transform: translateY(9.48px); }
}
@keyframes empty-illustration-post-card {
  0%, 44% { transform: translateY(0); animation-timing-function: ease-out; }
  48% { transform: translateY(-2px); animation-timing-function: ease-in; }
  53%, 100% { transform: translateY(0); }
}
@keyframes empty-illustration-member-slot {
  0%, 3% { transform: translateY(0); animation-timing-function: ease-out; }
  7% { transform: translateY(-2px); animation-timing-function: ease-in; }
  12%, 100% { transform: translateY(0); }
}
@keyframes empty-illustration-member {
  0%, 12% { transform: translateY(43.5px); animation-timing-function: cubic-bezier(0.2, 0.8, 0.3, 1); }
  36% { transform: translateY(-3px); animation-timing-function: ease-in-out; }
  42%, 68% { transform: translateY(0); animation-timing-function: ease-in; }
  88%, 100% { transform: translateY(43.5px); }
}
@keyframes empty-illustration-member-floor {
  0%, 12% { opacity: 0; }
  12.1%, 88% { opacity: 1; }
  88.1%, 100% { opacity: 0; }
}
@keyframes empty-illustration-greet-1 {
  0%, 42% { transform: translateY(0); animation-timing-function: ease-out; }
  46% { transform: translateY(-3px); animation-timing-function: ease-in; }
  51%, 100% { transform: translateY(0); }
}
@keyframes empty-illustration-greet-2 {
  0%, 46% { transform: translateY(0); animation-timing-function: ease-out; }
  50% { transform: translateY(-3px); animation-timing-function: ease-in; }
  55%, 100% { transform: translateY(0); }
}
@keyframes empty-illustration-invite {
  0%, 100% { transform: translateY(0); animation-timing-function: ease-in-out; }
  25% { transform: translateY(-5px); animation-timing-function: ease-in-out; }
  50% { transform: translateY(0); animation-timing-function: ease-in-out; }
  75% { transform: translateY(-3px); animation-timing-function: ease-in-out; }
}
@keyframes empty-illustration-greet-1 {
  0%, 30% { transform: translateY(0); animation-timing-function: ease-out; }
  34% { transform: translateY(-2px); animation-timing-function: ease-in; }
  39%, 100% { transform: translateY(0); }
}
@keyframes empty-illustration-greet-2 {
  0%, 36% { transform: translateY(0); animation-timing-function: ease-out; }
  40% { transform: translateY(-2px); animation-timing-function: ease-in; }
  45%, 100% { transform: translateY(0); }
}
@keyframes empty-illustration-active {
  0%, 6% { transform: translateY(0) scaleY(1); animation-timing-function: ease-out; }
  10% { transform: translateY(0) scaleY(0.85); animation-timing-function: ease-out; }
  18% { transform: translateY(-7px) scaleY(1.04); animation-timing-function: ease-in; }
  26% { transform: translateY(0) scaleY(0.9); animation-timing-function: ease-out; }
  31%, 100% { transform: translateY(0) scaleY(1); }
}
@keyframes empty-illustration-account-slot {
  0%, 1% { transform: translateY(0); animation-timing-function: ease-out; }
  5% { transform: translateY(-2px); animation-timing-function: ease-in; }
  10%, 100% { transform: translateY(0); }
}
@keyframes empty-illustration-account {
  0%, 8% { transform: translateY(0); opacity: 0; animation-timing-function: ease-out; }
  20%, 28% { transform: translateY(0); opacity: 1; animation-timing-function: cubic-bezier(0.55, 0, 1, 0.45); }
  42% { transform: translateY(29.96px); animation-timing-function: ease-out; }
  46% { transform: translateY(27.96px); animation-timing-function: ease-in; }
  50%, 68% { transform: translateY(29.96px); animation-timing-function: ease-in-out; }
  84% { transform: translateY(0); opacity: 1; animation-timing-function: ease-in; }
  96%, 100% { transform: translateY(0); opacity: 0; }
}
@keyframes empty-illustration-neighbor-1 {
  0%, 42% { transform: translateY(0); animation-timing-function: ease-out; }
  46% { transform: translateY(-2px); animation-timing-function: ease-in; }
  51%, 100% { transform: translateY(0); }
}
@keyframes empty-illustration-neighbor-2 {
  0%, 44% { transform: translateY(0); animation-timing-function: ease-out; }
  48% { transform: translateY(-2px); animation-timing-function: ease-in; }
  53%, 100% { transform: translateY(0); }
}
@keyframes empty-illustration-neighbor-3 {
  0%, 46% { transform: translateY(0); animation-timing-function: ease-out; }
  50% { transform: translateY(-2px); animation-timing-function: ease-in; }
  55%, 100% { transform: translateY(0); }
}
@keyframes empty-illustration-source {
  0%, 6% { transform: scaleY(1); animation-timing-function: ease-out; }
  8% { transform: scaleY(0.9); animation-timing-function: ease-in-out; }
  12% { transform: scaleY(1.02); animation-timing-function: ease-in-out; }
  16%, 100% { transform: scaleY(1); }
}
@keyframes empty-illustration-packet {
  0%, 12% { transform: translate(0, 0); animation-timing-function: ease-in-out; }
  50%, 100% { transform: translate(99.89px, 57.67px); }
}
@keyframes empty-illustration-endpoint {
  0%, 49% { transform: translateY(0); animation-timing-function: ease-out; }
  53% { transform: translateY(-4px); animation-timing-function: ease-in; }
  58%, 100% { transform: translateY(0); }
}
@keyframes empty-illustration-endpoint-fill {
  0%, 49% { opacity: 0; animation-timing-function: ease-out; }
  56% { opacity: 1; animation-timing-function: ease-in; }
  80%, 100% { opacity: 0; }
}
@keyframes empty-illustration-product {
  0%, 12% { transform: translateY(93.2px); animation-timing-function: cubic-bezier(0.2, 0.8, 0.3, 1); }
  36% { transform: translateY(-4px); animation-timing-function: ease-in-out; }
  42% { transform: translateY(1px); animation-timing-function: ease-in-out; }
  46%, 70% { transform: translateY(0); animation-timing-function: cubic-bezier(0.55, 0, 1, 0.45); }
  90%, 100% { transform: translateY(93.2px); }
}
@keyframes empty-illustration-flaps-front {
  0%, 18% { transform: translateY(0); animation-timing-function: ease-out; }
  22% { transform: translateY(-2px); animation-timing-function: ease-in; }
  27%, 100% { transform: translateY(0); }
}
@keyframes empty-illustration-flaps-back {
  0%, 20% { transform: translateY(0); animation-timing-function: ease-out; }
  24% { transform: translateY(-2px); animation-timing-function: ease-in; }
  29%, 100% { transform: translateY(0); }
}
@keyframes empty-illustration-record {
  0%, 14% { transform: translate(12.26px, 7.08px); opacity: 0; animation-timing-function: cubic-bezier(0.2, 0.8, 0.3, 1); }
  32% { transform: translate(0, 0); opacity: 1; }
  74% { transform: translate(0, 0); opacity: 1; animation-timing-function: ease-in; }
  90%, 100% { transform: translate(0, 0); opacity: 0; }
}
@keyframes empty-illustration-record-card {
  0%, 30% { transform: translateY(0); animation-timing-function: ease-out; }
  34% { transform: translateY(-2px); animation-timing-function: ease-in; }
  39%, 100% { transform: translateY(0); }
}
@keyframes empty-illustration-bob {
  0%, 100% { transform: translateY(0); animation-timing-function: ease-in-out; }
  50% { transform: translateY(-6px); animation-timing-function: ease-in-out; }
}
@keyframes empty-illustration-bubble-fill {
  0%, 40% { opacity: 0; animation-timing-function: ease-out; }
  52% { opacity: 1; animation-timing-function: ease-in; }
  82%, 100% { opacity: 0; }
}
@keyframes empty-illustration-contact {
  0%, 8% { transform: translate(0, 0); animation-timing-function: ease-out; }
  14% { transform: translate(0, -4px); animation-timing-function: ease-in-out; }
  40% { transform: translate(59.65px, 30.44px); animation-timing-function: ease-in; }
  46% { transform: translate(59.65px, 34.44px); animation-timing-function: ease-out; }
  50% { transform: translate(59.65px, 32.94px); animation-timing-function: ease-in; }
  54%, 66% { transform: translate(59.65px, 34.44px); animation-timing-function: ease-in-out; }
  92%, 100% { transform: translate(0, 0); }
}
@keyframes empty-illustration-contacts {
  0%, 90% { transform: translateY(0); animation-timing-function: ease-out; }
  94% { transform: translateY(-2px); animation-timing-function: ease-in; }
  99%, 100% { transform: translateY(0); }
}
@keyframes empty-illustration-socket {
  0%, 8% { transform: translate(0, 0); animation-timing-function: ease-out; }
  13% { transform: translate(3.75px, 2.16px); animation-timing-function: ease-in; }
  38% { transform: translate(-31.21px, -18.02px); animation-timing-function: ease-out; }
  41% { transform: translate(-29.96px, -17.30px); animation-timing-function: ease-in-out; }
  44%, 68% { transform: translate(-31.21px, -18.02px); animation-timing-function: ease-in-out; }
  92%, 100% { transform: translate(0, 0); }
}
@keyframes empty-illustration-socket-fill {
  0%, 38% { opacity: 0; animation-timing-function: ease-out; }
  46% { opacity: 1; animation-timing-function: ease-in; }
  70%, 100% { opacity: 0; }
}
@keyframes empty-illustration-plug {
  0%, 38% { transform: translateY(0); animation-timing-function: ease-out; }
  42% { transform: translateY(-2px); animation-timing-function: ease-in; }
  47%, 100% { transform: translateY(0); }
}

.empty-illustration:not([data-in-view]) [data-part] { animation-play-state: paused; }

@media (prefers-reduced-motion: no-preference) {
  .empty-illustration [data-part="incoming"] { animation: empty-illustration-incoming 4.4s linear infinite; }
  .empty-illustration [data-part="stack"] { animation: empty-illustration-stack 4.4s linear infinite; }
  .empty-illustration [data-part="key-new"] { animation: empty-illustration-key 4.4s linear infinite; }
  .empty-illustration [data-part="chat"] { animation: empty-illustration-chat 4.4s linear infinite; }
  .empty-illustration [data-part="envelope"] { animation: empty-illustration-envelope 4.4s linear infinite; }
  .empty-illustration [data-part="trigger"] { animation: empty-illustration-trigger 4.4s linear infinite; }
  .empty-illustration [data-part="signal"] { animation: empty-illustration-signal 4.4s linear infinite; }
  .empty-illustration [data-part="action"] { animation: empty-illustration-action 4.4s linear infinite; }
  .empty-illustration [data-part^="rise-"] { animation: empty-illustration-rise 5s linear infinite; }
  .empty-illustration [data-part$="-floor"] { animation: empty-illustration-rise-floor 5s linear infinite; }
  .empty-illustration [data-part^="rise-2"] { animation-delay: 0.15s; }
  .empty-illustration [data-part^="rise-3"] { animation-delay: 0.3s; }
  .empty-illustration [data-part^="rise-4"] { animation-delay: 0.45s; }
  .empty-illustration [data-part="coin"] { animation: empty-illustration-coin 4.4s linear infinite; }
  .empty-illustration [data-part="coins"] { animation: empty-illustration-coins 4.4s linear infinite; }
  .empty-illustration [data-part="coin-fill"] { animation: empty-illustration-coin-fill 4.4s linear infinite; }
  .empty-illustration [data-part="coin-slot"] { animation: empty-illustration-coin-slot 4.4s linear infinite; }
  .empty-illustration [data-part="coin-pile"] { animation: empty-illustration-coin-pile 4.4s linear infinite; }
  .empty-illustration [data-part="post-card"] { animation: empty-illustration-post-card 4.4s linear infinite; }
  .empty-illustration [data-part="member-slot"] { animation: empty-illustration-member-slot 4.4s linear infinite; }
  .empty-illustration [data-part="member"] { animation: empty-illustration-member 4.4s linear infinite; }
  .empty-illustration [data-part="member-floor"] { animation: empty-illustration-member-floor 4.4s linear infinite; }
  .empty-illustration [data-part="greet-1"] { animation: empty-illustration-greet-1 4.4s linear infinite; }
  .empty-illustration [data-part="greet-2"] { animation: empty-illustration-greet-2 4.4s linear infinite; }
  .empty-illustration [data-part="invite"] { animation: empty-illustration-invite 4.4s linear infinite; }
  .empty-illustration [data-part="greet-1"] { animation: empty-illustration-greet-1 4.4s linear infinite; }
  .empty-illustration [data-part="greet-2"] { animation: empty-illustration-greet-2 4.4s linear infinite; }
  .empty-illustration [data-part="active-1"] { animation: empty-illustration-active 4.4s linear infinite; }
  .empty-illustration [data-part="active-2"] { animation: empty-illustration-active 4.4s linear 0.5s infinite; }
  .empty-illustration [data-part="active-3"] { animation: empty-illustration-active 4.4s linear 1s infinite; }
  .empty-illustration [data-part="account-slot"] { animation: empty-illustration-account-slot 4.4s linear infinite; }
  .empty-illustration [data-part="account"] { animation: empty-illustration-account 4.4s linear infinite; }
  .empty-illustration [data-part="neighbor-1"] { animation: empty-illustration-neighbor-1 4.4s linear infinite; }
  .empty-illustration [data-part="neighbor-2"] { animation: empty-illustration-neighbor-2 4.4s linear infinite; }
  .empty-illustration [data-part="neighbor-3"] { animation: empty-illustration-neighbor-3 4.4s linear infinite; }
  .empty-illustration [data-part="source"] { animation: empty-illustration-source 4.4s linear infinite; }
  .empty-illustration [data-part="packet"] { animation: empty-illustration-packet 4.4s linear infinite; }
  .empty-illustration [data-part="endpoint"] { animation: empty-illustration-endpoint 4.4s linear infinite; }
  .empty-illustration [data-part="endpoint-fill"] { animation: empty-illustration-endpoint-fill 4.4s linear infinite; }
  .empty-illustration [data-part="product"] { animation: empty-illustration-product 4.4s linear infinite; }
  .empty-illustration [data-part="flaps-front"] { animation: empty-illustration-flaps-front 4.4s linear infinite; }
  .empty-illustration [data-part="flaps-back"] { animation: empty-illustration-flaps-back 4.4s linear infinite; }
  .empty-illustration [data-part="record"] { animation: empty-illustration-record 4.4s linear infinite; }
  .empty-illustration [data-part="record-card"] { animation: empty-illustration-record-card 4.4s linear infinite; }
  .empty-illustration [data-part="bubble-1"] { animation: empty-illustration-bob 4.4s linear infinite; }
  .empty-illustration [data-part="bubble-2"] { animation: empty-illustration-bob 4.4s linear -1.5s infinite; }
  .empty-illustration [data-part="bubble-3"] { animation: empty-illustration-bob 4.4s linear -3s infinite; }
  .empty-illustration [data-part="bubble-fill"] { animation: empty-illustration-bubble-fill 4.4s linear infinite; }
  .empty-illustration [data-part="contact"] { animation: empty-illustration-contact 4.4s linear infinite; }
  .empty-illustration [data-part="contacts"] { animation: empty-illustration-contacts 4.4s linear infinite; }
  .empty-illustration [data-part="socket"] { animation: empty-illustration-socket 4.4s linear infinite; }
  .empty-illustration [data-part="socket-fill"] { animation: empty-illustration-socket-fill 4.4s linear infinite; }
  .empty-illustration [data-part="plug"] { animation: empty-illustration-plug 4.4s linear infinite; }
  .empty-illustration [data-part="posts-slot"] { animation: empty-illustration-posts-slot 4.4s linear infinite; }
  .empty-illustration [data-part="posts-fill"] { animation: empty-illustration-posts-fill 4.4s linear infinite; }
  .empty-illustration [data-part="pile"] { animation: empty-illustration-pile 4.4s linear infinite; transform-box: fill-box; transform-origin: center bottom; }
  .empty-illustration [data-part="nudge"] { animation: empty-illustration-nudge 4.4s linear infinite; }
}
`;
