import {
  ArrowElbowDownLeft,
  CalendarBlank,
  CaretRight,
  Check,
  CircleNotch,
  Clock,
  DotsThree,
  FolderPlus,
  Info,
  ListChecks,
  Microphone,
  Play,
  Plus,
  Trash,
  Wrench,
} from '@phosphor-icons/react/dist/ssr';
import { memo, useLayoutEffect, useRef, type ReactNode } from 'react';

import { COLORS, Dot, IconButton, figure, progress, reveal, typed } from '@/components/mocks/parts';

const CONVERSATIONS: [string, boolean?][] = [
  ['how many leads came from meta last week…'],
  ['what is the CPA in google ads'],
  ['Pause Low-CTR Ads'],
  ['Meta Spend by Country, Last 14'],
  ['Quick test'],
  ['Frequency check · 2 Dec', true],
  ['Brand Keyword Audit'],
  ['Search Terms Cleanup'],
  ['Google vs Meta Leads'],
  ['Weekly recap request'],
  ['Audience Overlap Check'],
  ['Weekly Creative Refresh', true],
  ['Keyword: city bike repair in …'],
  ['Keywords: bike shop terms in Ad…'],
];

const FREQUENCY: [string, number, number, boolean][] = [
  ['Red city bike, photo', 2.4, 253.04, true],
  ['Repair voucher, video', 2.3, 242.55, true],
  ['Family bike, photo', 2.1, 221.57, false],
  ['Test ride, video', 1.7, 179.37, false],
];

function SectionHead({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="c-section">
      <span className="c-t-section">{title}</span>
      <span className="m-spacer" />
      {children}
    </div>
  );
}

/** How long the Chat screen plays before the next tab, in seconds. */
export const CHAT_SECONDS = 12.5;

/** A step of Madison's work: it spins while it runs, from `start` to `end`, then shows a tick. */
function Step({ t, start, end, children }: { t: number; start: number; end: number; children: ReactNode }) {
  if (t < start) return null;
  return (
    <span className="c-step" style={reveal(t, start, 0.3)}>
      {t < end ? <CircleNotch size={9.93} className="c-spin" /> : <Check size={9.93} />}
      {children}
    </span>
  );
}

/** A paragraph that Madison writes as it streams. It shows nothing before `start`. */
function Stream({ t, start, text, strong = '' }: { t: number; start: number; text: string; strong?: string }) {
  if (t < start) return null;
  const shown = typed(strong + text, t, start, 110);
  return (
    <p className="c-t-answer">
      {strong ? <strong>{shown.slice(0, strong.length)}</strong> : null}
      {shown.slice(strong.length)}
    </p>
  );
}

const QUESTION = 'Is any ad getting tired this week?';
const FOLLOW_UP = 'Which ad would you swap in?';

/** When the follow-up is typed and sent, in seconds. */
const TYPE_AT = 5.8;
const SEND_AT = 7.0;

/**
 * Madison's chat (Figma: Madison / Chat). It plays a conversation: the question about tired ads, the steps, the answer
 * and its chart, then a follow-up that ends with a change staged for a person to approve. The messages scroll up as
 * they grow, as in the product.
 */
