import type { ReactNode } from 'react';

import { readKillSwitch } from '@madison/core/limits/kill-switch';
import {
  countSignUpsToday,
  getStaffDb,
  listAdminWorkspaces,
  listLimitsAudit,
  PgServiceStopLog,
  PgSpendLedger,
  StaffDatabaseError,
} from '@madison/core/limits/pg';
import {
  CAP_NAMES,
  CAP_SPECS,
  CapConfigError,
  type Caps,
  capLabel,
  capNote,
  effectiveCaps,
  readCaps,
  WORKSPACE_CAP_NAMES,
} from '@madison/core/limits/policy';
import { WATCHED_CAPS } from '@madison/core/limits/staff-alert';
import { stoppedByDeploy } from '@madison/core/limits/service-stop';
import { listAdminPeople } from '@madison/core/madison/cloud/admin-people';
import { countGoogleOnly } from '@madison/core/madison/cloud/zernio-join';

import { requireCloudStaff } from '@/libs/auth/cloud-staff';

import { clearFlagAction, resumeAction, setCapsAction, startServiceAction, stopServiceAction, suspendAction } from './actions';
import { People } from './People';
import { ServiceStopPanel } from './ServiceStopPanel';
import { outcomeMessage } from './outcome';

export const metadata = { title: 'Admin' };
export const dynamic = 'force-dynamic';

const button = 'rounded-md border border-border px-2.5 py-1 text-sm hover:bg-muted disabled:opacity-50';
const input = 'rounded-md border border-border bg-background px-2 py-1 text-sm';

function usd(value: number): string {
  return `$${value.toFixed(value < 10 ? 3 : 2)}`;
}

const amount = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 2 });

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** One field per cap a workspace can have of its own: empty keeps the install's value, shown as the placeholder. */
function CapsForm({ workspaceId, caps, overrides }: { workspaceId: string; caps: Caps; overrides: Partial<Caps> }) {
  return (
    <form action={setCapsAction} className="grid gap-2 py-2 sm:grid-cols-2 lg:grid-cols-3">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      {WORKSPACE_CAP_NAMES.map((name) => (
        <label key={name} className="flex flex-col gap-1 text-xs">
          <input type="hidden" name={`was:${name}`} value={overrides[name] === undefined ? '' : String(overrides[name])} />
          <span>
            {capLabel(name, overrides[name] ?? caps[name])}
            {capNote(name) && <span className="text-muted-foreground"> · {capNote(name)}</span>}
          </span>
          <input
            className={input}
            name={`cap:${name}`}
            inputMode="decimal"
            defaultValue={overrides[name] === undefined ? '' : String(overrides[name])}
            placeholder={String(caps[name])}
            aria-label={name}
          />
        </label>
      ))}
      <label className="flex flex-col gap-1 text-xs sm:col-span-2">
        <span>Why (kept in the audit log)</span>
        <input className={input} name="reason" maxLength={500} />
      </label>
      <div className="flex items-end">
        <button className={button} type="submit">
          Save caps
        </button>
      </div>
    </form>
  );
}

/**
 * The staff page of a hosted Madison: every workspace with this month's infra spend, its
 * flag and its own caps; suspend or resume it, raise its caps, clear a flag. Each action writes an audit row. Anyone but
 * staff, and every self-hosted install, gets a 404.
 */
