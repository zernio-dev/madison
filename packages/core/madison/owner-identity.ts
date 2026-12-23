/**
 * The internal id of the one owner of a self-hosted Madison. Better Auth needs a value in its email column, and it is only an id:
 * no screen shows it, nobody types it, and it is not shaped like an email address (no "@"), so it can never be taken for one or
 * receive mail. Rows in other tables (chats, routines, decisions) hold it as "who did this". A real staff email of a hosted
 * Madison always has an "@", so it can never be equal to this.
 *
 * Before ZERNIO-4760 the id was an address of the made-up domain `madison.local`; the migration `0008_owner-placeholder` renames it.
 */
export const LOCAL_OWNER_ID = 'local-owner';

/** Whether a value is the internal id of the self-hosted owner. */
export const isOwnerId = (value: string | null | undefined): boolean => value?.trim().toLowerCase() === LOCAL_OWNER_ID;

/** For a line such as "Accepted by ...": the internal id reads "you", any other person's email stays as it is. */
export const whoIs = (email: string | null | undefined): string => (!email?.trim() ? 'someone' : isOwnerId(email) ? 'you' : email);
