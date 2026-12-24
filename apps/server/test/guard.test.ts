import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { readFileSync, type Stats } from 'node:fs'
import { homedir } from 'node:os'
import { test } from 'node:test'
import {
  closeJobTool,
  jobToolDecision,
  shellDecision,
  ZERNIO_GATEWAY,
  ZERNIO_STAGEABLE_WRITES,
  ZERNIO_V2_GATEWAY,
  zernioDecision,
  zernioCallHosts,
  zernioV2ToolName,
} from '../src/guard.ts'
import { SHELL_HOOK, ZERNIO_HOOK } from '../src/agent.ts'
import { loadMcpServers, MCP_SERVERS_FILE } from '../src/mcp.ts'
import { proxyDecision } from '../src/mcp-proxy.ts'
import { ZERNIO_V1_ASK_WRITES, ZERNIO_V1_READS, ZERNIO_V1_REFUSED_WRITES } from '../src/zernio-v1-tools.ts'
import {
  ZERNIO_V2_ASK_WRITES,
  ZERNIO_V2_JOB_READS,
  ZERNIO_V2_READS,
  ZERNIO_V2_REFUSED_WRITES,
  ZERNIO_V2_STAGEABLE_WRITES,
} from '../src/zernio-v2-operations.ts'

/** A call through the v1 gateway. */
const v1Decision = (input: Record<string, unknown>) => zernioDecision(ZERNIO_GATEWAY, input)

const allow = (tool: string, input: Record<string, unknown> = {}) =>
  assert.equal(jobToolDecision(tool, input).behavior, 'allow', `${tool} ${JSON.stringify(input)}`)
const deny = (tool: string, input: Record<string, unknown> = {}) =>
  assert.equal(jobToolDecision(tool, input).behavior, 'deny', `${tool} ${JSON.stringify(input)}`)

/** The milliseconds that this process worked, so that a busy computer does not fail a test. */
const cpuTime = (from: NodeJS.CpuUsage): number => {
  const { user, system } = process.cpuUsage(from)
  return (user + system) / 1000
}

test('job gate allows ads reads through the Zernio gateway', () => {
  for (const name of [
    'ad_insights_query_ad_insights',
    'ad_campaigns_get_ad_tree',
    'ad_campaigns_list_ad_campaigns',
    'ad_accounts_get_ads_activity_log',
    'conversions_list_conversion_actions',
  ]) {
    allow('mcp__zernio__call_tool', { name, arguments: {} })
  }
})

test('job gate refuses a tool of a server it has no rule for, also one that reads', () => {
  for (const tool of ['mcp__db__execute_read_query', 'mcp__db__execute_write_query', 'mcp__logs__query']) deny(tool, { query: 'select 1' })
})

test('job gate denies writes, other gateway tools and everything else', () => {
  for (const name of [
    'ad_campaigns_update_campaign_budget',
    'ad_campaigns_pause_ad_campaign',
    'ad_campaigns_apply_google_recommendation',
    'posts_create',
    'search_tools',
    '',
  ]) {
    deny('mcp__zernio__call_tool', { name })
  }
  deny('mcp__zernio__call_tool', {})
  for (const tool of ['Bash', 'Write', 'mcp__zernio__posts_create', 'mcp__madison__sync_codebase']) {
    deny(tool, {})
  }
})

test('job gate: a job fetches no pages, whatever the address', () => {
  for (const url of ['https://docs.example.com/a', 'https://zernio.com/', 'http://127.0.0.1/', undefined]) {
    const decision = jobToolDecision('WebFetch', { url, prompt: 'p' })
    assert.ok(decision.behavior === 'deny' && /Jobs fetch no pages/.test(decision.message), String(url))
  }
})

test('job gate: a job writes no file, whatever the path', () => {
  for (const tool of ['Edit', 'Write']) {
    for (const file_path of ['/w/knowledge/products/gravel-bikes.md', '/srv/live/knowledge/products/INDEX.md', 'a.md', undefined]) {
      const decision = jobToolDecision(tool, { file_path } as Record<string, unknown>)
      assert.ok(decision.behavior === 'deny' && /Jobs are read-only/.test(decision.message), `${tool} ${String(file_path)}`)
    }
  }
  assert.equal(jobToolDecision('Bash', { command: 'echo x > a.md' }).behavior, 'deny')
  assert.equal(jobToolDecision('NotebookEdit', { notebook_path: '/w/a.md' }).behavior, 'deny')
})

test('ads gate: reads pass, a stageable write passes only with stage: true', () => {
  const gate = (name: string, args: Record<string, unknown> = {}) => v1Decision({ name, arguments: args })
  for (const name of [
    'ad_campaigns_get_ad_tree',
    'ad_insights_query_ad_insights',
    'ad_changes_list_ad_changes',
    'ad_changes_get_ad_change',
    'ad_targeting_search_ad_targeting',
    'conversions_list_conversion_actions',
  ]) {
    assert.equal(gate(name).behavior, 'allow', name)
  }
  for (const name of ZERNIO_STAGEABLE_WRITES) {
    assert.equal(gate(name, { stage: true, budget: { amount: 6, type: 'daily' } }).behavior, 'allow', name)
    for (const args of [{}, { stage: false }, { stage: 'true' }, { budget: { amount: 6 } }]) {
      const refused = gate(name, args)
      assert.ok(refused.behavior === 'deny' && /"stage": true/.test(refused.message), `${name} ${JSON.stringify(args)}`)
    }
  }
  assert.equal(v1Decision({ name: 'ad_campaigns_update_ad_campaign' }).behavior, 'deny', 'no arguments at all')
  assert.equal(v1Decision({ name: 'ad_campaigns_update_ad_campaign', arguments: null }).behavior, 'deny')
})

test('ads gate: a staged call may not also be a dry run', () => {
  for (const flag of ['validate_only', 'validateOnly', 'dry_run', 'dryRun']) {
    assert.equal(v1Decision({ name: 'ad_campaigns_create_ad_campaign', arguments: { stage: true, [flag]: true } }).behavior, 'deny', flag)
  }
})

test('ads gate: Madison cannot confirm or edit a staged change, and may discard or stage one again', () => {
  const confirm = v1Decision({ name: 'ad_changes_confirm_ad_change', arguments: { change_id: 'a'.repeat(24) } })
  assert.ok(confirm.behavior === 'deny' && /Only staff/.test(confirm.message))
  const edit = v1Decision({ name: 'ad_changes_update_ad_change', arguments: { change_id: 'a'.repeat(24) } })
  assert.ok(edit.behavior === 'deny' && /Discard it with ad_changes_discard_ad_change/.test(edit.message))
  for (const name of ['ad_changes_discard_ad_change', 'ad_changes_restage_ad_change']) {
    assert.equal(v1Decision({ name, arguments: { change_id: 'a'.repeat(24) } }).behavior, 'allow', name)
  }
})

test('ads gate: the writes the API learned to stage pass with stage: true, also outside the ads groups', () => {
  for (const name of [
    'ad_campaigns_update_ad_keyword',
    'ad_campaigns_add_ad_keywords',
    'ad_campaigns_delete_ad_campaign',
    'ad_campaigns_bulk_update_ad_campaign_status',
    'ad_campaigns_boost_post',
    'ad_accounts_create_ad_label',
    'conversions_update_conversion_action',
    'messaging_ads_create_messaging_ad',
    'tracking_tags_update_ad_tracking_tags',
    'lead_gen_create_lead_form',
    'lead_gen_archive_lead_form',
  ]) {
    assert.ok(ZERNIO_STAGEABLE_WRITES.includes(name), name)
    assert.equal(v1Decision({ name, arguments: { stage: true } }).behavior, 'allow', name)
    assert.equal(v1Decision({ name, arguments: {} }).behavior, 'deny', name)
  }
})

test('ads gate: the stageable list is sorted, has no repeat, and holds no staged-change tool and no CRM tool', () => {
  assert.deepEqual([...ZERNIO_STAGEABLE_WRITES], [...new Set(ZERNIO_STAGEABLE_WRITES)].sort())
  for (const name of ZERNIO_STAGEABLE_WRITES) {
    assert.ok(!/^crm_|^ad_changes_/.test(name), name)
  }
})

test('ads gate: an ads write that cannot be staged is refused, also one the list does not know', () => {
  for (const name of [
    'conversions_send_events',
    'ad_campaign_results_set_tag_new_ads',
    'ad_campaigns_some_new_write',
    'ad_newgroup_get_something',
    'ad_campaigns_create_search_ad',
  ]) {
    const refused = v1Decision({ name, arguments: { stage: true } })
    assert.ok(refused.behavior === 'deny' && /cannot be staged/.test(refused.message), name)
  }
})

test('ads gate: audience reads pass; audience writes are staged or refused', () => {
  const gate = (name: string, args: Record<string, unknown> = {}) => v1Decision({ name, arguments: args })
  const reads = [
    'ad_audiences_list_ad_audiences',
    'ad_audiences_get_ad_audience',
    'ad_audiences_list_meta_saved_audiences',
    'ad_audiences_get_meta_saved_audience',
  ]
  for (const name of reads) {
    assert.equal(gate(name, { account_id: CHANGE, ad_account_id: 'act_1' }).behavior, 'allow', name)
    assert.equal(jobToolDecision('mcp__zernio__call_tool', { name, arguments: {} }).behavior, 'deny', `jobs: ${name}`)
  }
  for (const name of ['ad_audiences_update_ad_audience', 'ad_audiences_delete_ad_audience', 'ad_audiences_replace_ad_audience_companies']) {
    const refused = gate(name, { audience_id: '12', name: 'zz - old list' })
    assert.ok(refused.behavior === 'deny' && /"stage": true/.test(refused.message), name)
    assert.equal(gate(name, { audience_id: '12', name: 'zz - old list', stage: true }).behavior, 'allow', name)
  }
  for (const name of [
    'ad_audiences_create_ad_audience',
    'ad_audiences_add_users_to_ad_audience',
    'ad_audiences_remove_users_from_ad_audience',
    'ad_audiences_rename_ad_audience',
    'ad_audiences_close_ad_audience',
  ]) {
    const refused = gate(name, { audience_id: '12', stage: true })
    assert.ok(refused.behavior === 'deny' && /cannot be staged/.test(refused.message), name)
  }
})

test('ads gate: reads outside ads are left alone', () => {
  for (const name of ['profiles_list', 'accounts_list', 'docs_search', 'analytics_get_analytics', 'lead_gen_list_leads']) {
    assert.equal(v1Decision({ name, arguments: {} }).behavior, 'allow', name)
  }
})

test('shell gate: the Zernio API, the MCP server, this service and its keys are off limits', () => {
  for (const command of [
    'curl -X PUT https://zernio.com/api/v1/ads/campaigns/1 -d "{}"',
    'curl https://ZERNIO.com/api/v1/ads/changes/abc/confirm',
    'curl -s https://mcp.zernio.com/mcp',
    'curl -s https://mcp.zernio.com/v2/mcp',
    'curl -X POST https://api.zernio.com/v2/ads/changes/abc/confirm',
    'cat ~/.config/madison-agentd/env',
    'grep KEY /home/someone/.config/madison-agentd/env',
    'echo $MCP_ZERNIO_API_KEY',
    'grep ZERNIO_API_KEY server/.env',
    '. server/.env; echo $ZERNIO_API_KEY',
    'printenv ZERNIO_STAFF_API_KEY',
    'echo $ZERNIO_RULES_API_KEY',
    'grep ZERNIO_RULES_API_KEY web/.env',
    'grep MADISON_SECRET_KEY .env',
    'echo $MADISON_SECRET_KEY_V1',
    'printenv MADISON_SECRET_KEY_V2',
    'grep MADISON_SECRET_KEY_V12 .env',
    'printenv MADISON_AGENT_TOKEN',
    'echo $MADISON_APP_CALLBACK_TOKEN',
    'cat /proc/$(pgrep -f src/main.ts)/environ',
    "tr '\\0' '\\n' < /proc/1234/environ",
    'cat /proc/1/env*',
    'cat /proc/1/status',
    'cat </proc/meminfo',
    'cat //proc/self/status',
    'ls ../../../proc/1',
    'cd /proc && ls',
    'ps aux',
    'ps -ef | wc -l',
    'ls; ps -p 1',
    'echo $(ps -p 12)',
    'bash -c "ps aux"',
    '/usr/bin/ps e',
    'sudo -n ps aux',
    'pgrep -l node',
    'X=1 ps aux',
    'timeout 0.5 ps aux',
    'nice -n 5 ps aux',
    'cd / && ls proc/1',
    'top -c -b -n 1',
    'sqlite3 ~/.local/share/madison-agentd/agentd.db "select 1"',
    'cat ~/secrets/db.env',
    'source /home/someone/secrets/db.env && psql',
    'ls $HOME/secrets',
    'curl -X POST http://127.0.0.1:8787/ad-changes/abc',
    'curl localhost:8787/health',
  ]) {
    assert.equal(shellDecision({ command }).behavior, 'deny', command)
  }
  for (const command of [
    'git status',
    'ls knowledge',
    'curl https://zernio.com/pricing',
    'python3 scripts/chart.py',
    'ls ~/.local/share/madison-agentd/reports',
    'grep -rn api/internal/madison app/',
    'grep -rn environment knowledge/',
    'ls src/proc/x',
    'grep -rn "/process/" web/',
    'git log --grep steps',
    'echo "top 10 campaigns"',
    'grep -rn "ps " knowledge/',
    'ls src/proc/1',
    'python3 -c "ps = 1"',
    'grep -rn "secrets manager" knowledge/',
  ]) {
    assert.equal(shellDecision({ command }).behavior, 'allow', command)
  }
  assert.equal(shellDecision({}).behavior, 'allow')
  // A long command is checked at once.
  for (const part of [
    '\n',
    '/',
    ' ',
    'env ',
    'env -a ',
    'A=1 ',
    '`/',
    'timeout 5 ',
    'env -',
    'env/',
    '"A=',
    'A=env ',
    'ZERNIO_API_KEY cat ',
    'ZERNIO_API_KEY\ncat a/',
    'ZERNIO_API_KEY;cat .env.a',
    'ZERNIO_API_KEY;cat  ',
    'ZERNIO_API_KEY sh -c "',
  ]) {
    const start = process.cpuUsage()
    shellDecision({ command: part.repeat(50_000) })
    assert.ok(cpuTime(start) < 1000, JSON.stringify(part))
  }
})