export default async function AdminPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireCloudStaff();
  const params = await searchParams;
  const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : undefined);
  const search = one(params.q)?.slice(0, 100);
  // Reads across all workspaces: the staff login, which row-level security does not hold.
  let db;
  try {
    db = await getStaffDb();
  } catch (caught) {
    if (!(caught instanceof StaffDatabaseError)) throw caught;
    return (
      <main className="mx-auto max-w-6xl p-6">
        <h1 className="text-xl font-semibold">Admin</h1>
        <p role="alert" className="mt-4 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm">
          {caught.message}.
        </p>
      </main>
    );
  }
  // A wrong MADISON_CAP_* value stops the enforcement where it is read; the page stays usable, so staff can still suspend.
  let capsError: string | null = null;
  let caps: Caps;
  try {
    caps = readCaps(process.env);
  } catch (caught) {
    if (!(caught instanceof CapConfigError)) throw caught;
    capsError = `${caught.message}. The page shows the public defaults until it is fixed.`;
    caps = readCaps({});
  }
  const now = new Date();
  const [workspaces, audit, killSwitch, signUps, stop, googleOnly] = await Promise.all([
    listAdminWorkspaces(db, { now, search }),
    listLimitsAudit(db),
    readKillSwitch(new PgSpendLedger(db), caps, now),
    countSignUpsToday(db, now),
    new PgServiceStopLog(db).latest(),
    countGoogleOnly(db),
  ]);
  const people = await listAdminPeople(
    db,
    workspaces.map(({ id }) => id),
  );
  const outcome = outcomeMessage({ done: one(params.done), error: one(params.error), ws: one(params.ws), cap: one(params.cap) });
  const alert = 'mt-4 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm';

  return (
    <main className="mx-auto max-w-6xl p-6">
      <h1 className="text-xl font-semibold">Admin</h1>
      {capsError && (
        <p role="alert" className={alert}>
          {capsError}
        </p>
      )}
      {outcome?.kind === 'error' && (
        <p role="alert" className={alert}>
          {outcome.text}
        </p>
      )}
      {outcome?.kind === 'done' && <p className="mt-4 rounded-md border border-border bg-muted px-3 py-2 text-sm">{outcome.text}</p>}

      <Section title="Service">
        <ServiceStopPanel
          byDeploy={stoppedByDeploy(process.env.MADISON_SERVICE_STOPPED)}
          staffStop={stop?.action === 'limits.service_stopped' ? stop : null}
          stopAction={stopServiceAction}
          startAction={startServiceAction}
        />
        <ul className="space-y-1 text-sm">
          <li>
            Kill switch: <strong>{killSwitch.on ? 'ON' : 'off'}</strong>. Infra spend today {usd(killSwitch.totalUsd)} of{' '}
            {usd(killSwitch.ceilingUsd)}.{killSwitch.on && ' Sign-ups are paused and new jobs wait; chat keeps working.'}
          </li>
          <li>
            Sign-ups today: {signUps} of {caps.signUpsPerDay}.
          </li>
          <li>People with a Google login and no Zernio login: {googleOnly}.</li>
        </ul>
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer">Caps of the install</summary>
          <table className="mt-2 text-xs">
            <tbody>
              {CAP_NAMES.map((name) => (
                <tr key={name}>
                  <td className="pr-4 font-mono">{CAP_SPECS[name].env}</td>
                  <td>
                    {capLabel(name, caps[name])}
                    {capNote(name) && <span className="text-muted-foreground"> · {capNote(name)}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </Section>

      <Section title="Workspaces">
        <p className="mb-3 text-sm">To give a workspace back: the person logs in with Google with that address first.</p>
        <form className="mb-3 flex gap-2" role="search">
          <input className={input} name="q" defaultValue={search ?? ''} placeholder="Id or name" aria-label="Search workspaces" />
          <button className={button} type="submit">
            Search
          </button>
        </form>
        <div className="divide-y divide-border rounded-md border border-border">
          {workspaces.length === 0 && <p className="p-3 text-sm text-muted-foreground">No workspace.</p>}
          {workspaces.map((workspace) => {
            const own = effectiveCaps(caps, workspace.overrides);
            const share = own.infraUsdPerMonth > 0 ? workspace.monthUsd / own.infraUsdPerMonth : 1;
            return (
              <div key={workspace.id} className="p-3 text-sm">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <strong>{workspace.name}</strong>
                  <span className="font-mono text-xs">{workspace.id}</span>
                  <span>{workspace.status}</span>
                  <span>
                    This month (UTC): {usd(workspace.monthUsd)} of {usd(own.infraUsdPerMonth)} ({Math.round(share * 100)}%)
                  </span>
                  <span>
                    {workspace.monthTurns} turns, {workspace.monthJobs} jobs
                  </span>
                  {workspace.flaggedAt && (
                    <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-xs">
                      Flagged {workspace.flaggedAt.toISOString().slice(0, 16).replace('T', ' ')}: {workspace.flagReason}
                    </span>
                  )}
                  {workspace.alerts.map(({ stage, cap, window, used, max, refused }) => (
                    <span key={`${cap}-${refused}`} className="rounded bg-amber-500/15 px-1.5 py-0.5 text-xs">
                      {refused ? 'Change refused, it would have made' : stage === 'reached' ? 'Safety cap reached' : 'High use'} {window}{' '}
                      UTC: {amount(used)} of {amount(max)} {WATCHED_CAPS[cap]}
                    </span>
                  ))}
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {(workspace.status === 'active' || workspace.status === 'deleting') && (
                    <form action={suspendAction} className="flex gap-2">
                      <input type="hidden" name="workspaceId" value={workspace.id} />
                      <input className={input} name="reason" maxLength={500} placeholder="Why" aria-label="Why suspend" required />
                      <button className={button} type="submit">
                        Suspend
                      </button>
                    </form>
                  )}
                  {(workspace.status === 'suspended' || workspace.status === 'deleting') && (
                    <form action={resumeAction} className="flex gap-2">
                      <input type="hidden" name="workspaceId" value={workspace.id} />
                      <input className={input} name="reason" maxLength={500} placeholder="Why" aria-label="Why resume" />
                      <button className={button} type="submit">
                        Resume
                      </button>
                    </form>
                  )}
                  {workspace.flaggedAt && (
                    <form action={clearFlagAction} className="flex gap-2">
                      <input type="hidden" name="workspaceId" value={workspace.id} />
                      <input type="hidden" name="reason" value="" />
                      <button className={button} type="submit">
                        Clear flag
                      </button>
                    </form>
                  )}
                </div>
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs">People of this workspace</summary>
                  <People people={people.get(workspace.id) ?? []} />
                </details>
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs">Caps of this workspace</summary>
                  <CapsForm workspaceId={workspace.id} caps={caps} overrides={workspace.overrides} />
                </details>
              </div>
            );
          })}
        </div>
      </Section>

      <Section title="Log">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left">
              <th className="py-1 pr-3">When (UTC)</th>
              <th className="pr-3">Workspace</th>
              <th className="pr-3">Action</th>
              <th className="pr-3">By</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody>
            {audit.map((row, index) => (
              <tr key={index} className="border-t border-border align-top">
                <td className="py-1 pr-3 whitespace-nowrap">{row.at.toISOString().slice(0, 16).replace('T', ' ')}</td>
                <td className="pr-3 font-mono">{row.workspaceId}</td>
                <td className="pr-3">{row.action}</td>
                <td className="pr-3 font-mono">{row.actorUserId ?? 'Madison'}</td>
                <td className="font-mono break-all">{row.detail ? JSON.stringify(row.detail) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
    </main>
  );
}
