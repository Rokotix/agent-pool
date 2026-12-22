// electron-builder settings for the desktop app. See README "Desktop app" and "Releasing".
//
// AP_UPDATE_URL: the folder where releases are uploaded (for example https://example.com/agent-pool/).
// Builds made without it work, but never look for updates.

const updateUrl = process.env.AP_UPDATE_URL;

module.exports = {
  appId: 'com.agentpool.desktop',
  productName: 'Agent Pool',
  artifactName: '${productName}-${version}-${os}-${arch}.${ext}',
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
  publish: updateUrl ? [{ provider: 'generic', url: updateUrl }] : null,
  mac: {
    target: [{ target: 'dmg', arch: ['arm64', 'x64'] }, { target: 'zip', arch: ['arm64', 'x64'] }],
    category: 'public.app-category.developer-tools',
    icon: 'build/icon.png',
    // Not signed with a Developer ID: sign ad hoc so Apple silicon runs it at all.
    identity: '-',
    hardenedRuntime: false,
  },
  dmg: { title: 'Agent Pool ${version}' },
  win: { target: [{ target: 'nsis', arch: ['x64', 'arm64'] }], icon: 'build/icon.png' },
  nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true, deleteAppDataOnUninstall: false },
  linux: {
    target: [{ target: 'AppImage', arch: ['x64'] }, { target: 'deb', arch: ['x64'] }],
    category: 'Development',
    icon: 'build/icon.png',
    maintainer: 'Agent Pool',
  },
};