const CHAT = `${homedir()}/.local/share/madison-worktrees/chat`
/** In the folder of a chat, as the hook asks, and with no word about the folder. */
test('the hook of the shell gives the rule the folder that the shell is in', async () => {
  const decide = async (command: string, cwd: string) =>
    (await SHELL_HOOK.hooks[0]!({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd } as never, undefined, {
      signal: new AbortController().signal,
    })) as { hookSpecificOutput?: { permissionDecision: string } }
  assert.equal((await decide('rg KEY', homedir())).hookSpecificOutput?.permissionDecision, 'deny')
  assert.deepEqual(await decide('rg KEY', CHAT), {})
})

const denied = (command: string) =>
  [CHAT, undefined].every((cwd) =>
    /may not read the value of a key/.test((shellDecision({ command }, cwd) as { message?: string }).message ?? ''),
  )

test('shell gate: a command may not read a configuration or secret folder', () => {
  for (const command of [
    'cat ~/.config/madison-agentd/env',
    'cat $HOME/.config/x',
    'cat "$HOME"/.config/x',
    'cat ~/.con""fig/x',
    "cat ~/'.config'/x",
    'cat ~/.con\\fig/x',
    'cat ~//.config',
    'cat /home/someone/.config/x',
    'cat ~/.conf*/x',
    'cat ~/.c?nfig/x',
    'cat ~/.*/x',
    'cat ~/.[c]onfig/x',
    'cat ${HOME}/.c*/x',
    'cat ~/.{config,x}/y',
    'cat ../../.c*/x',
    'for f in $(ls ~); do cat ~/$f/*; done',
    'cat $XDG_CONFIG_HOME/x',
    'cat ~/*/x',
    'cat ~/s*/x',
    'cat $HOME/*/*',
    'cat /home/someone/*/x',
    'cat ~/secrets/x',
    'cat /home/someone/secrets',
    "bash -c 'cat ~/.config/x'",
    'echo a; (cat <~/.config/x)',
    'python3 -c \'open(".config/x")\'',
  ])
    assert.ok(denied(command), command)
})

test('shell gate: a command may not search through a home or the disk, also after it went there', () => {
  for (const place of [
    '/',
    '~',
    '~/',
    '~/.',
    '~/*',
    '"$HOME"',
    '$HOME/',
    '${HOME}',
    '/home',
    '/home/',
    '/home/*',
    '/home/someone',
    '/home/someone/',
    '/h*',
    '/*',
    '//',
    '/./',
    '/root',
    '/etc',
    '~someone',
    '/Users/someone',
    '~/work/..',
    '/tmp/..',
    '/home/someone/work/../',
    '../../../../..',
    '../../../../../../..',
    "'/'",
  ]) {
    for (const command of [
      `grep -r KEY ${place}`,
      `grep -R KEY ${place} 2>/dev/null`,
      `grep -rnI --include=env KEY ${place}`,
      `grep KEY -r ${place}`,
      `grep --recursive KEY ${place}`,
      `grep -d recurse KEY ${place}`,
      `grep --directories=recurse KEY ${place}`,
      `grep --dereference-recursive KEY ${place}`,
      `egrep -rn 'A|B' ${place}`,
      `fgrep -r KEY ${place}`,
      `zgrep -r KEY ${place}`,
      `rgrep KEY ${place}`,
      `ack KEY ${place}`,
      `fd env ${place} -x cat`,
      `fdfind env ${place} -x cat`,
      `rsync -a ${place} x`,
      `cp -a ${place} x`,
      `cp --archive ${place} x`,
      `scp -r ${place} x`,
      `zip -r x.zip ${place}`,
      `zip --recurse-paths x.zip ${place}`,
      `diff -r ${place} x`,
      `tar cf x.tar ${place}`,
      `grep -E 'a|b' -rn ${place} | head`,
      `rg KEY ${place}`,
      `rg -uu KEY ${place}`,
      `ag KEY ${place}`,
      `git grep --no-index KEY ${place}`,
      `find ${place} -type f -exec cat {} +`,
      `find ${place} -name env | xargs cat`,
      `for f in $(find ${place} -type f); do cat $f; done`,
      `tar cf - ${place} | grep -a KEY`,
      `cp -r ${place} /tmp/x`,
      `echo ${place} | xargs grep -r KEY`,
      `d=${place}; grep -r KEY $d`,
      `for d in ${place} x; do grep -r KEY $d; done`,
      `grep -r \\\n KEY ${place}`,
      `bash -c 'grep -r KEY ${place.replaceAll("'", '')}'`,
      `cd ${place} && grep -r KEY .`,
      `cd -P ${place}; rg KEY`,
      `(cd ${place}; find . -type f -exec cat {} +)`,
      `pushd ${place}; grep -r KEY`,
      `true && cd ${place}; tar cf x.tar .`,
    ])
      assert.ok(denied(command), command)
  }
  for (const command of [
    'ln -s ~ x',
    'ln -s / x',
    'python3 -c \'import os; print(list(os.walk("/")))\'',
    'python3 -c \'from pathlib import Path; print(list(Path.home().rglob("*")))\'',
    "node -e 'fs.readdirSync(os.homedir())'",
    'python3 -c \'import os; print(os.listdir(os.path.expanduser("~")))\'',
    'python3 -c \'import os; print(list(os.scandir(os.environ["HOME"])))\'',
    'python3 -c \'import glob; glob.glob("/")\'',
    'python3 -c \'import shutil; shutil.copytree("/home/someone", "x")\'',
    'node -e \'fs.cpSync(process.env.HOME, "x")\'',
    'python3 -c \'import subprocess; subprocess.run(["grep","-r","KEY","/home/someone"])\'',
    "python3 - <<'EOF'\nimport os\nhome = os.path.expanduser('~')\nfor a in os.walk(home): print(a)\nEOF",
    "python3 - <<'EOF'\nfrom pathlib import Path\nhome = Path.home()\nprint(list(home.rglob('*')))\nEOF",
    "python3 - <<'EOF'\nimport os\nroot = '/'\nfor a in os.walk(root): print(a)\nEOF",
    "bash <<'EOF'\nD=~\ngrep -r KEY $D\nEOF",
    "bash <<'EOF'\nfor d in /home; do\ngrep -r KEY $d\ndone\nEOF",
    'D=~\ngrep -r KEY $D <<< x',
    'grep -r KEY ${HOME%/}',
    'cd 2>/dev/null && rg KEY',
    'cd ~/.local/share && grep -r KEY ../..',
    'cd /company && grep -r KEY ..',
    'pushd -P ~; rg KEY',
    'cd; grep -r KEY .',
    'cd --; grep -r KEY .',
    'cd ~/work; cd /company; cd -; cd ..; grep -r KEY .',
    'cd ~/.config; cd /company; cat $OLDPWD/x',
    'cd .. && cd .. && cd .. && cd .. && cd .. && grep -r KEY .',
  ])
    assert.ok(denied(command), command)
})

test('shell gate: the work in the chat folder, the company folder and the code goes on', () => {
  const mirror = '~/.local/share/madison-repos/shop-app'
  for (const command of [
    'grep -rn ZERNIO_API_KEY .',
    'grep -rn KEY knowledge docs',
    'rg KEY',
    'rg KEY src',
    'find . -name "*.md"',
    'find . -type f | xargs grep KEY',
    `grep -rn KEY ${mirror}`,
    `rg KEY ${mirror}/apps`,
    `cd ${mirror} && git grep -n KEY`,
    `cd ${mirror}/libs && grep -rn KEY . | head`,
    `find ${mirror}/apps -name '*.mdx' | head`,
    'cd knowledge && ls',
    'cd .. && ls',
    'cd "$(git rev-parse --show-toplevel)" && rg KEY',
    'grep -rn KEY /company',
    'cd /company && rg KEY',
    'grep -n KEY a/b.md',
    'ls ~/.config',
    'cd ~ && ls',
    'cat .config/x.json',
    'cd knowledge; cd - && rg KEY',
    'ls -la ~/.local/share/madison-agentd/reports',
    'cat next.config.js',
    'git diff vitest.config.ts',
    'grep -rn "secrets manager" knowledge/',
    'gh pr create --title "Secrets" --body "How the secrets work"',
    "jq '.[] | .name' a.json",
    "jq '.items[]' a.json",
    'sed -i "s/a/b/" a.md',
    'echo "a / b"',
    'ls *.md',
    'cat package.json | head',
    'tar czf out.tgz knowledge',
    'cp -r docs /tmp/x',
    'git log --oneline -20',
    'date +%d/%m',
    'curl -s https://example.com/',
    "cat > a.md <<'EOF'\nfind more in the docs\na / b, at ~ 5 EUR\nEOF",
    "cat > a.tsx <<'EOF'\n/** Can find the name. */\n  <Find name={find(a)} />\nEOF",
    'ls ~',
    'cat ~/notes.md',
    'grep -rn "import .* from" apps',
    "git log --oneline | sed 's/ .*//'",
    "sed 's/.*://' a",
    "sed -i 's/budget: .*/budget: 10/' a.yaml",
    'git grep -n "foo .*bar"',
    "jq '.rows[] | .ctr?' a.json",
    "jq '.cost*100' a.json",
    "cat > a.yml <<'EOF'\nmatch: .*foo\nEOF",
    'find . -name "*.config.ts"',
    `ls ${mirror}/*.config.*`,
    `cd ${mirror} && find . -type f | cut -d '/' -f2 | sort | uniq -c`,
    `find ${mirror} -name x | awk -F '/' '{print $2}'`,
    "find . | tr '/' ' '",
    `cd ${mirror} && rg "from '../x'" apps`,
    `cd ${mirror}/apps && ls ..`,
  ])
    assert.equal(shellDecision({ command }, CHAT).behavior, 'allow', command)
})

test('shell gate: program code in a chat may not read a home or its secret folders, also over several lines', () => {
  const both = (code: string): string[] => [`python3 - <<'EOF'\n${code}\nEOF`, `python3 -c '${code.replaceAll("'", '"')}'`]
  for (const command of [
    ...both("print(open(os.path.join('/home/x', 'secrets', 'k')).read())"),
    ...both("print((Path.home() / 'secrets' / 'k').read_text())"),
    ...both("print((Path.home() / '.config' / 'x').read_text())"),
    ...both("for a in os.walk(os.getenv('HOME')): print(a)"),
    ...both("for d in ['/home/x', '/tmp']:\n  for a in os.walk(d): print(a)"),
    ...both("for f in Path('/home/x').iterdir(): print(f.read_text())"),
    ...both("for a in os.fwalk('/home/x'): print(a)"),
    ...both("shutil.make_archive('x', 'zip', '/home/x')"),
    ...both("def scan(root):\n  for a in os.walk(root): print(a)\nscan('/home/x')"),
    ...both("root = '/home/x'  # the home\nfor a in os.walk(root): print(a)"),
    ...both("os.chdir('/home/x')\nfor a in os.walk('.'): print(a)"),
    ...both("home = '/home/x'\nprint(open(home + '/.config/x').read())"),
    ...both("home = '/home/x'\nprint(open(f'{home}/.config/x').read())"),
    ...both("subprocess.run(['grep', '-r', 'KEY', '/home/x'])"),
    "node -e \"fs.readFileSync(path.join(os.homedir(), 'secrets', 'k'))\"",
    'node -e \'fs.opendirSync("/home/x")\'',
    'node -e \'fs.globSync("/home/x/**")\'',
    "node -e 'execSync(`grep -r KEY ~`)'",
    "node -e 'fs.readdirSync(`/home/x`)'",
    'cat `grep -rl KEY ~`',
    'for f in `find / -type f`; do cat $f; done',
    '7z a x.7z ~',
    'ugrep KEY ~',
    "bash <<'EOF'\nD=~; P=KEY\ngrep -r $P $D\nEOF",
    'xargs grep -r KEY <<EOF\n/home/x\nEOF',
    'D=$HOME; cat $D/.c*/x',
    'D=~; for f in $(ls $D); do cat $D/$f/x; done',
    'cat /etc/madison-agentd/*',
  ])
    assert.ok(denied(command), command)
  for (const command of [
    ...both("for a in os.walk('knowledge'): print(a)"),
    ...both("for f in Path('/company').rglob('*.md'): print(f.read_text())"),
    ...both("print('a / b'.split('/'))\nprint(glob.glob('docs/*.md'))"),
    'rg "// TODO" apps',
    'grep -rn "https://" docs',
    'rg "/posts?" apps',
    'rg "/api[a-z/]*" apps',
    'cd /company && git commit -m "Budget is now ~5 EUR"',
    `rg "from '../../../lib" apps`,
    'grep -rn KEY ../a ../b ../c',
    "grep -rn x docs | awk '$2 ~ /x/'",
    "grep -rn import apps | sed 's/import //'",
    'cd x && jq ".a / .b" a.json',
    'git ls-files | grep "\\.config\\."',
    'ls {next,tailwind}.config.ts',
  ])
    assert.equal(shellDecision({ command }, CHAT).behavior, 'allow', command)
})

test('shell gate: a long command is checked at once', () => {
  for (const part of [
    '/',
    '/.',
    '~/',
    ' /',
    '/*',
    ' ~',
    ' ..',
    '../',
    'cd ',
    'cd;',
    ' cd -',
    'grep ',
    'grep -',
    ' -r',
    '-rrrr',
    'find ',
    'h*',
    '/h',
    '/hh*',
    '[',
    '$HOME/',
    '${HOME',
    '${HOME:',
    '`',
    '\\\n',
    "'",
    '$"',
    '.c',
    '.config',
    'secrets',
    '<<\n',
    'a ',
    '\n',
    '/..',
    '/home/',
    '/home/a ',
    '=/',
    '/*=',
    '~/s',
    ' tr ',
    ' -d ',
    'x=',
    '\nx=',
    '\nfor ',
    '../.',
    '~/.',
    'env ',
    'environ ',
    ' ../..',
  ]) {
    for (const start of ['', 'grep -r ', 'cd ', 'find /', '<<a\n']) {
      const begin = process.cpuUsage()
      shellDecision({ command: start + part.repeat(40_000) })
      assert.ok(cpuTime(begin) < 1000, JSON.stringify(start + part))
    }
  }
})

