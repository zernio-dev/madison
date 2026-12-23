import { createInterface } from 'node:readline/promises';

/**
 * Lists the rules of Madison's that a sync would write over, and asks once. With no terminal (the scheduler, compose, CI) nobody can
 * answer: it waits for nothing, writes none of them over and says how to, and the run goes on and ends well.
 */
export async function askBeforeRewrite(
  lines: string[],
  { stdin = process.stdin, log = console.log }: { stdin?: NodeJS.ReadableStream & { isTTY?: boolean }; log?: (line: string) => void } = {},
): Promise<boolean> {
  log(
    `These rules of Madison's differ from its definitions, and would be written over (a change of yours is lost):\n${lines.map((line) => `  ${line}`).join('\n')}`,
  );
  if (!stdin.isTTY) {
    log(
      'Not written over: nobody can answer here. Run it again where it can ask (without -T in docker compose exec), or add --yes to write over these rules.',
    );
    return false;
  }
  const readline = createInterface({ input: stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await readline.question('Write over them? [y/N] ')).trim());
  } finally {
    readline.close();
  }
}
