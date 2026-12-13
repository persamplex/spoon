// Only the service worker loads the private, device-specific package configuration.
async function loadDeviceConfig() {
  try {
    const response = await fetch(chrome.runtime.getURL("device-config.json"));
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

globalThis.loadDeviceConfig = loadDeviceConfig;