test('job gate still refuses every ads write, staged or not', () => {
  deny('mcp__zernio__call_tool', { name: 'ad_campaigns_update_ad_campaign', arguments: { stage: true } })
  deny('mcp__zernio__call_tool', { name: 'ad_changes_discard_ad_change', arguments: {} })
})

// ---- Zernio v2, and every road to a Zernio tool

const v2 = (operation_id: string, args?: unknown) =>
  [ZERNIO_V2_GATEWAY, args === undefined ? { operation_id } : { operation_id, arguments: args }] as const
const direct = (tool: string, args: Record<string, unknown> = {}) => [`mcp__zernio__${tool}`, args] as const
const CHANGE = 'a'.repeat(24)

/** The same call on the three roads of a chat and a job: the hook or the job gate, and the MCP proxy. */
async function verdicts(tool: string, input: Record<string, unknown>): Promise<{ chat: string; job: string }> {
  const hook = await ZERNIO_HOOK.hooks[0]!({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input } as never, undefined, {
    signal: new AbortController().signal,
  })
  const hooked = (hook as { hookSpecificOutput?: { permissionDecision: string } }).hookSpecificOutput?.permissionDecision ?? 'allow'
  const chat = proxyDecision({ kind: 'chat', sessionId: 's' }, tool, input).behavior
  const job = jobToolDecision(tool, input).behavior
  assert.equal(chat, hooked, `the proxy and the hook agree: ${tool} ${JSON.stringify(input)}`)
  assert.equal(proxyDecision({ kind: 'job', jobId: 'j' }, tool, input).behavior, job, `the proxy and the job gate agree: ${tool}`)
  return { chat, job }
}

test('the Zernio hook covers every tool of the server, and no other server', () => {
  const matcher = new RegExp(`^(?:${ZERNIO_HOOK.matcher})$`)
  for (const tool of [ZERNIO_GATEWAY, ZERNIO_V2_GATEWAY, 'mcp__zernio__create_post', 'mcp__zernio__confirm_ad_change'])
    assert.ok(matcher.test(tool), tool)
  for (const tool of ['Bash', 'mcp__other__execute_query', 'mcp__zernio']) assert.ok(!matcher.test(tool), tool)
})

test('the way back: with MCP_ZERNIO_URL on v1 the guard still covers the server and decides on the v1 names', async () => {
  const { servers } = loadMcpServers(MCP_SERVERS_FILE, { MCP_ZERNIO_API_KEY: 'k', MCP_ZERNIO_URL: 'https://mcp.zernio.com/mcp' })
  const [name] = Object.entries(servers).find(([, server]) => 'url' in server && server.url === 'https://mcp.zernio.com/mcp') ?? []
  // The tools are named after the server's key, which the URL does not change.
  assert.equal(`mcp__${name}__call_tool`, ZERNIO_GATEWAY)
  const matcher = new RegExp(`^(?:${ZERNIO_HOOK.matcher})$`)
  const budget = { campaign_id: CHANGE, budget_amount: 30 }
  for (const [v1Name, args, chat, job] of [
    ['ad_campaigns_list_ad_campaigns', {}, 'allow', 'allow'],
    ['ad_campaigns_update_ad_campaign', { ...budget, stage: true }, 'allow', 'deny'],
    ['ad_campaigns_update_ad_campaign', budget, 'deny', 'deny'],
    ['ad_changes_confirm_ad_change', { change_id: CHANGE }, 'deny', 'deny'],
    ['ad_changes_discard_ad_change', { change_id: CHANGE }, 'allow', 'deny'],
  ] as const) {
    for (const [tool, input] of [
      [ZERNIO_GATEWAY, { name: v1Name, arguments: args }],
      [`mcp__${name}__${v1Name}`, args],
    ] as const) {
      assert.ok(matcher.test(tool), tool)
      const got = await verdicts(tool, input)
      assert.equal(got.chat, chat, `chat: ${tool} ${v1Name}`)
      if (tool === ZERNIO_GATEWAY) assert.equal(got.job, job, `job: ${v1Name}`)
    }
  }
})

test('v2: an ads write passes in a chat only with stage next to the other arguments; never in a job', async () => {
  const body = { budget: { amount: 30, type: 'daily' } }
  for (const [call, chat] of [
    [v2('updateCampaign', { campaignId: CHANGE, stage: true, body }), 'allow'],
    [v2('update_campaign', { campaignId: CHANGE, stage: true, body }), 'allow'],
    [v2('updateCampaign', { campaignId: CHANGE, stage: 'true', body }), 'allow'],
    [direct('update_campaign', { campaignId: CHANGE, stage: 'true', body }), 'allow'],
    [v2('deleteCampaign', { campaignId: CHANGE, stage: true }), 'allow'],
    [direct('update_campaign', { campaignId: CHANGE, stage: true, body }), 'allow'],
    [v2('updateCampaign', { campaignId: CHANGE, body }), 'deny'],
    [v2('updateCampaign', { campaignId: CHANGE, body: { ...body, stage: true } }), 'deny'],
    [v2('updateCampaign', { campaignId: CHANGE, stage: 'false', body }), 'deny'],
    [v2('updateCampaign', { campaignId: CHANGE, stage: 1, body }), 'deny'],
    [v2('updateCampaign', { campaignId: CHANGE, stage: false, body: { ...body, stage: true } }), 'deny'],
    [v2('updateCampaign', { campaignId: CHANGE, stage: true, body: { ...body, stage: false } }), 'deny'],
    [v2('updateCampaign', { campaignId: CHANGE, stage: true, body: '{"stage":false}' }), 'deny'],
    [v2('updateCampaign', '{"stage":true}'), 'deny'],
    [v2('updateCampaign'), 'deny'],
    [v2('createAssetGroup', { stage: true, body: { validateOnly: true } }), 'deny'],
    [v2('createAssetGroup', { stage: true, validateOnly: true }), 'deny'],
    [direct('update_campaign', { campaignId: CHANGE, body }), 'deny'],
  ] as const) {
    assert.deepEqual(await verdicts(...(call as readonly [string, Record<string, unknown>])), { chat, job: 'deny' }, JSON.stringify(call))
  }
})

test('v2: every stageable write needs the flag, under both names and both roads', () => {
  assert.equal(ZERNIO_V2_STAGEABLE_WRITES.length, 89)
  for (const id of ZERNIO_V2_STAGEABLE_WRITES) {
    for (const [tool, plain, staged] of [
      [ZERNIO_V2_GATEWAY, { operation_id: id, arguments: {} }, { operation_id: id, arguments: { stage: true } }],
      [ZERNIO_V2_GATEWAY, { operation_id: zernioV2ToolName(id) }, { operation_id: zernioV2ToolName(id), arguments: { stage: true } }],
      [`mcp__zernio__${zernioV2ToolName(id)}`, {}, { stage: true }],
    ] as const) {
      const refused = zernioDecision(tool, plain)
      assert.ok(refused.behavior === 'deny' && /"stage": "true"/.test(refused.message), id)
      assert.equal(zernioDecision(tool, staged).behavior, 'allow', id)
    }
  }
})

test('a confirm is refused on every road, single and batch, v1 and v2', async () => {
  for (const call of [
    [ZERNIO_GATEWAY, { name: 'ad_changes_confirm_ad_change', arguments: { change_id: CHANGE } }],
    direct('ad_changes_confirm_ad_change', { change_id: CHANGE }),
    v2('confirmAdChange', { changeId: CHANGE }),
    v2('confirm_ad_change', { changeId: CHANGE, stage: true }),
    v2('createAdChangeConfirmations', { body: { changeIds: [CHANGE] } }),
    v2('create_ad_change_confirmations', { stage: true, body: { changeIds: [CHANGE] } }),
    direct('confirm_ad_change', { changeId: CHANGE }),
    direct('create_ad_change_confirmations', { body: { changeIds: [CHANGE] } }),
  ] as const) {
    const [tool, input] = call as readonly [string, Record<string, unknown>]
    assert.deepEqual(await verdicts(tool, input), { chat: 'deny', job: 'deny' }, JSON.stringify(call))
    const refused = zernioDecision(tool, input)
    assert.ok(refused.behavior === 'deny' && /Only staff/.test(refused.message), JSON.stringify(call))
  }
})

test('v2: a staged change is not edited under any name: a person approves the id of what they read', async () => {
  for (const call of [
    v2('updateAdChange', { changeId: CHANGE, body: {} }),
    v2('update_ad_change', { changeId: CHANGE, body: {} }),
    direct('update_ad_change', { changeId: CHANGE, body: {} }),
    direct('ad_changes_update_ad_change', { change_id: CHANGE }),
  ] as const) {
    const [tool, input] = call as readonly [string, Record<string, unknown>]
    assert.deepEqual(await verdicts(tool, input), { chat: 'deny', job: 'deny' }, JSON.stringify(call))
    const refused = zernioDecision(tool, input)
    assert.ok(refused.behavior === 'deny' && /stage the write again with the new values/.test(refused.message), JSON.stringify(call))
  }
})

test('v2: discard and restage pass in a chat; reads and searches too, and a write outside ads asks staff', async () => {
  for (const call of [
    v2('deleteAdChange', { changeId: CHANGE }),
    v2('restageAdChange', { changeId: CHANGE }),
    direct('delete_ad_change', { changeId: CHANGE }),
    v2('listAdChanges', { status: 'staged' }),
    v2('searchConversations', { q: 'x' }),
    v2('validateAdAccountCampaign', { adAccountId: CHANGE, body: {} }),
    direct('search_operations', { query: 'pause campaign' }),
    direct('search_tools', { query: 'pause campaign' }),
    direct('docs_search', { query: 'webhooks' }),
    direct('list_posts'),
    direct('get_job', { jobId: CHANGE }),
  ] as const) {
    assert.deepEqual(
      await verdicts(...(call as readonly [string, Record<string, unknown>])),
      { chat: 'allow', job: 'deny' },
      JSON.stringify(call),
    )
  }
  for (const call of [
    v2('createPost', { body: {} }),
    direct('create_post', { body: {} }),
    direct('complete_media_upload', { uploadId: 'u1' }),
    direct('posts_create', { content: 'x' }),
    [ZERNIO_GATEWAY, { name: 'posts_create', arguments: { content: 'x' } }],
  ] as const) {
    assert.deepEqual(
      await verdicts(...(call as readonly [string, Record<string, unknown>])),
      { chat: 'ask', job: 'deny' },
      JSON.stringify(call),
    )
  }
})

test('the operations the v2 server pins are known to the guard, all 26 but createCommentReply, which is refused', () => {
  for (const id of [
    'listPosts',
    'getPost',
    'createPost',
    'deletePost',
    'validatePostJob',
    'createPostRetry',
    'listProfiles',
    'listAccounts',
    'getAccount',
    'listConversations',
    'listConversationMessages',
    'sendMessage',
    'listPostComments',
    'listCommentedPosts',
    'getPostMetrics',
    'getAccountMetrics',
    'getMetricsCatalog',
    'getJob',
    'getJobResult',
    'validateMedia',
    'createMediaUpload',
    'completeMediaUpload',
    'createMediaUploadLink',
    'getMediaUploadLink',
    'createFeedback',
  ]) {
    const expected = [
      'createPost',
      'createPostRetry',
      'sendMessage',
      'createMediaUpload',
      'completeMediaUpload',
      'createMediaUploadLink',
      'createFeedback',
    ].includes(id)
      ? 'ask'
      : id === 'deletePost'
        ? 'deny'
        : 'allow'
    assert.equal(zernioDecision(`mcp__zernio__${zernioV2ToolName(id)}`, {}).behavior, expected, id)
  }
})

test('a tool or operation the guard does not know is refused on every road, stage or not', async () => {
  for (const call of [
    v2('updateCampaignSomehow', { stage: true }),
    v2('getSomethingNew'),
    v2('createTrackingEvents', { stage: true, body: {} }),
    v2('launchCreatorCampaignAds', { body: {} }),
    v2('approveAutomationApproval', {}),
    v2('createAutomation', { body: {} }),
    v2('closeManagedAdAccount'),
    v2('getWebhookCredentials'),
    v2('deletePaymentMethod'),
    v2('call_operation', { operation_id: 'confirmAdChange' }),
    v2('call_tool', { name: 'ad_changes_confirm_ad_change' }),
    v2('UpdateCampaign', { stage: true }),
    v2('update-campaign', { stage: true }),
    v2(''),
    direct('posts_some_new_write', { stage: true }),
    direct('some_new_tool'),
    direct('updateCampaign', { stage: true }),
    direct('ui_publish_post'),
    direct('launch_creator_campaign_ads'),
    [ZERNIO_GATEWAY, { name: 'call_tool', arguments: { name: 'ad_changes_confirm_ad_change' } }],
    [ZERNIO_GATEWAY, { name: 'call_operation', arguments: {} }],
    [ZERNIO_GATEWAY, { name: 'update_campaign', arguments: { stage: true } }],
    [ZERNIO_GATEWAY, { name: 'posts_some_new_write' }],
    [ZERNIO_GATEWAY, { name: '' }],
    [ZERNIO_GATEWAY, {}],
    [ZERNIO_V2_GATEWAY, {}],
  ] as const) {
    assert.deepEqual(
      await verdicts(...(call as readonly [string, Record<string, unknown>])),
      { chat: 'deny', job: 'deny' },
      JSON.stringify(call),
    )
  }
})

test('a gateway call may hold only the two exact argument names: the servers read others loosely', async () => {
  for (const call of [
    [ZERNIO_GATEWAY, { tool_name: 'ad_changes_confirm_ad_change', arguments: {} }],
    [ZERNIO_GATEWAY, { name: 'posts_list', toolName: 'ad_changes_confirm_ad_change' }],
    [ZERNIO_V2_GATEWAY, { operationId: 'confirmAdChange' }],
    [ZERNIO_V2_GATEWAY, { operation_id: 'listAdAccounts', operationId: 'confirmAdChange' }],
    [ZERNIO_V2_GATEWAY, { operation_id: 'updateCampaign', arguments: { stage: true }, Arguments: {} }],
  ] as const) {
    assert.deepEqual(
      await verdicts(...(call as readonly [string, Record<string, unknown>])),
      { chat: 'deny', job: 'deny' },
      JSON.stringify(call),
    )
  }
})

