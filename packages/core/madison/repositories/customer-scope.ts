import { eq, inArray, type AnyColumn, type SQL } from 'drizzle-orm';

/** One ad account, or several (the Monitor's All view reads every account Madison watches). */
export type CustomerScope = string | readonly string[];

/** `customer_id = $1` for one account, `customer_id in (...)` for several. */
export function inCustomers(column: AnyColumn, scope: CustomerScope): SQL {
  if (typeof scope === 'string') return eq(column, scope);
  return scope.length === 1 ? eq(column, scope[0]) : inArray(column, [...scope]);
}
