import { GithubMark } from '@/components/BrandMarks';
import { HeroStage } from '@/components/HeroStage';
import { InstallCommand } from '@/components/InstallCommand';
import { LinkButton, Wordmark, ZernioButton } from '@/components/ui';
import { GITHUB_URL, ZERNIO_URL } from '@/lib/links';

/** The dark first screen: the navbar, the title, the cloud first and the self-hosted Madison second, and the cat of the wordmark rising below, among the cards of what it watches. */
export function Hero() {
  return (
    <header className="hero dark">
      <nav className="nav container" aria-label="Main">
        <a href="/" className="nav__home" aria-label="Madison, home">
          <Wordmark className="nav__wordmark" />
        </a>
        {/* The sections in page order, in a word or two. The page scrolls to them smoothly (html, globals.css). */}
        <ul className="nav__links">
          <li>
            <a href="#what-it-does">Features</a>
          </li>
          <li>
            <a href="#built-on-zernio">How it works</a>
          </li>
          <li>
            <a href="#run-it">Run it</a>
          </li>
        </ul>
        {/* The open-source code, a link like the sections, then the cloud, the main way in, last at the right edge. */}
        <div className="nav__actions">
          <a href={GITHUB_URL} className="nav__github" aria-label="Star on GitHub">
            <GithubMark size={20} />
            <span>
              Star<span className="nav__on-github"> on GitHub</span>
            </span>
          </a>
          <ZernioButton />
        </div>
      </nav>

      <div className="hero__body container">
        <div className="hero__copy">
          <div className="hero__text">
            <h1 className="hero__title">The open-source agent for paid media</h1>
            <p className="hero__lead">
              Madison is an open-source AI agent that watches your Google Ads and Meta Ads, built on the Zernio API. Use it in your browser,
              or run it on your own server.
            </p>
          </div>
          {/* The cloud first, the easiest way; the one command and the code are the self-hosted way. */}
          <div className="actions">
            <ZernioButton />
            <InstallCommand />
          </div>
          <LinkButton href={GITHUB_URL}>Self-host it: get Madison on GitHub</LinkButton>
          {/* The brand file of the closing section (FinalCta), drawn in the hero's text colour through a mask. */}
          <a href={ZERNIO_URL} className="hero__powered" aria-label="Powered by Zernio">
            <span className="hero__powered-logo" />
          </a>
        </div>
      </div>

      <div className="hero__cat">
        <HeroStage />
      </div>
    </header>
  );
}