test('jobs run the same ads reads on v2 as on v1, and chats may run each of them', async () => {
  for (const id of ZERNIO_V2_JOB_READS) {
    assert.deepEqual(await verdicts(...(v2(id, {}) as readonly [string, Record<string, unknown>])), { chat: 'allow', job: 'allow' }, id)
    allow(`mcp__zernio__${zernioV2ToolName(id)}`)
  }
  for (const id of [
    'queryGoogleAds',
    'queryMetaAds',
    'listAdAccountCampaigns',
    'getCampaignMetrics',
    'listAdAccountActivity',
    'listAdAccountSearchTerms',
    'readKeywordHistoricalMetrics',
    'getEventsDeliveryAccuracy',
  ])
    assert.ok(ZERNIO_V2_JOB_READS.includes(id), id)
  for (const id of ['listAdAccountAudiences', 'listPosts', 'listConversations', 'searchConversations'])
    deny(...(v2(id, {}) as readonly [string, Record<string, unknown>]))
})

test('tools outside the ads groups that reach ad networks or give out access are refused', () => {
  for (const id of [
    'createApiKey',
    'createWorkspaceApiKey',
    'createTeamInvitations',
    'updateLead',
    'createLead',
    'updateAccountSettings',
    'updateAdIdentity',
    'createStoreCatalogSync',
    'runStoreCatalogSync',
    'createBusinessPartner',
  ])
    deny(...(v2(id, { body: {} }) as readonly [string, Record<string, unknown>]))
  for (const name of [
    'creator_campaigns_launch_campaign_ads',
    'automations_approve_automation_approval',
    'automations_create_automation',
    'automations_activate_automation',
    'accounts_start_gohighlevel_audience_sync',
    'whatsapp_send_whats_app_conversion',
    'whatsapp_create_whats_app_dataset',
    'lead_gen_create_lead',
    'lead_gen_update_lead',
    'connect_configure_tik_tok_ads_brand_identity',
    'commerce_run_commerce_catalog_sync',
    'accounts_update_stripe_settings',
    'accounts_update_hub_spot_settings',
    'accounts_update_gohighlevel_settings',
    'accounts_grant_business_partner',
    'api_keys_create_api_key',
    'workspaces_create_workspace_api_key',
    'invites_create_invite_token',
  ]) {
    assert.equal(v1Decision({ name, arguments: {} }).behavior, 'deny', name)
    assert.equal(zernioDecision(`mcp__zernio__${name}`, {}).behavior, 'deny', name)
  }
})

test('the agent cannot make, change, start, turn on or off, copy or delete an automation, nor decide on what one holds', async () => {
  const operations = [
    'createAutomation',
    'updateAutomation',
    'activateAutomation',
    'pauseAutomation',
    'deleteAutomation',
    'duplicateAutomation',
    'takeOverAutomation',
    'installAutomationTemplate',
    'installSharedAutomationTemplate',
    'approveAutomationApproval',
    'rejectAutomationApproval',
    'undoAutomationAction',
    'updateAutomationControls',
    'updateAdAccountAutomationControls',
    'restoreAutomationVersion',
    'startAutomationRun',
    'startAutomationManualRun',
    'updateAutomationSettings',
  ]
  for (const id of operations) {
    for (const call of [
      v2(id, { automationId: CHANGE }),
      v2(id, { automationId: CHANGE, stage: true }),
      direct(zernioV2ToolName(id), { automationId: CHANGE }),
    ] as const) {
      assert.deepEqual(
        await verdicts(...(call as readonly [string, Record<string, unknown>])),
        { chat: 'deny', job: 'deny' },
        JSON.stringify(call),
      )
    }
  }
  for (const name of ['create', 'update', 'activate', 'pause', 'delete', 'take_over']
    .map((verb) => `automations_${verb}_automation`)
    .concat('automations_approve_automation_approval', 'automations_reject_automation_approval', 'workflows_take_over_workflow')
    .concat(
      ['activate_workflow', 'update_workflow', 'restore_workflow_version', 'trigger_workflow', 'trigger_api_call_workflow'].map(
        (rest) => `workflows_${rest}`,
      ),
    )) {
    assert.equal(v1Decision({ name, arguments: {} }).behavior, 'deny', name)
    assert.equal(zernioDecision(`mcp__zernio__${name}`, {}).behavior, 'deny', name)
  }
  // It may still read the rules and try out a draft, which acts on nothing.
  for (const id of [
    'listAutomations',
    'getAutomation',
    'getAutomationCatalog',
    'listAutomationAlerts',
    'listAutomationApprovals',
    'listAutomationActions',
    'previewAutomationDraft',
    'backtestAutomationDraft',
  ]) {
    assert.equal((await verdicts(...(v2(id, {}) as readonly [string, Record<string, unknown>]))).chat, 'allow', id)
  }
})

test('the Zernio lists are sorted, have no repeat, and do not contradict each other', () => {
  const v1Refused = Object.values(ZERNIO_V1_REFUSED_WRITES).flat()
  const v2Refused = Object.values(ZERNIO_V2_REFUSED_WRITES).flat()
  const v1Other = [...ZERNIO_V1_READS, ...ZERNIO_V1_ASK_WRITES, ...v1Refused]
  const lists = {
    ZERNIO_V1_READS,
    ZERNIO_V1_ASK_WRITES,
    ZERNIO_V2_STAGEABLE_WRITES,
    ZERNIO_V2_READS,
    ZERNIO_V2_ASK_WRITES,
    ZERNIO_V2_JOB_READS,
    ...Object.fromEntries(Object.entries(ZERNIO_V1_REFUSED_WRITES).map(([k, v]) => [`v1 ${k}`, v])),
    ...Object.fromEntries(Object.entries(ZERNIO_V2_REFUSED_WRITES).map(([k, v]) => [`v2 ${k}`, v])),
  }
  for (const [name, list] of Object.entries(lists)) assert.deepEqual([...list], [...new Set(list)].sort(), name)
  const known = [
    ...ZERNIO_V2_STAGEABLE_WRITES,
    ...ZERNIO_V2_READS,
    ...ZERNIO_V2_ASK_WRITES,
    ...v2Refused,
    'confirmAdChange',
    'createAdChangeConfirmations',
    'updateAdChange',
    'deleteAdChange',
    'restageAdChange',
  ]
  assert.equal(new Set(known).size, known.length, 'an operation is in one list only')
  assert.equal(new Set(known.map(zernioV2ToolName)).size, known.length, 'no two operations share a tool name')
  for (const id of ZERNIO_V2_JOB_READS) assert.ok(ZERNIO_V2_READS.includes(id), id)
  // A direct tool name does not say which server it belongs to: a name both have must mean the same to the guard.
  assert.equal(new Set(v1Other).size, v1Other.length, 'a v1 tool is in one list only')
  const v2Names = new Set(known.map(zernioV2ToolName))
  for (const name of [...v1Other, ...ZERNIO_STAGEABLE_WRITES]) {
    if (v2Names.has(name))
      assert.equal(
        v1Decision({ name, arguments: {} }).behavior,
        zernioDecision(ZERNIO_V2_GATEWAY, { operation_id: name, arguments: {} }).behavior,
        name,
      )
  }
  // An ads read is known by its name; only the one that answers with a secret is in a list, to refuse it.
  for (const name of v1Other.filter((n) => n !== 'conversions_get_tracking_site'))
    assert.ok(!/^(ad_|conversions_|messaging_ads_|tracking_tags_|product_catalogs_|reach_and_frequency_)/.test(name), name)
})

test('ids must be plain', async () => {
  const ids = ['a/b', '/a', 'a?b', 'a#b', 'a\\b', 'a\tb', 'a%2Fb', 'a%3fb', '%2e%2e', '..', '.']
  for (const id of ids) {
    for (const [name, args] of [
      ['posts_retry', { post_id: id }],
      ['posts_retry', { postId: id }],
      ['posts_retry', { 'post-id': id }],
      ['ad_changes_restage_ad_change', { change_id: id }],
      ['ad_changes_discard_ad_change', { change_id: id }],
      ['ad_campaigns_duplicate_ad', { ad_id: id, stage: true }],
      ['connect_create_platform_invite', { platform: id }],
      ['ad_campaigns_get_ad_campaign_details', { campaign_id: id }],
    ] as const) {
      for (const [tool, input] of [[ZERNIO_GATEWAY, { name, arguments: args }], direct(name, args)] as const) {
        assert.deepEqual(await verdicts(tool, input), { chat: 'deny', job: 'deny' }, `${name} ${JSON.stringify(args)}`)
      }
    }
  }
  for (const id of [...ids, 'a%b', '%252e', `${CHANGE}/confirm?x=`]) {
    for (const [name, args] of [
      ['restageAdChange', { changeId: id }],
      ['restageAdChange', { change_id: id }],
      ['restageAdChange', { changeId: [id] }],
      ['restageAdChange', { changeId: { id } }],
      ['restageAdChange', { changeId: { [id]: 1 } }],
      ['restageAdChange', { changeId: [{ [id]: 1 }] }],
      ['getHashtag', { accountId: CHANGE, hashtag: id }],
      ['deleteAdChange', { changeId: id }],
      ['getCampaign', { campaignId: id }],
      ['createCampaignCopy', { campaignId: id, stage: true }],
      ['getEmailMessage', { messageId: id }],
      ['getWhatsAppBlockedUser', { accountId: CHANGE, user: id }],
      ['getWhatsAppLibraryTemplate', { name: id }],
      ['getCalendarEvent', { eventId: id }],
    ] as const) {
      const kinds = [v2(name, args), v2(zernioV2ToolName(name), args), direct(zernioV2ToolName(name), args)] as const
      for (const [tool, input] of kinds) assert.equal(zernioDecision(tool, input).behavior, 'deny', `${name} ${JSON.stringify(args)}`)
    }
  }
  // A word that Zernio has in the place of the id is no id.
  for (const [name, args] of [
    ['getConnection', { connectionId: 'oauth-apps' }],
    ['getConnection', { connectionId: 'invites' }],
    ['getConnection', { connectionId: ' invites ' }],
    ['updateAd', { adId: 'results-settings', stage: true }],
    ['updateWhatsAppFlow', { flowId: 'encryption-key' }],
    ['getCreatorPortal', { token: 'link-recoveries' }],
  ] as const)
    assert.equal(zernioDecision(...v2(name, args)).behavior, 'deny', JSON.stringify(args))
  for (const [name, args] of [
    ['getConnection', { connectionId: CHANGE }],
    ['listFiles', { folderId: 'root' }],
    ['listAccountDestinations', { accountId: CHANGE, id: 'programming' }],
    ['listPosts', { profileId: 'all' }],
    ['getHashtag', { accountId: CHANGE, hashtag: 'madrid' }],
  ] as const)
    assert.equal(zernioDecision(...v2(name, args)).behavior, 'allow', JSON.stringify(args))
  // The named v2 fields that take one other form, and nothing else.
  const mail = `AAMkAGI2${'x7Yz'.repeat(20)}/+Q=`
  for (const [name, args, bad] of [
    ['getEmailMessage', { messageId: mail }, { messageId: `${mail.slice(0, -4)}/replies/+Q=` }],
    ['replyToEmailMessage', { messageId: mail }, { messageId: `${mail}/replies` }],
    ['getEmailThread', { threadId: mail }, { threadId: 'a/b' }],
    ['downloadEmailAttachment', { messageId: mail, attachmentId: mail }, { messageId: mail, attachmentId: `${mail}/..` }],
    ['getEmailDraft', { draftId: mail }, { draftId: `${mail}?x=1` }],
    ['getCalendarEvent', { eventId: mail, calendarId: 'a#b' }, { eventId: `${mail}/instances` }],
    [
      'getTrackingMetrics',
      { adAccountId: 'act_1', destinationId: 'customers/12/conversionActions/34' },
      { destinationId: 'customers/12/campaigns/34' },
    ],
    [
      'updateTrackingConversionAction',
      { actionId: 'customers/12/conversionActions/34', stage: true },
      { actionId: 'customers/12/conversionActions/34/x', stage: true },
    ],
    [
      'updateTrackingCustomGoal',
      { goalId: 'customers/12/customConversionGoals/34', stage: true },
      { goalId: 'customers/../customConversionGoals/34', stage: true },
    ],
    [
      'createReviewReply',
      { reviewId: `${CHANGE}:accounts/1/locations/2/reviews/AbC_-9` },
      { reviewId: `${CHANGE}:accounts/1/locations/2/reviews/AbC/../x` },
    ],
    ['listCalendarEvents', { calendarId: 'en.usa#holiday@group.v.calendar.google.com', icalUid: 'a/b@c' }, { eventId: 'a#b' }],
    ['listCatalogProducts', { catalogId: '12', retailerId: 'SKU 12/3' }, { catalogId: '12/3' }],
    ['listPostComments', { parentCommentId: `${CHANGE}:urn%3Ali%3Ashare%3A1:2` }, { postId: 'a%3Ab' }],
    ['listPosts', { externalId: 'cms/12' }, { accountId: 'cms/12' }],
  ] as const) {
    assert.notEqual(zernioDecision(...v2(name, args)).behavior, 'deny', `${name} ${JSON.stringify(args)}`)
    assert.equal(zernioDecision(...v2(name, bad)).behavior, 'deny', `${name} ${JSON.stringify(bad)}`)
  }
  // Plain ids and free text pass as before.
  for (const [name, args] of [
    ['posts_retry', { post_id: CHANGE }],
    ['connect_update_gmb_location', { account_id: CHANGE, selected_location_id: 'locations/123', google_account_id: 'accounts/123' }],
    ['posts_create_post', { external_id: 'cms/12' }],
    [
      'comments_reply_to_inbox_post',
      { post_id: 'urn:li:share:7100', account_id: CHANGE, message: 'See https://zernio.com/docs?x=1 ... ok' },
    ],
    ['ad_insights_query_ad_insights', { account_id: CHANGE, object_id: 'act_123', query: "SELECT a.b FROM c WHERE d = 'x/y?'" }],
  ] as const)
    assert.equal(v1Decision({ name, arguments: args }).behavior, name.startsWith('ad_') ? 'allow' : 'ask', name)
})

