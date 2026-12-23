import type { AdminPerson } from '@madison/core/madison/cloud/admin-people';

const SIGN_INS: Record<string, string> = { google: 'Google', zernio: 'Zernio' };
const ROLES: Record<string, string> = { owner: 'Owner', admin: 'Admin', member: 'Member' };

/** The people of a workspace: what Madison knows first, and last, on its own line, the name, which each person chooses. */
export function People({ people }: { people: readonly AdminPerson[] }) {
  if (people.length === 0) return <p className="py-2 text-xs text-muted-foreground">Nobody.</p>;
  return (
    <ul className="space-y-1 py-2 text-xs">
      {people.map((person) => (
        <li key={person.userId}>
          <strong>
            {person.signedInWithGoogle ? 'Has logged in with Google with this address' : 'Has not logged in with Google with this address'}
          </strong>
          : {person.email}. {ROLES[person.role] ?? person.role}. Logs in with{' '}
          {person.signIns.map((one) => SIGN_INS[one] ?? one).join(' and ') || 'nothing'}.
          <span className="block text-muted-foreground">Name: {person.name}</span>
        </li>
      ))}
    </ul>
  );
}
