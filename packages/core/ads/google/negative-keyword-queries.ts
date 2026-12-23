// Zero imports: the scheduler (apps/scheduler/) reads these through `@madison/core`.

export const AD_GROUP_NEGATIVES_QUERY =
  "SELECT campaign.id, ad_group.id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type FROM ad_group_criterion WHERE ad_group_criterion.negative = TRUE AND ad_group_criterion.type = 'KEYWORD' AND ad_group_criterion.status != 'REMOVED' AND ad_group.status != 'REMOVED'";
export const CAMPAIGN_NEGATIVES_QUERY =
  "SELECT campaign.id, campaign_criterion.keyword.text, campaign_criterion.keyword.match_type FROM campaign_criterion WHERE campaign_criterion.negative = TRUE AND campaign_criterion.type = 'KEYWORD'";
// One query for every shared list: reading the lists one request each went over the account's limit of Google requests a minute.
export const SHARED_LIST_NEGATIVES_QUERY =
  "SELECT shared_set.id, shared_criterion.keyword.text, shared_criterion.keyword.match_type FROM shared_criterion WHERE shared_set.type = 'NEGATIVE_KEYWORDS' AND shared_set.status != 'REMOVED' AND shared_criterion.type = 'KEYWORD'";