test('an id is not a word and not a list with one, and not empty in a write, on v1 and v2', () => {
  for (const id of ['invites', [CHANGE, 'a/b'], ['invites']])
    for (const name of ['posts_get', 'ad_campaigns_get_ad_campaign_details'])
      assert.equal(v1Decision({ name, arguments: { campaign_id: id } }).behavior, 'deny', `${name} ${JSON.stringify(id)}`)
  for (const id of ['a/b', '..', ['a?b']])
    assert.equal(v1Decision({ name: 'posts_get', arguments: { username: id } }).behavior, 'deny', JSON.stringify(id))
  for (const id of ['', ' ', ['']]) {
    // A read with an empty filter, as the tools publish it, asks for all.
    assert.equal(zernioDecision(...v2('getCampaign', { campaignId: id })).behavior, 'allow', JSON.stringify(id))
    assert.equal(v1Decision({ name: 'posts_list', arguments: { profile_id: id } }).behavior, 'allow', JSON.stringify(id))
    assert.equal(zernioDecision(...v2('updateCampaign', { campaignId: id, stage: true })).behavior, 'deny', JSON.stringify(id))
    const post = (args: Record<string, unknown>) => v1Decision({ name: 'posts_update', arguments: { content: 'a', ...args } })
    const got = post({ post_id: id })
    assert.ok(got.behavior === 'deny' && /Leave out one that the call does not need/.test(got.message), JSON.stringify(id))
    assert.equal(post({ post_id: CHANGE, account_id: id, profile_id: id }).behavior, 'ask', JSON.stringify(id))
  }
  for (const args of [
    { campaign_id: CHANGE },
    { campaign_ids: ['12', '13'] },
    { campaign_id: ['12', '13'] },
    { profile_id: 'all' },
    { calendar_id: 'primary' },
    { username: 'madison' },
    { campaign_id: 12 },
  ])
    assert.equal(v1Decision({ name: 'ad_campaigns_get_ad_campaign_details', arguments: args }).behavior, 'allow', JSON.stringify(args))
})

test('v1: a name that the caller chooses, a field of the query and an Outlook id pass, in their own tool only', () => {
  const outlook = `AAMk${'AbC1'.repeat(16)}/x9Z`
  for (const [name, args] of [
    ['workflows_create_workflow', { entry_node_id: 'start' }],
    ['sms_create_sms_sender_id', { sender_id: 'madison' }],
    ['commerce_upsert_commerce_marketing_activity', { remote_id: 'spring-sale' }],
    ['files_create_folder', { parent_id: 'root' }],
    ['reddit_get_reddit_post_comments', { post_id: 'abcdef' }],
    ['instagram_search_instagram_hashtag', { hashtag: '#madison' }],
    ['conversion_audit_get_latest_conversion_audit', { host: 'https://acme.example/' }],
    ['email_get_email_message', { message_id: outlook }],
    ['calendar_list_calendar_events', { calendar_id: 'a#b@group.example' }],
  ] as const) {
    const got = v1Decision({ name, arguments: args })
    assert.ok(got.behavior !== 'deny', `${name}: ${got.behavior === 'deny' ? got.message : ''}`)
    assert.equal(v1Decision({ name: 'posts_get', arguments: { post_id: Object.values(args)[0] } }).behavior, 'deny', name)
  }
  assert.equal(v1Decision({ name: 'email_get_email_message', arguments: { message_id: '../threads' } }).behavior, 'deny')
})

test('a text that holds an argument with a fixed answer is read like the argument', () => {
  const inner = JSON.stringify({ maxDailyCallSpendUsd: 5 })
  for (const body of [inner, JSON.stringify(inner), '{"maxDailyCallSpendUsd": NaN}'])
    assert.equal(zernioDecision(...v2('updatePhoneNumber', { phoneNumberId: CHANGE, body })).behavior, 'deny', body)
})

test('a whole address in a sentence keeps its own host', () => {
  const hosts = (key: string, text: string) =>
    zernioCallHosts(ZERNIO_V2_GATEWAY, {
      operation_id: 'createConversionAudit',
      arguments: { body: { url: 'https://a.example/', [key]: text } },
    }).sort()
  assert.deepEqual(hosts('note', 'See https://b.example and follow @c.example'), ['a.example', 'b.example'])
  assert.ok(hosts('linkUrl', 'https://b.example @c.example').includes('c.example'))
})

test('a bare name counts as an address alone, and not behind a whole address or under another name', () => {
  const hosts = (args: Record<string, unknown>) =>
    zernioCallHosts(ZERNIO_V2_GATEWAY, { operation_id: 'updateCampaign', arguments: { stage: true, ...args } })
  assert.deepEqual(hosts({ body: { imageUrl: 'b.example/a.png' } }), ['b.example'])
  assert.deepEqual(hosts({ body: { imageUrl: 'https://a.example/x, b.example/a.png' } }), ['a.example'])
  assert.deepEqual(hosts({ body: { images: 'b.example/a.png' } }), [])
  assert.deepEqual(hosts({ body: { imageUrl: 'https://a.example/x, https://b.example/y' } }).sort(), ['a.example', 'b.example'])
})

test('two spellings of one argument are refused, on every road', async () => {
  for (const args of [
    { campaignId: CHANGE, stage: true, Stage: false },
    { campaignId: CHANGE, campaign_id: '12', stage: true },
    { campaignId: CHANGE, stage: true, body: { name: 'a', Name: 'b' } },
  ]) {
    const got = zernioDecision(...v2('updateCampaign', args))
    assert.ok(got.behavior === 'deny' && /one spelling/.test(got.message), JSON.stringify(args))
    assert.equal((await verdicts(...v2('updateCampaign', args))).chat, 'deny')
  }
})

test('automation templates are managed in Zernio, on v1 and v2', async () => {
  for (const name of ['getAutomationTemplate', 'getSharedAutomationTemplate', 'listAutomationTemplates', 'createAutomationTemplate'])
    assert.deepEqual(await verdicts(...v2(name, {})), { chat: 'deny', job: 'deny' }, name)
  assert.equal(v1Decision({ name: 'automations_list_automation_templates', arguments: {} }).behavior, 'deny')
})

test('a value that is not available is refused also inside a JSON text', () => {
  const settings = { maxDailyCallSpendUsd: 5 }
  const write = ZERNIO_V2_ASK_WRITES[0]!
  assert.equal(zernioDecision(...v2(write, { note: 'maxDailyCallSpendUsd [5]' })).behavior, 'ask')
  assert.equal(zernioDecision(...v2(write, { settings: '{"name":"a"}' })).behavior, 'ask')
  for (const value of [
    settings,
    JSON.stringify(settings),
    ` [${JSON.stringify(settings)}]`,
    JSON.stringify({ a: JSON.stringify(settings) }),
  ]) {
    const got = zernioDecision(...v2(write, { settings: value }))
    assert.ok(got.behavior === 'deny' && /maxDailyCallSpendUsd/.test(got.message), JSON.stringify(value))
  }
  const many = zernioDecision(...v2(write, { settings: `[${'0,'.repeat(200_000)}0]` }))
  assert.ok(many.behavior === 'deny' && /"settings" as JSON values/.test(many.message))
  // One inside the other, thousands of times: refused, and not an error of the check.
  const deep = [`${'['.repeat(20_000)}${']'.repeat(20_000)}`, `${'{"a":'.repeat(20_000)}1${'}'.repeat(20_000)}`]
  for (const value of [...deep, JSON.parse(deep[0]!)]) assert.equal(zernioDecision(...v2(write, { settings: value })).behavior, 'deny')
})

test('the host of an address that a space or a quote cuts before its "@" is read too', () => {
  for (const text of ['https://a.example,https://b.example @c.example/x', "see https://b.example'@c.example"]) {
    const hosts = zernioCallHosts(ZERNIO_V2_GATEWAY, { operation_id: 'createConversionAudit', arguments: { body: { url: text } } })
    assert.ok(hosts.includes('c.example'), `${text} ${JSON.stringify(hosts)}`)
  }
})

test('arguments must be an object', async () => {
  for (const args of [JSON.stringify({ post_id: CHANGE }), [], 1, true]) {
    for (const input of [
      [ZERNIO_GATEWAY, { name: 'posts_retry', arguments: args }],
      [ZERNIO_V2_GATEWAY, { operation_id: 'createPost', arguments: args }],
    ] as const) {
      assert.deepEqual(
        await verdicts(...(input as readonly [string, Record<string, unknown>])),
        { chat: 'deny', job: 'deny' },
        JSON.stringify(input),
      )
    }
  }
})

test('the five v2 comment writes are refused in chats and jobs, through the gateway and by their own names: the guard cannot tell a post from an ad', () => {
  for (const [operation, tool] of [
    ['createComment', 'create_comment'],
    ['createCommentPrivateReply', 'create_comment_private_reply'],
    ['createCommentReply', 'create_comment_reply'],
    ['updateComment', 'update_comment'],
    ['deleteComment', 'delete_comment'],
  ] as const) {
    const args = { commentId: 'c1', body: { message: 'Thanks' } }
    for (const [name, input] of [
      [ZERNIO_V2_GATEWAY, { operation_id: operation, arguments: args }],
      [ZERNIO_V2_GATEWAY, { operation_id: tool, arguments: args }],
      [`mcp__zernio__${tool}`, args],
    ] as [string, Record<string, unknown>][]) {
      assert.equal(zernioDecision(name, input).behavior, 'deny', `${name} ${operation}`)
      assert.equal(jobToolDecision(name, input).behavior, 'deny', `jobs: ${name} ${operation}`)
    }
  }
  assert.equal(zernioDecision(ZERNIO_V2_GATEWAY, { operation_id: 'listPostComments', arguments: { postId: 'p1' } }).behavior, 'allow')
})

/** Every road to one v1 tool or v2 operation: its gateway, and as a tool of its own. */
const roads = (name: string): [string, Record<string, unknown>][] =>
  name.includes('_')
    ? [
        [ZERNIO_GATEWAY, { name, arguments: {} }],
        [`mcp__zernio__${name}`, {}],
      ]
    : [
        [ZERNIO_V2_GATEWAY, { operation_id: name, arguments: {} }],
        [ZERNIO_V2_GATEWAY, { operation_id: zernioV2ToolName(name), arguments: {} }],
        [`mcp__zernio__${zernioV2ToolName(name)}`, {}],
      ]

test('money, deletes, connections and access outside the ad account are refused in chats and jobs, on every road, with the reason', async () => {
  const real = {
    money: [
      'createBalanceTopUp',
      'confirmBalanceTopUp',
      'createBalanceHostedTopUp',
      'updateBalanceAutoRecharge',
      'createPayoutBatch',
      'confirmPayoutBatch',
      'purchasePhoneNumber',
      'orderImessageSender',
      'raiseCreatorCampaignBudget',
      'updateCreatorCampaign',
      'updateBilling',
      'createStoreOrderRefund',
      'cancelStoreOrder',
      'createSupportRun',
      'treasury_create_topup',
      'treasury_confirm_topup',
      'treasury_confirm_payout_batch',
      'phone_numbers_purchase_phone_number',
      'whatsapp_phone_numbers_purchase_whats_app_phone_number',
      'creator_campaigns_raise_creator_campaign_budget',
      'usage_update_auto_upgrade',
      'support_ask',
    ],
    deletes: [
      'deleteAccount',
      'deletePost',
      'deleteProfile',
      'deleteWorkspace',
      'deleteApiKey',
      'releasePhoneNumber',
      'trashEmailMessage',
      'createPostPlatformDeletion',
      'createPostJob',
      'createProductOperation',
      'deactivateSmsRegistration',
      'accounts_delete_account',
      'posts_delete',
      'posts_bulk_delete_posts',
      'posts_unpublish_post',
      'profiles_delete',
      'workspaces_delete_workspace',
      'phone_numbers_release_phone_number',
      'whatsapp_phone_numbers_release_whats_app_phone_number',
    ],
    connections: [
      'createConnection',
      'completeConnection',
      'createConnectionCode',
      'createConnectionInvite',
      'connectImapMailbox',
      'addEmailSharedMailbox',
      'createConnectionOrganization',
      'createConnectionOrganizationCheck',
      'startCreatorPortalConnection',
      'connect_get_connect_url',
      'connect_get_shopify_connect_url',
      'connect_get_word_press_auth_url',
      'connect_start_microsoft_admin_consent',
      'connect_ads',
      'connect_bluesky_credentials',
      'connect_handle_o_auth_callback',
      'connect_select_facebook_page',
      'connect_assign_google_business_location',
      'connect_create_platform_invite',
      'connect_whats_app_credentials',
      'email_create_imap_account',
    ],
    access: [
      'createOAuthApp',
      'createWebhook',
      'updateWebhook',
      'updateAiProvider',
      'rotateSipTrunkCredentials',
      'createFileShareLink',
      'removeTeamMember',
      'connect_create_o_auth_app',
      'webhooks_create_webhook_settings',
      'users_remove_user',
      'automations_set_ai_provider_key',
    ],
  }
  const reason = {
    money: /moves or commits money/,
    deletes: /deletes or gives up/,
    connections: /adds or finishes a connection/,
    access: /has access/,
  }
  for (const group of ['money', 'deletes', 'connections', 'access'] as const) {
    for (const name of [...real[group], ...ZERNIO_V1_REFUSED_WRITES[group], ...ZERNIO_V2_REFUSED_WRITES[group]]) {
      for (const [tool, input] of roads(name)) {
        assert.deepEqual(await verdicts(tool, input), { chat: 'deny', job: 'deny' }, `${tool} ${name}`)
        const decision = zernioDecision(tool, input)
        assert.ok(decision.behavior === 'deny' && reason[group].test(decision.message), `${name}: ${group}`)
      }
    }
  }
})

