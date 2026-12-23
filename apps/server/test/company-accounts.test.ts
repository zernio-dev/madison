import '../../../scripts/checks/test-temp.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'
import { createApp } from '../src/app.ts'
import { LOCAL_MAIN } from '../src/overlay.ts'
import { Workspaces } from '../src/staging.ts'
import {
  AccountsError,
  companyAccounts,
  CompanyAccounts,
  gitReason,
  readAdAccount,
  readCompanyName,
  withAccountRow,
  withAdAccount,
  withoutAdAccount,
  withWorkspaceName,
  type AdAccount,
} from '../src/company-accounts.ts'

const google: AdAccount = {
  platform: 'google',
  customerId: '1234567890',
  socialAccountId: 'a'.repeat(24),
  profileId: 'b'.repeat(24),
  currency: 'EUR',
  timeZone: 'Europe/Madrid',
}
const meta: AdAccount = { ...google, platform: 'meta', customerId: 'act_99' }
const SETTINGS = `# My company
workspace:
  id: acme
accounts:
  - platform: google
    customerId: "1234567890" # the main one
    socialAccountId: "000000000000000000000001"
    profileId: "000000000000000000000002"
    currency: USD
    timeZone: America/New_York
    floors:
      clicks: 10
`

const git = (dir: string, ...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()

/** A company folder with a remote, one that is its own origin ('self'), or one with no remote, as scripts/setup makes it. */
async function inCompany(run: (dir: string) => Promise<void>, { remote = true }: { remote?: boolean | 'self' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'madison-company-'))
  const bare = `${dir}-remote`
  try {
    git(dir, 'init', '-q', '-b', 'main')
    git(dir, 'config', 'user.name', 'Test')
    git(dir, 'config', 'user.email', 'test@example.com')
    writeFileSync(join(dir, 'madison.yaml'), SETTINGS)
    git(dir, 'add', '.')
    git(dir, 'commit', '-q', '-m', 'My company')
    if (remote) {
      if (remote === true) execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare])
      git(dir, 'remote', 'add', 'origin', remote === true ? bare : '.')
      git(dir, 'config', 'receive.denyCurrentBranch', 'updateInstead')
      git(dir, 'push', '-q', 'origin', 'main')
      git(dir, 'fetch', '-q', 'origin')
    }
    await run(dir)
  } finally {
    for (const path of [dir, bare]) rmSync(path, { recursive: true, force: true })
  }
}

test('the same ad account keeps its settings and gets the new connection', () => {
  const text = withAdAccount(SETTINGS, google)
  assert.deepEqual(parse(text).accounts, [{ ...google, floors: { clicks: 10 } }])
  assert.match(text, /^# My company/)
})

test('another ad account starts with the default settings, and the other platform stays', () => {
  const both = withAdAccount(SETTINGS, meta)
  assert.equal(parse(both).accounts.length, 2)
  const changed = parse(withAdAccount(both, { ...google, customerId: '555' }))
  assert.deepEqual(changed.accounts, [{ ...google, customerId: '555' }, meta])
  assert.equal(typeof changed.accounts[0].customerId, 'string')
})

test('settings with no accounts get a list', () => {
  assert.deepEqual(parse(withAdAccount('workspace:\n  id: zernio\n', google)).accounts, [google])
  assert.throws(() => withAdAccount('accounts: [', google), AccountsError)
})

test('the first account goes in a list that was empty, as a list of its own lines, and the comments stay', () => {
  const example = readFileSync(new URL('../../../examples/company/madison.yaml', import.meta.url), 'utf8')
  assert.deepEqual(parse(example).accounts, [])
  const text = withAdAccount(example, google)
  assert.deepEqual(parse(text).accounts, [google])
  assert.match(text, /^accounts:\n {2}- platform: google\n/m)
  assert.ok(text.includes('# The ad accounts Madison watches'))
  assert.deepEqual(parse(withAdAccount(text, meta)).accounts, [google, meta])
})

test('an account can go, and the last one stays', () => {
  assert.deepEqual(parse(withoutAdAccount(withAdAccount(SETTINGS, meta), 'google')).accounts, [meta])
  assert.throws(() => withoutAdAccount(SETTINGS, 'google'), /needs one ad account/)
  assert.throws(() => withoutAdAccount(SETTINGS, 'meta'), /does not work on/)
  const none = withoutAdAccount(SETTINGS, 'google', true)
  assert.deepEqual(parse(none).accounts, [])
  assert.deepEqual(parse(withAdAccount(none, google)).accounts, [google])
})

test('a request is checked before it reaches the file', () => {
  assert.deepEqual(readAdAccount('google', google), google)
  for (const wrong of [
    { customerId: 'act_1' },
    { customerId: '1\naccounts: []' },
    { socialAccountId: '../x' },
    { profileId: '' },
    { currency: 'euro' },
    { timeZone: 'Mars/One' },
  ]) {
    assert.equal(typeof readAdAccount('google', { ...google, ...wrong }), 'string', JSON.stringify(wrong))
  }
  assert.equal(typeof readAdAccount('google', null), 'string')
})

test('a choice is committed to main of the company folder and of its origin', () =>
  inCompany(async (dir) => {
    await new CompanyAccounts(dir, () => {}).save(meta)
    assert.equal(parse(readFileSync(join(dir, 'madison.yaml'), 'utf8')).accounts.length, 2)
    assert.equal(git(dir, 'status', '--porcelain'), '')
    assert.equal(git(dir, 'rev-parse', 'main'), git(dir, 'rev-parse', 'origin/main'))
    assert.equal(git(dir, 'log', '-1', '--format=%an: %s'), 'Madison: settings: work on meta ad account act_99')
  }))

test('a folder that is its own origin gets the commit too', () =>
  inCompany(
    async (dir) => {
      await new CompanyAccounts(dir, () => {}).save(meta)
      assert.equal(git(dir, 'status', '--porcelain'), '')
      assert.equal(git(dir, 'log', '-1', '--format=%s', 'origin/main'), 'settings: work on meta ad account act_99')
    },
    { remote: 'self' },
  ))

test('two choices at the same time are both saved', () =>
  inCompany(async (dir) => {
    const accounts = new CompanyAccounts(dir, () => {})
    await Promise.all([accounts.save(meta), accounts.save({ ...google, customerId: '555' })])
    assert.deepEqual(
      parse(readFileSync(join(dir, 'madison.yaml'), 'utf8')).accounts.map((one: AdAccount) => one.customerId),
      ['555', 'act_99'],
    )
  }))

test('a failed push leaves the folder as it was', () =>
  inCompany(async (dir) => {
    // The fetch works, and only the push does not.
    git(dir, 'remote', 'set-url', '--push', 'origin', join(dir, 'nowhere'))
    const head = git(dir, 'rev-parse', 'HEAD')
    await assert.rejects(new CompanyAccounts(dir, () => {}).save(meta), AccountsError)
    assert.equal(readFileSync(join(dir, 'madison.yaml'), 'utf8'), SETTINGS)
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head)
    assert.equal(git(dir, 'status', '--porcelain'), '')
  }))

