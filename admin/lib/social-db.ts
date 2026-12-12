import { getAppSetting } from '@/lib/firestore-repository';

export async function isSocialFeatureEnabled(
  feature: 'friendsEnabled' | 'voiceEnabled' | 'livekitEnabled' | 'uploadsEnabled' | 'worldInvitesEnabled' | 'communityEnabled' | 'storiesEnabled',
  fallback = true,
) {
  try {
    const settings = await getAppSetting<Record<string, unknown>>('social', {});
    return typeof settings[feature] === 'boolean' ? settings[feature] as boolean : fallback;
  } catch (error) {
    console.error('[tg-social-firestore-settings]', error);
    return false;
  }
}
