/**
 * `node packages/config/src/cli.ts <app>`: checks the settings of an app that the shell started, for example the web
 * container's command in the Dockerfile. Exit 1 with the problems on stderr, or 0.
 */
import { APPS, assertConfig, type App } from './index.ts'

const app = process.argv[2]
if (!APPS.includes(app as App)) {
  console.error(`usage: node packages/config/src/cli.ts <${APPS.join('|')}>`)
  process.exit(2)
}
try {
  assertConfig(app as App)
} catch (error) {
  console.error(`FATAL ${(error as Error).message}`)
  process.exit(1)
}
