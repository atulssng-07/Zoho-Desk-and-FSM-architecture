import type { Config } from '../config.js';

export function runoStatus(settings: Config['runo']) {
  const state = !settings.enabled ? 'disabled' : !settings.apiKey ? 'unconfigured' : 'awaiting_provider_verification';
  // No live transport is wired; never claim a successful connection from configuration alone.
  return { state, configured: !!settings.apiKey, connected: false, automaticSync: false, lastVerifiedAt: null };
}
