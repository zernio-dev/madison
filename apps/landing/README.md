# Landing page (madison.sh)

Madison's public page: one Next.js page, exported as static files (`output: 'export'` in `next.config.ts`). No server, no login, no data. It shares no code and no setting with `apps/web`.

```sh
pnpm --filter @madison/landing dev        # http://localhost:3100
pnpm --filter @madison/landing typecheck
pnpm --filter @madison/landing build      # writes out/
```

- The tokens in `app/globals.css` are the website's (`apps/web/libs/design-system/website-tokens.ts`).
- `lib/links.ts` has every address the page sends people to (the web app, GitHub, Zernio), and the install command.
- The hero has no video: the cat of the wordmark rises from its bottom edge, opens its eyes, looks to each side, then follows the pointer (`components/HeroCat.tsx`); once its eyes open, the cards of what it watches come in around it (`components/HeroStage.tsx`, the pieces of `components/mocks/`). The cat of the closing wordmark (`components/CatWordmark.tsx`) does the same out of its O; both live through `components/useLiveCat.ts`, and their animations are in `app/globals.css`. With reduced motion the cats are simply there.
- "What it does" (`components/Features.tsx`) has three tabs. A click opens one, and each one gives way to the next when its screen has played (8 to 13 seconds). They wait while the section is off screen and while the browser tab is hidden.
- The three screens of Madison (`components/mocks/`) are drawn in HTML and CSS at one fixed size, and `ProductShot` scales them down on a narrow screen. They are pictures: nothing in them works.
- `public/landing/google-ads.webp` and `meta.webp` are copies of `apps/web/public/platform-logos/googleads-icon.webp` and `meta-icon.webp`.
- `public/brand/madison-wordmark.svg` and `public/brand/powered-by-zernio.svg` are copies of the files in `apps/web/public/brand/`, byte for byte. Keep them the same.
- `app/favicon.ico`, `app/icon.svg`, `app/apple-icon.png` and the share images (`app/opengraph-image.png`, `app/twitter-image.png` and their `.alt.txt`) are copies of the web app's (`apps/web/app/`), byte for byte. Keep them the same.
- The deploy settings (the JSON file next to this README) turn off a deploy on each commit.
- **The cloud** (`APP_URL` in `lib/links.ts`) is the first way in: the button of the navbar, of the hero and of the first card of "Two ways to run it". It is a login with Zernio: these three "Log in with Zernio" buttons (`ZernioButton` in `components/ui.tsx`, black on a light band and white on a dark one) go to `SIGN_IN_URL` (`?start=zernio`, which starts that login by itself; a person who is logged in already goes straight into the app). Self-hosted comes second: the hero has the one command beside the button and a link to the code on GitHub below them, the navbar has "Star on GitHub", and the self-hosted card has the command and the code side by side. The self-hosting guide is in the footer.
- `components/BrandMarks.tsx` holds Zernio's logo and GitHub's mark, path for path the web app's (`apps/web/components/shell/ZernioLogo.tsx` and Simple Icons' `SiGithub`). Keep them the same.
- The footer's Privacy and Terms are Zernio's own pages (`/privacy-policy` and `/tos` on zernio.com); the landing has no legal pages of its own.
- **The support chat** (`lib/crisp.ts`) is Crisp, and it is off by default: set `NEXT_PUBLIC_CRISP_WEBSITE_ID` to your own Crisp website id when you build the page. With no id nothing of Crisp loads and the footer has no "Chat with us". With an id, the chat loads after the first interaction, or a few seconds after the page (`components/SupportChat.tsx`), its bubble goes away while a link or a button is under it, and each session has the segment `madison` and the data `source=madison-landing`. If an ad blocker stops the chat, "Chat with us" leads to Zernio's support page.
- **What the ads bring** (`lib/tracking.ts`, `components/Tracking.tsx`) goes through [Zernio's site tag](https://docs.zernio.com), and it is off by default: set `NEXT_PUBLIC_ZERNIO_TRACKING_KEY` to the site key of your own Zernio tracking site when you build the page. With no key the built page has none of this code: no script, no box, no "Cookies" in the footer.
  - Events: the page visit (`PageView`) and "Get started" (`Lead`), each once for a visit. "Get started" is a click to the cloud app, a copy of the install command, or a click to the code on GitHub. The one that came first goes along as an item: `cloud`, `install` or `github`.
  - The choice: a visitor in the EEA, the UK or Switzerland, or in an unknown country, gets Accept and Decline. Before Accept nothing loads and nothing is kept. "Cookies" in the footer opens the choice again. The country comes from `/visitor-region`: the rewrites in `vercel.json` answer it with one of two static files (`public/region-ask.txt`, `public/region-open.txt`) by Vercel's country header. On another host there is no such answer, and everybody is asked. The choice covers Zernio's tag only, and not a pixel of another network that the tag can load.
  - What stays in the browser: after Accept the cookie `madison_ads=yes` on `madison.sh` and its hosts, and the tag's own data. After Decline one entry in the local storage, and no cookie.
