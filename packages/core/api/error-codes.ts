/**
 * Stable, machine-readable error codes for the Zernio API.
 *
 * Contract with API consumers:
 *   - Codes in this file are STABLE. Once shipped, the string value never changes.
 *     Consumers build i18n layers, retry policies, and alerting rules against these.
 *   - The human-readable `message` on any ApiError is NOT stable and may be reworded
 *     freely. Never branch consumer logic on message text.
 *   - New codes can be added at any time. Removing or renaming a code is a breaking
 *     change and requires a deprecation cycle.
 *
 * Naming: UPPER_SNAKE_CASE, grouped by semantic prefix. Prefix should match the
 * error `type` (e.g. `INVALID_REQUEST_*` goes with type: 'invalid_request_error').
 */

export const ErrorCodes = {
  // ─── Request-shape errors (type: invalid_request_error, HTTP 400) ───────────
  /** A required field is missing from the request body or query string. */
  MISSING_REQUIRED_FIELD: 'missing_required_field',
  /** A field has the wrong type, format, or enum value. */
  INVALID_FIELD_VALUE: 'invalid_field_value',
  UNKNOWN_FIELD: 'unknown_field',
  /** Two fields were provided that are mutually exclusive. */
  MUTUALLY_EXCLUSIVE_FIELDS: 'mutually_exclusive_fields',
  UNSUPPORTED_FILTER_COMBINATION: 'unsupported_filter_combination',
  SCOPE_REQUIRED: 'scope_required',
  METRIC_NOT_AVAILABLE: 'metric_not_available',
  GROUP_BY_NOT_AVAILABLE: 'group_by_not_available',
  RANGE_TOO_LARGE: 'range_too_large',
  SINGLE_ID_REQUIRED: 'single_id_required',
  /** A KYC document is categorically not the document that was asked for (e.g. a
   *  photo of a plant submitted as proof of address). Refused before it reaches
   *  the carrier's reviewer. */
  KYC_DOCUMENT_REJECTED: 'kyc_document_rejected',
  /** The hosted KYC link was already submitted. HTTP 410. */
  KYC_LINK_USED: 'kyc_link_used',
  /** The request body could not be parsed as JSON. */
  INVALID_JSON_BODY: 'invalid_json_body',
  /** The redirect_url param is not an absolute http(s) URL or a custom app
   *  scheme. Legacy pre-registry code: the UPPER_CASE wire value shipped
   *  on the connect endpoints, so it stays as-is per the stability contract above. */
  INVALID_REDIRECT_URL: 'INVALID_REDIRECT_URL',
  /** The uploaded file (or the whole request) exceeds the size limit. HTTP 413
   *  (explicit override). Media uploads cap at 5GB. */
  PAYLOAD_TOO_LARGE: 'payload_too_large',
  /** The resource exists but is in a state that does not allow the requested
   *  transition (e.g. activating a sequence that is already active, or one
   *  with no steps). Retrying without changing the resource will never
   *  succeed, unlike a 5xx. */
  INVALID_RESOURCE_STATE: 'invalid_resource_state',
  DUPLICATE_CONTENT: 'duplicate_content',
  /** Meta's handover protocol: another app owns this Messenger or Instagram
   *  thread, so Meta refused the send (subcode 2534037 or 2018300). HTTP 409.
   *  `details.ownerAppId` names the owner when Meta reports it. */
  NOT_THREAD_OWNER: 'not_thread_owner',
  /** The platform does not offer this capability for the account (e.g. a
   *  Message Requests folder Meta will not list for that login type). Legacy
   *  UPPER_CASE wire value: the inbox already shipped it as a raw code. */
  PLATFORM_LIMITATION: 'PLATFORM_LIMITATION',

  // ─── Auth errors (type: authentication_error, HTTP 401) ─────────────────────
  /** No API key or session token was provided. */
  MISSING_CREDENTIALS: 'missing_credentials',
  /** The provided API key or session token is invalid or expired. */
  INVALID_CREDENTIALS: 'invalid_credentials',

  // ─── Permission errors (type: permission_error, HTTP 403) ───────────────────
  /** The caller does not have the Ads add-on required for ads endpoints. */
  ADS_ADDON_REQUIRED: 'ads_addon_required',
  /** The caller's subscription tier does not include this feature. */
  FEATURE_NOT_AVAILABLE: 'feature_not_available',
  /** The platform is built but not open to customers yet (AppLovin while it withholds its Campaign Management API). */
  PLATFORM_NOT_AVAILABLE_YET: 'platform_not_available_yet',
  /** The account is suspended for a non-billing reason (abuse/TOS/manual
   *  hold); the requested action is blocked until support lifts the hold. */
  ACCOUNT_SUSPENDED: 'account_suspended',
  /** The platform integration is gated to beta users. Legacy pre-registry code:
   *  the UPPER_CASE wire value shipped on the connect endpoints (and still ships
   *  from connect/snapchat/select-profile), so it stays as-is per the stability
   *  contract above. */
  PLATFORM_BETA_RESTRICTED: 'PLATFORM_BETA_RESTRICTED',
  /** The AppSumo BYOK add-on is required before credentials can be stored. */
  BYOK_ADDON_REQUIRED: 'byok_addon_required',
  /** The account belongs to a profile beyond the owner's current plan limit. */
  PROFILE_OVER_LIMIT: 'PROFILE_OVER_LIMIT',
  /** A legacy (profile-limited) plan already holds as many accounts of this platform as it
   *  has profiles, the most it could hold back when a profile held one per platform. HTTP 403. */
  PLATFORM_ACCOUNT_LIMIT: 'platform_account_limit',
  /** The owner already has the maximum number of iMessage senders (in-flight
   *  orders count). HTTP 403. */
  IMESSAGE_SENDER_LIMIT: 'imessage_sender_limit',
  /** The billing owner exhausted the monthly free message allowance and has no
   *  payment method on file, so message sending pauses until the next period. */
  MESSAGE_ALLOWANCE_EXCEEDED: 'message_allowance_exceeded',
  /** The billing owner's team has reached the free live-ads allowance with no
   *  payment method on file, so ad syncing and ad changes pause until a card is added. */
  ADS_ALLOWANCE_EXCEEDED: 'ads_allowance_exceeded',
  /** The billing owner's team used its monthly free automation runs with no payment method on
   *  file, so flows, sequence enrollments, comment-to-DM replies and automation checks pause. */
  AUTOMATION_RUNS_ALLOWANCE_EXCEEDED: 'automation_runs_allowance_exceeded',
  /** The billing owner's team used its monthly free website events with no payment method on
   *  file, so its tracked sites stop collecting until a card is added or the month rolls over. */
  WEBSITE_EVENTS_ALLOWANCE_EXCEEDED: 'website_events_allowance_exceeded',
  /** A target account was connected for ads only (`enabled: false`) and cannot be
   *  posted to. UPPER_CASE because PUT /v1/posts already ships this wire value. */
  ACCOUNT_NOT_ENABLED_FOR_POSTING: 'ACCOUNT_NOT_ENABLED_FOR_POSTING',
  /** The account is connected for notifications only (`purpose=notifications`, free and unbilled), so it
   *  can never publish or message. Reconnecting it without the purpose lifts the restriction and bills it.
   *  UPPER_CASE like ACCOUNT_NOT_ENABLED_FOR_POSTING. HTTP 400. */
  ACCOUNT_NOTIFICATION_ONLY: 'ACCOUNT_NOTIFICATION_ONLY',
  /** The connected LinkedIn account predates a required scope (e.g. rw_conversions
   *  for the Conversions API). The user must reconnect the account through the
   *  OAuth flow to grant the new scope; LinkedIn will not silently upgrade
   *  scopes on an existing token. */
  LINKEDIN_RECONNECT_REQUIRED: 'linkedin_reconnect_required',
  /** linkedin-mentions: the account administers no organization, which LinkedIn
   *  requires to resolve a person's profile URL. HTTP 400. */
  LINKEDIN_MENTION_NO_ORGANIZATION: 'linkedin_mention_no_organization',
  /** linkedin-mentions: LinkedIn refused the person lookup (403) on every
   *  organization the account administers. HTTP 403. */
  LINKEDIN_MENTION_LOOKUP_FORBIDDEN: 'linkedin_mention_lookup_forbidden',
  /** linkedin-mentions: no company page matches the given vanity name. HTTP 404. */
  LINKEDIN_ORGANIZATION_NOT_FOUND: 'linkedin_organization_not_found',
  /** linkedin-mentions: LinkedIn did not resolve the profile URL to a member, and
   *  gives no reason (public profiles can fail too). HTTP 404. */
  LINKEDIN_PERSON_NOT_RESOLVABLE: 'linkedin_person_not_resolvable',
  /** Creating or updating a post: one or more LinkedIn @mentions could not be resolved
   *  (details.mentions lists each with its own code). HTTP 400. */
  LINKEDIN_MENTIONS_INVALID: 'linkedin_mentions_invalid',
  /** details.mentions[].code: the profile or company URL did not resolve to a LinkedIn entity. */
  /** Creating or updating a post: more profile or company URL mentions than one post may resolve. HTTP 400. */
  LINKEDIN_MENTIONS_LIMIT_EXCEEDED: 'linkedin_mentions_limit_exceeded',
  LINKEDIN_MENTION_UNRESOLVABLE: 'linkedin_mention_unresolvable',
  /** details.mentions[].code: resolving this person URL needs an account that administers a LinkedIn Page. */
  LINKEDIN_MENTION_REQUIRES_PAGE_ADMIN: 'linkedin_mention_requires_page_admin',
  /** details.mentions[].code: LinkedIn did not return the mentioned entity's name and the author gave none. */
  LINKEDIN_MENTION_NAME_UNAVAILABLE: 'linkedin_mention_name_unavailable',
  /** The connected account predates a required platform scope/permission and
   *  must be reconnected through OAuth to grant it. Platform-agnostic sibling
   *  of LINKEDIN_RECONNECT_REQUIRED (e.g. TikTok Pixel Management added after
   *  the account was first connected -- /pixel/list returns 40001 until the user
   *  reconnects). */
  RECONNECT_REQUIRED: 'reconnect_required',
  /** The requested WhatsApp business username is already taken (Meta code 147001). */
  WHATSAPP_USERNAME_UNAVAILABLE: 'whatsapp_username_unavailable',
  /** The business portfolio is not eligible to reserve a username (Meta code 147002). */
  WHATSAPP_USERNAME_INELIGIBLE: 'whatsapp_username_ineligible',
  /** The username is held on another phone number; retry with force transfer (Meta code 147005). */
  WHATSAPP_USERNAME_TRANSFER_REQUIRED: 'whatsapp_username_transfer_required',
  /** The caller's org role does not permit this action (e.g. a Member trying
   *  to manage billing, or a Billing Admin trying to transfer ownership).
   *  Distinct from FEATURE_NOT_AVAILABLE, which is plan-tier-based; this code
   *  is role-based and resolves by the org owner changing the caller's role,
   *  not by upgrading the plan. */
  INSUFFICIENT_PERMISSIONS: 'insufficient_permissions',
  AD_ACCOUNT_NOT_SELECTED: 'ad_account_not_selected',
  /** A restricted API key (one with disabled resource groups) hit a path the
   *  classification registry does not cover. Fail-closed by design: legacy
   *  full-access keys pass unregistered paths unchanged, restricted keys get
   *  this 403. */
  UNCLASSIFIED_RESOURCE: 'unclassified_resource',
  /** The connected CRM did not grant the scope this call needs (a HubSpot optional scope approved after the
   *  portal installed the app). Reconnect the CRM and approve it. HTTP 403, `details.scope` names it. */
  CRM_SCOPE_MISSING: 'crm_scope_missing',
  /** The CRM refused the call for this connection's user: field-level security, sharing, or a permission the
   *  user lacks. The CRM's own error is in `details.errors`. HTTP 403. */
  CRM_ACCESS_DENIED: 'crm_access_denied',

  // ─── Not-found errors (type: not_found, HTTP 404) ───────────────────────────
  /** The requested API path does not exist (no route matches). */
  ENDPOINT_NOT_FOUND: 'endpoint_not_found',
  /** The referenced account does not exist or is not accessible to the caller. */
  ACCOUNT_NOT_FOUND: 'account_not_found',
  /** The referenced profile does not exist or is not accessible to the caller. */
  PROFILE_NOT_FOUND: 'profile_not_found',
  /** The referenced ad does not exist or is not accessible to the caller. */
  AD_NOT_FOUND: 'ad_not_found',
  /** A generic not-found for a resource without a dedicated *_NOT_FOUND code
   *  (e.g. a keyword row scoped to the caller's accessible profiles). */
  RESOURCE_NOT_FOUND: 'resource_not_found',
  /** The CRM has no record with this id (or it was deleted or merged), or it is another object type. HTTP 404. */
  CRM_RECORD_NOT_FOUND: 'crm_record_not_found',
  /** The referenced post does not exist or is not accessible to the caller. */
  POST_NOT_FOUND: 'post_not_found',
  /** The referenced queue does not exist on that profile or is not accessible to the caller. */
  QUEUE_NOT_FOUND: 'queue_not_found',
  /** The referenced upload session does not exist (internal upload routes). */
  UPLOAD_SESSION_NOT_FOUND: 'upload_session_not_found',
  /** The referenced audience does not exist or is not accessible to the caller. */
  AUDIENCE_NOT_FOUND: 'audience_not_found',
  /** The referenced tool does not exist. */
  TOOL_NOT_FOUND: 'tool_not_found',
  /** The referenced tracking tag (e.g. a Meta Pixel) does not exist or is not
   *  accessible to the connected ads account. */
  TRACKING_TAG_NOT_FOUND: 'tracking_tag_not_found',
  /** The referenced tracking site does not exist or is not accessible to the caller. */
  TRACKING_SITE_NOT_FOUND: 'tracking_site_not_found',
  /** The referenced tracking link does not exist or is not accessible to the caller. */
  TRACKING_LINK_NOT_FOUND: 'tracking_link_not_found',
  /** No Meta Business Agent exists on this WhatsApp number yet (onboard it
   *  first), or the referenced agent item (FAQ, connector, tool, ...) does not. */
  BUSINESS_AGENT_NOT_FOUND: 'business_agent_not_found',
  /** The caller has no showcase listing to read, update or remove. */
  SHOWCASE_ENTRY_NOT_FOUND: 'showcase_entry_not_found',
  /** The referenced blog does not exist on the connected store. */
  BLOG_NOT_FOUND: 'blog_not_found',
  /** The referenced blog article does not exist in the referenced blog. */
  BLOG_ARTICLE_NOT_FOUND: 'blog_article_not_found',
  /** The referenced product does not exist on the connected store. */
  PRODUCT_NOT_FOUND: 'product_not_found',
  /** The referenced custom field does not exist or is not accessible to the caller. */
  CUSTOM_FIELD_NOT_FOUND: 'custom_field_not_found',
  /** The referenced contact does not exist or is not accessible to the caller. */
  CONTACT_NOT_FOUND: 'contact_not_found',
  /** Another contact already holds this platform identifier on the account. HTTP 409. */
  CONTACT_IDENTIFIER_TAKEN: 'contact_identifier_taken',
  /** The referenced payment method does not exist or is not attached to this customer. */
  PAYMENT_METHOD_NOT_FOUND: 'payment_method_not_found',
  /** The action incurs carrier cost (SMS sender IDs, 10DLC fees) or draws on a
   *  shared quota (Ad Library search) and the billing owner has neither a card
   *  on file nor a legacy paid plan. Add a card on the dashboard. */
  PAYMENT_REQUIRED: 'payment_required',
  /** The bank declined a card charge Zernio made on the saved card (a balance
   *  top-up). The message gives the bank's decline reason; use another card. HTTP 402. */
  CARD_DECLINED: 'card_declined',
  /** The billing owner is on balance billing and the balance is at or below $0, so new pay-per-use (SMS, calls,
   *  numbers, RCS, X actions) is refused. Add funds in Billing. Inbound traffic and connected calls are never refused.
   *  HTTP 402. */
  INSUFFICIENT_BALANCE: 'insufficient_balance',
  /** As `insufficient_balance`, but the auto-recharge monthly limit is what kept the balance at $0. Add funds in
   *  Billing or raise the limit. HTTP 402. */
  USAGE_LIMIT_REACHED: 'usage_limit_reached',
  /** The balance covers the transfer, but part of it comes from card top-ups
   *  charged under 7 days ago, which cannot be paid out to creators yet. The
   *  message names the day the transfer can be sent. HTTP 409. */
  PAYOUT_FUNDS_LOCKED: 'payout_funds_locked',
  /** The billing owner is on usage-based billing but has no payment customer record to
   *  attach a card to; support has to repair the billing setup. */
  BILLING_SETUP_INCOMPLETE: 'billing_setup_incomplete',
  /** The plan was granted by the Zernio team (it has no payment customer record), so self-serve billing changes are refused: contact support. HTTP 409. */
  PLAN_MANAGED_MANUALLY: 'plan_managed_manually',
  /** The tax service cannot place the submitted billing address (postal code, state
   *  and country do not resolve to one tax location), so invoices could never
   *  finalize against it. Fix the address and resubmit. */
  INVALID_BILLING_ADDRESS: 'invalid_billing_address',
  /** A card payment over EUR 400 (VAT included) takes a full invoice, which
   *  needs the billing name and street address; only the country and postal
   *  code are on file. Add the full address and resubmit. Nothing was charged. */
  BILLING_ADDRESS_REQUIRED: 'billing_address_required',
  /** The tax service rejected the format of the submitted business tax ID for its
   *  type (an EIN with the wrong shape, for example). Fix the value and
   *  resubmit. */
  INVALID_TAX_ID: 'invalid_tax_id',
  /** The referenced API key does not exist or is not owned by the caller. */
  API_KEY_NOT_FOUND: 'api_key_not_found',
  /** The referenced OAuth client has never been authorized by the caller. */
  OAUTH_CLIENT_NOT_FOUND: 'oauth_client_not_found',
  /** The referenced webhook does not exist on the caller's account. */
  WEBHOOK_NOT_FOUND: 'webhook_not_found',
  /** The referenced SIP trunk does not exist or is not owned by the caller. */
  SIP_TRUNK_NOT_FOUND: 'sip_trunk_not_found',
  /** The referenced phone-number stock watch does not exist or is not owned by the caller. */
  STOCK_WATCH_NOT_FOUND: 'stock_watch_not_found',
  /** The referenced invoice does not exist. */
  INVOICE_NOT_FOUND: 'invoice_not_found',
  /** The referenced inbox conversation does not exist on the given account.
   *  Conversations are scoped to a SocialAccount (`accountId` is required on
   *  every conversation endpoint), so this fires either when the
   *  `conversationId` is unknown or when it exists on a different account
   *  than the one supplied — the distinction is intentionally not exposed. */
  CONVERSATION_NOT_FOUND: 'conversation_not_found',
  EPISODE_NOT_FOUND: 'episode_not_found',
  /** The referenced message does not exist inside the given conversation. */
  MESSAGE_NOT_FOUND: 'message_not_found',
  /** No attachment at the requested index, or one whose media the platform will
   *  no longer serve (an expired CDN link the message node cannot re-mint). */
  ATTACHMENT_NOT_FOUND: 'attachment_not_found',
  ATTACHMENT_FETCH_FAILED: 'attachment_fetch_failed',
  /** The authenticated User document was not found in the database. This shouldn't
   *  normally happen: the API sign-in step resolved a credential to a user id,
   *  but the doc no longer exists (account deleted between auth and the
   *  followup read). Distinct from MISSING_CREDENTIALS / INVALID_CREDENTIALS
   *  which are auth-layer issues. */
  USER_NOT_FOUND: 'user_not_found',
  /** The referenced workflow does not exist or is not accessible to the caller. */
  WORKFLOW_NOT_FOUND: 'workflow_not_found',
  WORKFLOW_CONVERSATION_BUSY: 'workflow_conversation_busy',
  /** The referenced platform video does not exist (e.g. an unknown YouTube
   *  video ID passed to an analytics endpoint). */
  VIDEO_NOT_FOUND: 'video_not_found',
  /** The video exists and belongs to the account, but carries no caption track
   *  at all, or none in the requested language. Distinct from VIDEO_NOT_FOUND:
   *  the caller asked about a real video of theirs. */
  CAPTIONS_NOT_FOUND: 'captions_not_found',
  SUPPORT_TICKET_NOT_FOUND: 'support_ticket_not_found',
  /** The referenced support assistant run does not exist, or was not started by the caller's team. */
  SUPPORT_RUN_NOT_FOUND: 'support_run_not_found',
  /** The referenced support assistant thread has no run started by the caller's team;
   *  an unknown thread and a foreign one answer alike. */
  SUPPORT_THREAD_NOT_FOUND: 'support_thread_not_found',
  /** The referenced provisioned WhatsApp phone number does not exist for this owner. */
  WHATSAPP_NUMBER_NOT_FOUND: 'whatsapp_number_not_found',
  /** Meta already reports this number as VERIFIED; requesting/verifying a code is a no-op. */
  WHATSAPP_NUMBER_ALREADY_VERIFIED: 'whatsapp_number_already_verified',
  WHATSAPP_NUMBER_IN_USE: 'whatsapp_number_in_use',
  /** The provisioned number is already connected to WhatsApp; requesting a code again would reach Meta for a consumed pre-verified id. */
  WHATSAPP_NUMBER_ALREADY_CONNECTED: 'whatsapp_number_already_connected',
  /** Meta refuses this already-live number for WhatsApp (136021); it stays in service for calls and SMS, unswapped. */
  NUMBER_NOT_WHATSAPP_ELIGIBLE: 'number_not_whatsapp_eligible',
  /** The referenced KYC document does not exist for this owner (or the id is unknown). */
  DOCUMENT_NOT_FOUND: 'document_not_found',
  /** The referenced hosted-upload-link token does not exist (the token in a hosted upload link). */
  UPLOAD_TOKEN_NOT_FOUND: 'upload_token_not_found',
  /** No public Instagram Business or Creator account has the requested username. */
  INSTAGRAM_PROFILE_NOT_FOUND: 'instagram_profile_not_found',
  /** The pending OAuth data token does not exist or already expired
   *  (10-minute TTL). */
  PENDING_OAUTH_DATA_NOT_FOUND: 'pending_oauth_data_not_found',
  /** The hosted-upload-link token has expired. HTTP 410 (explicit override). */
  UPLOAD_TOKEN_EXPIRED: 'upload_token_expired',
  /** The hosted file-picker session does not exist, expired (30 minutes) or was
   *  already used. Create a new one with POST /v1/files/picker-sessions. */
  PICKER_SESSION_NOT_FOUND: 'picker_session_not_found',
  /** The referenced verification does not exist for this account, or was
   *  already reaped (verification records live 24 hours). */
  VERIFICATION_NOT_FOUND: 'verification_not_found',

  // ─── Precondition errors (type: invalid_request_error, HTTP 422) ────────────
  /** The connected account requires a platform-specific linked account that is missing
   *  (e.g. Instagram ads need a linked Facebook account). */
  LINKED_ACCOUNT_REQUIRED: 'linked_account_required',
  QUERY_TOO_LARGE: 'query_too_large',
  /** The profile holds several accounts that match, and the operation did not
   *  say which one. Reconnecting cannot fix this (it adds another account);
   *  the caller passes an explicit accountId. Unreachable while
   *  {profileId, platform} stays unique in the accounts collection. */
  AMBIGUOUS_ACCOUNT: 'ambiguous_account',
  /** The connected token can see the requested ad account, but the platform
   *  marks it unusable for ads (disabled, closed, under review, settlement
   *  pending). `details.accountStatus` carries the platform's own status code
   *  when it was read up front; a Meta write refused for the account status
   *  (HTTP 422) carries the create failure report instead. */
  AD_ACCOUNT_UNUSABLE: 'ad_account_unusable',
  /** Meta refused the write because the ad account has no usable payment method; `details.fix` links to its billing. */
  AD_ACCOUNT_PAYMENT_REQUIRED: 'ad_account_payment_required',
  /** A business admin has to accept a Meta policy (the non-discrimination certification) before the ad account can run ads. */
  AD_ACCOUNT_POLICY_NOT_ACCEPTED: 'ad_account_policy_not_accepted',
  /** Meta holds the Facebook user behind the connection at a security check (code 31); they clear it by logging in to Facebook. */
  META_SECURITY_CHECK_REQUIRED: 'meta_security_check_required',
  /** Meta temporarily blocked the Facebook user behind the connection from this action; retry later. */
  META_ACTION_BLOCKED: 'meta_action_blocked',
  /** The WhatsApp number of a click-to-WhatsApp ad is no longer linked to the Facebook Page. */
  WHATSAPP_NUMBER_NOT_LINKED: 'whatsapp_number_not_linked',
  /** The platform refused the audience: a targeting option is invalid, retired, or not allowed in the ad's special category. */
  INVALID_TARGETING: 'invalid_targeting',
  LEAD_ADS_TERMS_NOT_ACCEPTED: 'lead_ads_terms_not_accepted',
  VERIFIED_ADVERTISER_REQUIRED: 'verified_advertiser_required',
  META_AD_CONSENT_REQUIRED: 'meta_ad_consent_required',
  INSTAGRAM_ACCOUNT_RESTRICTED: 'instagram_account_restricted',
  POST_NOT_BOOSTABLE: 'post_not_boostable',
  BUDGET_TOO_LOW: 'budget_too_low',
  META_OBJECT_NOT_ACCESSIBLE: 'meta_object_not_accessible',
  /** A WhatsApp template name exists in several languages and the request did
   *  not say which; `details.languages` lists them. */
  AMBIGUOUS_TEMPLATE: 'ambiguous_template',
  /** No WhatsApp template with that name (and language, when given) on the WABA. */
  TEMPLATE_NOT_FOUND: 'template_not_found',
  /** A template the operation needs is still in Meta review; retry after `retryAfterSeconds`. */
  TEMPLATE_PENDING: 'template_pending',
  /** Meta rejected, paused or disabled a template the operation needs; `details.status` / `details.reason` say why. */
  TEMPLATE_REJECTED: 'template_rejected',
  /** The platform's ads integration is not connected (e.g. xads, tiktokads, googleads). */
  ADS_CONNECTION_REQUIRED: 'ads_connection_required',
  /** The ads connection was made read-only (`scopes=ads_read`), so it cannot change anything on the ad platform. Reconnect with `scopes=ads`. HTTP 403. */
  ADS_CONNECTION_READ_ONLY: 'ads_connection_read_only',
  /** The ads connection is in place but its login reaches no ad account (a TikTok login with no advertiser). HTTP 422. */
  ADS_NO_AD_ACCOUNTS: 'ads_no_ad_accounts',
  ACCOUNT_DISCONNECTED: 'account_disconnected',
  /** The account's last publishes all failed with the same account-level error (suspended, restricted, identity
   *  check, expired login), so a publish-now would fail the same way. Scheduled posts are still accepted; a successful
   *  publish or a reconnect clears it. HTTP 422. */
  ACCOUNT_RESTRICTED: 'account_restricted',
  /** The connected ads account has not created a tracking tag (pixel + platform
   *  Conversions API key) yet, so there is nothing to send conversion events to.
   *  Distinct from ADS_CONNECTION_REQUIRED, which is about the ads account itself. */
  TRACKING_TAG_REQUIRED: 'tracking_tag_required',
  /** The tracking tag cannot be installed on the connected site (no widget
   *  areas, scripts stripped by the site, missing permissions, or a hosted plan
   *  that forbids scripts). `details.reason` carries the machine-readable cause
   *  and `details.hint` the manual alternative. Nothing is left on the site. HTTP 422. */
  TRACKING_TAG_INSTALL_BLOCKED: 'tracking_tag_install_blocked',
  /** Meta rejected the Meta Business Agent call because the merchant has not
   *  accepted the Business Agent terms in WhatsApp Manager (or Zernio has not
   *  accepted the Tech Provider terms). Only a person can do that. HTTP 403. */
  BUSINESS_AGENT_TERMS_NOT_ACCEPTED: 'business_agent_terms_not_accepted',
  /** The WhatsApp number cannot run Meta Business Agent (vertical, country,
   *  standing, verification, or another AI product already on the number). */
  BUSINESS_AGENT_NOT_ELIGIBLE: 'business_agent_not_eligible',
  /** The Meta Business Agent state rejects the write (duplicate name, already
   *  onboarded, ...). HTTP 409. */
  BUSINESS_AGENT_CONFLICT: 'business_agent_conflict',
  /** The connected account cannot be resolved to the needed Instagram Business Account ID. */
  INSTAGRAM_BUSINESS_ACCOUNT_UNRESOLVED: 'instagram_business_account_unresolved',
  /** Instagram catalog audio (/ig_audio search + Reels audioConfiguration) only
   *  exists on graph.facebook.com, so it needs an account connected via the
   *  Facebook Login method; classic Instagram Login accounts must reconnect
   *  choosing "Facebook". Verified live 2026-08-10 (code 100 subcode 33 on
   *  graph.instagram.com). */
  INSTAGRAM_AUDIO_REQUIRES_FACEBOOK_LOGIN: 'instagram_audio_requires_facebook_login',
  /** Meta documents the paid partnership container params (is_paid_partnership,
   *  branded_content_sponsor_ids) for the Instagram API with Facebook Login only,
   *  so classic Instagram Login accounts must reconnect choosing "Facebook". */
  INSTAGRAM_PAID_PARTNERSHIP_REQUIRES_FACEBOOK_LOGIN: 'instagram_paid_partnership_requires_facebook_login',
  /** Liking media and comments needs instagram_manage_engagement, and only
   *  Facebook Login for Business can grant it: the Instagram Login flavor
   *  offers just the four instagram_business_* scopes, so an account connected
   *  that way must reconnect choosing "Facebook". Permanent for that
   *  connection, not a pending approval. */
  INSTAGRAM_LIKES_REQUIRE_FACEBOOK_LOGIN: 'instagram_likes_require_facebook_login',
  /** Meta serves business_discovery on graph.facebook.com only (graph.instagram.com
   *  answers code 100 "nonexisting field"), so an account connected with classic
   *  Instagram Login must reconnect choosing "Facebook". */
  INSTAGRAM_BUSINESS_DISCOVERY_REQUIRES_FACEBOOK_LOGIN: 'instagram_business_discovery_requires_facebook_login',
  INSTAGRAM_PRODUCT_TAGS_REQUIRE_FACEBOOK_LOGIN: 'instagram_product_tags_require_facebook_login',
  INSTAGRAM_COLLABORATORS_REQUIRE_FACEBOOK_LOGIN: 'instagram_collaborators_require_facebook_login',
  INSTAGRAM_LIVE_MEDIA_REQUIRES_FACEBOOK_LOGIN: 'instagram_live_media_requires_facebook_login',
  INSTAGRAM_TAGGED_MEDIA_REQUIRES_FACEBOOK_LOGIN: 'instagram_tagged_media_requires_facebook_login',
  INSTAGRAM_HASHTAG_SEARCH_REQUIRES_FACEBOOK_LOGIN: 'instagram_hashtag_search_requires_facebook_login',
  INSTAGRAM_HASHTAG_NOT_FOUND: 'instagram_hashtag_not_found',
  INSTAGRAM_HASHTAG_SEARCH_LIMIT_REACHED: 'instagram_hashtag_search_limit_reached',
  INSTAGRAM_MENTIONS_REQUIRE_FACEBOOK_LOGIN: 'instagram_mentions_require_facebook_login',
  INSTAGRAM_THREADS_ADS_IDENTITY_REQUIRES_FACEBOOK_LOGIN: 'instagram_threads_ads_identity_requires_facebook_login',
  /** A Responsive Display Ad request was missing at least one square marketing image. */
  MISSING_SQUARE_IMAGE: 'missing_square_image',
  /** The ad exists but its creative format does not expose a commentable
   *  underlying post (e.g. Story ads, Dynamic Product Ads, or creatives
   *  without an effective_object_story_id / effective_instagram_media_id). */
  AD_NOT_COMMENTABLE: 'ad_not_commentable',
  /** `stage: true` was sent for an ad object on a network whose changes cannot
   *  be staged yet. Staging currently supports Meta and Google. */
  STAGING_NOT_SUPPORTED: 'staging_not_supported',
  /** Confirming a staged ad change found the object changed on the network
   *  since it was staged. HTTP 409; `details.current` carries the live values. */
  CHANGE_TARGET_CHANGED: 'change_target_changed',
  /** The ad change is no longer staged (it already failed), so it cannot be
   *  confirmed or discarded. HTTP 409. */
  CHANGE_NOT_STAGED: 'change_not_staged',
  /** A confirm of this ad change started and its end was never recorded, so the
   *  write may or may not have reached the network. Never retried automatically. HTTP 409. */
  CHANGE_OUTCOME_UNKNOWN: 'change_outcome_unknown',
  /** Confirming a staged ad write that acts on a list (a bulk status change, a
   *  set of recommendations) reached the network and some items failed. The change
   *  ends as failed; `details` carries the per-item answer. HTTP 409. */
  CHANGE_PARTLY_APPLIED: 'change_partly_applied',
  /** A confirm of an ad change started a long write that still runs: its result is read later. HTTP 504. */
  CHANGE_IN_PROGRESS: 'change_in_progress',
  /** A valid payment method is required before this purchase/provisioning
   *  action. HTTP 402 (explicit override). */
  PAYMENT_METHOD_REQUIRED: 'payment_method_required',
  /** The customer already has the maximum number of saved payment methods (3). */
  TOO_MANY_PAYMENT_METHODS: 'too_many_payment_methods',
  /** Can't remove the last payment method: the account has billable usage this
   *  period (3+ accounts, accrued usage, or an active WhatsApp number). The
   *  user must Switch to Free first (which charges the accrued usage). */
  LAST_PAYMENT_METHOD_BLOCKED_BILLABLE_USAGE: 'last_payment_method_blocked_billable_usage',
  /** Can't remove the last payment method: there's an unpaid invoice. The user
   *  must settle it first. */
  LAST_PAYMENT_METHOD_BLOCKED_OPEN_INVOICE: 'last_payment_method_blocked_open_invoice',
  /** Can't remove the last payment method: a Switch-to-Free is in flight; the
   *  final usage charge hasn't settled yet. Retry after the contract transition. */
  LAST_PAYMENT_METHOD_BLOCKED_SWITCH_IN_FLIGHT: 'last_payment_method_blocked_switch_in_flight',
  /** Can't remove the last payment method: the user is on legacy subscription billing
   *  and has one or more active subscriptions (main plan and/or addons). Removing
   *  the card would orphan those subs (next renewal fails → past_due → revoke).
   *  The user must cancel the subscription(s) first. The UI offers a direct
   *  jump to the Cancel flow (main sub) or the per-addon cancel buttons. */
  LAST_PAYMENT_METHOD_BLOCKED_ACTIVE_SUBSCRIPTION: 'last_payment_method_blocked_active_subscription',
  /** The target platform does not support the requested inbox surface
   *  (messages/comments/reviews) at all. Documented as the `code` enum value
   *  on /v1/inbox/comments, /v1/inbox/conversations, and surfaces that gate
   *  by INBOX_PLATFORMS. Distinct from PLATFORM_API_ERROR (upstream rejected)
   *  and from a hand-rolled "TikTok comments not implemented" message: this
   *  is the stable signal that the platform itself does not expose the API. */
  PLATFORM_NOT_SUPPORTED: 'platform_not_supported',
  /** The IMAP server rejected the login: wrong password, an app password needed, or IMAP access turned off. */
  IMAP_AUTH_FAILED: 'imap_auth_failed',
  /** The provider only accepts an app password from other apps; `details.helpUrl` says where to create one. */
  APP_PASSWORD_REQUIRED: 'app_password_required',
  /** The address belongs to Google or Microsoft mail, which connects with OAuth, never a password; `details.discovery` names the connect to use. */
  USE_OAUTH: 'use_oauth',
  /** IMAP access is switched off in the mailbox settings (GMX, web.de, Yandex, Zoho). */
  IMAP_DISABLED: 'imap_disabled',
  /** The IMAP server did not answer: wrong host or port, DNS failure, or a blocked port. */
  IMAP_UNREACHABLE: 'imap_unreachable',
  /** The mail server's certificate is for another name; `details.certificateHost` is the name to use instead. */
  TLS_HOSTNAME_MISMATCH: 'tls_hostname_mismatch',
  /** The mail server's certificate chain cannot be verified, so no password was sent. */
  TLS_UNTRUSTED: 'tls_untrusted',
  /** The SMTP server did not answer; port 465 may be blocked, try 587 with STARTTLS. */
  SMTP_UNREACHABLE: 'smtp_unreachable',
  /** IMAP accepted the login but SMTP rejected it: reading works, sending does not. */
  SMTP_AUTH_FAILED: 'smtp_auth_failed',
  /** Too many failed sign-ins: wait before retrying so the provider does not lock the mailbox. */
  TOO_MANY_ATTEMPTS: 'too_many_attempts',
  /** The mail provider cannot connect directly (Proton Mail needs its local Bridge). */
  PROVIDER_UNSUPPORTED: 'provider_unsupported',
  /** No mail server settings were found for the domain; pass `imap` and `smtp` explicitly. */
  DISCOVERY_FAILED: 'discovery_failed',
  /** The mailbox stopped accepting its password and polling is paused; `details.reconnectUrl` reconnects it in place. */
  ACCOUNT_RECONNECT_REQUIRED: 'account_reconnect_required',
  /** An organization connection's admin grant is missing or incomplete (delegation not added, consent not given, permissions missing); `message` says which. */
  ORG_GRANT_INCOMPLETE: 'org_grant_incomplete',
  /** WeChat refused the call because the caller's IP is not on the Official
   *  Account's API IP whitelist; `details.ips` lists the egress IPs to add. */
  WECHAT_IP_NOT_WHITELISTED: 'wechat_ip_not_whitelisted',
  /** The account was connected without the scope area (email, calendar, files,
   *  contacts) this endpoint needs, or the provider reports the grant lacks it;
   *  `details.grantedAreas` / `details.missingArea` say which. Reconnect with
   *  the wider `scopes=` to grant it. */
  ACCOUNT_SCOPE_MISSING: 'account_scope_missing',
  /** A Microsoft tenant policy requires an administrator to approve the app
   *  before Zernio can read this account; `details.adminConsentUrl` is the link
   *  an admin opens. */
  ADMIN_CONSENT_REQUIRED: 'admin_consent_required',
  /** A Microsoft login has no Exchange Online mailbox (no license, inactive,
   *  soft-deleted or on-premises), so every mail request for it fails. Assign
   *  an Exchange license or connect a user that has a mailbox. */
  MAILBOX_NOT_AVAILABLE: 'mailbox_not_available',
  /** The single-shot code exchange cannot finish the connect: it would store
   *  the login's own id as platformUserId, one string for every destination
   *  under that login. Complete through the endpoint named in the message. */
  PLATFORM_REQUIRES_DESTINATION: 'platform_requires_destination',
  /** Account deletion couldn't finalize the user's usage-based billing with the
   *  payment provider (e.g. it was unreachable when ending the contract).
   *  Deletion is aborted so the pending balance isn't orphaned. Transient — retry. */
  BILLING_FINALIZATION_FAILED: 'billing_finalization_failed',
  /** The action requires the usage-based billing model and the
   *  caller is still on the legacy per-seat plan. Used to gate international
   *  WhatsApp numbers (US-only on the legacy plan; every other country is billed
   *  via usage events). The client should prompt an upgrade. HTTP 422.
   *  Ad accounts by Zernio (enrollment and connect) answer it with HTTP 409 and
   *  `details.switchUrl` (Billing, where the workspace switches to usage-based billing). */
  USAGE_BILLING_REQUIRED: 'usage_billing_required',
  /** The action needs the prepaid balance billing model (auto-recharge settings) and the
   *  billing owner is not on it yet. HTTP 409. */
  BALANCE_BILLING_REQUIRED: 'balance_billing_required',
  /** The funding step's card total changed between what the payer saw and the invoice (tax worked out again); nothing
   *  was charged. HTTP 409, `details.totalCents` is the new total. */
  FUNDING_TOTAL_CHANGED: 'funding_total_changed',
  /** The bonus credit the funding step showed is no longer what the payment earns (its cap was reached, or the offer
   *  ended); nothing was charged. HTTP 409, `details.bonusCents` is what it earns now. */
  FUNDING_BONUS_CHANGED: 'funding_bonus_changed',
  /** A new funding payment found one the payer made on the payment provider's hosted page already paid: it was credited and nothing
   *  more was charged. HTTP 409. */
  HOSTED_PAYMENT_CREDITED: 'hosted_payment_credited',
  /** The dashboard tab runs card or funding code older than the server requires; nothing was saved and no new payment started. Reload the page. HTTP 409. */
  CLIENT_OUTDATED: 'client_outdated',
  /** Meta rejected lead form creation with its generic capability error
   *  (code 3). Normally means the Facebook Page hasn't accepted the Lead Ads
   *  Terms of Service. HTTP 422. */
  LEAD_FORM_CREATION_BLOCKED: 'lead_form_creation_blocked',
  /** The CRM refused the values: a validation rule, a required field, a bad picklist value or an unknown field.
   *  The CRM's own errors are in `details.errors` (each with its code, message and fields). HTTP 422. */
  CRM_VALIDATION_FAILED: 'crm_validation_failed',

  // ─── Conflict errors (type: invalid_request_error, explicit 409) ────────────
  /** The accepting user still owns a team with members, so joining another team would pull them in too.
   *  Temporary until a user can belong to several teams. HTTP 409. */
  TEAM_HAS_MEMBERS: 'team_has_members',
  /** The accepting user is already an active member of the invite's workspace: an invite never changes the role of someone who is in. HTTP 409. */
  ALREADY_MEMBER: 'already_member',
  /** The target profile already holds this account, or (for ads platforms, which stay one
   *  per profile) an account of the same platform. HTTP 409. */
  PROFILE_PLATFORM_CONFLICT: 'profile_platform_conflict',
  /** The CRM refused a create as a duplicate (HubSpot: the email belongs to a contact; Salesforce: a duplicate
   *  rule). `details.existingId` is the existing record when the CRM names it. HTTP 409. */
  CRM_DUPLICATE_RECORD: 'crm_duplicate_record',
  /** The account already owns another profile with this name (a name is unique per
   *  account). Surfaced on create or when renaming a profile onto a name
   *  that clashes with a sibling. HTTP 409. */
  PROFILE_NAME_CONFLICT: 'profile_name_conflict',
  PROFILE_EXTERNAL_ID_CONFLICT: 'profile_external_id_conflict',
  /** The profile already has a queue with this name (a name is unique per profile). HTTP 409. */
  QUEUE_NAME_CONFLICT: 'queue_name_conflict',
  /** The group's creator already owns another account group with this name
   *  (a name is unique per creator). Surfaced on create or rename. HTTP 409. */
  ACCOUNT_GROUP_NAME_CONFLICT: 'account_group_name_conflict',
  /** The platform answered that an OAuth app's client ID or secret is wrong, so it was not saved. HTTP 400. */
  OAUTH_APP_KEYS_REJECTED: 'oauth_app_keys_rejected',
  /** Removing this OAuth app would disconnect accounts that connected through it; resend with confirm=true. HTTP 409. */
  OAUTH_APP_IN_USE: 'oauth_app_in_use',
  /** The workspace already has an app with this client ID on this platform. HTTP 409. */
  OAUTH_APP_ALREADY_EXISTS: 'oauth_app_already_exists',
  /** The account given as a tracking site's store is not a Shopify, WordPress, Wix or Webflow store. HTTP 400. */
  STORE_NOT_SUPPORTED: 'store_not_supported',
  /** A tracking site's store does not say which website it runs on and no `url` was sent. HTTP 400. */
  STORE_URL_UNKNOWN: 'store_url_unknown',
  /** The store already has a tracking site in this workspace; `details.siteId` names it. HTTP 409. */
  STORE_ALREADY_TRACKED: 'store_already_tracked',
  /** Another tracking site already uses this custom hostname. HTTP 409. */
  CUSTOM_HOSTNAME_TAKEN: 'custom_hostname_taken',
  /** The OAuth sign-in behind this selection was already used by an earlier
   *  selection or has expired, so no refresh token can be stored. Start a new
   *  sign-in. HTTP 409. */
  OAUTH_SIGN_IN_CONSUMED: 'oauth_sign_in_consumed',
  SUPPORT_TICKET_CLAIM_CONFLICT: 'support_ticket_claim_conflict',
  /** The automation changed since the caller read it: its `version` no longer matches the
   *  request's If-Match. Read it again before editing. HTTP 409. */
  AUTOMATION_STALE: 'automation_stale',
  /** The hosted-upload-link token has already been used to complete an upload.
   *  HTTP 409 (explicit override). */
  UPLOAD_TOKEN_ALREADY_USED: 'upload_token_already_used',
  /** The workspace already holds the maximum number of active sender IDs
   *  (runaway-loop circuit breaker, default 1,000). Raised via support
   *  (the account's alpha sender ID cap). HTTP 403. */
  SENDER_ID_LIMIT_REACHED: 'sender_id_limit_reached',
  /** The team already keeps the maximum number of automation templates; delete one to save another. HTTP 409. */
  AUTOMATION_TEMPLATE_LIMIT: 'automation_template_limit',
  /** A sender-id cap-raise request is already awaiting review; one at a time. HTTP 409. */
  SENDER_ID_RAISE_PENDING: 'sender_id_raise_pending',
  /** The message recipient previously opted out (e.g. replied STOP) and the
   *  carrier will not deliver to them from this sender. HTTP 409. */
  RECIPIENT_OPTED_OUT: 'recipient_opted_out',
  /** The buyer-chosen area code (NDC) has no deliverable phone-number inventory
   *  right now. Pick another area or retry without areaCode. HTTP 409. */
  AREA_CODE_UNAVAILABLE: 'area_code_unavailable',
  /** The exact phone number the buyer claimed is no longer available (or Meta
   *  cannot use it). Pick another number. HTTP 409. */
  PHONE_NUMBER_UNAVAILABLE: 'phone_number_unavailable',
  /** The whole country + type pool has no deliverable phone-number inventory and
   *  cannot be pre-ordered right now. `details.undeliverableUntil` is when the
   *  first held-back number becomes sellable again. HTTP 409. */
  COUNTRY_OUT_OF_STOCK: 'country_out_of_stock',
  /** The area covering the registered address (a geographic-match country) has
   *  no stock, but the carrier can source a number there. Nothing was created;
   *  `details` carries { areaCode, areaName, estimatedWeeks, billedWhenActive }.
   *  Resubmit the same body with `preOrder: true` to place it. HTTP 409. */
  AREA_PRE_ORDER_AVAILABLE: 'area_pre_order_available',
  /** The iMessage sender handle is already registered to a different profile.
   *  One sender maps to exactly one account (inbound webhooks route by sender
   *  handle). HTTP 409 (explicit override). */
  IMESSAGE_SENDER_CONFLICT: 'imessage_sender_conflict',
  /** The iMessage sender is still being set up (ordering or activating); the
   *  provider already charged the order, so support handles changes. HTTP 409. */
  IMESSAGE_SENDER_SETTING_UP: 'imessage_sender_setting_up',
  /** Call forwarding exists only on phone senders Zernio ordered (they carry the provider's call add-on); a BYO or
   *  email sender has none. HTTP 400. */
  IMESSAGE_CALL_FORWARDING_UNAVAILABLE: 'imessage_call_forwarding_unavailable',
  /** A post's scheduledFor collides with another post occupying that slot in the same queue
   *  (a queue slot holds one post). HTTP 409 (explicit override). */
  QUEUE_SLOT_CONFLICT: 'queue_slot_conflict',
  /** The post's workspace is scheduled for deletion, so nothing is published or
   *  scheduled there until the deletion is cancelled. HTTP 409 (explicit override). */
  WORKSPACE_DELETION_SCHEDULED: 'workspace_deletion_scheduled',
  /** The caller's own account, or the payer of the balance it spends, is scheduled for deletion: dashboard writes get 409, new balance
   *  spend (outbound sends, number purchases) gets 402 like the $0 refusal. */
  ACCOUNT_DELETION_SCHEDULED: 'account_deletion_scheduled',
  /** The store already syncs to that catalog, or a sync run is already in
   *  progress. HTTP 409 (explicit override). */
  CATALOG_SYNC_CONFLICT: 'catalog_sync_conflict',
  /** A reconnect (force=true) authorized a different platform user or Page than the
   *  connected account. Same value as the OAuth redirect's `error=` for this case.
   *  HTTP 409 (explicit override). */
  RECONNECT_ACCOUNT_MISMATCH: 'reconnect_account_mismatch',
  /** The login authorized a different account than the `expectedPlatformUserId` /
   *  `expectedUsername` the connect was started with. Same value as the OAuth
   *  redirect's `error=` for this case. HTTP 409 (explicit override). */
  ACCOUNT_MISMATCH: 'account_mismatch',
  INSTAGRAM_IDENTITY_UNCONFIRMED: 'instagram_identity_unconfirmed',
  /** The support assistant thread already has a run queued or running. Poll that run,
   *  then send the next message. HTTP 409 (explicit override). */
  SUPPORT_RUN_IN_PROGRESS: 'support_run_in_progress',
  /** A keyword or search term rule's daily history is still being loaded from Google, a few days per run. Retry later. HTTP 409. */
  HISTORY_LOADING: 'history_loading',

  // ─── Idempotency errors (type: invalid_request_error, explicit 409/422) ─────
  /** An Idempotency-Key request is still being processed (or a concurrent retry
   *  holds the key). Safe to retry after a short backoff. HTTP 409. */
  IDEMPOTENCY_CONFLICT: 'idempotency_conflict',
  /** The Idempotency-Key was already used with a DIFFERENT request body. Use a
   *  fresh key for a different request. HTTP 422. */
  IDEMPOTENCY_KEY_REUSED: 'idempotency_key_reused',

  // ─── Email API errors (connected Gmail and Outlook mailboxes) ────────────────
  /** `from` is not an address this mailbox may send as: outside Gmail's send-as list (HTTP 400) or refused by the
   *  provider (Outlook ErrorSendAsDenied, HTTP 403). Same code at both stages; branch on it, not the status. */
  FROM_NOT_ALLOWED: 'from_not_allowed',
  /** `appendSignature: true` but the sending address has no signature Zernio can read. HTTP 400. */
  SIGNATURE_UNAVAILABLE: 'signature_unavailable',
  /** The feature does not exist for this mailbox provider; the message names the capability. HTTP 400. */
  UNSUPPORTED_FOR_PROVIDER: 'unsupported_for_provider',
  /** A calendar reminder override asks for a method the provider does not have (email on Outlook). HTTP 400. */
  REMINDER_METHOD_UNSUPPORTED: 'reminder_method_unsupported',
  /** The draft changed since the `If-Match` version: the user or another caller edited it. The current draft is in
   *  `details.draft`. HTTP 412. */
  DRAFT_CONFLICT: 'draft_conflict',
  /** The draft is being sent; an edit or a second send waits until that finishes. HTTP 409. */
  DRAFT_SENDING: 'draft_sending',
  /** The draft is gone: deleted, trashed or already sent from the mail client. HTTP 404. */
  DRAFT_NOT_FOUND: 'draft_not_found',
  /** The attachments add up to more than the provider takes in one mail; `details.limitBytes` gives the limit. HTTP 413. */
  ATTACHMENT_TOO_LARGE: 'attachment_too_large',
  /** The Outlook account cannot open that shared mailbox: it does not exist, or the user has no Full Access to it. HTTP 403. */
  SHARED_MAILBOX_ACCESS_DENIED: 'shared_mailbox_access_denied',
  /** The mail provider timed out or failed on its side. Retryable. HTTP 502. */
  PROVIDER_UNAVAILABLE: 'provider_unavailable',

  // ─── Rate limit errors (type: rate_limit_error, HTTP 429) ───────────────────
  /** The caller exceeded the request rate limit on this endpoint. */
  RATE_LIMITED: 'rate_limited',
  /** The account reached its daily outbound email cap. `retryAfterSeconds`
   *  says when the window resets. */
  EMAIL_SEND_CAP_REACHED: 'email_send_cap_reached',
  /** Meta refused an ad account spend limit change: the daily allowance of 10 changes is used. */
  SPEND_CAP_CHANGE_LIMIT_REACHED: 'spend_cap_change_limit_reached',
  /** One more call would take the team (or the profile) past a voice call limit, or outbound calling is paused.
   *  `details.limit` names the limit. */
  CALL_LIMIT_REACHED: 'call_limit_reached',
  /** The account already has the maximum number of support assistant runs active at
   *  once. `Retry-After` says when to try again. */
  SUPPORT_ACTIVE_RUNS_LIMIT: 'support_active_runs_limit',
  /** The run could take the account past its monthly support assistant run budget.
   *  `Retry-After` is the seconds until the next UTC month. */
  SUPPORT_MONTHLY_CAP_EXCEEDED: 'support_monthly_cap_exceeded',
  /** Too many card payments of the billing owner were declined, so new card payments are refused for a time. `Retry-After`
   *  says how long. HTTP 429. */
  PAYMENT_ATTEMPTS_LIMITED: 'payment_attempts_limited',

  // ─── Platform errors (type: platform_error, HTTP varies) ────────────────────
  /** An upstream social platform (Meta, Google, TikTok, LinkedIn, Pinterest, X)
   *  rejected the request. The platform's original error is in `params.platformError`
   *  and the platform name is in `params.platform`. */
  PLATFORM_API_ERROR: 'platform_api_error',
  WEBHOOK_DELIVERY_FAILED: 'webhook_delivery_failed',

  // ─── Internal errors (type: api_error, HTTP 5xx) ────────────────────────────
  /** An unexpected server-side error. Not caused by the caller's input. */
  INTERNAL_ERROR: 'internal_error',
  /** A transient infrastructure failure on our side (e.g. a database connection
   *  timed out before the query ran). Nothing is wrong with the request —
   *  retry it after a short backoff. HTTP 503. */
  TEMPORARILY_UNAVAILABLE: 'temporarily_unavailable',
  /** The platform's integration is disabled on our side (e.g. the provider
   *  revoked app access) and new connections stay blocked for days, not seconds.
   *  Deliberately distinct from TEMPORARILY_UNAVAILABLE so retry policies keyed
   *  on that code don't hot-retry a long outage. Legacy pre-registry code: the
   *  UPPER_CASE wire value shipped on the connect endpoints. HTTP 503. */
  PLATFORM_DISABLED: 'PLATFORM_DISABLED',
  /** OAuth app secrets cannot be sealed or opened because this server has no encryption keyring. Our configuration,
   *  not the request: it lasts until we fix it, so do not retry quickly. HTTP 503. */
  OAUTH_APPS_UNAVAILABLE: 'oauth_apps_unavailable',
} as const;

