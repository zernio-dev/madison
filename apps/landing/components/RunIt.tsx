import { CaretUp } from '@phosphor-icons/react/dist/ssr';

import { GithubMark } from '@/components/BrandMarks';
import { FitScene } from '@/components/FitScene';
import { InstallCommand } from '@/components/InstallCommand';
import { ZernioButton } from '@/components/ui';
import { APP_URL, GITHUB_URL, INSTALL_COMMAND } from '@/lib/links';

/** The size of the dark box of each card in the design (Figma: Open source / Stage). */
const STAGE = { width: 538.5, height: 302 };

/** The pixel icons of the design (Figma: icon/…), 10 × 10. */
const PIXEL_ICONS = {
  folder:
    'M1.58679 1.58643H3.96679V2.37976H1.58679V1.58643ZM1.58679 7.13976H7.93346V7.93309H1.58679V7.13976ZM7.93346 3.17309H8.72679V7.13976H7.93346V3.17309ZM0.793457 2.37976H1.58679V7.13976H0.793457V2.37976ZM3.96679 2.37976H7.93346V3.17309H3.96679V2.37976Z',
  robot:
    'M1.98315 2.77661H7.53649V3.56994H1.98315V2.77661ZM1.98315 7.53661H7.53649V8.32994H1.98315V7.53661ZM1.18982 3.56994H1.98315V7.53661H1.18982V3.56994ZM7.53649 3.56994H8.32982V7.53661H7.53649V3.56994ZM0.396484 5.15661H1.18982V5.94994H0.396484V5.15661ZM8.32982 5.15661H9.12315V5.94994H8.32982V5.15661ZM4.36315 1.98327H5.15648V2.77661H4.36315V1.98327ZM2.77648 1.18994H4.36315V1.98327H2.77648V1.18994ZM3.17315 4.75994H3.96648V6.34661H3.17315V4.75994ZM5.55315 4.75994H6.34649V6.34661H5.55315V4.75994Z',
  chart:
    'M1.58679 0.793457H7.93346V1.58679H1.58679V0.793457ZM1.58679 7.93346H7.93346V8.72679H1.58679V7.93346ZM0.793457 1.58679H1.58679V7.93346H0.793457V1.58679ZM7.93346 1.58679H8.72679V7.93346H7.93346V1.58679ZM2.77679 4.36346H3.57012V6.74346H2.77679V4.36346ZM4.36346 2.77679H5.15679V6.74346H4.36346V2.77679ZM5.95012 5.15679H6.74346V6.74346H5.95012V5.15679Z',
  sparkle:
    'M4.36315 0.396484H5.15648V1.98315H4.36315V0.396484ZM4.36315 9.12315H5.15648V7.53649H4.36315V9.12315ZM3.56982 1.98315H4.36315V3.56982H3.56982V1.98315ZM3.56982 7.53649H4.36315V5.94982H3.56982V7.53649ZM5.15648 1.98315H5.94982V3.56982H5.15648V1.98315ZM5.15648 7.53649H5.94982V5.94982H5.15648V7.53649ZM1.98315 3.56982H3.56982V4.36315H1.98315V3.56982ZM7.53649 3.56982H5.94982V4.36315H7.53649V3.56982ZM0.396484 4.36315H1.98315V5.15648H0.396484V4.36315ZM9.12315 4.36315H7.53649V5.15648H9.12315V4.36315ZM1.98315 5.15648H3.56982V5.94982H1.98315V5.15648ZM7.53649 5.15648H5.94982V5.94982H7.53649V5.15648Z',
  fileText:
    'M2.37976 1.58679H1.58643V7.93346H2.37976V1.58679ZM6.34643 0.793457H2.37976V1.58679H6.34643V0.793457ZM7.93309 2.38012H7.13976V7.93346H7.93309V2.38012ZM7.13976 7.93346H2.37976V8.72679H7.13976V7.93346ZM6.34643 1.58679H7.13976V2.38012H6.34643V1.58679ZM4.75976 1.58679H5.55309V3.96679H4.75976V1.58679ZM4.75976 3.17346H7.13976V3.96679H4.75976V3.17346ZM3.17309 6.34679H6.34643V7.14012H3.17309V6.34679ZM3.17309 4.76012H6.34643V5.55346H3.17309V4.76012ZM3.17309 3.17346H3.96643V3.96679H3.17309V3.17346Z',
  appMac:
    'M1.58679 1.18994H7.93346V1.98327H1.58679V1.18994ZM1.58679 7.53661H7.93346V8.32994H1.58679V7.53661ZM0.793457 1.98327H1.58679V7.53661H0.793457V1.98327ZM7.93346 1.98327H8.72679V7.53661H7.93346V1.98327ZM2.38012 2.77661H3.17346V3.56994H2.38012V2.77661ZM3.96679 2.77661H4.76012V3.56994H3.96679V2.77661ZM5.55346 2.77661H6.34679V3.56994H5.55346V2.77661Z',
  sticker:
    'M1.58679 1.58679H0.793457V7.93346H1.58679V1.58679ZM7.14012 0.793457H1.58679V1.58679H7.14012V0.793457ZM8.72679 2.38012H7.93346V7.93346H8.72679V2.38012ZM7.93346 7.93346H1.58679V8.72679H7.93346V7.93346ZM7.14012 1.58679H7.93346V2.38012H7.14012V1.58679ZM5.55346 1.58679H6.34679V3.17346H5.55346V1.58679ZM5.55346 2.38012H7.93346V3.17346H5.55346V2.38012ZM3.17346 5.55346H3.96679V6.34679H3.17346V5.55346ZM5.55346 5.55346H6.34679V6.34679H5.55346V5.55346ZM3.96679 6.34679H5.55346V7.14012H3.96679V6.34679ZM3.17346 3.96679H3.96679V4.76012H3.17346V3.96679ZM5.55346 3.96679H6.34679V4.76012H5.55346V3.96679Z',
  check:
    'M3.71855 6.69395H2.9748V5.9502H3.71855V6.69395ZM2.9748 5.9502H2.23105V5.20645H2.9748V5.9502ZM4.4623 5.20645V5.9502H3.71855V5.20645H4.4623ZM2.23105 5.20645H1.4873V4.4627H2.23105V5.20645ZM5.20605 5.20645H4.4623V4.4627H5.20605V5.20645ZM5.9498 4.4627H5.20605V3.71895H5.9498V4.4627ZM6.69355 3.71895H5.9498V2.9752H6.69355V3.71895ZM7.4373 2.9752H6.69355V2.23145H7.4373V2.9752Z',
};