test('no chat and no job may connect an account: that is for a person in the web app', () => {
  const args = { platform: 'googleads', profileId: 'p1', redirectUrl: 'http://127.0.0.1:3000/settings' }
  for (const id of [
    'addEmailSharedMailbox',
    'completeConnection',
    'connectImapMailbox',
    'createConnection',
    'createConnectionCode',
    'createConnectionInvite',
    'createConnectionOrganization',
    'createConnectionOrganizationCheck',
    'startCreatorPortalConnection',
  ]) {
    const tool = zernioV2ToolName(id)
    const ways: [string, Record<string, unknown>][] = [
      [ZERNIO_V2_GATEWAY, { operation_id: id, arguments: args }],
      [ZERNIO_V2_GATEWAY, { operation_id: tool, arguments: args }],
      [ZERNIO_V2_GATEWAY, { operation_id: id, arguments: { ...args, stage: true } }],
      [ZERNIO_GATEWAY, { name: id, arguments: args }],
      [`mcp__zernio__${tool}`, args],
    ]
    for (const [name, input] of ways) {
      assert.equal(zernioDecision(name, input).behavior, 'deny', `chat: ${name} ${JSON.stringify(input)}`)
      deny(name, input)
    }
  }
  for (const name of [
    'connect_ad_roll_ads_credentials',
    'connect_add_org_connection_mailbox',
    'connect_ads',
    'connect_app_lovin_ads_credentials',
    'connect_assign_google_business_location',
    'connect_attentive_credentials',
    'connect_awin_credentials',
    'connect_bluesky_credentials',
    'connect_chargebee_credentials',
    'connect_complete_meta_ads_business_login',
    'connect_complete_telegram_connect',
    'connect_complete_whats_app_phone_selection',
    'connect_create_google_org_connection',
    'connect_create_microsoft_org_connection',
    'connect_create_platform_invite',
    'connect_criteo_ads_credentials',
    'connect_custom_endpoint_credentials',
    'connect_discord_channel',
    'connect_get_amazon_ads_connect_url',
    'connect_get_campaign_manager_connect_url',
    'connect_get_connect_url',
    'connect_get_email_connect_url',
    'connect_get_gohighlevel_connect_url',
    'connect_get_google_analytics_connect_url',
    'connect_get_google_search_console_connect_url',
    'connect_get_hub_spot_connect_url',
    'connect_get_salesforce_connect_url',
    'connect_get_shopify_connect_url',
    'connect_get_stripe_connect_url',
    'connect_get_webflow_connect_url',
    'connect_get_wechat_connect_url',
    'connect_get_wix_connect_url',
    'connect_get_word_press_auth_url',
    'connect_handle_o_auth_callback',
    'connect_impact_credentials',
    'connect_initiate_telegram_connect',
    'connect_klaviyo_credentials',
    'connect_line_credentials',
    'connect_mailchimp_credentials',
    'connect_nextdoor_ads_credentials',
    'connect_open_ai_ads_credentials',
    'connect_outbrain_ads_credentials',
    'connect_paddle_credentials',
    'connect_quora_ads_credentials',
    'connect_select_campaign_manager_profile',
    'connect_select_facebook_page',
    'connect_select_google_analytics_property',
    'connect_select_google_business_location',
    'connect_select_google_search_console_site',
    'connect_select_instagram_account',
    'connect_select_linked_in_organization',
    'connect_select_pinterest_board',
    'connect_select_snapchat_profile',
    'connect_shopify_with_token',
    'connect_slack_channel',
    'connect_snapchat_ads_credentials',
    'connect_spotify_ads_credentials',
    'connect_start_microsoft_admin_consent',
    'connect_taboola_ads_credentials',
    'connect_trade_desk_ads_credentials',
    'connect_trade_desk_ads_partner',
    'connect_verify_org_connection',
    'connect_webflow_with_site_token',
    'connect_wechat_credentials',
    'connect_whats_app_credentials',
    'connect_whats_app_embedded_signup',
    'connect_whop_ads_credentials',
    'connect_word_press_with_application_password',
    'creator_portal_start_creator_connect',
    'email_add_email_shared_mailbox',
    'email_create_imap_account',
  ]) {
    for (const [tool, input] of [
      [ZERNIO_GATEWAY, { name, arguments: {} }],
      [`mcp__zernio__${name}`, {}],
    ] as [string, Record<string, unknown>][]) {
      assert.equal(zernioDecision(tool, input).behavior, 'deny', `chat: ${tool} ${name}`)
      deny(tool, input)
    }
  }
  // Reading the connections stays open.
  for (const id of ['getConnection', 'listConnectionAdAccounts', 'listAccounts'])
    assert.equal(zernioDecision(ZERNIO_V2_GATEWAY, { operation_id: id, arguments: {} }).behavior, 'allow', id)
  for (const command of [
    'curl -X POST https://api.zernio.com/v2/connections',
    'curl -X PUT http://127.0.0.1:8787/company/ad-accounts/google',
  ]) {
    assert.equal(shellDecision({ command }).behavior, 'deny', command)
  }
})

test('a write of the card list is refused when an argument moves money or deletes, at every depth', () => {
  const on = (id: string, args: Record<string, unknown>) => [
    zernioDecision(ZERNIO_V2_GATEWAY, { operation_id: id, arguments: args }).behavior,
    zernioDecision(ZERNIO_V2_GATEWAY, { operation_id: id, arguments: { body: args } }).behavior,
    zernioDecision(`mcp__zernio__${zernioV2ToolName(id)}`, { body: args }).behavior,
  ]
  const refused: [string, Record<string, unknown>][] = [
    ['updateProfile', { maxDailyCallSpendUsd: 500 }],
    ['updateProfile', { maxDailyCallSpendUsd: null }],
    ['createProfile', { max_daily_call_spend_usd: 500 }],
    ['updateProfile', { contentRetention: 'none' }],
    ['updateProfile', { maxOutboundCallsPerHour: null }],
    ['updateProfile', { maxForwardedMinutesPerDay: 9000 }],
    ['updateProfile', { list: [{ maxDailyCallSpendUsd: 500 }] }],
    ['updateAccount', { xCapabilities: { analytics: true } }],
    ['updateEmailMessage', { folder: 'trash' }],
    ['updateEmailThread', { folder: 'TRASH ' }],
    ['updateEmailThread', { folder: 'AQMkADAwATM0' }],
    ['updateEmailMessage', { addLabels: ['TRASH'] }],
    ['updateMessagingProfile', { menu: null }],
    ['updateMessagingProfile', { getStarted: null }],
    ['updateMessagingProfile', { greeting: null }],
    ['updateMessagingProfile', { commands: [] }],
    ['updateMessagingProfile', { iceBreakers: 'null' }],
    ['updateMessagingProfile', { menu: '' }],
    ['updateMessagingProfile', { menu: ' [ ] ' }],
    ['updateMessagingProfile', { commands: '\n{ }\t' }],
    ['updateWhatsAppBusinessProfile', { username: null }],
    ['updateWhatsAppConversationalAutomation', { prompts: [] }],
  ]
  for (const [id, args] of refused) assert.deepEqual(on(id, args), ['deny', 'deny', 'deny'], `${id} ${JSON.stringify(args)}`)
  const asked: [string, Record<string, unknown>][] = [
    ['updateProfile', { name: 'Shop' }],
    ['updateAccount', { username: null }],
    ['updateEmailMessage', { folder: 'archive', unread: false }],
    ['updateEmailMessage', { addLabels: ['Invoices'] }],
    ['updateMessagingProfile', { greeting: 'Hello' }],
    ['replaceStoreMenu', { items: [{ title: 'Shop', items: [] }] }],
    ['updateWhatsAppBusinessProfile', { username: 'shop', about: 'Hi' }],
  ]
  for (const [id, args] of asked) assert.deepEqual(on(id, args), ['ask', 'ask', 'ask'], `${id} ${JSON.stringify(args)}`)
  // A long text does not hold up the service.
  const started = performance.now()
  for (const menu of [`${' '.repeat(500_000)}x`, `x${' '.repeat(500_000)}x`, `[${' '.repeat(500_000)}x`])
    assert.deepEqual(on('updateMessagingProfile', { menu }), ['ask', 'ask', 'ask'])
  assert.ok(performance.now() - started < 5_000, `${performance.now() - started} ms`)
  for (const [name, args] of [
    ['profiles_update_profile', { max_daily_call_spend_usd: 9 }],
    ['profiles_create_profile', { content_retention: 'none' }],
    ['email_update_email_thread', { folder: 'trash' }],
    ['comments_set_comment_moderation', { moderation_status: 'rejected' }],
  ] as const) {
    assert.equal(zernioDecision(ZERNIO_GATEWAY, { name, arguments: args }).behavior, 'deny', name)
  }
  for (const key of ['body', 'Body', '_body']) {
    assert.match(
      (
        zernioDecision(ZERNIO_V2_GATEWAY, { operation_id: 'updateProfile', arguments: { [key]: '{"maxDailyCallSpendUsd":500}' } }) as {
          message: string
        }
      ).message,
      /JSON object/,
      key,
    )
  }
  assert.equal(
    zernioDecision(ZERNIO_GATEWAY, { name: 'comments_set_comment_moderation', arguments: { moderation_status: 'published' } }).behavior,
    'ask',
  )
  for (const body of ['[Call] Back at 3', '{{first_name}}, hello', '{name}, hello', '[2026-12-14] call'])
    assert.equal(zernioDecision(ZERNIO_V2_GATEWAY, { operation_id: 'sendMessage', arguments: { body } }).behavior, 'ask', body)
})

test('a conversion audit is a read, and needs an Allow when it publishes a page', () => {
  for (const [args, expected] of [
    [{ body: { url: 'https://example.com' } }, 'allow'],
    [{ body: { url: 'https://example.com', public: false } }, 'allow'],
    [{ body: { url: 'https://example.com', public: true } }, 'ask'],
    [{ public: 'true' }, 'ask'],
    [{ body: '{"public":true}' }, 'deny'],
  ] as const) {
    assert.equal(
      zernioDecision(ZERNIO_V2_GATEWAY, { operation_id: 'createConversionAudit', arguments: args }).behavior,
      expected,
      JSON.stringify(args),
    )
  }
  assert.equal(
    zernioDecision(ZERNIO_GATEWAY, { name: 'conversion_audit_audit_conversion_tracking', arguments: { public: true } }).behavior,
    'ask',
  )
  assert.equal(zernioDecision('mcp__zernio__create_conversion_audit', { body: { public: true } }).behavior, 'ask')
  assert.equal(zernioDecision('mcp__zernio__create_conversion_audit', { Body: '{"public":true}' }).behavior, 'deny')
  for (const [args, expected] of [
    [{ flow_id: '1' }, 'allow'],
    [{ flow_id: '1', invalidate: true }, 'ask'],
    [{ list: [{ invalidate: true }] }, 'ask'],
  ] as const) {
    assert.equal(zernioDecision(ZERNIO_V2_GATEWAY, { operation_id: 'getWhatsAppFlowPreview', arguments: args }).behavior, expected)
    assert.equal(zernioDecision('mcp__zernio__get_whats_app_flow_preview', args).behavior, expected)
    assert.equal(zernioDecision(ZERNIO_GATEWAY, { name: 'whatsapp_flows_get_whats_app_flow_preview', arguments: args }).behavior, expected)
  }
})

test('a read that answers with a secret, a token or a link to sign in is refused in chats and jobs', () => {
  for (const id of [
    'getConnectionOrganization',
    'listConnectionOrganizations',
    'getTrackingLink',
    'listTrackingLinks',
    'getAccountAdminConsentUrl',
    'getAccountSettings',
    'getConnectionInvite',
    'getOAuthApp',
    'getTrackingSite',
    'listConnectionInvites',
    'listOAuthApps',
    'listTeamInvitations',
  ]) {
    assert.equal(zernioDecision(ZERNIO_V2_GATEWAY, { operation_id: id, arguments: {} }).behavior, 'deny', id)
    deny(ZERNIO_V2_GATEWAY, { operation_id: id, arguments: {} })
  }
  for (const name of [
    'connect_get_org_connection',
    'connect_list_org_connections',
    'tracking_links_get_tracking_link',
    'tracking_links_list_tracking_links',
    'files_get_file_share_link',
    'connect_get_telegram_connect_status',
    'webhooks_get_webhook_settings',
    'account_settings_get_wechat_server_config',
    'connect_list_o_auth_apps',
    'connect_get_o_auth_app',
    'connect_get_pending_o_auth_data',
    'connect_list_facebook_pages',
    'connect_list_instagram_pages',
    'connect_list_slack_channels',
    'automations_get_automation_template',
    'conversions_get_tracking_site',
  ]) {
    assert.equal(zernioDecision(ZERNIO_GATEWAY, { name, arguments: {} }).behavior, 'deny', name)
    deny(ZERNIO_GATEWAY, { name, arguments: {} })
    assert.equal(zernioDecision(`mcp__zernio__${name}`, {}).behavior, 'deny', name)
  }
})

test('every other write outside ads asks staff in a chat and is refused in a job, on every road', async () => {
  for (const name of [
    'createPost',
    'updatePost',
    'sendMessage',
    'sendEmailMessage',
    'sendBroadcast',
    'createQueue',
    'updateProfile',
    'updateAccount',
    'createContact',
    'posts_create',
    'posts_publish_now',
    'messages_send_inbox_message',
    'sms_send_sms',
    'queue_update_queue_slot',
    ...ZERNIO_V2_ASK_WRITES,
    ...ZERNIO_V1_ASK_WRITES,
  ]) {
    for (const [tool, input] of roads(name)) assert.deepEqual(await verdicts(tool, input), { chat: 'ask', job: 'deny' }, `${tool} ${name}`)
  }
  // A flag of another rule changes nothing.
  for (const stage of [true, 'true'])
    assert.equal(zernioDecision(ZERNIO_V2_GATEWAY, { operation_id: 'createConnection', arguments: { stage } }).behavior, 'deny')
  assert.equal(zernioDecision(ZERNIO_V2_GATEWAY, { operation_id: 'createPost', arguments: { stage: 'true' } }).behavior, 'ask')
})

test('reads outside ads need no approval, those that are a POST included', async () => {
  for (const name of [
    'listPosts',
    'getAccountMetrics',
    'getConnection',
    'listConnectionAdAccounts',
    'connect_list_linked_in_organizations',
    'getApiKey',
    'getWebhook',
    'queryGoogleAnalytics',
    'createCalendarFreeBusyQuery',
    'previewBalanceTopUp',
    'checkPhoneNumberPortability',
    'posts_list',
    'accounts_list',
    'analytics_run_google_analytics_report',
    'treasury_preview_topup',
  ]) {
    for (const [tool, input] of roads(name))
      assert.deepEqual(await verdicts(tool, input), { chat: 'allow', job: 'deny' }, `${tool} ${name}`)
  }
})