export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes];

/**
 * Maps each error code to its default error `type` (the top-level category:
 * invalid_request_error, authentication_error, etc.).
 * Individual call sites can override if needed.
 */
export const ErrorCodeType: Record<ErrorCode, ErrorType> = {
  [ErrorCodes.MISSING_REQUIRED_FIELD]: 'invalid_request_error',
  [ErrorCodes.INVALID_FIELD_VALUE]: 'invalid_request_error',
  [ErrorCodes.UNKNOWN_FIELD]: 'invalid_request_error',
  [ErrorCodes.MUTUALLY_EXCLUSIVE_FIELDS]: 'invalid_request_error',
  [ErrorCodes.UNSUPPORTED_FILTER_COMBINATION]: 'invalid_request_error',
  [ErrorCodes.SCOPE_REQUIRED]: 'invalid_request_error',
  [ErrorCodes.METRIC_NOT_AVAILABLE]: 'invalid_request_error',
  [ErrorCodes.GROUP_BY_NOT_AVAILABLE]: 'invalid_request_error',
  [ErrorCodes.RANGE_TOO_LARGE]: 'invalid_request_error',
  [ErrorCodes.SINGLE_ID_REQUIRED]: 'invalid_request_error',
  [ErrorCodes.QUERY_TOO_LARGE]: 'invalid_request_error',
  [ErrorCodes.KYC_DOCUMENT_REJECTED]: 'invalid_request_error',
  [ErrorCodes.KYC_LINK_USED]: 'invalid_request_error',
  [ErrorCodes.INVALID_JSON_BODY]: 'invalid_request_error',
  [ErrorCodes.INVALID_REDIRECT_URL]: 'invalid_request_error',
  [ErrorCodes.PAYLOAD_TOO_LARGE]: 'invalid_request_error',
  [ErrorCodes.INVALID_RESOURCE_STATE]: 'invalid_request_error',
  [ErrorCodes.DUPLICATE_CONTENT]: 'invalid_request_error',
  [ErrorCodes.NOT_THREAD_OWNER]: 'invalid_request_error',
  [ErrorCodes.PLATFORM_LIMITATION]: 'invalid_request_error',
  [ErrorCodes.MISSING_CREDENTIALS]: 'authentication_error',
  [ErrorCodes.INVALID_CREDENTIALS]: 'authentication_error',
  [ErrorCodes.ADS_ADDON_REQUIRED]: 'permission_error',
  [ErrorCodes.FEATURE_NOT_AVAILABLE]: 'permission_error',
  [ErrorCodes.PLATFORM_NOT_AVAILABLE_YET]: 'permission_error',
  [ErrorCodes.ACCOUNT_SUSPENDED]: 'permission_error',
  [ErrorCodes.PLATFORM_BETA_RESTRICTED]: 'permission_error',
  [ErrorCodes.BYOK_ADDON_REQUIRED]: 'permission_error',
  [ErrorCodes.PROFILE_OVER_LIMIT]: 'permission_error',
  [ErrorCodes.PLATFORM_ACCOUNT_LIMIT]: 'permission_error',
  [ErrorCodes.IMESSAGE_SENDER_LIMIT]: 'permission_error',
  [ErrorCodes.PAYMENT_METHOD_REQUIRED]: 'invalid_request_error',
  [ErrorCodes.MESSAGE_ALLOWANCE_EXCEEDED]: 'permission_error',
  [ErrorCodes.ADS_ALLOWANCE_EXCEEDED]: 'permission_error',
  [ErrorCodes.AUTOMATION_RUNS_ALLOWANCE_EXCEEDED]: 'permission_error',
  [ErrorCodes.WEBSITE_EVENTS_ALLOWANCE_EXCEEDED]: 'permission_error',
  [ErrorCodes.ACCOUNT_NOT_ENABLED_FOR_POSTING]: 'permission_error',
  [ErrorCodes.ACCOUNT_NOTIFICATION_ONLY]: 'invalid_request_error',
  [ErrorCodes.LINKEDIN_RECONNECT_REQUIRED]: 'permission_error',
  [ErrorCodes.RECONNECT_REQUIRED]: 'permission_error',
  [ErrorCodes.LINKEDIN_MENTION_NO_ORGANIZATION]: 'invalid_request_error',
  [ErrorCodes.LINKEDIN_MENTION_LOOKUP_FORBIDDEN]: 'permission_error',
  [ErrorCodes.LINKEDIN_ORGANIZATION_NOT_FOUND]: 'not_found',
  [ErrorCodes.LINKEDIN_PERSON_NOT_RESOLVABLE]: 'not_found',
  [ErrorCodes.LINKEDIN_MENTIONS_INVALID]: 'invalid_request_error',
  [ErrorCodes.LINKEDIN_MENTIONS_LIMIT_EXCEEDED]: 'invalid_request_error',
  [ErrorCodes.LINKEDIN_MENTION_UNRESOLVABLE]: 'invalid_request_error',
  [ErrorCodes.LINKEDIN_MENTION_REQUIRES_PAGE_ADMIN]: 'invalid_request_error',
  [ErrorCodes.LINKEDIN_MENTION_NAME_UNAVAILABLE]: 'invalid_request_error',
  [ErrorCodes.WHATSAPP_USERNAME_UNAVAILABLE]: 'invalid_request_error',
  [ErrorCodes.WHATSAPP_USERNAME_INELIGIBLE]: 'permission_error',
  [ErrorCodes.WHATSAPP_USERNAME_TRANSFER_REQUIRED]: 'invalid_request_error',
  [ErrorCodes.INSUFFICIENT_PERMISSIONS]: 'permission_error',
  [ErrorCodes.CRM_SCOPE_MISSING]: 'permission_error',
  [ErrorCodes.CRM_ACCESS_DENIED]: 'permission_error',
  [ErrorCodes.CRM_RECORD_NOT_FOUND]: 'not_found',
  [ErrorCodes.CRM_DUPLICATE_RECORD]: 'invalid_request_error',
  [ErrorCodes.CRM_VALIDATION_FAILED]: 'invalid_request_error',
  [ErrorCodes.AD_ACCOUNT_NOT_SELECTED]: 'permission_error',
  [ErrorCodes.UNCLASSIFIED_RESOURCE]: 'permission_error',
  [ErrorCodes.TOOL_NOT_FOUND]: 'not_found',
  [ErrorCodes.ENDPOINT_NOT_FOUND]: 'not_found',
  [ErrorCodes.ACCOUNT_NOT_FOUND]: 'not_found',
  [ErrorCodes.PROFILE_NOT_FOUND]: 'not_found',
  [ErrorCodes.AD_NOT_FOUND]: 'not_found',
  [ErrorCodes.RESOURCE_NOT_FOUND]: 'not_found',
  [ErrorCodes.POST_NOT_FOUND]: 'not_found',
  [ErrorCodes.QUEUE_NOT_FOUND]: 'not_found',
  [ErrorCodes.UPLOAD_SESSION_NOT_FOUND]: 'not_found',
  [ErrorCodes.AUDIENCE_NOT_FOUND]: 'not_found',
  [ErrorCodes.TRACKING_SITE_NOT_FOUND]: 'not_found',
  [ErrorCodes.TRACKING_LINK_NOT_FOUND]: 'not_found',
  [ErrorCodes.TRACKING_TAG_NOT_FOUND]: 'not_found',
  [ErrorCodes.BUSINESS_AGENT_NOT_FOUND]: 'not_found',
  [ErrorCodes.SHOWCASE_ENTRY_NOT_FOUND]: 'not_found',
  [ErrorCodes.BLOG_NOT_FOUND]: 'not_found',
  [ErrorCodes.BLOG_ARTICLE_NOT_FOUND]: 'not_found',
  [ErrorCodes.PRODUCT_NOT_FOUND]: 'not_found',
  [ErrorCodes.CUSTOM_FIELD_NOT_FOUND]: 'not_found',
  [ErrorCodes.CONTACT_NOT_FOUND]: 'not_found',
  [ErrorCodes.CONTACT_IDENTIFIER_TAKEN]: 'invalid_request_error',
  [ErrorCodes.PAYMENT_METHOD_NOT_FOUND]: 'not_found',
  [ErrorCodes.PAYMENT_REQUIRED]: 'permission_error',
  [ErrorCodes.CARD_DECLINED]: 'invalid_request_error',
  [ErrorCodes.INSUFFICIENT_BALANCE]: 'invalid_request_error',
  [ErrorCodes.USAGE_LIMIT_REACHED]: 'invalid_request_error',
  [ErrorCodes.PAYOUT_FUNDS_LOCKED]: 'invalid_request_error',
  [ErrorCodes.BILLING_SETUP_INCOMPLETE]: 'invalid_request_error',
  [ErrorCodes.PLAN_MANAGED_MANUALLY]: 'invalid_request_error',
  [ErrorCodes.INVALID_BILLING_ADDRESS]: 'invalid_request_error',
  [ErrorCodes.BILLING_ADDRESS_REQUIRED]: 'invalid_request_error',
  [ErrorCodes.INVALID_TAX_ID]: 'invalid_request_error',
  [ErrorCodes.API_KEY_NOT_FOUND]: 'not_found',
  [ErrorCodes.OAUTH_CLIENT_NOT_FOUND]: 'not_found',
  [ErrorCodes.WEBHOOK_NOT_FOUND]: 'not_found',
  [ErrorCodes.SIP_TRUNK_NOT_FOUND]: 'not_found',
  [ErrorCodes.STOCK_WATCH_NOT_FOUND]: 'not_found',
  [ErrorCodes.INVOICE_NOT_FOUND]: 'not_found',
  [ErrorCodes.CONVERSATION_NOT_FOUND]: 'not_found',
  [ErrorCodes.EPISODE_NOT_FOUND]: 'not_found',
  [ErrorCodes.MESSAGE_NOT_FOUND]: 'not_found',
  [ErrorCodes.ATTACHMENT_NOT_FOUND]: 'not_found',
  [ErrorCodes.ATTACHMENT_FETCH_FAILED]: 'invalid_request_error',
  [ErrorCodes.USER_NOT_FOUND]: 'not_found',
  [ErrorCodes.WORKFLOW_NOT_FOUND]: 'not_found',
  [ErrorCodes.WORKFLOW_CONVERSATION_BUSY]: 'invalid_request_error',
  [ErrorCodes.VIDEO_NOT_FOUND]: 'not_found',
  [ErrorCodes.CAPTIONS_NOT_FOUND]: 'not_found',
  [ErrorCodes.SUPPORT_TICKET_NOT_FOUND]: 'not_found',
  [ErrorCodes.SUPPORT_RUN_NOT_FOUND]: 'not_found',
  [ErrorCodes.SUPPORT_THREAD_NOT_FOUND]: 'not_found',
  [ErrorCodes.WHATSAPP_NUMBER_NOT_FOUND]: 'not_found',
  [ErrorCodes.WHATSAPP_NUMBER_ALREADY_VERIFIED]: 'invalid_request_error',
  [ErrorCodes.WHATSAPP_NUMBER_IN_USE]: 'invalid_request_error',
  [ErrorCodes.WHATSAPP_NUMBER_ALREADY_CONNECTED]: 'invalid_request_error',
  [ErrorCodes.NUMBER_NOT_WHATSAPP_ELIGIBLE]: 'invalid_request_error',
  [ErrorCodes.DOCUMENT_NOT_FOUND]: 'not_found',
  [ErrorCodes.UPLOAD_TOKEN_NOT_FOUND]: 'not_found',
  [ErrorCodes.INSTAGRAM_PROFILE_NOT_FOUND]: 'not_found',
  [ErrorCodes.PENDING_OAUTH_DATA_NOT_FOUND]: 'not_found',
  [ErrorCodes.VERIFICATION_NOT_FOUND]: 'not_found',
  [ErrorCodes.UPLOAD_TOKEN_EXPIRED]: 'not_found',
  [ErrorCodes.PICKER_SESSION_NOT_FOUND]: 'not_found',
  [ErrorCodes.LINKED_ACCOUNT_REQUIRED]: 'invalid_request_error',
  [ErrorCodes.AMBIGUOUS_ACCOUNT]: 'invalid_request_error',
  [ErrorCodes.AD_ACCOUNT_UNUSABLE]: 'invalid_request_error',
  [ErrorCodes.AD_ACCOUNT_PAYMENT_REQUIRED]: 'invalid_request_error',
  [ErrorCodes.AD_ACCOUNT_POLICY_NOT_ACCEPTED]: 'invalid_request_error',
  [ErrorCodes.META_SECURITY_CHECK_REQUIRED]: 'invalid_request_error',
  [ErrorCodes.META_ACTION_BLOCKED]: 'invalid_request_error',
  [ErrorCodes.WHATSAPP_NUMBER_NOT_LINKED]: 'invalid_request_error',
  [ErrorCodes.INVALID_TARGETING]: 'invalid_request_error',
  [ErrorCodes.LEAD_ADS_TERMS_NOT_ACCEPTED]: 'invalid_request_error',
  [ErrorCodes.VERIFIED_ADVERTISER_REQUIRED]: 'invalid_request_error',
  [ErrorCodes.META_AD_CONSENT_REQUIRED]: 'invalid_request_error',
  [ErrorCodes.INSTAGRAM_ACCOUNT_RESTRICTED]: 'invalid_request_error',
  [ErrorCodes.POST_NOT_BOOSTABLE]: 'invalid_request_error',
  [ErrorCodes.BUDGET_TOO_LOW]: 'invalid_request_error',
  [ErrorCodes.META_OBJECT_NOT_ACCESSIBLE]: 'invalid_request_error',
  [ErrorCodes.AMBIGUOUS_TEMPLATE]: 'invalid_request_error',
  [ErrorCodes.TEMPLATE_NOT_FOUND]: 'not_found',
  [ErrorCodes.TEMPLATE_PENDING]: 'invalid_request_error',
  [ErrorCodes.TEMPLATE_REJECTED]: 'invalid_request_error',
  [ErrorCodes.ADS_CONNECTION_REQUIRED]: 'invalid_request_error',
  [ErrorCodes.ADS_NO_AD_ACCOUNTS]: 'invalid_request_error',
  [ErrorCodes.ADS_CONNECTION_READ_ONLY]: 'permission_error',
  [ErrorCodes.ACCOUNT_DISCONNECTED]: 'invalid_request_error',
  [ErrorCodes.ACCOUNT_RESTRICTED]: 'invalid_request_error',
  [ErrorCodes.TRACKING_TAG_REQUIRED]: 'invalid_request_error',
  [ErrorCodes.TRACKING_TAG_INSTALL_BLOCKED]: 'invalid_request_error',
  [ErrorCodes.BUSINESS_AGENT_TERMS_NOT_ACCEPTED]: 'permission_error',
  [ErrorCodes.BUSINESS_AGENT_NOT_ELIGIBLE]: 'permission_error',
  [ErrorCodes.BUSINESS_AGENT_CONFLICT]: 'invalid_request_error',
  [ErrorCodes.INSTAGRAM_BUSINESS_ACCOUNT_UNRESOLVED]: 'invalid_request_error',
  [ErrorCodes.INSTAGRAM_AUDIO_REQUIRES_FACEBOOK_LOGIN]: 'invalid_request_error',
  [ErrorCodes.INSTAGRAM_PAID_PARTNERSHIP_REQUIRES_FACEBOOK_LOGIN]: 'invalid_request_error',
  [ErrorCodes.INSTAGRAM_LIKES_REQUIRE_FACEBOOK_LOGIN]: 'invalid_request_error',
  [ErrorCodes.INSTAGRAM_BUSINESS_DISCOVERY_REQUIRES_FACEBOOK_LOGIN]: 'invalid_request_error',
  [ErrorCodes.INSTAGRAM_PRODUCT_TAGS_REQUIRE_FACEBOOK_LOGIN]: 'invalid_request_error',
  [ErrorCodes.INSTAGRAM_COLLABORATORS_REQUIRE_FACEBOOK_LOGIN]: 'invalid_request_error',
  [ErrorCodes.INSTAGRAM_LIVE_MEDIA_REQUIRES_FACEBOOK_LOGIN]: 'invalid_request_error',
  [ErrorCodes.INSTAGRAM_TAGGED_MEDIA_REQUIRES_FACEBOOK_LOGIN]: 'invalid_request_error',
  [ErrorCodes.INSTAGRAM_HASHTAG_SEARCH_REQUIRES_FACEBOOK_LOGIN]: 'invalid_request_error',
  [ErrorCodes.INSTAGRAM_HASHTAG_NOT_FOUND]: 'not_found',
  [ErrorCodes.INSTAGRAM_HASHTAG_SEARCH_LIMIT_REACHED]: 'rate_limit_error',
  [ErrorCodes.INSTAGRAM_MENTIONS_REQUIRE_FACEBOOK_LOGIN]: 'invalid_request_error',
  [ErrorCodes.INSTAGRAM_THREADS_ADS_IDENTITY_REQUIRES_FACEBOOK_LOGIN]: 'invalid_request_error',
  [ErrorCodes.MISSING_SQUARE_IMAGE]: 'invalid_request_error',
  [ErrorCodes.AD_NOT_COMMENTABLE]: 'invalid_request_error',
  [ErrorCodes.STAGING_NOT_SUPPORTED]: 'invalid_request_error',
  [ErrorCodes.CHANGE_TARGET_CHANGED]: 'invalid_request_error',
  [ErrorCodes.CHANGE_NOT_STAGED]: 'invalid_request_error',
  [ErrorCodes.CHANGE_OUTCOME_UNKNOWN]: 'invalid_request_error',
  [ErrorCodes.CHANGE_PARTLY_APPLIED]: 'invalid_request_error',
  [ErrorCodes.CHANGE_IN_PROGRESS]: 'api_error',
  [ErrorCodes.TOO_MANY_PAYMENT_METHODS]: 'invalid_request_error',
  [ErrorCodes.LAST_PAYMENT_METHOD_BLOCKED_BILLABLE_USAGE]: 'invalid_request_error',
  [ErrorCodes.LAST_PAYMENT_METHOD_BLOCKED_OPEN_INVOICE]: 'invalid_request_error',
  [ErrorCodes.LAST_PAYMENT_METHOD_BLOCKED_SWITCH_IN_FLIGHT]: 'invalid_request_error',
  [ErrorCodes.LAST_PAYMENT_METHOD_BLOCKED_ACTIVE_SUBSCRIPTION]: 'invalid_request_error',
  [ErrorCodes.PLATFORM_NOT_SUPPORTED]: 'invalid_request_error',
  [ErrorCodes.IMAP_AUTH_FAILED]: 'authentication_error',
  [ErrorCodes.APP_PASSWORD_REQUIRED]: 'authentication_error',
  [ErrorCodes.USE_OAUTH]: 'invalid_request_error',
  [ErrorCodes.IMAP_DISABLED]: 'authentication_error',
  [ErrorCodes.IMAP_UNREACHABLE]: 'platform_error',
  [ErrorCodes.TLS_HOSTNAME_MISMATCH]: 'invalid_request_error',
  [ErrorCodes.TLS_UNTRUSTED]: 'platform_error',
  [ErrorCodes.SMTP_UNREACHABLE]: 'platform_error',
  [ErrorCodes.SMTP_AUTH_FAILED]: 'authentication_error',
  [ErrorCodes.TOO_MANY_ATTEMPTS]: 'rate_limit_error',
  [ErrorCodes.PROVIDER_UNSUPPORTED]: 'invalid_request_error',
  [ErrorCodes.DISCOVERY_FAILED]: 'invalid_request_error',
  [ErrorCodes.ACCOUNT_RECONNECT_REQUIRED]: 'permission_error',
  [ErrorCodes.ORG_GRANT_INCOMPLETE]: 'permission_error',
  [ErrorCodes.WECHAT_IP_NOT_WHITELISTED]: 'invalid_request_error',
  [ErrorCodes.ACCOUNT_SCOPE_MISSING]: 'invalid_request_error',
  [ErrorCodes.ADMIN_CONSENT_REQUIRED]: 'invalid_request_error',
  [ErrorCodes.MAILBOX_NOT_AVAILABLE]: 'invalid_request_error',
  [ErrorCodes.PLATFORM_REQUIRES_DESTINATION]: 'invalid_request_error',
  [ErrorCodes.BILLING_FINALIZATION_FAILED]: 'api_error',
  [ErrorCodes.USAGE_BILLING_REQUIRED]: 'permission_error',
  [ErrorCodes.BALANCE_BILLING_REQUIRED]: 'invalid_request_error',
  [ErrorCodes.FUNDING_TOTAL_CHANGED]: 'invalid_request_error',
  [ErrorCodes.FUNDING_BONUS_CHANGED]: 'invalid_request_error',
  [ErrorCodes.HOSTED_PAYMENT_CREDITED]: 'invalid_request_error',
  [ErrorCodes.CLIENT_OUTDATED]: 'invalid_request_error',
  [ErrorCodes.LEAD_FORM_CREATION_BLOCKED]: 'invalid_request_error',
  [ErrorCodes.TEAM_HAS_MEMBERS]: 'invalid_request_error',
  [ErrorCodes.ALREADY_MEMBER]: 'invalid_request_error',
  [ErrorCodes.PROFILE_PLATFORM_CONFLICT]: 'invalid_request_error',
  [ErrorCodes.PROFILE_NAME_CONFLICT]: 'invalid_request_error',
  [ErrorCodes.QUEUE_NAME_CONFLICT]: 'invalid_request_error',
  [ErrorCodes.PROFILE_EXTERNAL_ID_CONFLICT]: 'invalid_request_error',
  [ErrorCodes.ACCOUNT_GROUP_NAME_CONFLICT]: 'invalid_request_error',
  [ErrorCodes.OAUTH_APP_KEYS_REJECTED]: 'invalid_request_error',
  [ErrorCodes.OAUTH_APP_IN_USE]: 'invalid_request_error',
  [ErrorCodes.OAUTH_APP_ALREADY_EXISTS]: 'invalid_request_error',
  [ErrorCodes.STORE_NOT_SUPPORTED]: 'invalid_request_error',
  [ErrorCodes.STORE_URL_UNKNOWN]: 'invalid_request_error',
  [ErrorCodes.STORE_ALREADY_TRACKED]: 'invalid_request_error',
  [ErrorCodes.CUSTOM_HOSTNAME_TAKEN]: 'invalid_request_error',
  [ErrorCodes.OAUTH_SIGN_IN_CONSUMED]: 'invalid_request_error',
  [ErrorCodes.SUPPORT_TICKET_CLAIM_CONFLICT]: 'invalid_request_error',
  [ErrorCodes.AUTOMATION_STALE]: 'invalid_request_error',
  [ErrorCodes.UPLOAD_TOKEN_ALREADY_USED]: 'invalid_request_error',
  [ErrorCodes.SENDER_ID_LIMIT_REACHED]: 'invalid_request_error',
  [ErrorCodes.AUTOMATION_TEMPLATE_LIMIT]: 'invalid_request_error',
  [ErrorCodes.SENDER_ID_RAISE_PENDING]: 'invalid_request_error',
  [ErrorCodes.RECIPIENT_OPTED_OUT]: 'invalid_request_error',
  [ErrorCodes.AREA_CODE_UNAVAILABLE]: 'invalid_request_error',
  [ErrorCodes.PHONE_NUMBER_UNAVAILABLE]: 'invalid_request_error',
  [ErrorCodes.COUNTRY_OUT_OF_STOCK]: 'invalid_request_error',
  [ErrorCodes.AREA_PRE_ORDER_AVAILABLE]: 'invalid_request_error',
  [ErrorCodes.IMESSAGE_SENDER_CONFLICT]: 'invalid_request_error',
  [ErrorCodes.IMESSAGE_SENDER_SETTING_UP]: 'invalid_request_error',
  [ErrorCodes.IMESSAGE_CALL_FORWARDING_UNAVAILABLE]: 'invalid_request_error',
  [ErrorCodes.QUEUE_SLOT_CONFLICT]: 'invalid_request_error',
  [ErrorCodes.WORKSPACE_DELETION_SCHEDULED]: 'invalid_request_error',
  [ErrorCodes.ACCOUNT_DELETION_SCHEDULED]: 'invalid_request_error',
  [ErrorCodes.CATALOG_SYNC_CONFLICT]: 'invalid_request_error',
  [ErrorCodes.RECONNECT_ACCOUNT_MISMATCH]: 'invalid_request_error',
  [ErrorCodes.ACCOUNT_MISMATCH]: 'invalid_request_error',
  [ErrorCodes.INSTAGRAM_IDENTITY_UNCONFIRMED]: 'invalid_request_error',
  [ErrorCodes.SUPPORT_RUN_IN_PROGRESS]: 'invalid_request_error',
  [ErrorCodes.HISTORY_LOADING]: 'invalid_request_error',
  [ErrorCodes.FROM_NOT_ALLOWED]: 'invalid_request_error',
  [ErrorCodes.SIGNATURE_UNAVAILABLE]: 'invalid_request_error',
  [ErrorCodes.UNSUPPORTED_FOR_PROVIDER]: 'invalid_request_error',
  [ErrorCodes.REMINDER_METHOD_UNSUPPORTED]: 'invalid_request_error',
  [ErrorCodes.SHARED_MAILBOX_ACCESS_DENIED]: 'invalid_request_error',
  [ErrorCodes.DRAFT_CONFLICT]: 'invalid_request_error',
  [ErrorCodes.DRAFT_SENDING]: 'invalid_request_error',
  [ErrorCodes.DRAFT_NOT_FOUND]: 'not_found',
  [ErrorCodes.ATTACHMENT_TOO_LARGE]: 'invalid_request_error',
  [ErrorCodes.PROVIDER_UNAVAILABLE]: 'platform_error',
  [ErrorCodes.IDEMPOTENCY_CONFLICT]: 'invalid_request_error',
  [ErrorCodes.IDEMPOTENCY_KEY_REUSED]: 'invalid_request_error',
  [ErrorCodes.RATE_LIMITED]: 'rate_limit_error',
  [ErrorCodes.EMAIL_SEND_CAP_REACHED]: 'rate_limit_error',
  [ErrorCodes.SPEND_CAP_CHANGE_LIMIT_REACHED]: 'rate_limit_error',
  [ErrorCodes.CALL_LIMIT_REACHED]: 'rate_limit_error',
  [ErrorCodes.SUPPORT_ACTIVE_RUNS_LIMIT]: 'rate_limit_error',
  [ErrorCodes.SUPPORT_MONTHLY_CAP_EXCEEDED]: 'rate_limit_error',
  [ErrorCodes.PAYMENT_ATTEMPTS_LIMITED]: 'rate_limit_error',
  [ErrorCodes.PLATFORM_API_ERROR]: 'platform_error',
  [ErrorCodes.WEBHOOK_DELIVERY_FAILED]: 'platform_error',
  [ErrorCodes.INTERNAL_ERROR]: 'api_error',
  [ErrorCodes.TEMPORARILY_UNAVAILABLE]: 'api_error',
  [ErrorCodes.OAUTH_APPS_UNAVAILABLE]: 'api_error',
  [ErrorCodes.PLATFORM_DISABLED]: 'api_error',
};

export type ErrorType =
  | 'invalid_request_error'
  | 'authentication_error'
  | 'permission_error'
  | 'not_found'
  | 'rate_limit_error'
  | 'platform_error'
  | 'api_error';

/** The $0 gate's 402 codes, read by the dashboard, the send paths and the X meter. */
// An account in its deletion grace spends nothing new from its balance: callers stop on it as on $0 (broadcasts end the batch).
const SPEND_REFUSAL_CODES = [
  ErrorCodes.INSUFFICIENT_BALANCE,
  ErrorCodes.USAGE_LIMIT_REACHED,
  ErrorCodes.ACCOUNT_DELETION_SCHEDULED,
] as const;
export type SpendRefusalCode = (typeof SPEND_REFUSAL_CODES)[number];
