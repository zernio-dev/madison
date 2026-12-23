/**
 * From an API key to a first ads read, and a change that is staged and then discarded. It needs Node 24 and no packages.
 *
 *   ZERNIO_API_KEY=sk_... node examples/build-on-zernio/first-steps.mjs [ad account id]
 *   ZERNIO_API_KEY=sk_... node examples/build-on-zernio/first-steps.mjs --stage <campaign id>
 *
 * The first one only reads. The second one stages a pause of the campaign, shows it and discards it. Nothing is sent to
 * the ad network: only POST /ads/changes/{changeId}/confirm does that, and this script never calls it.
 */
const API = process.env.ZERNIO_API_URL ?? 'https://api.zernio.com/v2';
const DAYS = 30;

async function zernio(method, path, { query = {}, body } = {}) {
  const url = new URL(`${API}${path}`);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, String(value));
  const response = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${process.env.ZERNIO_API_KEY}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 204) return null;
  const answer = await response.json().catch(() => null);
  if (response.ok && answer === null) throw new Error(`${method} ${path}: ${response.status}, but the answer is not JSON`);
  if (!response.ok)
    throw Object.assign(
      new Error(`${method} ${path}: ${response.status} ${answer?.error?.code ?? ''} ${answer?.error?.message ?? ''}`.trim()),
      { status: response.status },
    );
  return answer;
}

/** The campaigns that spent the most in the last 30 days. */
async function showCampaigns(wanted) {
  const { data: accounts } = await zernio('GET', '/ad-accounts', { query: { limit: 100 } });
  if (accounts.length === 0) throw new Error('This key reaches no ad account. Connect one in Zernio first.');
  console.log('Ad accounts:');
  for (const { id, platform, name } of accounts) console.log(`  ${id}  ${platform}  ${name ?? ''}`);

  const adAccountId = wanted ?? accounts[0].id;
  const fromDate = new Date(Date.now() - DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const { data: campaigns } = await zernio('GET', `/ad-accounts/${encodeURIComponent(adAccountId)}/campaigns`, {
    query: { fromDate, sort: 'spend-desc', limit: 10 },
  });
  console.log(`\nTop campaigns of ${adAccountId} by spend since ${fromDate}:`);
  if (campaigns.length === 0) console.log('  none spent in this time');
  for (const { id, campaignName, status, currency, metrics } of campaigns) {
    console.log(
      `  ${id}  ${campaignName} (${status}): ${metrics?.spend ?? 0} ${currency ?? ''}, ${metrics?.clicks ?? 0} clicks, ${metrics?.conversions ?? 0} conversions`,
    );
  }
}

/** Stages a pause, shows what it would change, and discards it. */
async function stageAndDiscard(campaignId) {
  const change = await zernio('PATCH', `/campaigns/${encodeURIComponent(campaignId)}`, {
    query: { stage: true },
    body: { status: 'paused' },
  }).catch((error) => {
    // A 4xx is a clear no. After anything else, such as a lost connection, Zernio may have staged the change.
    if (error.status >= 400 && error.status < 500) throw error;
    throw new Error(
      `${error.message}\nThe change may be staged. Look for it with GET /ads/changes, and discard it with DELETE /ads/changes/{changeId}.`,
    );
  });
  // Without this check, an answer of another kind could pass for a staged change.
  if (change?.object !== 'ad_change' || change.status !== 'staged')
    throw new Error('Zernio did not stage the change. Look at the campaign in Zernio.');
  console.log(`Staged ${change.id}. Nothing is sent to the ad network.`);
  for (const { field, before, after } of change.diff ?? [])
    console.log(`  ${field}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`);

  await zernio('DELETE', `/ads/changes/${change.id}`).catch((error) => {
    throw new Error(
      `${error.message}\n${change.id} may still be staged, and can be confirmed for 7 days. Discard it with DELETE /ads/changes/${change.id}.`,
    );
  });
  console.log(`Discarded ${change.id}.`);
}

try {
  if (!process.env.ZERNIO_API_KEY) throw new Error('Set ZERNIO_API_KEY.');
  const [first, campaignId] = process.argv.slice(2);
  if (first !== '--stage') await showCampaigns(first);
  else if (campaignId) await stageAndDiscard(campaignId);
  else throw new Error('Give the campaign id after --stage.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
