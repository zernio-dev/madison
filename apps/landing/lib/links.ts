/** Where the page sends people. Change an address here, and every button that uses it follows. */

/**
 * Madison in the browser, the cloud: log in with Zernio, nothing to install. The page's first and easiest way in.
 */
export const APP_URL = 'https://app.madison.sh';

/** The one-click login of the cloud: the app starts the login with Zernio by itself (apps/web/app/login/page.tsx, `?start=zernio`). */
export const SIGN_IN_URL = `${APP_URL}/?start=zernio`;

/** The self-hosted Madison: the code, the install and the guides. */
export const GITHUB_URL = 'https://github.com/zernio-dev/madison';

export const SELF_HOSTING_URL = `${GITHUB_URL}/blob/main/docs/user/self-hosting.md`;

export const ZERNIO_URL = 'https://zernio.com';

export const PRIVACY_URL = `${ZERNIO_URL}/privacy-policy`;

/** Where "Chat with us" leads when the support chat cannot open (components/ChatLink.tsx). */
export const SUPPORT_URL = `${ZERNIO_URL}/support`;

/** The one command of the self-hosted install (README.md). */
export const INSTALL_COMMAND = 'npx @zernio/madison';
