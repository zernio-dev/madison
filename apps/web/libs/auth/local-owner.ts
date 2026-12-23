/**
 * The internal id of the one owner of a self-hosted Madison. Better Auth needs a value in its email column, and it is only an id: no page
 * shows it, nobody types it, and it is no email address. The owner signs in with the Zernio API key (`local-auth.ts`). Its own file, so
 * that a page that must not show it can read it without the server code of `staff.ts`. Defined in core, because core builds text from it too.
 */
export { LOCAL_OWNER_ID } from '@madison/core/madison/owner-identity';
