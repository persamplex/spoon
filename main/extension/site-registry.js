export function normalizeSiteOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch {
    return null;
  }
}

function siteKey(origin) {
  if (!origin || normalizeSiteOrigin(origin) !== origin) throw new Error('Invalid origin');
  return 'spoon.site:' + origin;
}

export async function hasSite(origin) {
  const key = siteKey(origin);
  return (await chrome.storage.local.get(key))[key] === true;
}

export async function addSite(origin) {
  // A single key per normalized origin makes repeated additions idempotent.
  await chrome.storage.local.set({[siteKey(origin)]: true});
}