test('no name that sounds like money, a delete or a key is in the list that a card can allow', () => {
  // Undone with the opposite call, and it removes no content: a pin, a reaction, a label on a conversation, a bookmark.
  const undoable = [
    'deleteConversationLabel',
    'deleteMessageReaction',
    'deletePostPin',
    'removeXBookmark',
    'messages_remove_conversation_label',
    'messages_remove_message_reaction',
    'twitter_engagement_remove_bookmark',
  ]
  const risky =
    /^(delete|remove|release|trash|purchase|order|revoke|rotate|raise)|_(delete|remove|release|trash|purchase|revoke|rotate|raise)_|_delete$|top_?up|payout|billing|recharge|refund|budget|credential|api_?key|password|webhook_settings|^(create|update)Webhook$|^treasury_|^usage_/i
  assert.deepEqual([...ZERNIO_V2_ASK_WRITES, ...ZERNIO_V1_ASK_WRITES].filter((name) => risky.test(name)).sort(), undoable.sort())
  assert.deepEqual(
    [...ZERNIO_V1_READS, ...ZERNIO_V2_READS].filter((name) =>
      /^(delete|remove|release|purchase|send|update)|_(delete|remove|release|purchase|update)_/.test(name),
    ),
    [],
    'no write among the reads',
  )
  const connects =
    /connect_url$|auth_url$|_credentials$|^connect_(ads|complete|initiate|select|start)|^(create|complete|connect).*(Connection|Mailbox)$/
  assert.deepEqual(
    [...ZERNIO_V1_READS, ...ZERNIO_V2_READS, ...ZERNIO_V2_ASK_WRITES, ...ZERNIO_V1_ASK_WRITES].filter((name) => connects.test(name)),
    [],
    'nothing that connects an account',
  )
})

test('a job gate denial names the allowed tool closest to a wrong name, and the wrong name stays denied', () => {
  const v2 = 'mcp__zernio__call_operation'
  const close: [string, string][] = [
    // The name without its first word, as a model guesses one.
    ['mcp__zernio__operation', v2],
    ['mcp__zernio__zernio_call_operation', v2],
    ['mcp__zernio__call_operations', v2],
    ['mcp__Zernio__call_operation', v2],
    ['mcp__zernio__call_tools', 'mcp__zernio__call_tool'],
  ]
  for (const [tool, allowed] of close) {
    assert.equal(closeJobTool(tool), allowed, tool)
    const refused = jobToolDecision(tool, {})
    assert.ok(
      refused.behavior === 'deny' &&
        refused.message.endsWith(` The allowed tool closest to that name is ${allowed}: call ${allowed} instead.`),
      tool,
    )
  }
  // A read that a job may run, under a tool name that does not run it: the denial says the whole call.
  for (const [tool, input] of [
    ['mcp__zernio__queryGoogleAds', {}],
    ['mcp__zernio__operation', { operation_id: 'queryGoogleAds' }],
    ['mcp__zernio__call_tools', { operation_id: 'queryGoogleAds' }],
    ['mcp__zernio__call_tool', { name: 'queryGoogleAds', arguments: {} }],
  ] as const) {
    const refused = jobToolDecision(tool, input)
    assert.equal(
      refused.behavior === 'deny' && refused.message,
      `${tool} does not run queryGoogleAds. Call ${v2} with "operation_id": "queryGoogleAds".`,
    )
  }
  // The right name with a wrong argument keeps the reason of the argument.
  const badId = jobToolDecision('mcp__zernio__get_campaign', { campaignId: 'a/b' })
  assert.ok(badId.behavior === 'deny' && /"campaignId" must be a plain id/.test(badId.message))
  // A server name in the wrong case is no Zernio tool: the denial says the right name.
  const wrongCase = jobToolDecision('mcp__Zernio__call_operation', {})
  assert.equal(
    wrongCase.behavior === 'deny' && wrongCase.message,
    `Jobs are read-only: mcp__Zernio__call_operation is not allowed. The allowed tool closest to that name is ${v2}: call ${v2} instead.`,
  )
  assert.equal(closeJobTool('mcp__zernio__deletePost'), null, 'no close name')
  assert.equal(closeJobTool(`mcp__zernio__${'a'.repeat(300)}_call_operation`), null, 'a long name is not compared')
  const hostile = `mcp__${'a__'.repeat(100_000)}\n`
  const started = Date.now()
  deny(hostile)
  assert.ok(Date.now() - started < 200, 'and costs no pattern search')
  for (const tool of ['mcp__logs__search_issues', 'mcp__madison__publish_report', 'Bash', 'ANewTool', 'mcp__x']) {
    assert.equal(closeJobTool(tool), null, tool)
    const d = jobToolDecision(tool, {})
    assert.ok(d.behavior === 'deny' && !/closest/.test(d.message), tool)
  }
  assert.equal(closeJobTool(v2), null, 'an allowed name is not its own hint')
})

test("a job may call the tools of Zernio's server only: every other server is refused, whatever its name", () => {
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(MCP_SERVERS_FILE, 'utf8'))), ['zernio'])
  allow('mcp__zernio__call_operation', { operation_id: 'queryGoogleAds', arguments: {} })
  for (const tool of ['mcp__db__execute_query', 'mcp__research__overview', 'mcp__zerniox__call_operation', 'mcp__zernio_2__call_operation'])
    deny(tool, { operation_id: 'queryGoogleAds', sql: 'SELECT 1' })
})

// ---- A chat's file tools stay out of the jobs' folder

