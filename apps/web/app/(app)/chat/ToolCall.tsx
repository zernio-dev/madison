'use client';

import { useState, type ReactNode } from 'react';
import type { BundledLanguage } from 'shiki';
import type { LucideIcon } from '@/components/ui/icons';
import { Bot, Check, ChevronDown, Circle, CircleCheck, FileText, Globe, Loader2, Plug, Search, Sparkles } from '@/components/ui/icons';
import { FilePen, ListTodo, ShieldQuestion, SquareTerminal, Wrench } from '@/components/shell/madison-icons';
import type { ChatContentBlock } from '@madison/core/madison';
import { CodeBlock } from '@/components/ai-elements/code-block';
import { MessageResponse } from '@/components/ai-elements/message';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ErrorMark } from '@/components/ui/marks';
import { RuleProposalCard } from '../rules/RuleProposalCard';
import { MadisonChart } from './MadisonChart';
import { cellText, isPrimitive, RowsTable, type Row } from './RowsTable';
import { ReportArtifactCard, useReports } from './ReportArtifact';
import { ShownText } from './ShownText';
import { CHART_TOOL, describeTool, publishedReport, REPORT_TOOL, RULE_TOOL, toolArguments, toolLabel } from './tool-names';
import type { PermissionStates, Transcript } from './transcript';

type ToolUse = Extract<ChatContentBlock, { type: 'tool_use' }>;
type ToolResult = Transcript['toolResults'][string] | undefined;
type Status = 'running' | 'waiting' | 'done' | 'failed' | 'denied';

const PRE = 'max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono text-xs';
const LANGUAGES: Record<string, BundledLanguage> = {
  ts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  jsx: 'jsx',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  md: 'markdown',
  py: 'python',
  sh: 'bash',
  sql: 'sql',
  yml: 'yaml',
  yaml: 'yaml',
  css: 'css',
  html: 'html',
  toml: 'toml',
};

const str = (value: unknown): string => (typeof value === 'string' ? value : '');
function statusOf({ result, permission }: { result: ToolResult; permission: PermissionStates[string] | undefined }): Status {
  if (!result) return permission === 'waiting' ? 'waiting' : 'running';
  if (!result.isError) return 'done';
  return permission === 'denied' ? 'denied' : 'failed';
}
const languageOf = (path: string): BundledLanguage | undefined => LANGUAGES[path.split('.').pop()?.toLowerCase() ?? ''];

const STATUS: Record<Status, { label: string; icon: ReactNode }> = {
  running: { label: 'Running', icon: <Loader2 className="size-3.5 animate-spin text-muted-foreground" /> },
  waiting: { label: 'Waiting for approval', icon: <ShieldQuestion className="size-3.5 text-muted-foreground" /> },
  done: { label: 'Completed', icon: <Check className="size-3.5 text-foreground" /> },
  failed: { label: 'Failed', icon: <ErrorMark className="mr-0 size-3.5" /> },
  denied: { label: 'Denied', icon: <ErrorMark className="mr-0 size-3.5" /> },
};
/** Shown as words, not just an icon: the card is closed and the permission card below holds the details. */
const SPOKEN: ReadonlySet<Status> = new Set(['waiting', 'denied']);

