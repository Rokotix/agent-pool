// electron-builder settings for the desktop app. See README "Desktop app" and "Releasing".
//
// Updates come from the latest GitHub release of this repo (the Release workflow publishes there).
// AP_UPDATE_URL points a build at another folder instead, for example https://example.com/agent-pool/.

const updateUrl = process.env.AP_UPDATE_URL || 'https://github.com/Rokotix/agent-pool/releases/latest/download/';

module.exports = {
  appId: 'com.agentpool.desktop',
  productName: 'Agent Pool',
  // No spaces: GitHub renames release files that have them, which would break the links in latest*.yml.
  artifactName: 'Agent-Pool-${version}-${os}-${arch}.${ext}',
  directories: { output: 'dist', buildResources: 'build' },
  files: [
    'package.json',
    'src/**',
    'engine/**',
    'assets/logo.svg',
    'build/icon.png',
    '!**/*.md',
    'engine/LICENSE',
  ],
  // The server and the engine run from plain files (the engine is spawned by path, node-pty loads a
  // native module), so the app is not packed into an asar archive.
  asar: false,
  // node-pty ships N-API prebuilds for macOS and Windows, which work under Electron as they are. Linux
  // has none: build on Linux, where `npm ci` compiles it.
  npmRebuild: false,
  publish: [{ provider: 'generic', url: updateUrl }],
  mac: {
    target: [{ target: 'dmg', arch: ['arm64', 'x64'] }, { target: 'zip', arch: ['arm64', 'x64'] }],
    category: 'public.app-category.developer-tools',
    icon: 'build/icon.png',
    // Not signed with a Developer ID: sign ad hoc so Apple silicon runs it at all.
    identity: '-',
    hardenedRuntime: false,
  },
  // The window shows where to drag the app and how to get past the "could not verify" prompt once.
  dmg: {
    title: 'Agent Pool ${version}',
    background: 'build/background.png',
    window: { width: 540, height: 400 },
    iconSize: 96,
    contents: [
      { x: 140, y: 180, type: 'file' },
      { x: 400, y: 180, type: 'link', path: '/Applications' },
    ],
  },
  win: { target: [{ target: 'nsis', arch: ['x64'] }], icon: 'build/icon.png' },
  nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true, deleteAppDataOnUninstall: false },
  linux: {
    target: [{ target: 'AppImage', arch: ['x64'] }, { target: 'deb', arch: ['x64'] }],
    category: 'Development',
    icon: 'build/icon.png',
    maintainer: 'Agent Pool',
  },
};