test('a folder with no remote gets the commit on its main, and no push or fetch', () =>
  inCompany(
    async (dir) => {
      const calls: string[] = []
      const logged: string[] = []
      const exec = async (cwd: string, args: string[]) => {
        calls.push(args[0]!)
        return git(cwd, ...args)
      }
      const accounts = new CompanyAccounts(dir, (line) => logged.push(line), { exec: exec as never, local: true })
      await accounts.save(meta)
      assert.equal(git(dir, 'log', '-1', '--format=%an: %s', 'main'), 'Madison: settings: work on meta ad account act_99')
      await accounts.remove('meta')
      assert.equal(git(dir, 'rev-list', '--count', 'main'), '3')
      assert.deepEqual(
        parse(readFileSync(join(dir, 'madison.yaml'), 'utf8')).accounts.map((one: AdAccount) => one.platform),
        ['google'],
      )
      assert.equal(git(dir, 'status', '--porcelain'), '')
      assert.ok(!calls.includes('push') && !calls.includes('fetch'), calls.join())
      assert.equal(logged.length, 4, 'two changes, and twice that CLAUDE.md has no table')
    },
    { remote: false },
  ))

test('a folder with no remote is as it was after a commit that failed', () =>
  inCompany(
    async (dir) => {
      const head = git(dir, 'rev-parse', 'HEAD')
      const exec = async (cwd: string, args: string[]) => {
        if (args[0] === 'commit') throw new Error('no commit')
        return git(cwd, ...args)
      }
      await assert.rejects(new CompanyAccounts(dir, () => {}, { exec: exec as never, local: true }).save(meta), AccountsError)
      assert.equal(readFileSync(join(dir, 'madison.yaml'), 'utf8'), SETTINGS)
      assert.equal(git(dir, 'rev-parse', 'HEAD'), head)
      assert.equal(git(dir, 'status', '--porcelain'), '')
    },
    { remote: false },
  ))

/** A folder with both files, and an `exec` that calls `on(args)` before each git command. */
async function withTable(
  run: (dir: string, accounts: CompanyAccounts, logged: string[]) => Promise<void>,
  on: (dir: string, args: string[]) => void,
  options: { remote?: boolean } = {},
) {
  await inCompany(async (dir) => {
    writeFileSync(join(dir, 'CLAUDE.md'), TABLE)
    git(dir, 'add', 'CLAUDE.md')
    git(dir, 'commit', '-q', '-m', 'Table')
    const logged: string[] = []
    const exec = async (cwd: string, args: string[]) => {
      on(dir, args)
      return git(cwd, ...args)
    }
    await run(dir, new CompanyAccounts(dir, (line) => logged.push(line), { exec: exec as never, local: options.remote === false }), logged)
  }, options)
}

test('a git that is locked leaves both files as they were, with no commit', () =>
  withTable(
    async (dir, accounts) => {
      const head = git(dir, 'rev-parse', 'HEAD')
      await assert.rejects(accounts.save(meta), AccountsError)
      rmSync(join(dir, '.git', 'index.lock'))
      assert.equal(readFileSync(join(dir, 'madison.yaml'), 'utf8'), SETTINGS)
      assert.equal(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), TABLE)
      assert.equal(git(dir, 'rev-parse', 'HEAD'), head)
      assert.equal(git(dir, 'status', '--porcelain'), '')
      assert.ok(!existsSync(join(dir, 'madison.yaml.new')))
    },
    (dir, args) => {
      if (args[0] === 'commit') writeFileSync(join(dir, '.git', 'index.lock'), '')
    },
    { remote: false },
  ))

