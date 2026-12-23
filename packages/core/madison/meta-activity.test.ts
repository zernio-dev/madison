import { describe, expect, it } from 'vitest';
import { changeOrigin } from './classify-change';
import { madisonAccount } from './config';
import { describeChange } from './feed/describe-change';
import { metaChangeEvent, metaObjectsNamedBy, type MetaActivityRow, type MetaObjects } from './meta-activity';

const config = madisonAccount('act_1234567890');
const objects: MetaObjects = {
  adSetOfAd: new Map([['900', '700']]),
  campaignOfAdSet: new Map([
    ['700', '500'],
    ['701', '501'],
  ]),
  adSetNames: new Map([['700', 'Audience A']]),
  campaignNames: new Map([
    ['500', 'Spring'],
    ['501', 'Campaign B [QA test 2]'],
  ]),
};
const row = (overrides: Partial<MetaActivityRow>): MetaActivityRow => ({
  event_type: 'update_ad_run_status',
  event_time: '2026-03-02T10:00:00+0000',
  actor_id: '1',
  actor_name: 'Ana Example',
  application_id: '119211728144504',
  application_name: 'Power Editor',
  object_id: '900',
  object_name: 'Spring // Image // 1',
  object_type: 'ADGROUP',
  ...overrides,
});
const event = (overrides: Partial<MetaActivityRow>) =>
  metaChangeEvent({ row: row(overrides), eventTime: '2026-03-02 02:00:00', objects, config });