type PixelIconName = keyof typeof PIXEL_ICONS;

function PixelIcon({ name, size }: { name: PixelIconName; size: number }) {
  // The check is drawn on 9 × 9, the others on 10 × 10.
  const box = name === 'check' ? 9 : 10;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${box} ${box}`} fill="currentColor" aria-hidden="true">
      <path d={PIXEL_ICONS[name]} />
    </svg>
  );
}

/** Madison in a browser: the home screen with a daily report, and an alert that waits for a person. */
function BrowserScene() {
  return (
    <div className="rs-stage">
      <div className="rs-browser">
        <div className="rs-browser__bar">
          <span className="rs-dots">
            <span />
            <span />
            <span />
          </span>
          <span className="rs-browser__address">{new URL(APP_URL).host}</span>
          <span className="rs-browser__balance" />
        </div>
        <div className="rs-browser__body">
          <p className="rs-welcome">Welcome to Madison</p>
          <div className="rs-report">
            <div className="rs-report__head">
              <span className="rs-report__platform">
                <img src="/landing/meta.webp" alt="" width={12} height={12} />
                Meta
              </span>
              <span className="rs-report__title">Daily report</span>
              <span className="rs-muted">Wed 9 Dec · figures 30 Nov to 6 Dec</span>
              <span className="rs-spacer" />
              <CaretUp size={9.45} />
            </div>
            <div className="rs-metrics">
              {(
                [
                  ['Spend', '€3,000'],
                  ['Leads', '600'],
                  ['CPC', '€0.25'],
                  ['Cost per lead', '€5.00'],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="rs-metric">
                  <span className="rs-muted">{label}</span>
                  <span className="rs-figure">{value}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="rs-alert">
        <img src="/brand/madison-icon.svg" alt="" width={14} height={14} className="rs-alert__mark" />
        <span className="rs-alert__text">
          Brand search spent 2.1× its usual today.
          <br />
          The pause I suggest waits for your yes.
        </span>
        <span className="rs-alert__button">Review the change</span>
      </div>
    </div>
  );
}

const FILES: [PixelIconName, string][] = [
  ['folder', 'apps/web/'],
  ['robot', 'apps/server/'],
  ['chart', 'apps/scheduler/'],
  ['sparkle', 'defaults/'],
  ['fileText', 'examples/'],
  ['appMac', 'AGENTS.md'],
  ['sticker', 'LICENSE'],
];

/** The repository, and the install in a terminal. */
function ServerScene() {
  return (
    <div className="rs-stage">
      <div className="rs-repo">
        <div className="rs-repo__head">
          <span className="rs-repo__owner">zernio-dev</span> / madison
        </div>
        <div className="rs-repo__files">
          {FILES.map(([icon, name]) => (
            <div key={name} className="rs-file">
              <PixelIcon name={icon} size={12.58} />
              {name}
            </div>
          ))}
        </div>
      </div>

      <div className="rs-terminal-wrap">
        <div className="rs-terminal">
          <div className="rs-terminal__bar">
            <span className="rs-dots rs-dots--dark">
              <span />
              <span />
              <span />
            </span>
            <span className="rs-tabs">
              <span className="rs-tab rs-tab--active">npx</span>
              <span className="rs-tab">curl</span>
              <span className="rs-tab">git clone</span>
            </span>
          </div>
          <div className="rs-terminal__output">
            <span>
              <span className="rs-terminal__prompt">$</span> {INSTALL_COMMAND}
            </span>
            {['Docker is running', 'App, agent and checks started', 'Madison is at localhost:3000'].map((line) => (
              <span key={line} className="rs-terminal__line">
                <PixelIcon name="check" size={9.45} />
                {line}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * "Two ways to run it": the cloud, the easiest, or self-hosted. Self-hosted has the one command and the code on GitHub in one
 * row, in line with the cloud card's button.
 */
export function RunIt() {
  return (
    <section id="run-it" className="run container framed" aria-labelledby="run-title">
      <div className="section-header">
        <p className="tag">Two ways to run it</p>
        <h2 id="run-title" className="section-header__title">
          In the cloud, or on your own server
        </h2>
        <p className="section-header__lead">
          The same agent either way. Log in with Zernio and use it in the cloud, or run the open-source code on your own machine.
        </p>
      </div>

      <div className="run__cards">
        <article className="run__card">
          <FitScene {...STAGE} className="run__stage">
            <BrowserScene />
          </FitScene>
          <div className="run__copy">
            <div className="run__heading">
              <div className="run__title-row">
                <h3 className="run__title">Cloud</h3>
                <span className="run__badge">Easiest</span>
              </div>
              <p className="run__lead">
                Log in with Zernio at {new URL(APP_URL).host}, with the account you have or a new one, connect Google Ads or Meta Ads from
                Madison, and add your own API key for Claude, OpenAI or Gemini. Nothing to install, and nothing to keep running.
              </p>
            </div>
            <div className="actions">
              <ZernioButton />
            </div>
          </div>
        </article>

        <article id="self-hosted" className="run__card">
          <FitScene {...STAGE} className="run__stage">
            <ServerScene />
          </FitScene>
          <div className="run__copy">
            <div className="run__heading">
              <h3 className="run__title">Self-hosted</h3>
              <p className="run__lead">
                Every part runs with Docker on your own machine. You bring a Zernio account and a key for your model (Claude, OpenAI or
                Gemini), or your own login for Claude or OpenAI, and your company&apos;s files stay with you.
              </p>
            </div>
            <div className="actions run__row">
              <InstallCommand />
              <a href={GITHUB_URL} className="link-btn run__source" aria-label="View the code on GitHub">
                <GithubMark />
                <span className="run__code">
                  View the code<span className="run__github"> on GitHub</span>
                </span>
              </a>
            </div>
          </div>
        </article>
      </div>
    </section>
  );
}
