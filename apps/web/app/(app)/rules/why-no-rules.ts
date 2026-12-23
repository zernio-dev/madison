import type { UserRulesPage } from '@madison/core/madison/user-rules/contract';
import { MADISON_PLATFORM_LABELS } from '../platform';

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * Why the list of people's rules is empty: Madison's own checks are not in it, and rules on another connection of the same ad account
 * are not read. Null when there is nothing more to say.
 */
export function whyNoRules({ own, elsewhere }: Pick<UserRulesPage, 'own' | 'elsewhere'>): string | null {
  const parts = [
    ...(own.length
      ? [
          `Madison has ${plural(own.length, 'check', 'checks')} of its own on your ad accounts. ${own.length === 1 ? 'It is' : 'They are'} under Madison's checks, not here.`,
        ]
      : []),
    ...elsewhere.map(
      ({ count, platform, customerId }) =>
        `${plural(count, 'rule', 'rules')} on another connection of the ${MADISON_PLATFORM_LABELS[platform]} account ${customerId} ${count === 1 ? 'is' : 'are'} not shown: Madison reads its ad accounts through its own connection only.`,
    ),
  ];
  return parts.length ? parts.join(' ') : null;
}
