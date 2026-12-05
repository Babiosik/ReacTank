import { SettingsStore } from '@tanks/shared';
import { legacySettings, localSettingsStorage } from './storage';

/**
 * The game's settings (stage 6c): graphics, sound, interface, controls.
 * Local storage always; app/account.ts adopts the account copy on login and
 * sends every change back while signed in.
 */
export const settings = new SettingsStore(localSettingsStorage, legacySettings);
