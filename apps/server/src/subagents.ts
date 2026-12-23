import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'

// Subagents of a chat turn (Agent tool calls, workflows), from the SDK's task messages. The chat shows them as a marker
// (`session.subagents`), and a turn whose main reply ended stays open while background subagents still run.

export type SubagentStatus = 'running' | 'completed' | 'failed' | 'stopped'

export type Subagent = {
  taskId: string
  /** The Agent tool call that started it, when the SDK names one. */
  toolUseId: string | null
  description: string
  subagentType: string | null
  /** Runs in the background: the tool call returned before the subagent ended. */
  background: boolean
  status: SubagentStatus
}

/** Payload of `session.subagents`: every subagent of the turn, and whether the main reply already ended. */
export type SubagentsSnapshot = { tasks: Subagent[]; replyDone: boolean }

/** What the tracker takes in: the SDK's task messages (runtime/claude.ts passes them on as `subagent` events). */
export type SubagentUpdate = SDKMessage

const AGENT_TASK_TYPES = new Set(['local_agent', 'remote_agent', 'local_workflow'])

type TaskShape = { task_type?: string; subagent_type?: string; ambient?: boolean; skip_transcript?: boolean; parent_task_id?: string }

/** A subagent Madison itself started: not a shell or monitor task, not housekeeping, not one a subagent started. */
export const isSubagentTask = (task: TaskShape): boolean =>
  !task.ambient &&
  !task.skip_transcript &&
  !task.parent_task_id &&
  (task.task_type ? AGENT_TASK_TYPES.has(task.task_type) : Boolean(task.subagent_type))

const ENDED: Record<string, SubagentStatus> = { completed: 'completed', failed: 'failed', killed: 'stopped', stopped: 'stopped' }

/** One per agent process: the SDK reports tasks per process. */
export class SubagentTracker {
  private tasks = new Map<string, Subagent>()
  /** Background subagents the process last reported as live (`background_tasks_changed`), or null before the first report. */
  private live: Set<string> | null = null
  replyDone = false

  /** A new turn: ended subagents go, running ones stay. */
  startTurn(): void {
    for (const [id, task] of this.tasks) if (task.status !== 'running') this.tasks.delete(id)
    this.replyDone = false
  }

  /** Takes a task message in. True when the snapshot changed. */
  apply(m: SubagentUpdate): boolean {
    if (m.type !== 'system') return false
    switch (m.subtype) {
      case 'task_started': {
        if (!isSubagentTask(m)) return false
        this.tasks.set(m.task_id, {
          taskId: m.task_id,
          toolUseId: m.tool_use_id ?? null,
          description: m.description,
          subagentType: m.subagent_type ?? null,
          // A background task can join the live set before its start message (workflows do not say they are background).
          background: m.is_backgrounded === true || this.live?.has(m.task_id) === true,
          status: 'running',
        })
        return true
      }
      case 'task_updated': {
        const task = this.tasks.get(m.task_id)
        if (!task) return false
        const next = { ...task }
        if (typeof m.patch.is_backgrounded === 'boolean') next.background = m.patch.is_backgrounded
        if (m.patch.description) next.description = m.patch.description
        const ended = m.patch.status ? ENDED[m.patch.status] : undefined
        if (ended) next.status = ended
        return this.replace(task, next)
      }
      case 'task_notification': {
        const task = this.tasks.get(m.task_id)
        if (!task) return false
        return this.replace(task, { ...task, status: ENDED[m.status] ?? 'completed' })
      }
      case 'background_tasks_changed': {
        const before = this.live ?? new Set<string>()
        this.live = new Set(m.tasks.filter(isSubagentTask).map((task) => task.task_id))
        let changed = false
        // A task in the set runs in the background, whatever its start message said (workflows do not say).
        for (const id of this.live) {
          const task = this.tasks.get(id)
          if (task && !task.background) changed = this.replace(task, { ...task, background: true }) || changed
        }
        // A subagent that left the live set ended, even when its end message got lost; one that comes later corrects the state.
        for (const id of before) {
          const task = this.tasks.get(id)
          if (task?.status === 'running' && !this.live.has(id)) changed = this.replace(task, { ...task, status: 'completed' }) || changed
        }
        return changed
      }
      default:
        return false
    }
  }

  private replace(task: Subagent, next: Subagent): boolean {
    if (JSON.stringify(task) === JSON.stringify(next)) return false
    this.tasks.set(task.taskId, next)
    return true
  }

  /**
   * How many background subagents still run. The process's own live set decides, less any it already reported ended;
   * a process that never sent that set is judged by the start and end messages alone.
   */
  backgroundRunning(): number {
    if (this.live) return [...this.live].filter((id) => (this.tasks.get(id)?.status ?? 'running') === 'running').length
    return [...this.tasks.values()].filter((task) => task.background && task.status === 'running').length
  }

  /** Whether a subagent of this turn ran in the background (a running one from the turn before counts too). */
  hadBackground(): boolean {
    return [...this.tasks.values()].some((task) => task.background)
  }

  isEmpty(): boolean {
    return this.tasks.size === 0
  }

  snapshot(): SubagentsSnapshot {
    return { tasks: [...this.tasks.values()], replyDone: this.replyDone }
  }
}