test('a text that a person saves while the push runs stays when the push fails', () =>
  withTable(
    async (dir, accounts) => {
      const head = git(dir, 'rev-parse', 'HEAD')
      await assert.rejects(accounts.save(meta), /CLAUDE\.md changed at the same moment/)
      assert.equal(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), 'what a person wrote\n')
      assert.equal(readFileSync(join(dir, 'madison.yaml'), 'utf8'), SETTINGS)
      assert.equal(git(dir, 'rev-parse', 'HEAD'), head)
      assert.equal(git(dir, 'diff', '--cached', '--name-only'), '')
    },
    (dir, args) => {
      if (args[0] !== 'push') return
      writeFileSync(join(dir, 'CLAUDE.md'), 'what a person wrote\n')
      throw new Error('no push')
    },
  ))

/** Nothing of a change is left: the settings, main and the index are as before. */
function assertUndone(dir: string, head: string) {
  assert.equal(readFileSync(join(dir, 'madison.yaml'), 'utf8'), SETTINGS)
  assert.equal(git(dir, 'rev-parse', 'main'), head)
  assert.equal(git(dir, 'diff', '--cached', '--name-only'), '')
  assert.deepEqual(
    readdirSync(dir).filter((name) => name.endsWith('.new')),
    [],
  )
}

test('a commit that git made before it failed is taken back', () =>
  inCompany(
    async (dir) => {
      const head = git(dir, 'rev-parse', 'HEAD')
      const exec = async (cwd: string, args: string[]) => {
        const said = git(cwd, ...args)
        if (args[0] === 'commit') throw new Error('no space left on device')
        return said
      }
      await assert.rejects(new CompanyAccounts(dir, () => {}, { exec: exec as never, local: true }).save(meta), /did not take the change/)
      assertUndone(dir, head)
      assert.equal(git(dir, 'status', '--porcelain'), '')
    },
    { remote: false },
  ))

test('a commit that a person makes just before the change stays when the push fails', () =>
  withTable(
    async (dir, accounts) => {
      await assert.rejects(accounts.save(meta), AccountsError)
      assert.equal(git(dir, 'log', '-1', '--format=%s', 'main'), 'Mine')
      assertUndone(dir, git(dir, 'rev-parse', 'main'))
    },
    (dir, args) => {
      if (args[0] === 'commit') git(dir, 'commit', '-q', '--allow-empty', '-m', 'Mine')
      if (args[0] === 'push') throw new Error('no push')
    },
  ))

test('a file that a person deletes meanwhile does not stop the way back of the other one', () => {
  let head = ''
  return withTable(
    async (dir, accounts, logged) => {
      head = git(dir, 'rev-parse', 'HEAD')
      await assert.rejects(accounts.save(meta), /CLAUDE\.md changed at the same moment/)
      assertUndone(dir, head)
      assert.ok(!existsSync(join(dir, 'CLAUDE.md')))
      assert.match(logged.join('\n'), /not saved: no push/)
    },
    (dir, args) => {
      if (args[0] !== 'push') return
      rmSync(join(dir, 'CLAUDE.md'))
      throw new Error('no push')
    },
  )
})

test(
  'a folder that nobody can write in any more: main and the index go back, and the person reads which files did not',
  { skip: process.getuid?.() === 0 },
  () =>
    withTable(
      async (dir, accounts, logged) => {
        const head = git(dir, 'rev-parse', 'HEAD')
        try {
          await assert.rejects(accounts.save(meta), /madison\.yaml and CLAUDE\.md in the company folder still has the change/)
        } finally {
          chmodSync(dir, 0o755)
        }
        assert.equal(git(dir, 'rev-parse', 'main'), head)
        assert.equal(git(dir, 'diff', '--cached', '--name-only'), '')
        assert.match(logged.join('\n'), /not saved: no push[^]*madison\.yaml did not get its old text back: .*EACCES/)
      },
      (dir, args) => {
        if (args[0] !== 'push') return
        chmodSync(dir, 0o555)
        throw new Error('no push')
      },
    ),
)

test('a push that the remote took, and that failed after that, is saved', () =>
  inCompany(async (dir) => {
    const logged: string[] = []
    const exec = async (cwd: string, args: string[]) => {
      const said = git(cwd, ...args)
      if (args[0] === 'push') throw new Error('timed out')
      return said
    }
    await new CompanyAccounts(dir, (line) => logged.push(line), { exec: exec as never }).save(meta)
    assert.match(git(`${dir}-remote`, 'show', 'main:madison.yaml'), /act_99/)
    assert.match(readFileSync(join(dir, 'madison.yaml'), 'utf8'), /act_99/)
    assert.equal(git(dir, 'status', '--porcelain'), '')
    assert.match(logged.join('\n'), /the remote has it, but the push ended with: timed out/)
  }))

test('a branch that a person makes while the fetch runs gets no commit, also none of the remote', () =>
  withTable(
    async (dir, accounts) => {
      const head = git(dir, 'rev-parse', 'main')
      git(dir, 'push', '-q', 'origin', `${git(dir, 'commit-tree', '-m', 'Other', '-p', head, 'main^{tree}')}:refs/heads/main`)
      await assert.rejects(accounts.save(meta), /not on its main branch/)
      assert.equal(git(dir, 'rev-parse', 'draft'), head)
      assertUndone(dir, head)
    },
    (dir, args) => {
      if (args[0] === 'fetch') git(dir, 'checkout', '-q', '-b', 'draft')
    },
  ))

