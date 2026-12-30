'use client';

import { type AccessLevel, levelOf } from '@madison/core/madison/members/levels';

import { NoticeBar } from '@/components/shell/NoticeBar';

import { type Member, ownersOf, type People, useWorkspacePeople } from './workspace-people';

const named = (member: Member) => (member.name ? `${member.name} (${member.email})` : member.email);
const listed = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** The owners of the workspace by name, in one line; empty when there is none to name. */
export const ownersNamed = (people: People): string => listed(ownersOf(people).map(named));

/** What the level of the reader gives. */
const MAY: Record<AccessLevel, string> = {
  view: 'You see everything in it, and change nothing.',
  chat: 'You can chat with Madison and make routines. You do not approve ad changes.',
  approve: 'You can chat with Madison, make routines and approve ad changes.',
};

/**
 * For a member of a hosted workspace who is not its owner: who the owner is, and what only the owner does (the keys, the ad
 * accounts and the company name). An owner sees nothing, and so does anyone while the members are not read.
 */
export function MemberNote() {
  const { data: people } = useWorkspacePeople();
  if (!people || people.you === 'owner') return null;
  const owners = ownersOf(people);
  const [only] = owners.length === 1 ? owners : [];
  const who = only
    ? `Its owner, ${named(only)}, sets it up`
    : owners.length > 1
      ? `Its owners, ${listed(owners.map(named))}, set it up`
      : 'The owner of the workspace sets it up';
  const ask = only ? (only.name.split(' ')[0] ?? '') || only.email : 'the owner';
  return (
    <NoticeBar tone="info" title="You are a member of this workspace." role="note">
      {who}: the Zernio and model keys, the ad accounts and the company name. Ask {ask} for a change there. {MAY[levelOf(people.you)]}
    </NoticeBar>
  );
}
