/** The Postgres setting that names the workspace of a transaction (db/client.ts › withWorkspace, schema-helpers.ts › workspaceRowSecurity). */
export const WORKSPACE_SETTING = 'app.workspace_id';

/**
 * The group role whose members row-level security holds (schema-helpers.ts › workspaceRowSecurity). Only a hosted
 * Madison with many workspaces makes it and grants it to its login roles (db/roles.ts with MADISON_MODE=cloud).
 */
export const TENANT_ROLE = 'madison_tenant';

/** The rule of `workspace.id` in madison.yaml (madison/company-schema.ts), and of `madison_workspaces.id`. */
export const WORKSPACE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** The policy of every workspace table (schema-helpers.ts › workspaceRowSecurity). */
export const WORKSPACE_POLICY = 'madison_own_workspace';
