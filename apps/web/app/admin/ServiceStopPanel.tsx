type FormAction = (form: FormData) => Promise<void>;

const button = 'rounded-md border px-2.5 py-1 text-sm';
const input = 'rounded-md border border-border bg-background px-2 py-1 text-sm';

/** The stop of the whole service (packages/core/limits/service-stop.ts): its state, and the form that changes it. */
export function ServiceStopPanel({
  byDeploy,
  staffStop,
  stopAction,
  startAction,
}: {
  /** `MADISON_SERVICE_STOPPED` is set on this Worker: only the workflow cloud-stop ends that stop. */
  byDeploy: boolean;
  /** The stop that staff made on this page, when it is on. */
  staffStop: { at: Date; reason: string | null } | null;
  stopAction: FormAction;
  startAction: FormAction;
}) {
  return (
    <div className="mb-4 space-y-3 text-sm">
      {(byDeploy || staffStop) && (
        <div role="alert" className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2">
          <p>
            <strong>Madison is stopped for everyone.</strong> No chat turn, job or sweep starts, and nobody new gets a workspace. People can
            read everything and pause rules.
          </p>
          {staffStop && (
            <p className="mt-1">
              Stopped here at {staffStop.at.toISOString().slice(0, 16).replace('T', ' ')} UTC
              {staffStop.reason && <>: {staffStop.reason}</>}
            </p>
          )}
          {byDeploy && <p className="mt-1">Stopped by the workflow cloud-stop. Run it with &quot;start&quot; to end that stop.</p>}
        </div>
      )}
      {staffStop ? (
        <form action={startAction} className="flex flex-wrap gap-2">
          <input className={input} name="reason" maxLength={500} placeholder="Why" aria-label="Why start" />
          <button className={`${button} border-border hover:bg-muted`} type="submit">
            Start Madison again
          </button>
        </form>
      ) : (
        <details>
          <summary className="cursor-pointer">Stop Madison for everyone</summary>
          <form action={stopAction} className="mt-2 flex flex-wrap items-end gap-2">
            <p className="w-full text-xs text-muted-foreground">
              Every chat turn and job that runs now ends within a minute, in all workspaces. Nothing starts until you start Madison again.
              Reads stay open. Use it for an emergency.
            </p>
            <input className={input} name="reason" maxLength={500} placeholder="Why" aria-label="Why stop" required />
            <input
              className={input}
              name="confirm"
              placeholder="Type STOP"
              aria-label="Type STOP to confirm"
              autoComplete="off"
              pattern="\s*STOP\s*"
              required
            />
            <button className={`${button} border-red-500/40 text-red-700 hover:bg-red-500/10 dark:text-red-400`} type="submit">
              Stop Madison for everyone
            </button>
          </form>
        </details>
      )}
    </div>
  );
}