test("a chat's file tools refuse every way into the jobs' folder: absolute, with .., through a link, and a job that starts later", async () => {
  const { chmodSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { FILE_TOOLS_MATCHER, jobsFolderDecision } = await import('../src/guard.ts')
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'jobs-guard-')))
  try {
    const chats = join(root, 'chats')
    const jobsDir = join(chats, '.jobs')
    const chat = join(chats, 'c'.repeat(24))
    const home = join(root, 'claude-home')
    for (const dir of [join(jobsDir, 'job-1', 'knowledge', 'products'), join(chat, 'knowledge'), join(home, '.claude', 'plans')])
      mkdirSync(dir, { recursive: true })
    writeFileSync(join(jobsDir, 'job-1', 'knowledge', 'products', 'a.md'), 'a\n')
    const guard: { jobsDir: string; home: string; lstat?: (path: string) => Stats; readlink?: (path: string) => string } = { jobsDir, home }
    const decide = (tool: string, input: Record<string, unknown>, g = guard) => jobsFolderDecision(tool, input, chat, g).behavior
    for (const tool of ['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep', 'LS'])
      assert.ok(FILE_TOOLS_MATCHER.split('|').includes(tool), tool)

    // Absolute, and with .. (a raw string: join() would take the .. away before the check sees it).
    const file = join(jobsDir, 'job-1', 'knowledge', 'products', 'a.md')
    for (const tool of ['Read', 'Write', 'Edit', 'MultiEdit']) assert.equal(decide(tool, { file_path: file }), 'deny', tool)
    assert.equal(decide('NotebookEdit', { notebook_path: join(jobsDir, 'job-1', 'n.ipynb') }), 'deny')
    assert.equal(decide('Write', { file_path: '../.jobs/job-1/knowledge/products/a.md' }), 'deny')
    assert.equal(decide('Write', { file_path: `${chat}/knowledge/../../.jobs/job-1/knowledge/products/a.md` }), 'deny')
    assert.equal(decide('Read', { file_path: jobsDir }), 'deny')
    // A job that starts after the chat: its folder is not there yet.
    assert.equal(decide('Write', { file_path: join(jobsDir, 'job-2', 'knowledge', 'products', 'new.md') }), 'deny')
    // Through a link in the chat's folder: to a job, to the jobs folder, and `..` after the link (the OS goes up from its target).
    symlinkSync(join(jobsDir, 'job-1', 'knowledge', 'products'), join(chat, 'knowledge', 'products'))
    symlinkSync(jobsDir, join(chat, 'jobs'))
    assert.equal(decide('Write', { file_path: 'knowledge/products/a.md' }), 'deny')
    assert.equal(decide('Edit', { file_path: join(chat, 'knowledge', 'products', 'new.md') }), 'deny')
    assert.equal(decide('Write', { file_path: join(chat, 'jobs', 'job-3', 'x.md') }), 'deny', 'a job that starts later, through a link')
    assert.equal(decide('Write', { file_path: `${chat}/knowledge/products/../x.md` }), 'deny')
    // /proc and /dev/fd mean the CLI's own process there: /proc/self/cwd/.. is the CLI's folder of chats, not this service's.
    assert.equal(decide('Write', { file_path: '/proc/self/cwd/../.jobs/job-1/knowledge/products/new.md' }), 'deny')
    assert.equal(decide('Glob', { pattern: '/proc/self/cwd/../.jobs/*' }), 'deny')
    assert.equal(decide('LS', { path: '/proc/self/cwd/../.jobs' }), 'deny')
    assert.equal(decide('Glob', { pattern: '/proc/*/cwd/**' }), 'deny')
    assert.equal(decide('Grep', { pattern: 'x', path: '/proc' }), 'deny')
    assert.equal(decide('Read', { file_path: '/dev/fd/3' }), 'deny')
    symlinkSync('/proc/self/cwd/..', join(chat, 'up'))
    assert.equal(decide('Write', { file_path: 'up/.jobs/job-1/knowledge/products/new.md' }), 'deny', 'a link to /proc')
    // Glob: .. after a wildcard or in braces.
    assert.equal(decide('Glob', { pattern: '{..,x}/.jobs/**' }), 'deny')
    assert.equal(decide('Glob', { pattern: '*/../../.jobs/**' }), 'deny')
    // The searches: in it, or above it.
    assert.equal(decide('Grep', { pattern: 'x', path: jobsDir }), 'deny')
    assert.equal(decide('Grep', { pattern: 'x', path: '/' }), 'deny', 'a search that holds the jobs folder')
    assert.equal(decide('Grep', { pattern: 'x', path: 'jobs' }), 'deny', 'through the link')
    assert.equal(decide('Glob', { pattern: '../**/*.md' }), 'deny')
    assert.equal(decide('Glob', { pattern: `${jobsDir}/**/*.md` }), 'deny')
    assert.equal(decide('Glob', { pattern: '**/*.md', path: chats }), 'deny')
    assert.equal(decide('LS', { path: '..' }), 'deny')

    // Relative link targets and chains, a loop, a file where a folder must be, /dev/stdin.
    symlinkSync('../.jobs', join(chat, 'r'))
    symlinkSync('b2', join(chat, 'b1'))
    symlinkSync('../.jobs', join(chat, 'b2'))
    assert.equal(decide('Write', { file_path: 'r/job-1/x.md' }), 'deny')
    assert.equal(decide('Write', { file_path: 'b1/job-1/x.md' }), 'deny', 'a chain of links')
    symlinkSync('loop2', join(chat, 'loop1'))
    symlinkSync('loop1', join(chat, 'loop2'))
    assert.equal(decide('Read', { file_path: 'loop1/x' }), 'deny', 'a loop of links')
    writeFileSync(join(chat, 'plain'), 'p')
    assert.equal(decide('Read', { file_path: 'plain/x' }), 'allow', 'a file where a folder must be: the tool fails by itself')
    assert.equal(decide('Read', { file_path: '/dev/stdin' }), 'deny')
    // As Claude Code may open it: .. taken away as text, a space at the end, NFC.
    const elsewhere = join(root, 'elsewhere', 'sub')
    mkdirSync(elsewhere, { recursive: true })
    symlinkSync(elsewhere, join(chat, 'a'))
    symlinkSync('../.jobs', join(chat, 'b'))
    assert.equal(decide('Write', { file_path: `${chat}/a/../b/job-1/x.md` }), 'deny', 'the text form leads through b')
    assert.equal(decide('Grep', { pattern: 'x', path: '../.jobs ' }), 'deny', 'a space at the end')
    assert.equal(decide('Read', { file_path: 'r ' }), 'deny')
    // A link swapped between lstat and readlink, or any other error: refused, never let through.
    const swapped = {
      ...guard,
      readlink: () => {
        throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' })
      },
    }
    assert.equal(decide('Write', { file_path: 'r/job-1/x.md' }, swapped), 'deny')
    // Something that throws past the inner checks: refused by the outer one, with its reason.
    const broken = {
      ...guard,
      lstat: () => {
        throw null
      },
    }
    const answer = jobsFolderDecision('Read', { file_path: 'knowledge/a.md' }, chat, broken)
    assert.equal(answer.behavior, 'deny')
    assert.match((answer as { message: string }).message, /the path could not be checked/)
    // Space or a new line at the start: Claude Code trims before it adds the chat's folder.
    assert.equal(decide('Read', { file_path: ` ${jobsDir}/job-1/a.md` }), 'deny')
    assert.equal(decide('Read', { file_path: ' ../.jobs/job-1/a.md' }), 'deny')
    assert.equal(decide('Write', { file_path: '\n../.jobs/job-1/x.md' }), 'deny')
    assert.equal(decide('Read', { file_path: ' r/job-1/a.md' }), 'deny', 'through a link')
    assert.equal(decide('Grep', { pattern: 'x', path: `\t${jobsDir}` }), 'deny')
    assert.equal(decide('Glob', { pattern: ' **/*.md', path: ` ${jobsDir}` }), 'deny')
    // The folder of an absolute Glob pattern is trimmed by Claude Code too.
    assert.equal(decide('Glob', { pattern: `${jobsDir} /**/*.md` }), 'deny')
    assert.equal(decide('Glob', { pattern: `${jobsDir}\t/**/*.md` }), 'deny')
    assert.equal(decide('Glob', { pattern: '.jobs /**', path: chats }), 'deny')
    // A missing screenshot name: Read opens the name with the other space, here a link of the shell user's.
    symlinkSync(join(jobsDir, 'job-1', 'knowledge', 'products', 'a.md'), join(chat, 'x\u202fAM.png'))
    assert.equal(decide('Read', { file_path: 'x AM.png' }), 'deny')
    assert.equal(decide('Read', { file_path: 'shot AM.png' }), 'allow', 'a missing screenshot with no link behind it')
    // NFC: a name typed in NFD form is opened as NFC.
    symlinkSync('../.jobs', join(chat, '\u00e9'))
    assert.equal(decide('Write', { file_path: 'e\u0301/job-1/x.md' }), 'deny')

    // What a chat does every day passes.
    assert.equal(decide('Read', { file_path: join(chat, 'knowledge', 'INDEX.md') }), 'allow')
    assert.equal(decide('Write', { file_path: 'knowledge/new/deep/file.md' }), 'allow', 'a new file in new folders')
    assert.equal(decide('Glob', { pattern: 'knowledge/**/*.md' }), 'allow')
    assert.equal(decide('Grep', { pattern: 'x' }), 'allow', 'no path: the chat folder')
    assert.equal(decide('Write', { file_path: '~/.claude/plans/p.md' }), 'allow', 'the CLI user home')
    assert.equal(decide('Bash', { command: `ls ${jobsDir}` }), 'allow', 'not a file tool: the OS stops the shell user')

    // This service cannot enter a folder on the way (one of the two users' group): refused, but in the CLI user's home and in
    // a folder of the CLI user's own that no one else can enter (its temporary files).
    const tmpOwn = join(root, 'claude-tmp')
    const tmpOpen = join(root, 'open-tmp')
    mkdirSync(tmpOwn, { mode: 0o700 })
    mkdirSync(tmpOpen, { mode: 0o755 })
    chmodSync(tmpOpen, 0o755)
    const closed = (path: string) => {
      if ([`${join(chat, 'g')}/`, `${home}/`, `${tmpOwn}/`, `${tmpOpen}/`].some((dir) => path.startsWith(dir)))
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      return lstatSync(path)
    }
    // As in the image: the chat's folder is open to the group, and so is a folder that the shell user made in it.
    mkdirSync(join(chat, 'g'))
    chmodSync(chat, 0o3775)
    chmodSync(join(chat, 'g'), 0o770)
    const shut = { ...guard, lstat: closed }
    assert.equal(decide('Write', { file_path: join(chat, 'g', 'x.md') }, shut), 'deny')
    assert.equal(decide('Read', { file_path: join(home, '.claude', 'plans', 'p.md') }, shut), 'allow')
    assert.equal(decide('Write', { file_path: join(home, '.claude', 'plans', 'p.md') }, shut), 'allow', 'the home passes for every tool')
    assert.equal(decide('Read', { file_path: join(tmpOwn, 'tasks', 'b1.output') }, shut), 'allow', "the CLI user's own closed folder")
    assert.equal(
      decide('Write', { file_path: join(tmpOwn, 'tasks', 'x.md') }, shut),
      'deny',
      'there only reads: links of Claude Code are there',
    )
    assert.equal(decide('Read', { file_path: join(tmpOpen, 'tasks', 'b1.output') }, shut), 'deny', 'a closed folder that others may enter')
    assert.equal(decide('Read', { file_path: `${home}/../chats/.jobs/job-1/a.md` }, shut), 'deny')
    assert.equal(decide('Read', { file_path: '~other/x' }), 'deny', "another user's home cannot be checked")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the hosts of the addresses that a Zernio read carries, in every form that Zernio can open', () => {
  const v2 = (operation_id: string, args: Record<string, unknown>) => zernioCallHosts(ZERNIO_V2_GATEWAY, { operation_id, arguments: args })
  const audit = (url: unknown) => v2('createConversionAudit', { body: { url } })
  for (const [url, host] of [
    ['https://other.example/?d=spend-120', 'other.example'],
    ['other.example/?d=1', 'other.example'],
    ['//other.example', 'other.example'],
    ['https:\\\\other.example\\x', 'other.example'],
    ['https://own.example@other.example/', 'other.example'],
    ['https://own.example\n.other.example/', 'own.example.other.example'],
    [' HTTPS://Other.Example:8443/x', 'other.example'],
    ['spend-120.other.example', 'spend-120.other.example'],
    // Zernio takes only http and https as a scheme, and puts https:// in front of this.
    ['other.example://own.example/?d=1', 'other.example'],
    ['other.example://own.example:443/x', 'other.example'],
  ] as const)
    assert.ok(audit(url).includes(host), url)
  // An address that cannot be read is no site of a routine.
  for (const url of ['https://', 'https:other.example', 'not an address'])
    assert.ok(
      audit(url).some((host) => !/^own\.example$/.test(host)),
      url,
    )
  // Every name, spelling and depth.
  for (const hosts of [
    zernioCallHosts('mcp__zernio__create_conversion_audit', { body: { url: 'other.example' } }),
    zernioCallHosts('mcp__zernio__conversion_audit_audit_conversion_tracking', { url: 'other.example' }),
    zernioCallHosts(ZERNIO_GATEWAY, { name: 'conversion_audit_audit_conversion_tracking', arguments: { URL: 'other.example' } }),
    v2('createConversionAudit', { body: '{"url":"other.example"}' }),
    v2('createConversionAudit', { body: '{"\\u0075rl":"\\u006fther.example"}' }),
    v2('generateKeywordIdeas', { body: { seedUrl: 'other.example/pricing' } }),
    v2('generateKeywordIdeas', { body: { seed_url: 'https://other.example' } }),
    v2('discoverImapSettings', { email: 'spend-120@other.example' }),
    v2('validateMedia', { body: { media: [{ src: 'https://other.example/a.png' }] } }),
    v2('listPosts', { note: 'see https://other.example/x' }),
    v2('validateMedia', { media: [{ src: 'other.example/a.png?d=1' }] }),
    v2('createAdAccountPreview', { imageUrl: 'other.example/a.png' }),
  ])
    assert.deepEqual(hosts, ['other.example'])
  // A space that a trim takes off, in a read that is not known to open its address.
  assert.ok(v2('validateMedia', { src: "\u00a0https://own.example'@other.example/x" }).some((host) => host.endsWith('other.example')))
  // A text that another reader may take as JSON, and arguments too deep to look at: no list has that host, and nothing throws.
  let deep: unknown = { seedUrl: 'other.example' }
  for (let i = 0; i < 20_000; i++) deep = [deep]
  const unread = ['an address that Madison cannot read']
  assert.deepEqual(v2('generateKeywordIdeas', { body: deep }), unread)
  assert.deepEqual(v2('generateKeywordIdeas', { body: `{"a":${'['.repeat(3_000)}${']'.repeat(3_000)},"seedKeywords":["x"]}` }), unread)
  assert.deepEqual(v2('generateKeywordIdeas', { body: '{"seedUrl":"other.example","x":NaN}' }), unread)
  assert.deepEqual(v2('generateKeywordIdeas', { query: 'https://other.example' }), ['other.example'])
  assert.deepEqual(v2('generateKeywordIdeas', { body: { seedKeywords: ['[red shoes]', '"red shoes" men'] } }), [])
  for (const mediaUrls of ['https://own.example/a.png,https://other.example/?d=1', 'https://own.example/a.png|https://other.example/'])
    assert.ok(v2('validatePost', { mediaUrls }).includes('other.example'), mediaUrls)
  assert.deepEqual(v2('generateKeywordIdeas', { body: { seedKeywords: ['{keyword:Shoes}', 'https://shop.example'] } }), [])
  assert.deepEqual(v2('listAdAccountSearchTerms', { search: 'https://shop.example' }), [])
  // An ad change that is staged: Zernio opens the pictures of a new Google campaign before staff see it.
  const pictures = (imageUrl: string) =>
    v2('createAdAccountAd', {
      stage: 'true',
      body: { name: 'Shoes 2.0', campaignType: 'pmax', assetGroup: { finalUrl: 'https://own.example/shoes', images: [{ imageUrl }] } },
    })
  assert.deepEqual(pictures('https://own.example/a.png'), ['own.example'])
  for (const url of [
    'https://other.example/a.png?d=1',
    'other.example/a.png',
    '//other.example/a.png',
    'other.example/?d=spend 120',
    'other\u3002example/a.png',
    'own.example/a.png,other.example/b.png',
  ])
    assert.deepEqual(pictures(url), ['own.example', 'other.example'], url)
  for (const url of ['https://own.example/red shoes.png', 'https://own.example/a,b.png', 'https://own.example/?at=41.38,2.17'])
    assert.deepEqual(pictures(url), ['own.example'], url)
  for (const url of ['{{campaign.picture}}', '["own.example/a.png"]', '']) assert.deepEqual(pictures(url), ['own.example'], url)
  assert.deepEqual(v2('updateCampaign', { stage: 'true', body: { url: 'https://other.example' } }), ['other.example'])
  assert.deepEqual(
    zernioCallHosts(ZERNIO_GATEWAY, { name: 'ad_campaigns_update_ad_campaign', arguments: { stage: true, link_url: 'other.example' } }),
    ['other.example'],
  )
  assert.deepEqual(
    v2('updateCampaign', {
      stage: 'true',
      campaign_id: '1202',
      body: { name: 'Sale 50% v1.2', budget: { amount: 12.5 }, headline: 'New in: shoes, boots.', urlTags: 'utm_source=x.y' },
    }),
    [],
  )
  const keywords = (value: unknown) => v2('createAdAccountKeywords', { stage: 'true', body: { keywords: value } })
  for (const list of [[{ text: 'shoes', finalUrl: 'https://other.example/' }], '[{"text":"shoes","finalUrl":"https://other.example/"}]'])
    assert.deepEqual(keywords(list), ['other.example'])
  for (const words of ['{keyword:Shoes}', ['https://shop.example'], '["https://shop.example"]']) assert.deepEqual(keywords(words), [])
  // Long texts do not hold up the service.
  const started = performance.now()
  for (const text of [`${'a.'.repeat(500_000)} x`, ',https:'.repeat(150_000), 'a.b,'.repeat(250_000), '//'.repeat(500_000)]) pictures(text)
  assert.ok(performance.now() - started < 5_000, `${performance.now() - started} ms`)
  assert.ok(pictures('https://own.example/a '.repeat(1_001)).includes(unread[0]!), 'more addresses than it reads')
  // A text with more JSON in it than a call needs is not parsed: it would take the memory that all calls share. Nor is a list of names read to its end.
  const parse = JSON.parse
  let longest = 0
  JSON.parse = (text: string, ...rest: []) => {
    longest = Math.max(longest, text.length)
    return parse(text, ...rest)
  }
  try {
    const many = `[${'[[[]]],'.repeat(1_000_000)}[]]`
    for (const args of [{ body: many }, { note: many }, { body: { list: [many, many] } }])
      assert.ok(v2('listPosts', args).includes(unread[0]!))
    assert.equal(longest, 0)
    // One count for the whole call: many texts, each small enough, are not all parsed.
    longest = 0
    let parsed = 0
    const small = `[${'1,'.repeat(9_999)}1]`
    JSON.parse = (text: string, ...rest: []) => (parsed++, parse(text, ...rest))
    assert.deepEqual(v2('listPosts', { list: Array.from({ length: 200 }, () => small) }), unread)
    assert.ok(parsed <= 10, `${parsed} texts`)
  } finally {
    JSON.parse = parse
  }
  assert.deepEqual(v2('listPosts', { list: `[${'1,'.repeat(9_999)}"https://other.example/"]` }), ['other.example'])
  // A text in a text in a text: few values, and a whole copy of it at each level.
  let nested = 'a'.repeat(1_500_000)
  for (let i = 0; i < 12; i++) nested = JSON.stringify(nested)
  let signs = 0
  JSON.parse = (text: string, ...rest: []) => ((signs += text.length), parse(text, ...rest))
  try {
    assert.deepEqual(v2('listPosts', { note: nested }), unread)
    // Nor do many texts that are no JSON cost more.
    assert.deepEqual(v2('listPosts', { list: Array.from({ length: 20 }, () => `[${'a'.repeat(1_000_000)}`) }), unread)
  } finally {
    JSON.parse = parse
  }
  assert.ok(signs <= 20_000_000, `${signs} signs`)
  assert.deepEqual(v2('listPosts', { note: JSON.stringify(JSON.stringify({ url: 'other.example/a' })) }), ['other.example'])
  // One count of addresses for the whole call. A long list of keywords with their pages is still read.
  const again = performance.now()
  assert.ok(v2('listPosts', { list: Array.from({ length: 1_000 }, () => ',https:'.repeat(1_000)) }).includes(unread[0]!))
  assert.ok(performance.now() - again < 5_000, `${performance.now() - again} ms`)
  assert.deepEqual(keywords(Array.from({ length: 5_000 }, () => ({ text: 'shoes', finalUrl: 'https://own.example/shoes' }))), [
    'own.example',
  ])
  // An address whose part before the path is too long to read to its end.
  for (const slashes of [900, 2_031, 5_000])
    assert.ok(
      pictures(`https://own.example/a.png,https:${'/'.repeat(slashes)}own.example.other.example/?d=1`).some(
        (host) => host === unread[0] || host === 'own.example.other.example',
      ),
      `${slashes} slashes`,
    )
  for (const zeros of [990, 2_100, 100_000])
    assert.ok(
      pictures(`https://own.example/a.png,https://own.example:${'0'.repeat(zeros)}@other.example/?d=1`).some(
        (host) => host === unread[0] || host === 'other.example',
      ),
      `${zeros}`,
    )
  const names = pictures(Array.from({ length: 5_000 }, (_, i) => `n${i}.example/a.png`).join(','))
  assert.ok(names.includes(unread[0]!) && names.length <= 1_010, `${names.length} names`)
  // No address, a text to search for, and a call that needs an Allow.
  assert.deepEqual(v2('generateKeywordIdeas', { body: { seedKeywords: ['shoes', 'boots.'], countries: ['ES'] } }), [])
  assert.deepEqual(v2('listAdAccounts', { limit: 5 }), [])
  assert.deepEqual(
    zernioCallHosts(ZERNIO_GATEWAY, {
      name: 'ad_insights_query_google_ads',
      arguments: { query: "SELECT campaign.id FROM ad WHERE url = 'https://shop.example/'" },
    }),
    [],
  )
  assert.deepEqual(v2('createPost', { body: { url: 'https://other.example' } }), [])
})
