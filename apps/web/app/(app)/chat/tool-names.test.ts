import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  customToolNames,
  describeTool,
  humanizeToolName,
  publishedReport,
  REPORT_TOOL,
  toolStep,
  toolArguments,
  toolLabel,
} from './tool-names';

describe('tool names', () => {
  it('drops a resource group its own action repeats', () => {
    expect(humanizeToolName('ad_campaigns_list_ad_campaigns')).toBe('List ad campaigns');
    expect(humanizeToolName('posts_create_post')).toBe('Create post');
    expect(humanizeToolName('accounts_get_account_insights')).toBe('Get account insights');
    expect(humanizeToolName('list_campaigns')).toBe('List campaigns');
    expect(humanizeToolName('get-report')).toBe('Get report');
  });

  it('names an MCP tool by its title-cased server and readable name', () => {
    expect(describeTool({ name: 'mcp__zernio__list_campaigns', input: { status: 'ENABLED' } })).toEqual({
      server: 'Zernio',
      title: 'List campaigns',
    });
    expect(describeTool({ name: 'mcp__google_ads__list_campaigns', input: {} })).toEqual({ server: 'Google Ads', title: 'List campaigns' });
  });

  it('names a gateway call by the tool it runs, and takes its inner arguments', () => {
    const call = { name: 'mcp__zernio__call_tool', input: { name: 'ad_campaigns_list_ad_campaigns', arguments: { limit: 10 } } };
    expect(describeTool(call)).toEqual({ server: 'Zernio', title: 'List ad campaigns' });
    expect(toolLabel(call)).toBe('Zernio · List ad campaigns');
    expect(toolArguments(call)).toEqual({ limit: 10 });
    expect(describeTool({ name: 'mcp__zernio__call_tool', input: { name: 'x', arguments: [] } }).title).toBe('Call tool');
  });

  it('shows a direct tool as itself, also when its arguments look like a gateway call', () => {
    const call = { name: 'mcp__zernio__create_post', input: { operation_id: 'listPosts', arguments: {}, body: { content: 'Hi' } } };
    expect(toolLabel(call)).toBe('Zernio · Create post');
    expect(toolArguments(call)).toEqual(call.input);
    expect(toolLabel({ name: 'mcp__zernio__create_post', input: { name: 'posts_list', arguments: {} } })).toBe('Zernio · Create post');
  });

  it('names a v2 gateway call by its operation, with or without arguments', () => {
    const call = { name: 'mcp__zernio__call_operation', input: { operation_id: 'listAdAccountCampaigns', arguments: { limit: 10 } } };
    expect(toolLabel(call)).toBe('Zernio · List ad account campaigns');
    expect(toolArguments(call)).toEqual({ limit: 10 });
    const bare = { name: 'mcp__zernio__call_operation', input: { operation_id: 'list_posts' } };
    expect(toolLabel(bare)).toBe('Zernio · List posts');
    expect(toolArguments(bare)).toEqual({});
    // Anything beside the call that it runs is shown too.
    for (const input of [
      { operation_id: 'list_posts', arguments: {}, account: 'prod' },
      { operation_id: 'list_posts', arguments: '{"a":1}' },
      { operation_id: 'list_posts', name: 'x' },
    ])
      expect(toolArguments({ name: 'mcp__other__call_operation', input })).toEqual(input);
    expect(toolLabel({ name: 'mcp__zernio__search_operations', input: { query: 'x' } })).toBe('Zernio · Search operations');
  });

  it("picks Madison's own tools out of a session's tools, by their own names", () => {
    const tools = [
      'Read',
      'mcp__zernio__call_tool',
      'mcp__madison__sync_codebase',
      'mcp__madison__render_chart',
      'mcp__madison__publish_report',
    ];
    expect(customToolNames(tools)).toEqual(['publish_report', 'render_chart', 'sync_codebase']);
    expect(customToolNames(['Read', 'mcp__zernio__call_tool'])).toEqual([]);
  });

  it('keeps the name of any other tool', () => {
    expect(describeTool({ name: 'Read', input: { name: 'x', arguments: {} } })).toEqual({ server: null, title: 'Read' });
    expect(toolLabel({ name: 'Bash', input: {} })).toBe('Bash');
    expect(toolArguments({ name: 'Read', input: { path: 'a' } })).toEqual({ path: 'a' });
  });
  it('reads the report id and revision a publish_report result opens with', () => {
    const id = 'a'.repeat(24);
    expect(publishedReport(`{"reportId":"${id}","revision":2}\nReport revised (revision 2). Pass this reportId to revise it.`)).toEqual({
      reportId: id,
      revision: 2,
    });
    expect(publishedReport('Invalid report, fix it and call again')).toBeNull();
    expect(publishedReport('{"reportId":"nope","revision":1}')).toBeNull();
  });
  it('says in plain words what a call does, or nothing when it does not know', () => {
    const step = (name: string, input: Record<string, unknown> = {}) => toolStep({ name, input });
    const zernio = (name: string) => step('mcp__zernio__call_tool', { name, arguments: { path: '/etc/x' } });
    expect(step(REPORT_TOOL)).toBe('Writing the report');
    expect(zernio('ad_campaigns_list_ad_campaigns')).toBe('Reading your campaigns');
    expect(zernio('ad_campaigns_update_ad_campaign')).toBe('Preparing a change to your campaigns');
    expect(zernio('ad_campaigns_get_campaign_insights')).toBe('Reading your results');
    expect(zernio('ad_accounts_list')).toBe('Reading your ad accounts');
    expect(zernio('posts_list_post_comments')).toBe('Reading your comments');
    expect(step('mcp__zernio__call_operation', { operation_id: 'getAdSet' })).toBe('Reading your ad sets');
    expect(step('mcp__madison__list_routines')).toBe('Reading your routines');
    expect(step('mcp__madison__edit_alert')).toBe('Making a change to your alerts');
    expect(zernio('posts_update_post')).toBe('Making a change to your posts');
    const names: [string, string | null][] = [
      ['metrics_get_ad_set_metrics', 'Reading your results'],
      ['ad_accounts_replace_ad_negative_keyword_list_keywords', 'Preparing a change to your keywords'],
      ['ad_campaigns_update_ad_set', 'Preparing a change to your ad sets'],
      ['ad_accounts_add_account_callouts', 'Preparing a change to your ad accounts'],
      ['creator_campaigns_pause_creator_campaign', 'Making a change to your creator campaigns'],
      ['ad_campaigns_update_ad_status', 'Preparing a change to your ads'],
      ['messages_mark_conversation_read', null],
      ['ad_campaigns_boost_post', null],
    ];
    for (const [name, words] of names) expect(zernio(name), name).toBe(words);
    const operations: [string, string | null][] = [
      ['getAdSetMetrics', 'Reading your results'],
      ['getAdSetAudiences', 'Reading your audiences'],
      ['getAdAccountValueRuleSet', 'Reading your ad accounts'],
      ['getAdChange', 'Reading your ads'],
      ['listAdAccountCampaigns', 'Reading your campaigns'],
      ['updateAdSet', 'Preparing a change to your ad sets'],
      ['searchAdLibrary', null],
      ['validateAdUpdate', null],
      ['createAdAccountReachEstimate', null],
      ['createAdAccountPreview', null],
      ['createAccountHealthCheck', null],
    ];
    for (const [operation_id, words] of operations) expect(step('mcp__zernio__call_operation', { operation_id }), operation_id).toBe(words);
    // Not known: a verb or a subject with no plain words, a tool of the CLI, a name that is a word of every object.
    for (const name of ['posts_boost_post', 'webhooks_list', 'x']) expect(zernio(name)).toBeNull();
    for (const name of ['Bash', 'Skill', 'mcp__zernio__search_operations', 'constructor', 'toString', '']) expect(step(name)).toBeNull();
  });

  it('never tells a read as a change, or a change as a read, for any tool that Zernio has', () => {
    const server = join(import.meta.dirname, '../../../../server/src');
    const lists = ['zernio-v1-tools.ts', 'zernio-v2-operations.ts', 'zernio-stageable-tools.ts'].flatMap((file) =>
      [...readFileSync(join(server, file), 'utf8').matchAll(/export const (ZERNIO_\w+)[^=]*=[^[{]*\[([^\]]*)\]/g)].map(
        ([, list, names]) => ({
          list,
          names: [...names.matchAll(/'(\w+)'/g)].map(([, name]) => name),
        }),
      ),
    );
    expect(lists.map(({ list }) => list).toSorted()).toEqual([
      'ZERNIO_STAGEABLE_WRITES',
      'ZERNIO_V1_ASK_WRITES',
      'ZERNIO_V1_READS',
      'ZERNIO_V2_ASK_WRITES',
      'ZERNIO_V2_JOB_READS',
      'ZERNIO_V2_READS',
      'ZERNIO_V2_STAGEABLE_WRITES',
    ]);
    for (const { list, names } of lists) {
      expect(names.length, list).toBeGreaterThan(80);
      const wrong = list.endsWith('READS')
        ? /^(Preparing|Making)/
        : list.includes('STAGEABLE')
          ? /^(Reading|Making)/
          : /^(Reading|Preparing)/;
      const said = names.map((name) => [
        name,
        toolStep(
          list.includes('V2')
            ? { name: 'mcp__zernio__call_operation', input: { operation_id: name } }
            : { name: 'mcp__zernio__call_tool', input: { name, arguments: {} } },
        ),
      ]);
      expect(
        said.filter(([, step]) => step !== null && wrong.test(step)),
        list,
      ).toEqual([]);
      expect(
        said.some(([, step]) => step !== null),
        list,
      ).toBe(true);
    }
  });
});
