export const EMPTY_ILLUSTRATION_PAGES = ['posts', 'api-keys', 'whatsapp', 'inbox', 'automations', 'no-data', 'creator-campaigns', 'team', 'team-invites', 'team-activity', 'profiles', 'webhooks', 'products', 'records', 'messages', 'people', 'connect'] as const;
export type EmptyIllustrationPage = (typeof EMPTY_ILLUSTRATION_PAGES)[number];
