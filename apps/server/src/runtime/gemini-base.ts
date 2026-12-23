// The Gemini CLI settings that every Madison needs, self-hosted (gemini-config.ts) and in the cloud's sandbox (infra/worker/src/cli.ts).
// One place, with no import, so that the two cannot differ: without `security`, the CLI (0.74.1) ends with "Invalid auth method selected"
// or refuses to run in a folder that it does not trust, before it calls the model.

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
}