// The extra_data below are in Meta's format.
describe('metaChangeEvent', () => {
  it("keeps Meta's words, the names and the row as sent", () => {
    const extra =
      '{"old_value":"Inactive","new_value":"Deleted","campaign_id":700,"run_status":{"old_value":8,"new_value":3},"type":"run_status"}';
    const { change, campaignId, adGroupId } = event({ translated_event_type: 'Ad status updated', extra_data: extra });
    expect(change).toMatchObject({ old: { status: 'Inactive' }, new: { status: 'Deleted' }, resourceType: 'AD' });
    expect(change.activity).toEqual({
      eventType: 'update_ad_run_status',
      label: 'Ad status updated',
      objectName: 'Spring // Image // 1',
      campaignName: 'Spring',
      adSetName: 'Audience A',
      automated: false,
      extra,
    });
    expect({ campaignId, adGroupId }).toEqual({ campaignId: '500', adGroupId: '700' });
  });

  it("files an audience as an audience, not as the ad set Meta's object type says", () => {
    const { change, campaignId, adGroupId } = event({
      event_type: 'create_audience',
      object_type: 'CAMPAIGN',
      object_id: '12',
      object_name: 'Audience B',
      extra_data: '{"type":4,"name":"Audience B"}',
    });
    expect(change).toMatchObject({ resourceType: 'AUDIENCE', operation: 'CREATE' });
    expect(change.activity?.automated).toBe(false);
    expect({ campaignId, adGroupId }).toEqual({ campaignId: null, adGroupId: null });
  });

  it('counts the users of an audience sync and takes the sync for automation, by Zernio or by Meta, not a person in Ads Manager', () => {
    const sync = event({
      event_type: 'update_audience',
      object_type: 'CAMPAIGN',
      object_id: '12',
      application_id: '712341431446535',
      application_name: 'Social Media Connector',
      extra_data: '{"name":"acme-customers","type":"status","operation":"replace","received_users":1200}',
    });
    expect(sync.change.new).toEqual({ usersReceived: 1200 });
    expect(sync.change.activity?.automated).toBe(true);
    expect(
      event({
        event_type: 'create_audience',
        object_type: 'CAMPAIGN',
        actor_id: '0',
        application_id: '0',
        application_name: null,
        extra_data: '{}',
      }).change.activity?.automated,
    ).toBe(true);
    expect(changeOrigin({ actor: 'Ana Example', client: 'Social Media Connector', automated: sync.change.activity?.automated })).toBe(
      'automation',
    );
  });

  it.each([['zz-test-1 cbo'], ['zz-test - Ad Set'], ['Campaign B [QA test 2]']])('takes %s for a test', (object_name) => {
    expect(event({ object_name, extra_data: '{}' }).change.activity?.automated).toBe(true);
  });

  it('does not mistake a name that holds the letters for a test', () => {
    expect(event({ object_name: 'Qanat Tours // Spain', extra_data: '{}' }).change.activity?.automated).toBe(false);
  });

  it('takes an ad set under a test campaign for a test, whatever it is called', () => {
    expect(
      event({
        object_type: 'CAMPAIGN',
        object_id: '701',
        event_type: 'update_ad_set_run_status',
        object_name: 'Trial // Spain',
        extra_data: '{}',
      }).change.activity?.automated,
    ).toBe(true);
  });

  it('reads a budget in the currency and leaves one change a line, still as a change that moves spend', () => {
    const { change, severity } = event({
      event_type: 'update_ad_set_budget',
      object_type: 'CAMPAIGN',
      object_id: '700',
      extra_data:
        '{"old_value":{"type":"payment_amount","currency":"EUR","old_value":100,"additional_type":"status_string","additional_value":""},"new_value":{"type":"payment_amount","currency":"EUR","new_value":500,"additional_type":"status_string","additional_value":"Per day"},"type":"composite_data"}',
    });
    expect(describeChange(change)).toEqual([{ label: 'budget', from: '€1.00', to: '€5.00 per day' }]);
    expect(severity).toBe('warn');
  });

  it('reads the budget a campaign is created with', () => {
    expect(
      event({
        event_type: 'create_campaign_group',
        object_type: 'CAMPAIGN_GROUP',
        object_id: '500',
        extra_data:
          '{"new_value":{"type":"payment_amount","currency":"EUR","new_value":10000,"additional_type":"status_string","additional_value":"Per day"},"type":"composite_data"}',
      }).change.new,
    ).toEqual({ budget: '€100.00 per day' });
  });

  it('does not take a budget schedule setting for a budget', () => {
    const { change, severity } = event({
      event_type: 'update_campaign_budget_scheduling_state',
      object_type: 'CAMPAIGN',
      object_id: '700',
      extra_data: '{"new_value":false,"old_value":null,"type":"update_budget_schedule_state"}',
    });
    expect(change.new).toEqual({ spendScheduling: false });
    expect(severity).toBe('info');
  });

  it('reads a spending limit in the currency', () => {
    expect(
      event({
        event_type: 'update_campaign_group_spend_cap',
        object_type: 'CAMPAIGN_GROUP',
        object_id: '500',
        extra_data: '{"old_value":5000,"new_value":null,"currency":"EUR","type":"payment_amount"}',
      }).change.old,
    ).toEqual({ spendCap: '€50.00' });
  });

  it('reads targeting line by line', () => {
    const { change } = event({
      event_type: 'update_ad_set_target_spec',
      object_type: 'CAMPAIGN',
      object_id: '700',
      extra_data:
        '{"old_value":[],"new_value":[{"content":"Location:","children":["France","Italy"]},{"content":"Minimum age:","children":["18"]}],"type":"targets_spec"}',
    });
    expect(describeChange(change)).toEqual([
      { label: 'targeting location', from: null, to: 'France, Italy' },
      { label: 'targeting minimum age', from: null, to: '18' },
    ]);
  });

  it('shows a creative by its id, not the CDN link that expires', () => {
    const { change } = event({
      event_type: 'update_ad_creative',
      extra_data:
        '{"old_value":["https://scontent.fbcdn.net/a.png","1111111111111111"],"new_value":["https://scontent.fbcdn.net/b.png","2222222222222222"]}',
    });
    expect(describeChange(change)).toEqual([{ label: 'creative', from: '1111111111111111', to: '2222222222222222' }]);
  });

  it('shows the bid a strategy sets', () => {
    const { change, severity } = event({
      event_type: 'update_ad_set_bid_strategy',
      object_type: 'CAMPAIGN',
      object_id: '700',
      extra_data:
        '{"old_value":null,"new_value":"COST_CAP","additional_value":{"old_value":null,"new_value":1000,"currency":"EUR","type":"payment_amount"},"type":"bid_type"}',
    });
    expect(change.new).toEqual({ bidStrategy: 'COST_CAP', bidAmount: '€10.00' });
    expect(severity).toBe('warn');
  });

  it("finds a created ad's ad set where Meta nests it, past what a JSON number holds", () => {
    expect(
      event({
        event_type: 'create_ad',
        object_id: '1',
        extra_data: '{"campaign_id":{"mutation_input":987654321098765432,"new":987654321098765432}}',
      }).adGroupId,
    ).toBe('987654321098765432');
  });

  it('places an ad whose row names no ad set through the stored ads', () => {
    const rows = [row({ event_type: 'update_ad_creative', extra_data: '{"old_value":[],"new_value":[]}' })];
    expect(metaObjectsNamedBy(rows)).toEqual({ adIds: ['900'], adSetIds: [] });
    expect(event(rows[0])).toMatchObject({ campaignId: '500', adGroupId: '700' });
  });
});
