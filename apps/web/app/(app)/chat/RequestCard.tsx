'use client';

import { type ReactNode, useState } from 'react';
import { whoIs } from '@madison/core/madison/owner-identity';
import { Check, ListChecks } from '@/components/ui/icons';
import type { LucideIcon } from '@/components/ui/icons';
import { MessageCircleQuestion, PencilLine, ShieldQuestion } from '@/components/shell/madison-icons';
import type { ChatQuestion, ChatRequest, ChatResolution } from '@madison/core/madison';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ownValue } from '@/libs/utils/own-value';
import { actionCall } from './action-words';
import { useAccess } from '../access';
import { ActionRequest, ActionTitle } from './ActionRequest';
import { ShownText } from './ShownText';
import { ArgumentList, toolPreview } from './ToolCall';
import { describeTool, toolArguments, toolLabel } from './tool-names';
import type { RequestOutcome } from './transcript';

export type Respond = (resolution: ChatResolution) => void;
export type PlanRequest = Extract<ChatRequest, { kind: 'plan' }>;

const HEADER = 'flex items-center gap-2 bg-muted/60 px-3 py-1.5 text-xs font-medium text-muted-foreground';
const FIELD = 'w-full rounded-md border border-border bg-card px-2.5 py-1.5 text-xs text-foreground';
/** Plain, all of it: markdown leaves out comments, addresses and pictures, and the person answers for the whole text. */
const PLAIN = 'whitespace-pre-wrap break-words';
const ACTION = 'h-8 text-xs';
const PRIMARY = `${ACTION} bg-foreground text-background hover:bg-foreground/90`;

/** Several labels of a multi-select question travel as one string joined with ", ", which is what Claude reads back. */
function answerOf({ picked, other }: { picked: string[]; other: string }): string {
  return [...picked, other.trim()].filter(Boolean).join(', ');
}

const OPTION = 'flex w-full items-start gap-3 px-3.5 py-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50';
const OPTION_CHOSEN = 'bg-foreground/[0.05]';
const OPTION_IDLE = 'hover:bg-accent';

function Mark({ chosen, multiple }: { chosen: boolean; multiple: boolean }) {
  const shape = multiple ? 'rounded-[4px]' : 'rounded-full';
  const fill = chosen ? 'border-foreground bg-foreground text-background' : 'border-muted-foreground/40 bg-card';
  return (
    <span aria-hidden className={`mt-0.5 flex size-4 shrink-0 items-center justify-center border ${shape} ${fill}`}>
      {chosen && multiple ? <Check className="size-3" strokeWidth={3} /> : null}
      {chosen && !multiple ? <span className="size-1.5 rounded-full bg-background" /> : null}
    </span>
  );
}