test('a change that is mixed with the text of a person, and that cannot go back, is not called saved', () =>
  withTable(
    async (dir, accounts) => {
      await assert.rejects(accounts.save(meta), /madison\.yaml changed at the same moment/)
      assert.equal(readFileSync(join(dir, 'madison.yaml'), 'utf8'), MINE)
      assert.equal(git(dir, 'log', '-1', '--format=%s', 'main'), 'Mine')
    },
    (dir, args) => {
      if (args[0] === 'commit') writeFileSync(join(dir, 'madison.yaml'), MINE)
      if (args[0] === 'log') git(dir, 'commit', '-q', '--allow-empty', '-m', 'Mine')
    },
  ))

const MINE = `${SETTINGS}# mine\n`
// The moments at which a person can save the file: while the fetch runs, after the last look of git, and before git reads it.
for (const [moment, isIt] of [
  ['while the fetch runs', (args: string[]) => args[0] === 'fetch'],
  ['directly before the change', (args: string[]) => args.join(' ') === 'rev-parse HEAD'],
  ['directly before the commit', (args: string[]) => args[0] === 'commit'],
] as const) {
  let saved = false
  let pushed = false
  test(`a text that a person saves ${moment} stays, and is not pushed`, () =>
    withTable(
      async (dir, accounts) => {
        const head = git(dir, 'rev-parse', 'HEAD')
        await assert.rejects(accounts.save(meta), /not committed|changed at the same moment/)
        assert.equal(readFileSync(join(dir, 'madison.yaml'), 'utf8'), MINE)
        assert.equal(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), TABLE)
        assert.equal(git(dir, 'rev-parse', 'main'), head)
        assert.equal(git(dir, 'diff', '--cached', '--name-only'), '')
        assert.equal(pushed, false)
      },
      (dir, args) => {
        pushed ||= args[0] === 'push'
        if (saved || !isIt(args)) return
        saved = true
        writeFileSync(join(dir, 'madison.yaml'), MINE)
      },
    ))
}

test('files of a person with a name like the temporary ones stay', () =>
  inCompany(
    async (dir) => {
      for (const name of ['madison.yaml.new', 'CLAUDE.md.new']) writeFileSync(join(dir, name), 'mine\n')
      await new CompanyAccounts(dir, () => {}, { local: true }).save(meta)
      for (const name of ['madison.yaml.new', 'CLAUDE.md.new']) assert.equal(readFileSync(join(dir, name), 'utf8'), 'mine\n')
      assert.equal(git(dir, 'status', '--porcelain'), '?? CLAUDE.md.new\n?? madison.yaml.new')
    },
    { remote: false },
  ))

test('the push takes this change, also when a person switches the branch meanwhile', () =>
  inCompany(async (dir) => {
    const remote = mkdtempSync(join(tmpdir(), 'madison-remote-'))
    try {
      git(remote, 'init', '-q', '--bare', '-b', 'main')
      git(dir, 'remote', 'set-url', 'origin', remote)
      git(dir, 'push', '-q', 'origin', 'main')
      const exec = async (cwd: string, args: string[]) => {
        if (args[0] === 'push') {
          git(dir, 'checkout', '-q', '-b', 'draft')
          git(dir, 'commit', '-q', '--allow-empty', '-m', 'Not ready')
        }
        return git(cwd, ...args)
      }
      await new CompanyAccounts(dir, () => {}, { exec: exec as never }).save(meta)
      assert.equal(git(remote, 'log', '-1', '--format=%s', 'main'), 'settings: work on meta ad account act_99')
    } finally {
      rmSync(remote, { recursive: true, force: true })
    }
  }))

test('a folder on another branch is left alone', () =>
  inCompany(
    async (dir) => {
      git(dir, 'checkout', '-q', '-b', 'draft')
      await assert.rejects(new CompanyAccounts(dir, () => {}, { local: true }).save(meta), /not on its main branch/)
      assert.equal(readFileSync(join(dir, 'madison.yaml'), 'utf8'), SETTINGS)
      assert.equal(git(dir, 'rev-parse', 'draft'), git(dir, 'rev-parse', 'main'))
    },
    { remote: false },
  ))

test('a CLAUDE.md that git ignores does not stop the change of the settings', () =>
  inCompany(
    async (dir) => {
      writeFileSync(join(dir, '.git', 'info', 'exclude'), 'CLAUDE.md\n')
      writeFileSync(join(dir, 'CLAUDE.md'), TABLE)
      const logged: string[] = []
      assert.equal(await new CompanyAccounts(dir, (line) => logged.push(line), { local: true }).save(meta), false)
      assert.match(git(dir, 'show', 'main:madison.yaml'), /act_99/)
      assert.equal(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), TABLE)
      assert.match(logged.join('\n'), /CLAUDE\.md is not in the git history/)
    },
    { remote: false },
  ))

test('a settings file that is a link stays a link', () =>
  inCompany(
    async (dir) => {
      renameSync(join(dir, 'madison.yaml'), join(dir, 'real.yaml'))
      symlinkSync('real.yaml', join(dir, 'madison.yaml'))
      git(dir, 'add', '.')
      git(dir, 'commit', '-q', '-m', 'A link')
      await assert.rejects(new CompanyAccounts(dir, () => {}, { local: true }).save(meta), /is a link to another file/)
      assert.ok(lstatSync(join(dir, 'madison.yaml')).isSymbolicLink())
      assert.equal(git(dir, 'status', '--porcelain'), '')
    },
    { remote: false },
  ))

