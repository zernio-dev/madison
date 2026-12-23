'use client';

import type { ComponentProps, ReactNode } from 'react';

import { BRAIN_SECONDS, BrainMock } from '@/components/mocks/BrainMock';
import { CHAT_SECONDS, ChatMock } from '@/components/mocks/ChatMock';
import { TRACK_SECONDS, TrackMock } from '@/components/mocks/TrackMock';
import { PixelIcon, type PixelIconName } from '@/components/PixelIcon';
import { ProductShot } from '@/components/ProductShot';
import { useSlides } from '@/components/useSlides';

type Slide = {
  id: string;
  tab: string;
  icon: PixelIconName;
  title: string;
  lead: string;
  points: { title: string; text: string }[];
  /** How long the screen plays, in seconds; then the next tab opens. */
  seconds: number;
  /** How the screen sits in the dark box (see ProductShot). */
  framing: ComponentProps<typeof ProductShot>['framing'];
  /** The screen at `t` seconds of its play (Infinity: at its end). */
  screen: (t: number) => ReactNode;
};

const SLIDES: Slide[] = [
  {
    id: 'track',
    tab: 'Track',
    icon: 'chart',
    title: 'It never stops watching',
    lead: 'Checks every hour, day and week on your Google Ads and Meta Ads accounts. Only what needs a person reaches you.',
    points: [
      { title: 'Hourly, daily and weekly checks', text: 'Delivery, spend, cost per click, conversions, budgets and keywords.' },
      { title: 'Daily briefs and weekly reviews', text: 'Or any request you want repeated on a schedule.' },
      { title: 'Problems by severity', text: 'Critical, warning and info, so you know where to start.' },
    ],
    seconds: TRACK_SECONDS,
    framing: { top: 40 },
    screen: (t) => <TrackMock t={t} />,
  },
  {
    id: 'chat',
    tab: 'Chat',
    icon: 'message-text',
    title: 'Ask your ads anything',
    lead: 'Ask in plain words. Madison reads live account data and shows its work.',
    points: [
      { title: 'Live account data', text: 'Answers come from your accounts, not from a stale export.' },
      { title: 'Shows its work', text: 'The table and the numbers behind every answer.' },
      { title: 'Audits and research', text: 'Accounts, keywords, landing pages, tracking and competitors.' },
    ],
    // The conversations column (185px of the screen) is left out: the screen bleeds out on the left.
    seconds: CHAT_SECONDS,
    framing: { top: 40, left: -185.1 },
    screen: (t) => <ChatMock t={t} />,
  },
  {
    id: 'brain',
    tab: 'Brain',
    icon: 'book-open',
    title: 'It learns your company',
    lead: 'Your goals, brand and lessons live in plain files and shape every answer.',
    points: [
      { title: 'Always loaded', text: 'The main page of your brain: your company, ad accounts and house rules.' },
      { title: 'Copy and briefs', text: 'Google and Meta ad texts, and briefs for creatives.' },
      { title: 'Stays yours', text: 'Plain files that you can export at any time.' },
    ],
    seconds: BRAIN_SECONDS,
    framing: { top: 69 },
    screen: (t) => <BrainMock t={t} />,
  },
];

const DURATIONS = SLIDES.map((slide) => slide.seconds);

/**
 * "What it does": three tabs (Track, Chat, Brain). The screen of the open tab plays from a clock; when it ends, the next
 * tab opens and plays, also with the mouse over the section. A click opens a tab and plays it from the start. The clock is
 * useSlides.
 */
export function Features() {
  const { ref, active, open, time, played } = useSlides<HTMLElement>(DURATIONS);

  return (
    <section id="what-it-does" ref={ref} className="features container">
      <div className="features__header framed">
        <div className="section-header">
          <p className="tag">What it does</p>
          <h2 className="section-header__title">It watches, answers and learns</h2>
          <p className="section-header__lead">
            Madison does the daily work on your Google Ads and Meta Ads accounts, and brings you only what needs a decision.
          </p>
        </div>
      </div>

      <div className="features__tabs framed" role="tablist" aria-label="What Madison does">
        {SLIDES.map((slide, index) => (
          <button
            key={slide.id}
            id={`tab-${slide.id}`}
            type="button"
            role="tab"
            aria-selected={index === active}
            aria-controls={`panel-${slide.id}`}
            tabIndex={index === active ? 0 : -1}
            className="features__tab"
            onClick={() => open(index)}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
              const next = (index + (event.key === 'ArrowRight' ? 1 : SLIDES.length - 1)) % SLIDES.length;
              open(next);
              document.getElementById(`tab-${SLIDES[next]?.id}`)?.focus();
            }}
          >
            <PixelIcon name={slide.icon} size={16} />
            {slide.tab}
            {/* The line fills while the screen plays; with reduced motion it is full at once. */}
            {index === active && (
              <span
                className="features__line"
                aria-hidden="true"
                style={{ transform: `scaleX(${time(index) === Infinity ? 1 : played})` }}
              />
            )}
          </button>
        ))}
      </div>

      <div className="features__stage framed">
        {SLIDES.map((slide, index) => (
          <div
            key={slide.id}
            id={`panel-${slide.id}`}
            role="tabpanel"
            aria-labelledby={`tab-${slide.id}`}
            className="feature"
            data-active={index === active ? '' : undefined}
            inert={index !== active}
          >
            <div className="feature__text">
              <div className="feature__intro">
                <h3 className="feature__title">{slide.title}</h3>
                <p className="feature__lead">{slide.lead}</p>
              </div>
              <ul className="feature__points">
                {slide.points.map((point) => (
                  <li key={point.title} className="feature__point">
                    <span className="feature__point-title">{point.title}</span>
                    <span className="feature__point-text">{point.text}</span>
                  </li>
                ))}
              </ul>
            </div>
            <ProductShot framing={slide.framing}>{slide.screen(time(index))}</ProductShot>
          </div>
        ))}
      </div>
    </section>
  );
}