function QuestionField({
  question,
  labelled,
  picked,
  other,
  disabled,
  onPicked,
  onOther,
  onEnter,
}: {
  question: ChatQuestion;
  /** Shows the question's header above it; off when the stepper already names it. */
  labelled: boolean;
  picked: string[];
  other: string;
  disabled: boolean;
  onPicked: (labels: string[]) => void;
  onOther: (value: string) => void;
  onEnter: () => void;
}) {
  const toggle = (label: string) => {
    if (!question.multiSelect) return onPicked(picked.includes(label) ? [] : [label]);
    onPicked(picked.includes(label) ? picked.filter((one) => one !== label) : [...picked, label]);
  };
  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="space-y-1">
        {labelled && question.header ? (
          <span className="block text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            <ShownText text={question.header} />
          </span>
        ) : null}
        <span className={`${PLAIN} block text-[15px] font-medium leading-snug text-foreground`}>
          <ShownText text={question.question} />
        </span>
      </legend>
      <div className="divide-y divide-border overflow-hidden rounded-md border border-border bg-card">
        {question.options.map((option) => {
          const chosen = picked.includes(option.label);
          return (
            <button
              key={option.label}
              type="button"
              aria-pressed={chosen}
              onClick={() => toggle(option.label)}
              className={`${OPTION} ${chosen ? OPTION_CHOSEN : OPTION_IDLE}`}
            >
              <Mark chosen={chosen} multiple={question.multiSelect} />
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className={`${PLAIN} block text-sm font-medium text-foreground`}>
                  <ShownText text={option.label} />
                </span>
                {option.description ? (
                  <span className={`${PLAIN} block text-xs leading-relaxed text-muted-foreground`}>
                    <ShownText text={option.description} />
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
        <label className={`${OPTION} cursor-text items-center ${other.trim() ? OPTION_CHOSEN : OPTION_IDLE}`}>
          <PencilLine aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <input
            aria-label={`Other answer to: ${question.question}`}
            placeholder={question.multiSelect ? 'Add another answer…' : 'Something else…'}
            value={other}
            onChange={(event) => {
              onOther(event.target.value);
              if (!question.multiSelect && event.target.value) onPicked([]);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                onEnter();
              }
            }}
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
      </div>
    </fieldset>
  );
}

/** Where a run of questions stands: a segment per question, its position, then each question's header, the current one marked. */
function QuestionSteps({ questions, step, answered }: { questions: ChatQuestion[]; step: number; answered: (index: number) => boolean }) {
  const tone = (index: number) => (index === step ? 'bg-foreground/40' : answered(index) ? 'bg-foreground' : 'bg-muted');
  return (
    <div className="space-y-2">
      <div aria-hidden className="flex gap-1">
        {questions.map((question, index) => (
          <span key={question.question} className={`h-1 flex-1 rounded-full ${tone(index)}`} />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <span className="font-medium text-foreground">
          Question {step + 1} of {questions.length}
        </span>
        {questions.map((question, index) => (
          <span
            key={question.question}
            aria-current={index === step ? 'step' : undefined}
            className={`flex items-center gap-1 ${index === step ? 'font-medium text-foreground' : ''}`}
          >
            {answered(index) && index !== step ? <Check className="size-3" /> : null}
            {question.header ? <ShownText text={question.header} /> : index + 1}
          </span>
        ))}
      </div>
    </div>
  );
}

/** One question at a time: a single-select pick moves on to the next, and going back keeps what was answered. */
function QuestionForm({
  request,
  pending,
  onRespond,
}: {
  request: Extract<ChatRequest, { kind: 'question' }>;
  pending: boolean;
  onRespond: Respond;
}) {
  const [step, setStep] = useState(0);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const { questions } = request;
  const answers = Object.fromEntries(
    questions.map(({ question }) => [
      question,
      answerOf({ picked: ownValue(picked, question) ?? [], other: ownValue(other, question) ?? '' }),
    ]),
  );
  const answered = (index: number) => Boolean(answers[questions[index].question]);
  const current = questions[step];
  const last = step === questions.length - 1;
  const several = questions.length > 1;
  const complete = Object.values(answers).every(Boolean);
  const submit = () => onRespond({ kind: 'question', answers });
  const advance = () => {
    if (pending) return;
    if (!last && current) return answered(step) ? setStep(step + 1) : undefined;
    if (complete) submit();
  };
  return (
    <>
      <div className="space-y-4 px-4 pb-4">
        {several ? <QuestionSteps questions={questions} step={step} answered={answered} /> : null}
        {current ? (
          <QuestionField
            key={current.question}
            question={current}
            labelled={!several}
            picked={ownValue(picked, current.question) ?? []}
            other={ownValue(other, current.question) ?? ''}
            disabled={pending}
            onPicked={(labels) => {
              setPicked({ ...picked, [current.question]: labels });
              if (current.multiSelect || labels.length === 0) return;
              setOther({ ...other, [current.question]: '' });
              if (!last) setStep(step + 1);
            }}
            onOther={(value) => setOther({ ...other, [current.question]: value })}
            onEnter={advance}
          />
        ) : null}
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-border bg-muted/30 px-4 py-2.5">
        {several && step > 0 ? (
          <Button size="sm" variant="ghost" className={`${ACTION} mr-auto`} disabled={pending} onClick={() => setStep(step - 1)}>
            Back
          </Button>
        ) : null}
        {last || !current ? (
          <Button size="sm" className={PRIMARY} disabled={pending || !complete} onClick={submit}>
            {pending ? 'Sending…' : 'Answer'}
          </Button>
        ) : (
          <Button size="sm" className={PRIMARY} disabled={pending || !answered(step)} onClick={advance}>
            Next
          </Button>
        )}
      </div>
    </>
  );
}

/** The questions with their options, for a person who cannot answer them. */
function QuestionText({ request }: { request: Extract<ChatRequest, { kind: 'question' }> }) {
  return (
    <div className="space-y-4 px-4 pb-4">
      {request.questions.map(({ question, options }) => (
        <div key={question} className="space-y-1.5">
          <p className={`${PLAIN} text-[15px] font-medium leading-snug text-foreground`}>
            <ShownText text={question} />
          </p>
          <ul className="list-disc space-y-0.5 pl-5 text-sm text-foreground">
            {options.map(({ label }) => (
              <li key={label} className={PLAIN}>
                <ShownText text={label} />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** The fields that the view of a tool shows; the card lists every other one under it. */
const IN_VIEW: Record<string, string[]> = {
  Bash: ['command', 'description'],
  Edit: ['old_string', 'new_string', 'file_path'],
  Write: ['content', 'file_path'],
  NotebookEdit: ['new_source'],
};

function PermissionInput({ toolName, input }: { toolName: string; input: Record<string, unknown> }) {
  const preview = toolPreview({ name: toolName, input, exact: true });
  const call = { name: toolName, input };
  if (!preview && describeTool(call).server)
    return (
      <div className="rounded-md border border-border bg-muted/30 p-2.5">
        <ArgumentList values={toolArguments(call)} exact />
      </div>
    );
  if (!preview)
    return (
      <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/30 p-2.5 text-[11px] text-foreground">
        <ShownText text={JSON.stringify(input, null, 2)} />
      </pre>
    );
  const subject = toolName === 'Bash' ? input.description : input.file_path;
  const rest = Object.entries(input).filter(
    ([key, value]) => !(IN_VIEW[toolName]?.includes(key) && (typeof value === 'string' || value === undefined)),
  );
  return (
    <div className="space-y-1.5 rounded-md border border-border bg-muted/30 p-2.5">
      {typeof subject === 'string' && subject ? (
        <p className={`${PLAIN} text-xs font-medium text-muted-foreground`}>
          <ShownText text={subject} />
        </p>
      ) : null}
      {preview}
      {rest.length > 0 ? <ArgumentList values={Object.fromEntries(rest)} exact /> : null}
    </div>
  );
}

function ToolName({ name, input }: { name: string; input: Record<string, unknown> }) {
  const mcp = describeTool({ name, input }).server !== null;
  return (
    <span className={mcp ? 'font-medium' : 'font-mono font-medium'}>
      <ShownText text={toolLabel({ name, input })} />
    </span>
  );
}

function PermissionForm({
  request,
  askedBy,
  pending,
  onRespond,
}: {
  request: Extract<ChatRequest, { kind: 'permission' }>;
  askedBy: string | null;
  pending: boolean;
  onRespond: Respond;
}) {
  const [reason, setReason] = useState('');
  const { canChat } = useAccess();
  const action = actionCall({ name: request.toolName, input: request.input });
  return (
    <div className="space-y-2">
      {action ? (
        <ActionRequest call={action} askedBy={askedBy} />
      ) : (
        <>
          <p className="text-sm text-foreground">
            Madison wants to use <ToolName name={request.toolName} input={request.input} />
          </p>
          <PermissionInput toolName={request.toolName} input={request.input} />
        </>
      )}
      {canChat ? (
        <>
          <input
            aria-label="Reason for denying"
            placeholder="Reason, if you deny (Madison reads it)…"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            disabled={pending}
            className={FIELD}
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              className={PRIMARY}
              disabled={pending}
              onClick={() => onRespond({ kind: 'permission', decision: 'allow', shownInput: request.input })}
            >
              Allow
            </Button>
            <Button
              size="sm"
              variant="outline"
              className={ACTION}
              disabled={pending}
              onClick={() => onRespond({ kind: 'permission', decision: 'deny', ...(reason.trim() ? { message: reason.trim() } : {}) })}
            >
              Deny
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}

function PlanDocument({ plan }: { plan: string }) {
  return (
    <div className={`${PLAIN} bg-card px-5 py-4 text-sm text-foreground`}>
      <ShownText text={plan} />
    </div>
  );
}

/** The plan to read first, its actions pinned under it while a long plan scrolls by; asking for changes opens the box for what should change. */
export function PlanForm({ request, pending, onRespond }: { request: PlanRequest; pending: boolean; onRespond: Respond }) {
  const [revising, setRevising] = useState(false);
  const [feedback, setFeedback] = useState('');
  const { canChat } = useAccess();
  return (
    <div className="bg-card">
      {request.plan ? (
        <PlanDocument plan={request.plan} />
      ) : (
        <p className="px-5 py-4 text-sm text-foreground">Madison wants to leave plan mode. The plan is in its messages above.</p>
      )}
      {canChat ? (
        <div className="sticky bottom-0 rounded-b-md border-t border-border bg-card/95 px-4 py-2.5 backdrop-blur">
          {revising ? (
            <div className="space-y-2">
              <Textarea
                aria-label="Feedback on the plan"
                placeholder="What should change…"
                value={feedback}
                onChange={(event) => setFeedback(event.target.value)}
                disabled={pending}
                autoFocus
                className="min-h-[64px] bg-card text-xs"
              />
              <div className="flex gap-2">
                <Button
                  size="sm"
                  className={PRIMARY}
                  disabled={pending || !feedback.trim()}
                  onClick={() => onRespond({ kind: 'plan', decision: 'reject', feedback: feedback.trim() })}
                >
                  {pending ? 'Sending…' : 'Send feedback'}
                </Button>
                <Button size="sm" variant="outline" className={ACTION} disabled={pending} onClick={() => setRevising(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex gap-2">
              <Button size="sm" className={PRIMARY} disabled={pending} onClick={() => onRespond({ kind: 'plan', decision: 'approve' })}>
                Approve plan
              </Button>
              <Button size="sm" variant="outline" className={ACTION} disabled={pending} onClick={() => setRevising(true)}>
                Request changes
              </Button>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** A settled plan as one line; the plan opens below it at full size. */
function SettledPlan({ plan }: { plan: string }) {
  const [shown, setShown] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-expanded={shown}
        onClick={() => setShown(!shown)}
        className="ml-auto shrink-0 text-[11px] font-medium hover:text-foreground"
      >
        {shown ? 'Hide plan' : 'Show plan'}
      </button>
      {shown ? (
        <div className="order-last mt-1.5 basis-full overflow-clip rounded-md border border-border">
          <PlanDocument plan={plan} />
        </div>
      ) : null}
    </>
  );
}

const TITLES: Record<ChatRequest['kind'], string> = {
  question: 'Madison has a question',
  permission: 'Permission needed',
  plan: 'Plan ready for review',
};
const ICONS: Record<ChatRequest['kind'], LucideIcon> = { question: MessageCircleQuestion, permission: ShieldQuestion, plan: ListChecks };

const CANCELLED: Record<string, string> = {
  interrupted: 'the turn was interrupted',
  closed: 'the chat was closed',
  aborted: 'the turn was aborted',
  restart: 'Madison restarted',
  expired: 'nobody answered in time',
};

function describeOutcome({ request, outcome }: { request: ChatRequest; outcome: RequestOutcome }): ReactNode {
  if (outcome.resolution.cancelled === true)
    return `Cancelled: ${ownValue(CANCELLED, String(outcome.resolution.reason)) ?? 'nobody answered'}`;
  const by = outcome.resolvedBy ? ` by ${whoIs(outcome.resolvedBy)}` : ' when the turn was interrupted';
  if (request.kind === 'question') {
    const answers = Object.values((outcome.resolution.answers ?? {}) as Record<string, string>).join(' · ');
    return answers ? `Answered${by}: ${answers}` : `Closed${by}`;
  }
  const decision = String(outcome.resolution.decision ?? 'closed');
  const verdict = { allow: 'Allowed', deny: 'Denied', approve: 'Approved', reject: 'Rejected' }[decision] ?? 'Closed';
  if (request.kind !== 'permission') return `${verdict} plan${by}`;
  const action = actionCall({ name: request.toolName, input: request.input });
  if (action)
    return (
      <>
        {`${verdict}${by}: `}
        <ActionTitle call={action} />
      </>
    );
  return `${verdict} ${toolLabel({ name: request.toolName, input: request.input })}${by}`;
}

export function RequestCard({
  request,
  askedBy,
  outcome,
  pending,
  onRespond,
}: {
  request: ChatRequest;
  /** Whose words Madison follows: her changes are made in the name of that person. */
  askedBy: string | null;
  outcome: RequestOutcome | null;
  pending: boolean;
  onRespond: Respond;
}) {
  const Icon = ICONS[request.kind];
  const { canChat } = useAccess();
  if (outcome) {
    return (
      <div className="not-prose rounded-md border border-border bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-2">
          <Icon className="size-3.5 shrink-0" />
          <span>{describeOutcome({ request, outcome })}</span>
          {request.kind === 'plan' && request.plan ? <SettledPlan plan={request.plan} /> : null}
        </div>
      </div>
    );
  }
  if (request.kind === 'question') {
    return (
      <section
        aria-label={TITLES.question}
        className="not-prose w-full overflow-clip rounded-lg border border-border bg-card text-sm shadow-sm"
      >
        <p className="flex items-center gap-2 px-4 pb-3 pt-3.5 text-xs font-medium text-muted-foreground">
          <span className="flex size-5 items-center justify-center rounded-full bg-foreground/10 text-foreground">
            <Icon className="size-3" />
          </span>
          {TITLES.question}
        </p>
        {canChat ? <QuestionForm request={request} pending={pending} onRespond={onRespond} /> : <QuestionText request={request} />}
      </section>
    );
  }
  const card = (
    // Clipped, not hidden: a hidden overflow would make the card the scroller and unpin the plan's sticky actions.
    <section
      aria-label={TITLES[request.kind]}
      className={`not-prose w-full overflow-clip rounded-md border border-l-2 border-border border-l-foreground/50 text-sm ${request.kind === 'plan' ? 'xl:hidden' : ''}`}
    >
      <p className={HEADER}>
        <Icon className="size-3.5 shrink-0 text-foreground" />
        {TITLES[request.kind]}
      </p>
      {request.kind === 'plan' ? (
        <PlanForm request={request} pending={pending} onRespond={onRespond} />
      ) : (
        <div className="bg-card p-3">
          <PermissionForm request={request} askedBy={askedBy} pending={pending} onRespond={onRespond} />
        </div>
      )}
    </section>
  );
  if (request.kind !== 'plan') return card;
  // The plan is reviewed in the Changes panel, which only shows from xl up; below it the card stays in the thread.
  return (
    <>
      <p className="not-prose hidden items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground xl:flex">
        <Icon className="size-3.5 shrink-0" />
        Plan ready for review in Changes
      </p>
      {card}
    </>
  );
}