/** A tool step: one muted line that toggles the body, open while it runs or after it fails, closed while it waits for approval. */
function Step({
  icon: Icon,
  title,
  tag,
  status,
  children,
}: {
  icon: LucideIcon;
  title: string;
  tag?: string;
  status: Status;
  children: ReactNode;
}) {
  const [open, setOpen] = useState<boolean | null>(null);
  return (
    <Collapsible open={open ?? (status === 'running' || status === 'failed')} onOpenChange={setOpen} className="group not-prose w-full">
      <CollapsibleTrigger className="flex w-full items-center gap-2 py-1 text-left text-xs text-muted-foreground hover:text-foreground">
        <Icon className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{title}</span>
        {tag ? <span className="rounded-sm bg-foreground/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wide">{tag}</span> : null}
        {STATUS[status].icon}
        <span className={SPOKEN.has(status) ? 'shrink-0' : 'sr-only'}>{STATUS[status].label}</span>
        <ChevronDown className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="mb-1 ml-1.5 space-y-2 border-l border-border py-1 pl-3.5 text-foreground">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

function Output({ result, markdown = false }: { result: ToolResult; markdown?: boolean }) {
  if (!result?.content) return null;
  if (result.isError)
    return (
      <p className="text-xs text-foreground">
        <ErrorMark />
        {result.content}
      </p>
    );
  if (markdown)
    return (
      <div className="max-h-80 overflow-auto text-xs">
        <MessageResponse>{result.content}</MessageResponse>
      </div>
    );
  return <pre className={`${PRE} text-muted-foreground`}>{result.content}</pre>;
}

function CommandLine({ command }: { command: string }) {
  return (
    <pre className={`${PRE} text-foreground`}>
      <span className="select-none text-muted-foreground">$ </span>
      <ShownText text={command} />
    </pre>
  );
}

/** A text with no colours: every line in the box, and the signs that do not show as their codes. */
function PlainText({ text, fileStart, label }: { text: string; fileStart?: boolean; label?: string }) {
  return (
    <pre className={PRE} aria-label={label}>
      <ShownText text={text} fileStart={fileStart} />
    </pre>
  );
}

type Exact = { exact: boolean };

function Diff({ oldText, newText, path, exact }: { oldText: string; newText: string; path: string } & Exact) {
  const lines = [...oldText.split('\n').map((line) => `-${line}`), ...newText.split('\n').map((line) => `+${line}`)];
  if (exact) return <PlainText text={lines.join('\n')} label={`Changes to ${path}`} />;
  return <CodeBlock code={lines.join('\n')} language="diff" className="max-h-80 overflow-auto text-xs" aria-label={`Changes to ${path}`} />;
}

function FileContent({ content, path, exact }: { content: string; path: string } & Exact) {
  const language = languageOf(path);
  if (exact || !language) return <PlainText text={content} fileStart />;
  return <CodeBlock code={content} language={language} className="max-h-80 overflow-auto text-xs" />;
}

const filePath = (input: Record<string, unknown>) => str(input.file_path) || str(input.notebook_path) || str(input.path);

/**
 * What a tool is about to do, for the steps that have a better view than their raw input. Null means show the JSON. `exact`: a person
 * allows it from this view, so it has no colours and leaves nothing out.
 */
export function toolPreview({ name, input, exact = false }: { name: string; input: Record<string, unknown>; exact?: boolean }): ReactNode {
  if (name === 'Bash') return <CommandLine command={str(input.command)} />;
  if (name === 'Edit') return <Diff oldText={str(input.old_string)} newText={str(input.new_string)} path={filePath(input)} exact={exact} />;
  if (name === 'MultiEdit') {
    const edits = Array.isArray(input.edits) ? (input.edits as Array<Record<string, unknown>>) : [];
    return (
      <>
        {edits.map((edit, index) => (
          <Diff key={index} oldText={str(edit.old_string)} newText={str(edit.new_string)} path={filePath(input)} exact={exact} />
        ))}
      </>
    );
  }
  if (name === 'Write') return <FileContent content={str(input.content)} path={filePath(input)} exact={exact} />;
  if (name === 'NotebookEdit') return <FileContent content={str(input.new_source)} path="" exact={exact} />;
  return null;
}

const TODO_ICONS: Record<string, ReactNode> = {
  completed: <CircleCheck className="size-3.5 shrink-0 text-foreground" />,
  in_progress: <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />,
};

function Todos({ input }: { input: Record<string, unknown> }) {
  const todos = Array.isArray(input.todos) ? (input.todos as Array<Record<string, unknown>>) : [];
  return (
    <section aria-label="Todos" className="not-prose w-full overflow-hidden rounded-md border border-border">
      <p className="flex items-center gap-2 bg-muted/60 px-3 py-1.5 text-xs font-medium text-muted-foreground">
        <ListTodo className="size-3.5" /> Todos
      </p>
      <ul className="space-y-1 bg-card p-3 text-xs">
        {todos.map((todo, index) => (
          <li
            key={index}
            className={`flex items-start gap-2 ${todo.status === 'completed' ? 'text-muted-foreground line-through' : 'text-foreground'}`}
          >
            {TODO_ICONS[str(todo.status)] ?? <Circle className="size-3.5 shrink-0 text-muted-foreground" />}
            <span>{str(todo.content)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Parsed when the text is JSON at all; undefined otherwise. */
function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

const isRow = (value: unknown): value is Row => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** The records a result lists: an array of objects, or the one array of objects an object wraps them in (`{ data: [...] }`). */
function rowsOf(value: unknown): Row[] | null {
  if (Array.isArray(value)) return value.length > 0 && value.every(isRow) ? value : null;
  if (!isRow(value)) return null;
  const arrays = Object.values(value).filter(Array.isArray);
  return arrays.length === 1 ? rowsOf(arrays[0]) : null;
}

const inlineJson = (value: unknown) => JSON.stringify(value);

/** Arguments or a record as a two-column list: keys muted, plain values in mono, nested ones as compact JSON. `exact`: with each space, line and `null`. */
export function ArgumentList({ values, exact = false }: { values: Record<string, unknown>; exact?: boolean }) {
  const entries = Object.entries(values);
  const spaces = exact ? 'whitespace-pre-wrap ' : '';
  if (entries.length === 0) return <p className="text-xs text-muted-foreground">No arguments</p>;
  return (
    <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
      {entries.map(([key, value]) => (
        <div key={key} className="contents">
          <dt className={`${spaces}min-w-0 break-words text-muted-foreground`}>
            <ShownText text={key} />
          </dt>
          <dd className="min-w-0 break-words">
            {isPrimitive(value) ? (
              <span className={`${spaces}font-mono text-foreground`}>
                <ShownText text={exact && value === null ? 'null' : cellText(value) || '""'} />
              </span>
            ) : (
              <code className={`${spaces}break-all text-[11px] text-muted-foreground`}>
                <ShownText text={inlineJson(value)} />
              </code>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A table of the records a result lists, with the JSON behind a toggle. */
function RowsOutput({ rows, json }: { rows: Row[]; json: unknown }) {
  const [raw, setRaw] = useState(false);
  return (
    <div className="space-y-1.5">
      <button
        type="button"
        aria-pressed={raw}
        onClick={() => setRaw(!raw)}
        className="rounded-md border border-border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground hover:text-foreground"
      >
        Raw
      </button>
      {raw ? (
        <CodeBlock code={JSON.stringify(json, null, 2)} language="json" className="text-xs" aria-label="Raw output" />
      ) : (
        <RowsTable rows={rows} />
      )}
    </div>
  );
}

/** An MCP result is text, usually JSON: records read as a table, an object as a list, anything else as markdown. */
function McpOutput({ result }: { result: ToolResult }) {
  if (!result?.content || result.isError) return <Output result={result} />;
  const json = jsonOf(result.content);
  if (json === undefined)
    return (
      <div className="text-xs">
        <MessageResponse>{result.content}</MessageResponse>
      </div>
    );
  const rows = rowsOf(json);
  if (rows) return <RowsOutput rows={rows} json={json} />;
  if (isRow(json)) return <ArgumentList values={json} />;
  return <CodeBlock code={JSON.stringify(json, null, 2)} language="json" className="text-xs" aria-label="Output" />;
}

const JSON_BLOCK = 'max-h-80 overflow-auto text-xs';

function McpTool({ block, result, status }: { block: ToolUse; result: ToolResult; status: Status }) {
  return (
    <Step icon={Plug} title={toolLabel(block)} status={status}>
      <div className="max-h-80 space-y-3 overflow-auto">
        <ArgumentList values={toolArguments(block)} />
        <McpOutput result={result} />
      </div>
    </Step>
  );
}

function GenericTool({ block, result, status }: { block: ToolUse; result: ToolResult; status: Status }) {
  if (describeTool(block).server) return <McpTool block={block} result={result} status={status} />;
  const output = result && !result.isError ? jsonOf(result.content) : undefined;
  return (
    <Step icon={Wrench} title={block.name} status={status}>
      <CodeBlock code={JSON.stringify(block.input, null, 2)} language="json" className={JSON_BLOCK} aria-label="Input" />
      {output && typeof output === 'object' ? (
        <CodeBlock code={JSON.stringify(output, null, 2)} language="json" className={JSON_BLOCK} aria-label="Output" />
      ) : (
        <Output result={result} />
      )}
    </Step>
  );
}

/** The report a `publish_report` call published, as it now stands: the card names the revision this call made and opens the latest. */
function PublishedReport({ input, result }: { input: Record<string, unknown>; result: ToolResult }) {
  const reports = useReports();
  if (result?.isError) return null;
  const published = result ? publishedReport(result.content) : null;
  const latest = published ? reports?.reports[published.reportId] : undefined;
  return (
    <ReportArtifactCard
      title={latest?.title ?? (str(input.title) || 'Report')}
      summary={latest ? latest.summary : str(input.summary) || undefined}
      revision={published?.revision ?? null}
      publishing={!result}
      onOpen={latest && reports ? () => reports.open(latest.reportId) : null}
    />
  );
}

/** Tools whose result is the answer itself (a chart, a rule, a report, the todo list) rather than a step on the way to it. */
const SHOWN_WHOLE: ReadonlySet<string> = new Set(['AskUserQuestion', 'ExitPlanMode', 'TodoWrite', CHART_TOOL, RULE_TOOL, REPORT_TOOL]);
export const isStep = (block: ChatContentBlock): block is ToolUse => block.type === 'tool_use' && !SHOWN_WHOLE.has(block.name);

/** Steps in a row fold into one line, open while one of them runs, so the answer is not pushed down by the work behind it. */
export function ToolSteps({
  blocks,
  toolResults,
  permissions,
}: {
  blocks: ToolUse[];
  toolResults: Transcript['toolResults'];
  permissions: PermissionStates;
}) {
  const statuses = blocks.map((block) => statusOf({ result: toolResults[block.id], permission: permissions[block.id] }));
  const active = statuses.some((status) => status === 'running' || status === 'waiting');
  const [open, setOpen] = useState<boolean | null>(null);
  const steps = blocks.map((block) => <ToolCall key={block.id} block={block} result={toolResults[block.id]} permissions={permissions} />);
  if (blocks.length === 1) return steps[0];
  const failed = statuses.filter((status) => status === 'failed' || status === 'denied').length;
  return (
    <Collapsible open={open ?? active} onOpenChange={setOpen} className="group/steps not-prose w-full">
      <CollapsibleTrigger className="flex w-full items-center gap-2 py-1 text-left text-xs text-muted-foreground hover:text-foreground">
        {active ? <Loader2 className="size-3.5 shrink-0 animate-spin" /> : <Check className="size-3.5 shrink-0" />}
        <span>{active ? `Running ${blocks.length} steps` : `Ran ${blocks.length} steps`}</span>
        {failed > 0 ? (
          <span className="text-foreground">
            <ErrorMark />
            {failed} failed
          </span>
        ) : null}
        <ChevronDown className="size-3.5 shrink-0 transition-transform group-data-[state=open]/steps:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="ml-1.5 border-l border-border pl-3.5">{steps}</CollapsibleContent>
    </Collapsible>
  );
}

export function ToolCall({ block, result: stored, permissions }: { block: ToolUse; result: ToolResult; permissions: PermissionStates }) {
  const { name, input } = block;
  const status = statusOf({ result: stored, permission: permissions[block.id] });
  // The person refused this step: "Denied" says it, and there is no failure to tell.
  const result = status === 'denied' && stored ? { ...stored, content: '' } : stored;
  switch (name) {
    case 'AskUserQuestion':
    case 'ExitPlanMode':
      return null;
    case 'TodoWrite':
      return <Todos input={input} />;
    case CHART_TOOL:
      return result?.isError ? null : <MadisonChart input={input} />;
    case RULE_TOOL:
      return result?.isError ? null : <RuleProposalCard input={input} />;
    case REPORT_TOOL:
      return <PublishedReport input={input} result={result} />;
    case 'Bash':
      return (
        <Step
          icon={SquareTerminal}
          title={str(input.description) || 'Run command'}
          tag={input.run_in_background === true ? 'background' : undefined}
          status={status}
        >
          {toolPreview({ name, input })}
          <Output result={result} />
        </Step>
      );
    case 'Read':
      return (
        <Step icon={FileText} title={`Read ${filePath(input)}`} status={status}>
          <Output result={result} />
        </Step>
      );
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return (
        <Step icon={FilePen} title={`${name === 'Write' ? 'Write' : 'Edit'} ${filePath(input)}`} status={status}>
          {toolPreview({ name, input })}
          {result?.isError ? <Output result={result} /> : null}
        </Step>
      );
    case 'Grep':
    case 'Glob': {
      const where = str(input.path) ? ` in ${str(input.path)}` : '';
      return (
        <Step icon={Search} title={`${name === 'Grep' ? 'Search' : 'Find'} ${str(input.pattern)}${where}`} status={status}>
          <Output result={result} />
        </Step>
      );
    }
    case 'WebFetch':
    case 'WebSearch':
      return (
        <Step icon={Globe} title={str(input.url) || str(input.query)} status={status}>
          <Output result={result} markdown />
        </Step>
      );
    case 'Task':
    case 'Agent':
      return (
        <Step icon={Bot} title={str(input.description) || 'Subagent'} status={status}>
          <Output result={result} markdown />
        </Step>
      );
    case 'Skill':
      return (
        <Step icon={Sparkles} title={`Skill ${str(input.skill) || str(input.command)}`} status={status}>
          <Output result={result} markdown />
        </Step>
      );
    default:
      return <GenericTool block={block} result={result} status={status} />;
  }
}
