import {sessionTarget} from './sessions/session-site.js';

export function requestStudioAccess(origin,origins) {
  const grants=sessionTarget(origin).grants;
  return chrome.permissions.request(origins ? {...grants,origins} : grants);
}

export function enableCookieScope() {
  // Enables the browser's scope lookup API, not access to any host.
  return chrome.permissions.request({permissions:['cookies']});
}

export async function studioRequest(action, data = {}) {
  const result = await chrome.runtime.sendMessage({type:'spoon-studio',action,...data});
  if (!result?.ok) throw Error(result?.error || 'Studio is unavailable.');
  return result.value;
}