test('the log has what git said, with no login of the remote', () =>
  inCompany(async (dir) => {
    git(dir, 'remote', 'set-url', 'origin', join(dir, 'nowhere'))
    const logged: string[] = []
    await assert.rejects(new CompanyAccounts(dir, (line) => logged.push(line)).save(meta), /The log of the agent service says why/)
    assert.match(logged.join('\n'), /not saved: .*nowhere.* does not appear to be a git repository/)
    const reason = gitReason({
      message: 'Command failed: git push',
      stderr: "fatal: unable to access 'https://someone:pass@word@git.example.com/a.git/':\nno route\n",
    })
    assert.equal(reason, "fatal: unable to access 'https://git.example.com/a.git/': | no route")
    assert.equal(gitReason(new Error('no push')), 'no push')
  }))

test('commits that another computer pushed are taken in first', () =>
  inCompany(async (dir) => {
    const remote = mkdtempSync(join(tmpdir(), 'madison-remote-'))
    const other = mkdtempSync(join(tmpdir(), 'madison-other-'))
    try {
      git(remote, 'init', '-q', '--bare', '-b', 'main')
      git(dir, 'remote', 'set-url', 'origin', remote)
      git(dir, 'push', '-q', 'origin', 'main')
      git(other, 'clone', '-q', remote, '.')
      writeFileSync(join(other, 'madison.yaml'), `${SETTINGS}# from the other computer\n`)
      git(other, '-c', 'user.name=Other', '-c', 'user.email=other@example.com', 'commit', '-q', '-am', 'Other')
      git(other, 'push', '-q', 'origin', 'main')
      await new CompanyAccounts(dir, () => {}).save(meta)
      const pushed = git(remote, 'show', 'main:madison.yaml')
      assert.match(pushed, /act_99/)
      assert.match(pushed, /# from the other computer/)
      assert.equal(git(dir, 'status', '--porcelain'), '')
    } finally {
      for (const path of [remote, other]) rmSync(path, { recursive: true, force: true })
    }
  }))

test('a settings file that git does not have is refused before anything is written', () =>
  inCompany(
    async (dir) => {
      git(dir, 'rm', '-q', '--cached', 'madison.yaml')
      writeFileSync(join(dir, '.gitignore'), 'madison.yaml\n')
      git(dir, 'add', '.gitignore')
      git(dir, 'commit', '-q', '-m', 'Ignore')
      await assert.rejects(new CompanyAccounts(dir, () => {}, { local: true }).save(meta), /not in the git history/)
      assert.equal(readFileSync(join(dir, 'madison.yaml'), 'utf8'), SETTINGS)
    },
    { remote: false },
  ))

test('the main branch of the settings folder says whether a change is pushed', async () => {
  for (const [remote, mainRef] of [
    [true, 'origin/main'],
    [false, LOCAL_MAIN],
  ] as const) {
    await inCompany(
      async (dir) => {
        await companyAccounts({ split: true, companyDir: dir, mainRef }, () => {})!.save(meta)
        assert.match(git(dir, 'log', '-1', '--format=%s', mainRef), /act_99/)
      },
      { remote },
    )
  }
})

test('a file that a person is editing is left alone', () =>
  inCompany(async (dir) => {
    writeFileSync(join(dir, 'madison.yaml'), `${SETTINGS}# mine\n`)
    await assert.rejects(new CompanyAccounts(dir, () => {}).save(meta), /not committed/)
    assert.match(readFileSync(join(dir, 'madison.yaml'), 'utf8'), /# mine/)
  }))

const TABLE = '## Ad accounts\n\n| platform | account id | currency | time zone | what a result is |\n|---|---|---|---|---|\n'

test('the agent reads the chosen account in the table of its CLAUDE.md', () => {
  const row = '| Google Ads | 1234567890 | EUR | Europe/Madrid |'
  const added = withAccountRow(`${TABLE}\nMore\n`, 'google', google)
  assert.equal(added, `${TABLE}${row}  |\n\nMore\n`)
  const own = `${TABLE}| google | \`1234567890\` | USD | UTC | a paid plan |\n| Meta Ads | act_99 | EUR | Europe/Madrid | a lead |\n`
  assert.equal(
    withAccountRow(own, 'google', google),
    `${TABLE}${row} a paid plan |\n| Meta Ads | act_99 | EUR | Europe/Madrid | a lead |\n`,
  )
  assert.equal(withAccountRow(own, 'meta', { ...meta, customerId: 'act_5' })?.includes('a lead'), false)
  assert.equal(withAccountRow(own, 'google', null), `${TABLE}| Meta Ads | act_99 | EUR | Europe/Madrid | a lead |\n`)
  assert.equal(withAccountRow('# Madison\n', 'google', google), null)
  assert.ok(
    withAccountRow(readFileSync(new URL('../../../examples/company/CLAUDE.md', import.meta.url), 'utf8'), 'google', google)?.includes(row),
  )
})

test('both files change in one commit, and a CLAUDE.md that a person is editing is left alone', () =>
  inCompany(async (dir) => {
    const file = join(dir, 'CLAUDE.md')
    writeFileSync(file, TABLE)
    git(dir, 'add', 'CLAUDE.md')
    git(dir, 'commit', '-q', '-m', 'Table')
    const logged: string[] = []
    const accounts = new CompanyAccounts(dir, (line) => logged.push(line))
    await accounts.save(meta)
    assert.equal(git(dir, 'show', '--name-only', '--format=', 'HEAD'), 'CLAUDE.md\nmadison.yaml')
    assert.match(readFileSync(file, 'utf8'), /act_99/)
    writeFileSync(file, `${TABLE}mine\n`)
    assert.equal(await accounts.save({ ...meta, customerId: 'act_5' }), false)
    assert.equal(readFileSync(file, 'utf8'), `${TABLE}mine\n`)
    assert.match(logged.join('\n'), /CLAUDE.md has changes that are not committed/)
  }))

test('a row keeps an escaped pipe, and the row of the same id is the one that changes', () => {
  const two = `${TABLE}| Google Ads | 555 | USD | UTC | old |\n| Google Ads | 1234567890 | USD | UTC | trial \\| paid plan |\n`
  assert.equal(
    withAccountRow(two, 'google', google),
    `${TABLE}| Google Ads | 555 | USD | UTC | old |\n| Google Ads | 1234567890 | EUR | Europe/Madrid | trial \\| paid plan |\n`,
  )
  assert.equal(withAccountRow(two, 'google', null), TABLE)
})

test('a learning that staff approve at the same moment is kept', () =>
  inCompany(async (dir) => {
    const file = join(dir, 'CLAUDE.md')
    writeFileSync(file, `${TABLE}- none yet\n`)
    git(dir, 'add', 'CLAUDE.md')
    git(dir, 'commit', '-q', '-m', 'Table')
    const workspaces = new Workspaces(dir, join(dir, '..', 'unused'))
    let learning: Promise<void> | undefined
    // The learning comes in the middle of the change, through the queue of the workspaces.
    const exec = async (cwd: string, args: string[]) => {
      learning ??= workspaces.exclusive(async () => {
        writeFileSync(file, readFileSync(file, 'utf8').replace('- none yet', '- a rule'))
        git(dir, 'commit', '-q', '-am', 'A learning')
      })
      await new Promise((resolve) => setTimeout(resolve, 5))
      return git(cwd, ...args)
    }
    assert.equal(
      await new CompanyAccounts(dir, () => {}, { exec: exec as never, exclusive: (fn) => workspaces.exclusive(fn) }).save(meta),
      true,
    )
    await learning
    assert.match(git(dir, 'show', 'main:CLAUDE.md'), /act_99[^]*- a rule/)
    assert.equal(git(dir, 'status', '--porcelain'), '')
  }))

test('a change that another commit already stands on stays, and the next push takes it along', () =>
  inCompany(async (dir) => {
    // Another writer commits while this change is pushed, and then the push fails.
    const exec = async (cwd: string, args: string[]) => {
      if (args[0] === 'push') {
        git(dir, 'commit', '-q', '--allow-empty', '-m', 'A learning')
        throw new Error('no push')
      }
      return git(cwd, ...args)
    }
    await new CompanyAccounts(dir, () => {}, { exec: exec as never }).save(meta)
    assert.equal(git(dir, 'log', '-1', '--format=%s'), 'A learning')
    assert.equal(git(dir, 'status', '--porcelain'), '')
    assert.equal(parse(readFileSync(join(dir, 'madison.yaml'), 'utf8')).accounts.length, 2)
  }))

test('a hook in the company folder does not run', () =>
  inCompany(async (dir) => {
    writeFileSync(join(dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\ntouch "$(git rev-parse --show-toplevel)/ran"\nexit 1\n', {
      mode: 0o755,
    })
    await new CompanyAccounts(dir, () => {}).save(meta)
    assert.equal(git(dir, 'status', '--porcelain'), '')
  }))

test('an undo puts the whole entry of before back, and leaves another choice alone', () =>
  inCompany(async (dir) => {
    const accountsNow = () => parse(readFileSync(join(dir, 'madison.yaml'), 'utf8')).accounts
    const before = accountsNow()
    const accounts = new CompanyAccounts(dir, () => {})
    const next = { ...google, customerId: '555' }
    await accounts.save(next)
    assert.deepEqual(accountsNow(), [next])
    assert.equal((await accounts.undo('google', next)).undone, true)
    assert.deepEqual(accountsNow(), before)
    assert.match(readFileSync(join(dir, 'madison.yaml'), 'utf8'), /# the main one/)
    assert.equal(git(dir, 'status', '--porcelain'), '')
    // A person chose another one since: it stays.
    await accounts.save(next)
    await accounts.save({ ...google, customerId: '777' })
    assert.equal((await accounts.undo('google', next)).undone, true)
    assert.equal(accountsNow()[0].customerId, '777')
    // The first ad account of a platform goes away again.
    await accounts.save(meta)
    assert.equal((await accounts.undo('meta', meta)).undone, true)
    assert.deepEqual(
      accountsNow().map((one: AdAccount) => one.platform),
      ['google'],
    )
    // After a restart nobody knows what was there before: nothing changes.
    await accounts.save(meta)
    assert.equal((await new CompanyAccounts(dir, () => {}).undo('meta', meta)).undone, false)
    assert.equal(accountsNow().length, 2)
  }))

test('an undo knows a choice by its connection too, and a second try keeps what was there before the first', () =>
  inCompany(async (dir) => {
    const accountsNow = () => parse(readFileSync(join(dir, 'madison.yaml'), 'utf8')).accounts
    const before = accountsNow()
    const accounts = new CompanyAccounts(dir, () => {})
    const mine = { ...google, customerId: '555', socialAccountId: 'a'.repeat(24) }
    const theirs = { ...mine, socialAccountId: 'e'.repeat(24) }
    // Another person chose the same ad account over another connection since: it stays.
    await accounts.save(mine)
    await accounts.save(theirs)
    assert.equal((await accounts.undo('google', mine)).undone, true)
    assert.equal(accountsNow()[0].socialAccountId, theirs.socialAccountId)
    assert.equal((await accounts.undo('google', theirs)).undone, true)
    assert.equal(accountsNow()[0].socialAccountId, mine.socialAccountId)
    // One undo for one choice.
    assert.equal((await accounts.undo('google', mine)).undone, false)
    writeFileSync(join(dir, 'madison.yaml'), SETTINGS)
    git(dir, 'commit', '-qam', 'the first settings')
    await accounts.save(mine)
    await accounts.save(mine)
    assert.equal((await accounts.undo('google', mine)).undone, true)
    assert.deepEqual(accountsNow(), before)
  }))

test('an undo brings the row of an id with no quotes back, and never uses the note of an older choice', () =>
  inCompany(async (dir) => {
    const file = join(dir, 'madison.yaml')
    writeFileSync(file, SETTINGS.replace(/customerId: ['"](\d+)['"]/, 'customerId: $1'))
    assert.notEqual(readFileSync(file, 'utf8'), SETTINGS)
    writeFileSync(join(dir, 'CLAUDE.md'), TABLE)
    git(dir, 'add', '-A')
    git(dir, 'commit', '-qm', 'an id with no quotes')
    const accounts = new CompanyAccounts(dir, () => {})
    const next = { ...google, customerId: '555' }
    await accounts.save(next)
    assert.deepEqual(await accounts.undo('google', next), { undone: true, agentKnows: true })
    assert.match(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), new RegExp(google.customerId))
    // The save of now fails before it reaches the file: the choice in the file is an older one, and stays.
    await accounts.save(next)
    git(dir, 'checkout', '-qb', 'other')
    await assert.rejects(accounts.save(next), AccountsError)
    git(dir, 'checkout', '-q', 'main')
    assert.equal((await accounts.undo('google', next)).undone, false)
    assert.equal(parse(readFileSync(file, 'utf8')).accounts[0].customerId, '555')
  }))

test('an undo waits for the choice that runs, and one that git refuses says so', () =>
  inCompany(async (dir) => {
    const accounts = new CompanyAccounts(dir, () => {})
    const next = { ...google, customerId: '555' }
    const [, answer] = await Promise.all([accounts.save({ ...google, customerId: '555' }), accounts.undo('google', next)])
    assert.equal(answer.undone, true)
    assert.equal(readFileSync(join(dir, 'madison.yaml'), 'utf8'), SETTINGS)
    await accounts.save({ ...google, customerId: '555' })
    git(dir, 'remote', 'set-url', '--push', 'origin', join(dir, 'nowhere'))
    await assert.rejects(accounts.undo('google', next), AccountsError)
    assert.equal(parse(readFileSync(join(dir, 'madison.yaml'), 'utf8')).accounts[0].customerId, '555')
  }))

test('there is no writer without a company folder', () => {
  assert.equal(
    companyAccounts(null, () => {}),
    null,
  )
  assert.equal(
    companyAccounts({ split: false, companyDir: process.cwd(), mainRef: 'origin/main' }, () => {}),
    null,
  )
})

test('the routes need the token, a company folder and a platform', () =>
  inCompany(async (dir) => {
    const token = 't'.repeat(32)
    const cfg = { token, zernioApiKey: null } as never
    const appOf = (accounts: CompanyAccounts | null) =>
      createApp({
        store: {} as never,
        manager: {} as never,
        jobs: {} as never,
        cfg,
        version: 'test',
        log: () => {},
        adChanges: {} as never,
        titles: {} as never,
        accounts,
      })
    const call = (app: ReturnType<typeof appOf>, method: string, platform: string, body?: unknown, auth = `Bearer ${token}`) =>
      app.request(`/company/ad-accounts/${platform}`, {
        method,
        headers: { authorization: auth },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    const app = appOf(new CompanyAccounts(dir, () => {}))
    assert.equal((await call(app, 'PUT', 'meta', meta, 'Bearer wrong')).status, 401)
    assert.equal((await call(appOf(null), 'PUT', 'meta', meta)).status, 404)
    assert.equal((await call(app, 'PUT', 'tiktok', meta)).status, 404)
    assert.equal((await call(app, 'PUT', 'meta', { ...meta, currency: '' })).status, 400)
    assert.equal((await call(app, 'PUT', 'meta', meta)).status, 200)
    assert.equal((await call(app, 'DELETE', 'google')).status, 200)
    assert.equal((await call(app, 'DELETE', 'meta')).status, 409)
    assert.equal((await call(app, 'PUT', 'google', google)).status, 200)
    assert.deepEqual(await (await call(app, 'DELETE', `google/${google.customerId}?socialAccountId=${google.socialAccountId}`)).json(), {
      ok: true,
      agentKnows: false,
      undone: true,
    })
    assert.equal((await call(app, 'DELETE', `google/${google.customerId}`)).status, 400)
    assert.equal((await call(app, 'DELETE', 'tiktok/1?socialAccountId=x')).status, 404)
    // The web app takes back a choice that it made just now.
    assert.equal((await call(app, 'DELETE', 'meta?undo=1')).status, 200)
    assert.deepEqual(parse(readFileSync(join(dir, 'madison.yaml'), 'utf8')).accounts, [])
  }))

const WORKSPACE_FILE = `# My company
workspace:
  id: acme # the id of the example
  name: Acme Bikes
accounts: []
`

test('the company name is a clean text of 1 to 80 characters', () => {
  assert.equal(readCompanyName('  Dani’s Bikes  '), 'Dani’s Bikes')
  assert.equal(readCompanyName('x'.repeat(80)), 'x'.repeat(80))
  for (const bad of ['', '   ', 'x'.repeat(81), 'a\nb', 'a\u0000b', 'a\u007fb', 'a\tb', 42, null, undefined])
    assert.ok(typeof readCompanyName(bad) === 'object', String(bad))
})

test('the name is set, the id and the comments stay', () => {
  const text = withWorkspaceName(WORKSPACE_FILE, 'Dani’s Bikes: "the best"')
  assert.deepEqual(parse(text).workspace, { id: 'acme', name: 'Dani’s Bikes: "the best"' })
  assert.match(text, /^# My company/)
  assert.match(text, /id: acme # the id of the example/)
})

test('a name that looks like YAML stays a text', () => {
  for (const name of ['true', 'null', '123', '- a', 'a: b', '# no', '{x}', '&anchor', '*alias', '|', 'a\u2028b']) {
    assert.equal(parse(withWorkspaceName(WORKSPACE_FILE, name)).workspace.name, name)
  }
})

test('a name never changes the id', () => {
  const own = WORKSPACE_FILE.replace('id: acme', 'id: dani')
  assert.deepEqual(parse(withWorkspaceName(own, 'Other')).workspace, { id: 'dani', name: 'Other' })
})

test('settings with no workspace get one, and a file that is not YAML is refused', () => {
  assert.deepEqual(parse(withWorkspaceName('accounts: []\n', 'Dani')).workspace, { name: 'Dani' })
  assert.throws(() => withWorkspaceName('a: [', 'Dani'), AccountsError)
  assert.throws(() => withWorkspaceName('workspace: 5\n', 'Dani'), AccountsError)
})

test('the company name is committed on main of the company folder and of its origin, and the id stays', () =>
  inCompany(async (dir) => {
    writeFileSync(join(dir, 'madison.yaml'), WORKSPACE_FILE)
    git(dir, 'commit', '-q', '-am', 'workspace')
    git(dir, 'push', '-q', 'origin', 'main')
    const accounts = new CompanyAccounts(dir, () => {})
    assert.deepEqual(await accounts.saveWorkspaceName('Dani Bikes'), { id: 'acme', name: 'Dani Bikes' })
    assert.deepEqual(parse(readFileSync(join(dir, 'madison.yaml'), 'utf8')).workspace, { id: 'acme', name: 'Dani Bikes' })
    assert.match(git(dir, 'log', '-1', '--format=%an|%s'), /^Madison.*\|settings: the company is called Dani Bikes$/)
    assert.equal(git(dir, 'rev-parse', 'main'), git(dir, 'rev-parse', 'origin/main'))
    assert.deepEqual(await accounts.saveWorkspaceName('Dani Cycles'), { id: 'acme', name: 'Dani Cycles' })
  }))

test('the route to name the company: self-hosted only, with the token, and the id stays', () =>
  inCompany(async (dir) => {
    writeFileSync(join(dir, 'madison.yaml'), WORKSPACE_FILE)
    git(dir, 'commit', '-q', '-am', 'workspace')
    git(dir, 'push', '-q', 'origin', 'main')
    const token = 't'.repeat(32)
    const cfg = { token, zernioApiKey: null } as never
    const appOf = (env: Record<string, string | undefined>, accounts: CompanyAccounts | null = new CompanyAccounts(dir, () => {})) =>
      createApp({
        store: {} as never,
        manager: {} as never,
        jobs: {} as never,
        cfg,
        version: 'test',
        log: () => {},
        adChanges: {} as never,
        titles: {} as never,
        accounts,
        env,
      })
    const put = (app: ReturnType<typeof appOf>, body: unknown, auth = `Bearer ${token}`) =>
      app.request('/company/workspace', { method: 'PUT', headers: { authorization: auth }, body: JSON.stringify(body) })
    const self = appOf({ MADISON_AUTH: 'local' })
    const before = git(dir, 'rev-parse', 'HEAD')
    // Hosted: the route does not exist, and nothing is written.
    assert.equal((await put(appOf({}), { name: 'Dani' })).status, 404)
    assert.equal((await put(appOf({ MADISON_AUTH: 'zernio' }), { name: 'Dani' })).status, 404)
    assert.equal((await put(appOf({ MADISON_AUTH: 'local' }, null), { name: 'Dani' })).status, 404)
    assert.equal(git(dir, 'rev-parse', 'HEAD'), before)
    assert.equal((await put(self, { name: 'Dani' }, 'Bearer wrong')).status, 401)
    assert.equal((await put(self, { name: '' })).status, 400)
    assert.equal((await put(self, { name: 'a\nb' })).status, 400)
    assert.equal((await put(self, { name: 'x'.repeat(81) })).status, 400)
    assert.equal((await put(self, {})).status, 400)
    assert.equal((await put(self, { name: 'Dani Bikes', id: 'other' })).status, 200)
    assert.deepEqual(parse(readFileSync(join(dir, 'madison.yaml'), 'utf8')).workspace, { id: 'acme', name: 'Dani Bikes' })
    const again = await put(self, { name: '  Dani Cycles  ' })
    assert.equal(again.status, 200)
    assert.deepEqual(await again.json(), { ok: true, workspace: { id: 'acme', name: 'Dani Cycles' } })
  }))
