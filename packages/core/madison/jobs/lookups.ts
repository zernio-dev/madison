/** What a job's agent can read itself, so the input carries the facts of the question and not everything it might want. */
export const JOB_LOOKUPS = {
  tools: ['queryGoogleAds', 'listAdAccountCampaigns', 'getAdAccountMetrics', 'listAdAccountSearchTerms', 'listAdAccountActivity'],
  note: 'Call these tools for anything the input does not carry (history, other campaigns, search terms, the activity log) instead of asking for it to be put in the input.',
} as const;
