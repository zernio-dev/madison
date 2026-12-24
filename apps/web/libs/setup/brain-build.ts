const NOBODY_ANSWERS =
  'Nobody answers questions in this run: follow "From the set-up" in the skill, with a deep research of the brand on the web.';

/** The message that starts the company-brain skill for the set-up: the skill's own section says what changes when nobody answers. */
export function brainBuildMessage({ brand, website }: { brand?: string; website: string }): string {
  const about = brand ? `the brand is "${brand}" and its website is ${website}` : `the website of the brand is ${website}`;
  return [`/company-brain ${website}`, '', `From the set-up: ${about}. ${NOBODY_ANSWERS}`].join('\n');
}

/** The message that has the same chat go on with a build that failed. `website`: null when Madison did not keep it; the chat has it. */
export function brainAgainMessage({ website }: { website: string | null }): string {
  return [
    `/company-brain ${website ?? ''}`.trimEnd(),
    '',
    `From the set-up: the build of this brain stopped before its end. Go on where it stopped, with the same brand and website. Keep the files that you wrote, and write the ones that are missing. ${NOBODY_ANSWERS}`,
  ].join('\n');
}
