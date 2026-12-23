#!/usr/bin/env node
// An older Node cannot read the program: it would stop with a syntax error. So this file looks at the version first, in words that
// Node 12 reads too (no `await` out of a function, no `??`), and only then loads the rest.
const version = process.versions.node

if (parseInt(version, 10) < 20) {
  console.error(
    `Madison needs Node.js 20 or later, and this is ${version}. Update Node.js (https://nodejs.org), or, for a first install, install Madison without it:\n` +
      '  curl -fsSL https://github.com/zernio-dev/madison/releases/latest/download/install.sh | sh',
  )
  process.exitCode = 1
} else {
  import('./src/main.mjs')
    .then(({ main }) => main(process.argv.slice(2)))
    .then((code) => {
      process.exitCode = code
    })
}
