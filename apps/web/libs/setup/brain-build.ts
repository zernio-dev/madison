/** The message that starts the company-brain skill for the set-up: the skill's own section says what changes when nobody answers. */
export function brainBuildMessage({ brand, website }: { brand: string; website: string }): string {
  return [
    `/company-brain ${website}`,
    '',
    `From the set-up: the brand is "${brand}" and its website is ${website}. Nobody answers questions in this run: follow "From the set-up" in the skill, with a deep research of the brand on the web.`,
  ].join('\n');
}
