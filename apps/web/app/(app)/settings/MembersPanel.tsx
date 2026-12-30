'use client';

import { ACCESS_LEVELS, type AccessLevel, levelOf } from '@madison/core/madison/members/levels';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { RetryCallout } from '@/components/ui/callout';
import { useConfirm } from '@/components/ui/confirm-context';
import { Check, Copy, Trash2, UserPlus } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/ui/sonner';
import { Switch } from '@/components/ui/switch';

import { deleteJson, patchJson, postJson, putJson } from '../paged-list';
import { useCloudKeys } from './cloud-keys-api';
import { SettingsPanel } from './SettingsPanel';
import { type Invite, LEVEL_NAMES, type Member, PEOPLE_KEY, roleName, useWorkspacePeople } from './workspace-people';
import { OwnersLoginGoes } from './ZernioLoginField';

const DAY = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });

const SIGN_IN_NAMES: Record<string, string> = { google: 'Google', zernio: 'Zernio' };

const failed = (error: unknown) => toast.error(error instanceof Error ? error.message : 'Something went wrong. Try again.');

/** The link of a new invite, once: Madison keeps only a hash of it. */
function NewLink({ email, link, onDone }: { email: string; link: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-2 border-b border-border bg-muted/40 px-4 py-3">
      <p className="text-sm text-foreground">
        Send this link to <span className="font-medium">{email}</span>. It works once, for 7 days, and only when they log in with that
        address. Madison shows it only now.
      </p>
      <div className="flex gap-2">
        <Input readOnly value={link} aria-label="Invite link" onFocus={(event) => event.currentTarget.select()} />
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            void navigator.clipboard.writeText(link).then(
              () => setCopied(true),
              () => toast.error('Copy the link from the box'),
            )
          }
        >
          {copied ? <Check /> : <Copy />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

function LevelSelect({
  label,
  value,
  disabled = false,
  onChange,
}: {
  label: string;
  value: AccessLevel;
  disabled?: boolean;
  onChange: (level: AccessLevel) => void;
}) {
  return (
    <Select value={value} onValueChange={(next) => onChange(next as AccessLevel)} disabled={disabled}>
      <SelectTrigger aria-label={label} className="w-44 shrink-0">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {ACCESS_LEVELS.map((level) => (
          <SelectItem key={level} value={level}>
            {LEVEL_NAMES[level]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** The owner's switch: off, each member uses the workspace's model. */
function ModelSwitch({ on }: { on: boolean }) {
  const queryClient = useQueryClient();
  const id = useId();
  const change = useMutation({
    mutationFn: (next: boolean) => putJson('/api/settings/member-model', { on: next }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: PEOPLE_KEY }),
    onError: failed,
  });
  return (
    <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-3">
      <label htmlFor={id} className="text-sm text-foreground">
        Members can choose the model
      </label>
      <Switch
        id={id}
        checked={change.isPending ? change.variables : on}
        disabled={change.isPending}
        onCheckedChange={(next) => change.mutate(next)}
      />
    </div>
  );
}

/**
 * The people of a hosted workspace: its members and open invites, each with an access level. An owner invites, cancels an invite,
 * changes the level of a teammate and removes one. `canInvite`
 * false: during the set-up, when no person can join yet.
 */
export function MembersPanel({ canInvite = true }: { canInvite?: boolean }) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { data, isPending, isError, refetch } = useWorkspacePeople();
  const login = useCloudKeys().data?.zernioLogin;
  const [email, setEmail] = useState('');
  const [level, setLevel] = useState<AccessLevel>('approve');
  const [created, setCreated] = useState<{ email: string; link: string } | null>(null);
  const changed = () => void queryClient.invalidateQueries({ queryKey: PEOPLE_KEY });

  const invite = useMutation({
    mutationFn: (address: string) => postJson<{ invite: Invite; link: string }>('/api/workspace/invites', { email: address, level }),
    onSuccess: ({ invite: made, link }) => {
      setCreated({ email: made.email, link });
      setEmail('');
      changed();
    },
    onError: failed,
  });
  const change = useMutation({
    mutationFn: ({ userId, to }: { userId: string; to: AccessLevel }) =>
      patchJson(`/api/workspace/members/${encodeURIComponent(userId)}`, { level: to }),
    // The list is read again before the choice of the person goes: the box never shows the old level in between.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: PEOPLE_KEY }),
    onError: failed,
  });
  const cancel = useMutation({
    mutationFn: (id: string) => deleteJson(`/api/workspace/invites/${encodeURIComponent(id)}`),
    onSuccess: changed,
    onError: failed,
  });
  const remove = useMutation({
    mutationFn: (userId: string) => deleteJson(`/api/workspace/members/${encodeURIComponent(userId)}`),
    onSuccess: changed,
    onError: failed,
  });

  if (isPending) return <Skeleton className="h-40 w-full" aria-label="Loading the members" />;
  if (isError || !data) return <RetryCallout onRetry={() => void refetch()}>Madison couldn&apos;t read the members.</RetryCallout>;
  const owner = data.you === 'owner';

  const onInvite = (event: FormEvent) => {
    event.preventDefault();
    if (email.trim()) invite.mutate(email.trim());
  };
  const onRemove = async (member: Member) => {
    const gone = 'They lose access to this workspace at once. You can invite them again.';
    const sure = await confirm({
      title: `Remove ${member.name || member.email}?`,
      description:
        login?.state === 'connected' && login.connectedBy === member.userId ? (
          <>
            {gone} <OwnersLoginGoes name={member.name || member.email} />
          </>
        ) : (
          gone
        ),
      confirmLabel: 'Remove',
    });
    if (sure) remove.mutate(member.userId);
  };

  return (
    <SettingsPanel title="Members">
      {created ? <NewLink {...created} onDone={() => setCreated(null)} /> : null}
      {owner && canInvite ? (
        <form onSubmit={onInvite} className="flex flex-wrap gap-2 border-b border-border px-4 py-3">
          <Input
            type="email"
            required
            placeholder="name@company.com"
            aria-label="Email address to invite"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="min-w-48 flex-1"
          />
          <LevelSelect label="Access level" value={level} onChange={setLevel} />
          <Button type="submit" disabled={invite.isPending}>
            <UserPlus />
            {invite.isPending ? 'Inviting…' : 'Invite'}
          </Button>
        </form>
      ) : null}
      <ul className="divide-y divide-border">
        {data.members.map((member) => (
          <li key={member.userId} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
            <div className="min-w-0">
              <p className="truncate text-sm text-foreground">
                {member.name || member.email}
                {member.userId === data.me ? <span className="text-muted-foreground"> (you)</span> : null}
              </p>
              <p className="truncate text-xs text-muted-foreground">{member.email}</p>
              {member.signedInWith?.length ? (
                <p className="text-xs text-muted-foreground">
                  Has logged in with {member.signedInWith.map((way) => SIGN_IN_NAMES[way] ?? way).join(' and ')}
                </p>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              {owner && member.role !== 'owner' ? (
                <LevelSelect
                  label={`Access level of ${member.email}`}
                  value={change.isPending && change.variables.userId === member.userId ? change.variables.to : levelOf(member.role)}
                  disabled={change.isPending}
                  onChange={(to) => change.mutate({ userId: member.userId, to })}
                />
              ) : (
                <Badge variant="neutral">{roleName(member.role)}</Badge>
              )}
              {owner && member.userId !== data.me ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove ${member.email}`}
                  disabled={remove.isPending}
                  onClick={() => void onRemove(member)}
                >
                  <Trash2 />
                </Button>
              ) : null}
            </div>
          </li>
        ))}
        {data.invites.map((open) => (
          <li key={open.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
            <div className="min-w-0">
              <p className="truncate text-sm text-foreground">{open.email}</p>
              <p className="text-xs text-muted-foreground">Invited, until {DAY.format(new Date(open.expiresAt))}</p>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant="neutral">{roleName(open.role)}</Badge>
              {owner ? (
                <Button type="button" size="sm" variant="outline" disabled={cancel.isPending} onClick={() => cancel.mutate(open.id)}>
                  Cancel invite
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {owner && canInvite && data.membersChooseModel !== undefined ? <ModelSwitch on={data.membersChooseModel} /> : null}
    </SettingsPanel>
  );
}
