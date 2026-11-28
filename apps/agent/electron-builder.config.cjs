// Desktop app packaging (electron-builder). Signing is driven entirely by secrets in the release workflow:
//   macOS:   CSC_LINK + CSC_KEY_PASSWORD (Developer ID Application), APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER (notarization)
//   Windows: WIN_CSC_LINK + WIN_CSC_KEY_PASSWORD (code-signing certificate)
// Without them the build still works but is unsigned: file names end in "-unsigned", auto-update is off in that
// build, and the release notes say so. Never commit certificates or keys.
const env = process.env;
const macSigned = Boolean(env.CSC_LINK && env.CSC_KEY_PASSWORD);
const macNotarize = macSigned && Boolean(env.APPLE_API_KEY && env.APPLE_API_KEY_ID && env.APPLE_API_ISSUER);
const winSigned = Boolean(env.WIN_CSC_LINK && env.WIN_CSC_KEY_PASSWORD);
const platform = env.HRMS_BUILD_PLATFORM ?? process.platform; // darwin | win32 | linux
const signed = platform === 'darwin' ? macNotarize : platform === 'win32' ? winSigned : false;
const suffix = signed ? '' : '-unsigned';

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'com.workforcehrms.agent',
  productName: 'Workforce HRMS',
  copyright: 'Copyright © Workforce HRMS',
  directories: { output: 'dist', buildResources: 'build' },
  // Only the app's own code goes in; tests, sources maps and dev files stay out.
  files: ['package.json', 'src/**/*', '!**/*.test.js', '!test/**'],
  asar: true,
  // sharp's native addon and libvips must be real files on disk to load.
  asarUnpack: ['node_modules/sharp/**/*', 'node_modules/@img/**/*'],
  // Read at runtime: auto-update runs only in signed builds.
  extraMetadata: { hrmsBuild: { signed, channel: env.HRMS_RELEASE_CHANNEL ?? 'stable' } },
  artifactName: `\${productName}-\${version}-\${os}-\${arch}${suffix}.\${ext}`,
  // Electron fuses, flipped at package time: the app cannot be turned into a general Node runtime, must load from
  // its own checked archive, and keeps cookies encrypted.
  electronFuses: {
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    loadBrowserProcessSpecificV8Snapshot: false,
    grantFileProtocolExtraPrivileges: false,
  },
  mac: {
    category: 'public.app-category.business',
    target: [
      { target: 'dmg', arch: ['arm64', 'x64'] },
      { target: 'zip', arch: ['arm64', 'x64'] },
    ],
    hardenedRuntime: true,
    gatekeeperAssess: false,
    // No camera, microphone, contacts, location or Apple Events entitlements: the app never uses them.
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    identity: macSigned ? undefined : null, // null = do not sign
    notarize: macNotarize,
    extendInfo: {
      LSUIElement: false,
      NSScreenCaptureUsageDescription:
        'Only when your company has turned on screen monitoring, told you about it, and you are in a work session.',
    },
  },
  win: {
    target: [{ target: 'nsis', arch: ['x64', 'arm64'] }],
    signtoolOptions: winSigned ? { publisherName: env.WIN_PUBLISHER_NAME || undefined } : undefined,
    verifyUpdateCodeSignature: winSigned,
  },
  nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true },
  linux: {
    target: ['AppImage', 'deb'],
    category: 'Office',
    maintainer: 'Workforce HRMS',
    executableName: 'workforce-hrms',
  },
  // Update feed: GitHub releases of this repository (drafts are not served until published).
  publish: [
    {
      provider: 'github',
      owner: env.HRMS_RELEASE_OWNER ?? 'akshay-bisht-dev',
      repo: env.HRMS_RELEASE_REPO ?? 'hrms',
      releaseType: 'draft',
    },
  ],
};
