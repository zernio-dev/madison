/**
 * Two test workspaces of the cloud smoke test (apps/web/scripts/cloud-smoke-session.ts): fixed ids that no sign-up makes, since a new
 * workspace gets a random one. The first is in the set-up and stays there. The second is used: it has a made-up model key and a chat.
 * The made-up demo pages (`?demo=1`) open in a hosted Madison for the second only.
 */
export const SMOKE_WORKSPACE_ID = 'cloud-smoke';
export const TURNS_WORKSPACE_ID = 'cloud-smoke-turns';
