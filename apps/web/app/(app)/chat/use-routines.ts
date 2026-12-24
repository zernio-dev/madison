'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChatRoutine } from '@madison/core/madison';
import { MADISON_QUERY_KEY } from '../paged-list';
import {
  createRoutine,
  deleteRoutine,
  listDeletedRoutines,
  listRoutines,
  purgeRoutine,
  restoreRoutine,
  updateRoutine,
  type RoutineDraft,
} from './chat-api';

const ROUTINES_KEY = [...MADISON_QUERY_KEY, 'chat', 'routines'];
const DELETED_ROUTINES_KEY = [...MADISON_QUERY_KEY, 'chat', 'deleted-routines'];

type RoutinesPage = { items: ChatRoutine[] };

const byName = (a: ChatRoutine, b: ChatRoutine) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/** What the dialog edits of a saved routine; a routine's schedule is always a recurring one. */
export function draftOf(routine: ChatRoutine): RoutineDraft {
  const schedule = routine.schedule && 'every' in routine.schedule ? routine.schedule : null;
  return { name: routine.name, prompt: routine.prompt, scope: routine.scope, schedule, thread: routine.thread, enabled: routine.enabled };
}

/** The routines every staff member shares, by name. Edits and deletes show at the click and are put back if the write fails. */
export function useRoutines() {
  const queryClient = useQueryClient();
  const routines = useQuery({
    queryKey: ROUTINES_KEY,
    queryFn: listRoutines,
    staleTime: 30 * 1000,
    refetchInterval: 60 * 1000,
    retry: false,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ROUTINES_KEY });

  const edit = async (change: (items: ChatRoutine[]) => ChatRoutine[]) => {
    await queryClient.cancelQueries({ queryKey: ROUTINES_KEY });
    const before = queryClient.getQueryData<RoutinesPage>(ROUTINES_KEY);
    if (before) queryClient.setQueryData<RoutinesPage>(ROUTINES_KEY, { items: change(before.items).sort(byName) });
    return { before };
  };
  const restore = (_error: Error, _variables: unknown, context: { before?: RoutinesPage } | undefined) => {
    if (context?.before) queryClient.setQueryData(ROUTINES_KEY, context.before);
  };

  // Also with no network: the form waits for the answer, so it gets the error at once, and not a wait with no end.
  const create = useMutation({ mutationFn: createRoutine, networkMode: 'always', onSettled: refresh });
  const update = useMutation({
    mutationFn: updateRoutine,
    networkMode: 'always',
    onMutate: ({ routineId, draft }) => edit((items) => items.map((one) => (one.id === routineId ? { ...one, ...draft } : one))),
    onError: restore,
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: deleteRoutine,
    onMutate: (routineId) => edit((items) => items.filter((one) => one.id !== routineId)),
    onError: restore,
    onSettled: () => Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: DELETED_ROUTINES_KEY })]),
  });

  return {
    routines: routines.data?.items ?? [],
    error: (routines.error ?? create.error ?? update.error ?? remove.error)?.message ?? null,
    /** Resolves once the routine is saved, so the dialog closes only on success. */
    create: (draft: RoutineDraft) => create.mutateAsync(draft),
    update: (routineId: string, draft: RoutineDraft) => update.mutateAsync({ routineId, draft }),
    remove: (routineId: string) => remove.mutate(routineId),
    /** Pausing keeps the schedule; resuming plans the next run from now. */
    setEnabled: (routine: ChatRoutine, enabled: boolean) => update.mutate({ routineId: routine.id, draft: { enabled } }),
    refresh,
  };
}

/** One saved routine, from the same list. `missing`: the list has loaded, and it is not there. `failed`: the list did not load. */
export function useSavedRoutine(routineId: string): { routine: ChatRoutine | null; missing: boolean; failed: boolean } {
  const { data, isError } = useQuery({ queryKey: ROUTINES_KEY, queryFn: listRoutines, staleTime: 30 * 1000, retry: false });
  const routine = data?.items.find((one) => one.id === routineId) ?? null;
  return { routine, missing: data !== undefined && routine === null, failed: data === undefined && isError };
}

/** The routines in Deleted, with restore (back paused, in the list) and delete for good. */
export function useDeletedRoutines() {
  const queryClient = useQueryClient();
  const deleted = useQuery({ queryKey: DELETED_ROUTINES_KEY, queryFn: listDeletedRoutines, staleTime: 0, retry: false });
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: DELETED_ROUTINES_KEY }),
      queryClient.invalidateQueries({ queryKey: ROUTINES_KEY }),
    ]);
  const restore = useMutation({ mutationFn: (id: string) => restoreRoutine(id), onSettled: refresh });
  const purge = useMutation({ mutationFn: (id: string) => purgeRoutine(id), onSettled: refresh });
  return {
    /** Null until the list has loaded once. */
    items: deleted.data?.items ?? null,
    failed: deleted.isError,
    retry: () => void deleted.refetch(),
    /** The routine a restore or delete is running for. */
    busyId: restore.isPending ? restore.variables : purge.isPending ? purge.variables : null,
    restore: (id: string) => restore.mutateAsync(id),
    purge: (id: string) => purge.mutateAsync(id),
  };
}

/** The names of the routines in Deleted, by id; read only while `enabled`. */
export function useDeletedRoutineNames(enabled: boolean): Map<string, string> {
  const { data } = useQuery({ queryKey: DELETED_ROUTINES_KEY, queryFn: listDeletedRoutines, enabled, staleTime: 60 * 1000, retry: false });
  return new Map(data?.items.map(({ id, name }) => [id, name]));
}
