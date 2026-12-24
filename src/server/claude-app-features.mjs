// What the Claude app leaves off in its mode for gateways, until its configuration turns it on.
//
// Everything else that mode offers is on when unset, so it is not listed. Left out on purpose: `modelPrefer1mContext`,
// which would hide the smaller context of every model, and settings that only restrict.
// The keys: https://claude.com/docs/third-party/claude-desktop/configuration.md

const FEATURES = {
  claudeAiImport: { enabled: true, exportEnabled: true },   // Settings, Import & export: an export of claude.ai, earlier sessions
  builtinBrowserEnabled: true,
  artifactsEnabled: true, artifactsDesignEnabled: true, artifactsSlidesEnabled: true, artifactsDesignSystemsEnabled: true,
  autoModeEnabled: true,                                    // unset, only Code offers it
  projectCoordinatorEnabled: true,
  iosSimulatorEnabled: true,                                // shown on a Mac with Xcode only
  isDesktopExtensionEnabled: true,                          // loads those that are installed already
};

/** Our entry with every feature in it. What the user set in the app's own window stays, also when it is off. */
export const withFeatures = (entry, connection) => ({ ...FEATURES, ...entry, ...connection });

/** Whether the entry is from before one of the features was added. */
export const lacksFeatures = entry => Object.keys(FEATURES).some(key => !(key in entry));
