// The Gemini CLI settings that every Madison needs, self-hosted (gemini-config.ts) and in the cloud's sandbox (infra/worker/src/cli.ts).
// One place, with no import, so that the two cannot differ: without `security`, the CLI (0.74.1) ends with "Invalid auth method selected"
// or refuses to run in a folder that it does not trust, before it calls the model.

/** The model when nobody chose one. Named in each run: the CLI's own choice can be a Pro model, which a key of the free tier cannot use. */
export const GEMINI_DEFAULT_MODEL = 'gemini-3.8-flash'

/**
 * When nobody chose a model and Google is busy with the first one, the hosted Madison goes on with this one for the message. It costs less, by
 * Google's price list (https://ai.google.dev/gemini-api/docs/pricing), and a key of the free tier can use it.
 */
export const GEMINI_SECOND_MODEL = 'gemini-3.5-flash-lite'

/** The two, as Google writes them. A key has a limit of a day for each: when one is used up, the hosted chat offers the other. */
export const GEMINI_MODEL_NAMES: Readonly<Record<string, string>> = {
  [GEMINI_DEFAULT_MODEL]: 'Gemini 3.8 Flash',
  [GEMINI_SECOND_MODEL]: 'Gemini 3.5 Flash-Lite',
}

export const GEMINI_BASE_SETTINGS = {
  security: {
    auth: { selectedType: 'gemini-api-key' },
    folderTrust: { enabled: false },
  },
  privacy: { usageStatisticsEnabled: false },
  telemetry: { enabled: false, logPrompts: false },
  general: {
    enableAutoUpdate: false,
    enableAutoUpdateNotification: false,
    checkpointing: { enabled: false },
    plan: { enabled: false },
    topicUpdateNarration: false,
    sessionRetention: { enabled: false },
  },
  advanced: { autoConfigureMemory: false },
  experimental: { enableAgents: false, autoMemory: false },
  // No folder tree for the model, no scan of the working folder, and no GEMINI.md search above it.
  context: {
    includeDirectoryTree: false,
    discoveryMaxDirs: 0,
    memoryBoundaryMarkers: [],
    loadMemoryFromIncludeDirectories: false,
  },
  hooksConfig: { enabled: false },
  // The CLI's second look at a loop is the one call of its own that goes to a Pro model.
  modelConfigs: { customAliases: { 'loop-detection-double-check': { extends: 'base', modelConfig: { model: GEMINI_DEFAULT_MODEL } } } },
}
