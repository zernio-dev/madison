/**
 * The log sender: a Worker of its own that gets a copy of the logs of the three Workers after each of their runs (`tail_consumers`), and
 * sends the lines that matter to the log destination. The other Workers do not know it, and none waits for it. Off by default: the deploy
 * makes it only when a destination is set (.github/workflows/cloud-deploy.yml, infra/README.md › Logs).
 */
import { lineReader, type SentLine } from './lines.ts';
import { type Destination, sendLines } from './send.ts';
import words from './words.generated.json';

const read = lineReader(words);

export default {
  async tail(items, env) {
    // One by one: a run that is not read does not hold back the lines of the others.
    const lines = items.flatMap((item): SentLine[] => {
      try {
        return read([item]);
      } catch (error) {
        console.error(`Lines were not read: ${error instanceof Error ? error.name : 'unknown'}`);
        return [];
      }
    });
    await sendLines(lines, env);
  },
} satisfies ExportedHandler<Destination>;
