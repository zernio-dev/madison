/** words.generated.json: scripts/cloud/log-words.mjs makes it before a deploy, and git ignores it. */
declare module '*.generated.json' {
  const words: { texts: string[][]; names: string[]; routes: string[] };
  export default words;
}