export const ChatMock = memo(function ChatMock({ t }: { t: number }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const box = boxRef.current;
    const list = listRef.current;
    if (!box || !list) return;
    const style = getComputedStyle(box);
    const room = box.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    list.style.transform = `translateY(${-Math.max(0, list.scrollHeight - room)}px)`;
  });

  const bars = (index: number) => progress(t, 3.0 + index * 0.12, 0.7);
  const draft = t >= TYPE_AT && t < SEND_AT ? typed(FOLLOW_UP, t, TYPE_AT, 30) : '';

  return (
    <div className="m-screen c-chat">
      <aside className="c-sidebar">
        <SectionHead title="Conversations">
          <IconButton>
            <Trash size={8.51} />
          </IconButton>
          <IconButton>
            <FolderPlus size={8.51} />
          </IconButton>
        </SectionHead>
        <div className="c-list">
          <span className="c-new">
            <Plus size={11.35} />
            New chat
          </span>
          {CONVERSATIONS.map(([title, scheduled]) => (
            <span key={title} className={`c-item${title === 'Weekly Creative Refresh' ? ' c-item--active' : ''}`}>
              {scheduled ? <CalendarBlank size={9.93} /> : null}
              <span className="c-item__title">{title}</span>
            </span>
          ))}
        </div>
        <span className="m-spacer" />
        <SectionHead title="Routines">
          <IconButton>
            <FolderPlus size={8.51} />
          </IconButton>
          <IconButton>
            <Trash size={8.51} />
          </IconButton>
        </SectionHead>
        <div className="c-list">
          <span className="c-new">
            <Plus size={11.35} />
            New routine
          </span>
          {['Weekly Creative Refresh', 'Frequency check'].map((title) => (
            <span key={title} className="c-routine">
              <CaretRight size={9.93} />
              <span className="c-item__title">{title}</span>
              <IconButton>
                <Clock size={8.51} />
              </IconButton>
              <IconButton>
                <Play size={8.51} />
              </IconButton>
            </span>
          ))}
        </div>
      </aside>

      <div className="c-main">
        <div ref={boxRef} className="c-messages">
          <div ref={listRef} className="c-messages__list">
            <div className="c-user" style={reveal(t, 0.2)}>
              <span className="c-bubble">{QUESTION}</span>
            </div>
            {t >= 0.7 ? (
              <div className="c-steps">
                <Step t={t} start={0.7} end={1.5}>
                  Read Meta Ads: frequency by ad, last 7 days
                </Step>
                <Step t={t} start={1.3} end={2.0}>
                  Compared with the 2.5 limit
                </Step>
              </div>
            ) : null}
            <Stream t={t} start={2.1} text="No ad hit the 2.5 frequency limit this week." />

            {t >= 2.8 ? (
              <div className="c-chart" style={reveal(t, 2.8)}>
                <div className="c-chart__head">
                  <span className="c-t-chart-title">Frequency by ad</span>
                  <Info size={10.7} className="m-c-muted" />
                  <span className="m-spacer" />
                  <IconButton>
                    <DotsThree size={8.02} weight="bold" />
                  </IconButton>
                </div>
                <div className="c-chart__bars">
                  {FREQUENCY.map(([ad, value, width, close], index) => (
                    <div key={ad} className="c-chart__row">
                      <span className="c-t-chart" style={{ width: 127.68 }}>
                        {ad}
                      </span>
                      <span className="m-row m-grow">
                        <span className="c-bar" style={{ width: width * bars(index), background: close ? COLORS.warning : COLORS.info }} />
                      </span>
                      <span className={`c-t-chart c-t-chart--value${close ? ' c-t-chart--strong' : ''}`}>
                        {figure(value, bars(index), { decimals: 2 })}
                      </span>
                    </div>
                  ))}
                  <span className="c-limit" style={{ opacity: progress(t, 3.6, 0.4) }} />
                </div>
                <div className="c-legend">
                  <span>
                    <Dot color={COLORS.warning} size={5} />
                    Close to limit
                  </span>
                  <span>
                    <Dot color={COLORS.info} size={5} />
                    Healthy
                  </span>
                  <span>
                    <span className="c-limit c-limit--legend" />
                    Limit 2.5
                  </span>
                </div>
              </div>
            ) : null}

            <Stream
              t={t}
              start={4.0}
              strong="Watch “Spring sale, Germany”."
              text=" Two of its ads, Red city bike and Repair voucher, are close to the limit."
            />
            <Stream t={t} start={5.0} text="I can stage a fresh ad from the same set for you to approve." />

            {t >= SEND_AT ? (
              <div className="c-user" style={reveal(t, SEND_AT)}>
                <span className="c-bubble">{FOLLOW_UP}</span>
              </div>
            ) : null}
            {t >= 7.4 ? (
              <div className="c-steps">
                <Step t={t} start={7.4} end={8.2}>
                  Read the ads of “Spring sale, Germany”, last 14 days
                </Step>
              </div>
            ) : null}
            <Stream
              t={t}
              start={8.3}
              strong="Blue city bike, photo."
              text=" Its frequency is 1.2 and it has the best click rate of the set, 2%. I staged the swap: it waits for your yes."
            />
            {t >= 9.6 ? (
              <div className="c-staged" style={reveal(t, 9.6)}>
                <div className="c-staged__head">
                  <span className="c-t-chart-title">Staged change</span>
                  <span className="c-staged__state">
                    <Dot color={COLORS.ok} size={5} />
                    Waiting for your yes
                  </span>
                </div>
                <div className="c-staged__row">
                  <span className="c-staged__verb">Pause</span>
                  <span>Red city bike, photo</span>
                  <span className="m-spacer" />
                  <span className="c-t-chart">frequency 2.40</span>
                </div>
                <div className="c-staged__row">
                  <span className="c-staged__verb">Turn on</span>
                  <span>Blue city bike, photo</span>
                  <span className="m-spacer" />
                  <span className="c-t-chart">frequency 1.20</span>
                </div>
                <div className="c-staged__actions" style={reveal(t, 10.1)}>
                  <span className="c-staged__approve">Confirm 2 changes</span>
                  <span className="c-staged__decline">Discard 2</span>
                </div>
              </div>
            ) : null}
          </div>
        </div>

        <div className="c-composer-area">
          <div className="c-composer">
            {draft ? (
              <span className="c-t-draft">
                {draft}
                <span className="c-caret" />
              </span>
            ) : (
              <span className="c-t-placeholder">/ for skills, @ for products, alerts, assets…</span>
            )}
            <div className="c-composer__actions">
              <IconButton>
                <Plus size={8.51} />
              </IconButton>
              <span className="c-action">
                <ListChecks size={8.51} />
                Plan
              </span>
              <span className="c-action">
                <ArrowElbowDownLeft size={8.51} />
                Follow up
              </span>
              <span className="c-action">
                <Wrench size={8.51} />
                Tools
              </span>
              <span className="c-t-meta">Opus 5.5</span>
              <span className="c-t-meta c-mcps">
                <Dot color={COLORS.ok} size={4.26} />
                1/1 MCPs
              </span>
              <span className="m-spacer" />
              <IconButton>
                <Microphone size={8.51} />
              </IconButton>
              <span className="c-send">
                <ArrowElbowDownLeft size={8.51} />
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});
