import { installKind } from '@madison/core/madison/install-mode';

/**
 * Whether this is somebody's own install, which is the one with local sign-in. Only there do the parts of one computer work: the
 * Zernio key that signs the owner in, the ad platform login that returns to a loopback address, the model sign-ins, and the
 * earlier data of `scripts/setup`. The rule is `installKind` of install-mode.ts (MADISON_AUTH=local), the one place that
 * decides it.
 */
export const isSelfHosted = (): boolean => installKind() === 'self-hosted';

/**
 * Whether the app has the set-up steps (`/setup`, which every page leads to until its end): the product app, a self-hosted
 * install or each workspace of the cloud (`installKind` of install-mode.ts). The single hosted install with Log in with Zernio
 * has none.
 */
export const hasSetup = (): boolean => isSelfHosted() || installKind() === 'cloud';
