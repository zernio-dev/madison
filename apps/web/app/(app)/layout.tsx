import type { ReactNode } from 'react';

import { AppProviders } from '@/components/shell/AppProviders';
import { AppShell } from '@/components/shell/AppShell';
import { SupportChatProvider } from '@/components/shell/SupportChat';
import { ownerEmail, type StaffSession, withStaffWorkspace } from '@/libs/auth';
import { isLocalAuth, readAuthConfig } from '@/libs/auth/config';
import { isCloudMode } from '@/libs/auth/cloud-staff';
import { ViewerProvider } from '@/libs/auth/viewer';
import { roleInWorkspace } from '@/libs/auth/workspace-owner';
import { logger } from '@madison/core/logger';
import { openRouterOn } from '@madison/core/madison/providers/openrouter';
import { hasSetup, isSelfHosted } from '@/libs/setup/self-hosted';
import { publicSiteOf } from '@/libs/site-links';
import { doesSetup } from '@/libs/setup/first-run';
import { opensWithoutSetup } from '@/libs/setup/setup-done';
import { waitsForSetup } from '@/libs/setup/setup-gate';
import { supportChatId } from '@/libs/support-chat/config';
import { activeCompanyConfig } from '@madison/core/madison/active-workspace';
import { madisonAccounts } from '@madison/core/madison/config';
import { shownCompanyName } from '@madison/core/madison/setup/company-name';

import { AccessProvider } from './access';
import { ModelNeedProvider } from './model-provider/model-need';
import { OpenRouterReturn } from './model-provider/OpenRouterReturn';
import { AccountsProvider, AdsDashboardProvider } from './platform';
import { AccessBar } from './settings/AccessBar';
import { AccountsBadge, SetupBadge } from './setup/SetupNotice';
import { UpdateButton, UpdateNotice } from './updates/UpdateNotice';
import { watchedAccounts } from './watched-accounts';

/** The frame of the set-up too. */
const DURING_SETUP = { duringSetup: true };

/** The role that decides what the pages show. When it cannot be read, the page starts as one that only reads, and reads it again (AccessProvider). */
async function shownRole(staff: StaffSession): Promise<string | null> {
  try {
    return await roleInWorkspace(staff);
  } catch (error) {
    logger.warn('[layout] the role of the person is not known', { error: String(error) });
    return 'viewer';
  }
}

export default async function AppLayout({ children }: { children: ReactNode }) {
  return withStaffWorkspace(async (staff) => {
    // A self-hosted owner's own email is an internal id (`libs/auth/local-owner.ts`) that no page shows: the email of the person of the Zernio key, or none.
    const email = isLocalAuth() ? ((await ownerEmail()) ?? '') : staff.email;
    // The product app (self-hosted, and each workspace of the cloud) has the set-up steps; the single hosted install has none. The
    // Set up tab and the dots of Ad accounts and Settings are for the person who does them: not a member of a cloud workspace, who cannot act on them.
    const doesTheSetup = hasSetup() && (await doesSetup(staff));
    const setupTab = doesTheSetup && !(await opensWithoutSetup());
    // Until the set-up is finished there is nowhere else to go: only the menu of the person stays.
    const setupOnly = await waitsForSetup();
    // A person of the cloud app leaves to its public site; any other install shows its sign-in page.
    const auth = isCloudMode() ? readAuthConfig() : null;
    const signedOutTo = auth?.mode === 'cloud' ? publicSiteOf(auth.baseUrl) : '/';
    // In the cloud, the person who does the set-up is an owner of the workspace (`doesSetup`).
    const updates = isSelfHosted() && doesTheSetup && !setupOnly;
    const role = await shownRole(staff);
    const chatRole = doesTheSetup ? 'owner' : 'member';
    return (
      <AppProviders>
        <AccountsProvider value={watchedAccounts({ accounts: madisonAccounts(), chosen: activeCompanyConfig().accounts })}>
          <AdsDashboardProvider value={activeCompanyConfig().adsDashboardUrl ?? null}>
            <SupportChatProvider websiteId={supportChatId()} person={{ userId: staff.userId, name: staff.name, email, role: chatRole }}>
              <UpdateNotice enabled={updates}>
                <AppShell
                  user={{ name: staff.name, email, image: staff.image }}
                  settingsBadge={doesTheSetup ? <SetupBadge /> : null}
                  settingsTab={isCloudMode()}
                  accountsTab={hasSetup()}
                  accountsBadge={doesTheSetup ? <AccountsBadge /> : null}
                  signedOutTo={signedOutTo}
                  setupTab={setupTab}
                  setupOnly={setupOnly}
                  yourData={isCloudMode() && doesTheSetup}
                  companyName={shownCompanyName()}
                  updateButton={updates ? <UpdateButton /> : null}
                >
                  <ViewerProvider userId={staff.userId}>
                    <AccessProvider role={role}>
                      <ModelNeedProvider>{isCloudMode() ? <AccessBar>{children}</AccessBar> : children}</ModelNeedProvider>
                      {openRouterOn(process.env) ? <OpenRouterReturn /> : null}
                    </AccessProvider>
                  </ViewerProvider>
                </AppShell>
              </UpdateNotice>
            </SupportChatProvider>
          </AdsDashboardProvider>
        </AccountsProvider>
      </AppProviders>
    );
  }, DURING_SETUP);
}
