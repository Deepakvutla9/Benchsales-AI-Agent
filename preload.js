// Injected into every BrowserView before page scripts run.
// Removes all Electron/automation fingerprints so sites see a normal Chrome user.

(function patchNavigator() {
  // 1. Remove the webdriver flag — the #1 bot detection check
  Object.defineProperty(navigator, 'webdriver', { get: () => undefined });

  // 2. Realistic platform and language
  Object.defineProperty(navigator, 'platform', { get: () => 'Win32' });
  Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
  Object.defineProperty(navigator, 'language', { get: () => 'en-US' });

  // 3. Realistic hardware profile
  Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 8 });
  Object.defineProperty(navigator, 'deviceMemory', { get: () => 8 });

  // 4. Remove Electron-specific entries from plugins list
  Object.defineProperty(navigator, 'plugins', {
    get: () => {
      const fakePlugins = [
        { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer' },
        { name: 'Chrome PDF Viewer', filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai' },
        { name: 'Native Client', filename: 'internal-nacl-plugin' },
      ];
      return Object.assign(fakePlugins, { length: fakePlugins.length });
    },
  });

  // 5. Spoof permissions API so it doesn't reveal headless/automated context
  const originalQuery = window.navigator.permissions?.query?.bind(navigator.permissions);
  if (originalQuery) {
    navigator.permissions.query = (parameters) =>
      parameters.name === 'notifications'
        ? Promise.resolve({ state: Notification.permission })
        : originalQuery(parameters);
  }

  // 6. Remove chrome.runtime automation markers while keeping chrome object intact
  if (window.chrome) {
    const originalChrome = window.chrome;
    window.chrome = {
      ...originalChrome,
      runtime: {
        ...(originalChrome.runtime || {}),
        // Sites check for this to detect extensions/automation
        PlatformOs: undefined,
      },
    };
  }
})();
