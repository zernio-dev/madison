'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import { clearFlag, LimitsActionError, resumeWorkspace, setWorkspaceCaps, suspendWorkspace } from '@madison/core/limits/admin';
import { getStaffDb, PgLimitsRepository, PgServiceStopLog } from '@madison/core/limits/pg';
import { CapConfigError, WORKSPACE_CAP_NAMES } from '@madison/core/limits/policy';
import { setServiceStop } from '@madison/core/limits/service-stop';

import { notOwnPage, ownPageOrigin } from '@/libs/api/own-page';
import { requireCloudStaff } from '@/libs/auth/cloud-staff';

import { type DoneCode, type ErrorCode, WORKSPACE_ID } from './outcome';

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

/** The staff member of a form of the staff page. The form comes from a page of this app. */
async function staffOnOwnPage() {
  if (!ownPageOrigin(await headers())) throw notOwnPage();
  return requireCloudStaff();
}

/** Runs one staff action and comes back to the page with a code of its outcome (outcome.ts). */
async function staffAction(
  form: FormData,
  done: DoneCode,
  run: (input: { workspaceId: string; actorUserId: string; reason: string }) => Promise<void>,
) {
  const staff = await staffOnOwnPage();
  const workspaceId = field(form, 'workspaceId');
  let params: Record<string, string> = { done, ws: workspaceId };
  if (!WORKSPACE_ID.test(workspaceId)) params = { error: 'no_workspace' };
  else
    try {
      await run({ workspaceId, actorUserId: staff.userId, reason: field(form, 'reason') });
    } catch (caught) {
      if (caught instanceof LimitsActionError) params = { error: caught.code };
      else if (caught instanceof CapConfigError) params = caught.cap ? { error: 'bad_cap', cap: caught.cap } : { error: 'bad_cap' };
      else throw caught;
    }
  redirect(`/admin?${new URLSearchParams(params)}`);
}

// Each call runs in `withWorkspace` of its workspace: row-level security holds the app's login in a hosted Madison.
const repo = () => new PgLimitsRepository();

export async function suspendAction(form: FormData): Promise<void> {
  await staffAction(form, 'suspended', (input) => suspendWorkspace(repo(), input));
}

export async function resumeAction(form: FormData): Promise<void> {
  await staffAction(form, 'resumed', (input) => resumeWorkspace(repo(), input));
}

export async function clearFlagAction(form: FormData): Promise<void> {
  await staffAction(form, 'flag_cleared', (input) => clearFlag(repo(), input));
}

/**
 * One field per cap, `cap:<name>`, and its value when the page was shown, `was:<name>`. Only the fields that changed are
 * saved, so a save does not undo a change made meanwhile (a person's own token cap). An emptied field puts the cap back
 * to the install's.
 */
export async function setCapsAction(form: FormData): Promise<void> {
  const caps: Record<string, string> = {};
  const clear: string[] = [];
  for (const name of WORKSPACE_CAP_NAMES) {
    const value = field(form, `cap:${name}`).trim();
    if (value === field(form, `was:${name}`).trim()) continue;
    if (value === '') clear.push(name);
    else caps[name] = value;
  }
  await staffAction(form, 'caps_saved', (input) => setWorkspaceCaps(repo(), { ...input, caps, clear }));
}

/** Stops the whole service, or starts it again (limits/service-stop.ts), with the staff login: its rows belong to no workspace. */
async function switchService(form: FormData, stop: boolean): Promise<void> {
  const staff = await staffOnOwnPage();
  let params: { done: DoneCode } | { error: ErrorCode } = { done: stop ? 'service_stopped' : 'service_started' };
  if (stop && field(form, 'confirm').trim() !== 'STOP') params = { error: 'not_confirmed' };
  else
    try {
      await setServiceStop(new PgServiceStopLog(await getStaffDb()), { stop, actorUserId: staff.userId, reason: field(form, 'reason') });
    } catch (caught) {
      if (!(caught instanceof LimitsActionError)) throw caught;
      params = { error: caught.code };
    }
  redirect(`/admin?${new URLSearchParams(params)}`);
}

export async function stopServiceAction(form: FormData): Promise<void> {
  await switchService(form, true);
}

export async function startServiceAction(form: FormData): Promise<void> {
  await switchService(form, false);
}
