import { NextRequest, NextResponse } from 'next/server';
import { getAppSettings, setAppSetting, appendAdminAuditLog } from '@/lib/firestore-repository';
import { getCookieName, verifySession } from '@/lib/server';
import { encryptLiveKitSecret } from '@/lib/livekit-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const defaults: Record<string, any> = {
  general:{maintenanceMode:false,maintenanceMessage:'TG Launcher sedang dalam pemeliharaan.',minimumAppVersion:'1.0.0',forceUpdate:false,allowRegistration:true,defaultPlan:'free',supportUrl:'',websiteUrl:'',premiumPurchaseUrl:'',premiumMonthlyPurchaseUrl:'',premiumYearlyPurchaseUrl:'',premiumLifetimePurchaseUrl:''},
  game:{minecraftReleaseEnabled:true,minecraftSnapshotEnabled:true,showOldVersions:true,defaultMemoryMb:2048,maxMemoryMb:8192,downloadMirror:'official',allowCustomInstances:true},
  runtimes:{java8Enabled:true,java17Enabled:true,java21Enabled:true,java25Enabled:true,autoSelectJava:true,preferredRuntime:'auto',runtimeMirror:'official'},
  mods:{modrinthEnabled:true,curseforgeEnabled:true,fabricEnabled:true,forgeEnabled:true,quiltEnabled:true,neoForgeEnabled:true,allowManualImport:true},
  renderer:{virglEnabled:true,gl4esEnabled:true,mesaEnabled:true,zinkEnabled:true,defaultRenderer:'auto',experimentalRenderers:false},
  recorder:{screenRecordingEnabled:true},
  ai:{assistantEnabled:true,crashAnalyzerEnabled:true,freeDailyQuota:5,premiumDailyQuota:-1,model:'default',maxTokens:2048,customApiKeyAllowed:true},
  accounts:{offlineLoginEnabled:true,microsoftLoginEnabled:true,elybyLoginEnabled:true,registrationEnabled:true,otpEnabled:false,otpRequireEmailVerification:false,otpExpiryMinutes:5,otpCooldownSeconds:60,otpMaxAttempts:5,otpMaxPerHour:5},
  social:{friendsEnabled:true,communityEnabled:true,storiesEnabled:true,voiceEnabled:true,worldInvitesEnabled:false,livekitEnabled:false,uploadsEnabled:true,maximumUploadMb:20,livekitServerUrl:'',livekitApiKey:'',livekitApiKeyConfigured:false,livekitApiSecret:'',livekitApiSecretConfigured:false},
  updates:{releaseEnabled:false,autoUpdateCheck:true,stableChannel:true,betaChannel:false,forceUpdate:false,minimumSupportedVersion:'1.0.0',releaseNotes:''},
  security:{apiKeyRequired:true,rateLimitPerMinute:60,blockRootedDevices:false,sessionHours:8,allowUnknownClients:false},
  appearance:{backgroundImageUrl:'',backgroundOverlayAlpha:65,announcementEnabled:false,announcementTitle:'',announcementContent:'',announcementImageUrl:'',announcementLinkUrl:'',announcementTarget:'all',bannerEnabled:true,bannerImageUrl:'',bannerLinkUrl:''},
};

function unauthorized(req: NextRequest) {
  return !verifySession(req.cookies.get(getCookieName())?.value);
}

export async function GET(req: NextRequest) {
  if (unauthorized(req)) return NextResponse.json({ error:'Unauthorized' }, { status:401 });
  try {
    const stored = await getAppSettings(Object.keys(defaults));
    const settings: Record<string, any> = { ...defaults };
    for (const [key, fallback] of Object.entries(defaults)) {
      const value = stored[key];
      settings[key] = value && typeof value === 'object' ? { ...fallback, ...value } : { ...fallback };
    }
    const social = settings.social || {};
    const encryptedSecret = typeof social.livekitApiSecretEncrypted === 'string' ? social.livekitApiSecretEncrypted : '';
    const encryptedKey = typeof social.livekitApiKeyEncrypted === 'string' ? social.livekitApiKeyEncrypted : '';
    settings.social = {
      ...social,
      livekitApiKey: '',
      livekitApiKeyConfigured: Boolean(encryptedKey),
      livekitApiSecret: '',
      livekitApiSecretConfigured: Boolean(encryptedSecret),
    };
    delete settings.social.livekitApiSecretEncrypted;
    delete settings.social.livekitApiKeyEncrypted;
    return NextResponse.json({ settings, defaults }, { headers:{ 'Cache-Control':'no-store' } });
  } catch (error) {
    console.error('[admin/settings/firestore-get]', error);
    return NextResponse.json({ error:'Pengaturan Firestore tidak dapat dimuat.' }, { status:503 });
  }
}

export async function PUT(req: NextRequest) {
  if (unauthorized(req)) return NextResponse.json({ error:'Unauthorized' }, { status:401 });
  try {
    const body = await req.json();
    const category = String(body.category || '');
    const value = body.value;
    if (!Object.prototype.hasOwnProperty.call(defaults, category) || !value || typeof value !== 'object' || Array.isArray(value)) {
      return NextResponse.json({ error:'Kategori atau konfigurasi tidak valid.' }, { status:400 });
    }
    const clean: Record<string, any> = {};
    for (const key of Object.keys(defaults[category])) {
      if (key.endsWith('Configured')) continue;
      if (category === 'social' && (key === 'livekitApiSecret' || key === 'livekitApiKey')) continue;
      if (Object.prototype.hasOwnProperty.call(value, key)) clean[key] = value[key];
    }
    if (category === 'accounts') {
      const otpEnabled = clean.otpEnabled === true;
      const requireVerification = clean.otpRequireEmailVerification === true;
      if (otpEnabled && (!process.env.RESEND_API_KEY || !process.env.OTP_FROM_EMAIL)) {
        return NextResponse.json({ error:'OTP belum dapat diaktifkan. Tambahkan RESEND_API_KEY dan OTP_FROM_EMAIL di Vercel terlebih dahulu.' },{ status:400 });
      }
      clean.otpEnabled = otpEnabled;
      clean.otpRequireEmailVerification = otpEnabled && requireVerification;
    }
    if (category === 'general') {
      for (const key of ['premiumPurchaseUrl','premiumMonthlyPurchaseUrl','premiumYearlyPurchaseUrl','premiumLifetimePurchaseUrl']) {
        const url = String(clean[key] ?? '').trim();
        if (url) {
          try { const parsed = new URL(url); if (parsed.protocol !== 'https:') throw new Error(); }
          catch { return NextResponse.json({ error:'Link pembelian harus berupa URL HTTPS yang valid ('+key+').' }, { status:400 }); }
        }
      }
    }
    if (category === 'appearance') {
      for (const key of ['backgroundImageUrl','announcementImageUrl','announcementLinkUrl']) {
        const url = String(clean[key] ?? '').trim();
        if (url) {
          try { const parsed = new URL(url); if (parsed.protocol !== 'https:') throw new Error(); }
          catch { return NextResponse.json({ error:'URL tampilan harus berupa HTTPS yang valid ('+key+').' }, { status:400 }); }
        }
        clean[key] = url;
      }
      const target = String(clean.announcementTarget || 'all').trim().toLowerCase();
      if (!['all','android','windows'].includes(target)) return NextResponse.json({ error:'Target pengumuman tidak valid.' }, { status:400 });
      clean.announcementTarget = target;
      clean.announcementTitle = String(clean.announcementTitle || '').slice(0,120);
      clean.announcementContent = String(clean.announcementContent || '').slice(0,5000);
    }
    if (category === 'social') {
      const previous = await getAppSettings(['social']);
      const previousSocial = previous.social || {};
      const secret = typeof value.livekitApiSecret === 'string' ? value.livekitApiSecret.trim() : '';
      const apiKey = typeof value.livekitApiKey === 'string' ? value.livekitApiKey.trim() : '';
      const serverUrl = String(clean.livekitServerUrl || '').trim();
      if (serverUrl && !serverUrl.startsWith('wss://')) return NextResponse.json({ error:'LiveKit Server URL harus menggunakan wss://.' }, { status:400 });
      clean.livekitApiSecretEncrypted = secret ? encryptLiveKitSecret(secret) : previousSocial.livekitApiSecretEncrypted || '';
      clean.livekitApiKeyEncrypted = apiKey ? encryptLiveKitSecret(apiKey) : previousSocial.livekitApiKeyEncrypted || '';
    }
    await setAppSetting(category, clean, 'admin');
    await appendAdminAuditLog('admin','settings.update',{ category, fields:Object.keys(clean) });
    const responseValue = { ...clean };
    delete responseValue.livekitApiSecretEncrypted;
    delete responseValue.livekitApiKeyEncrypted;
    return NextResponse.json({ success:true, message:'Pengaturan '+category+' berhasil disimpan.', value:responseValue });
  } catch (error) {
    console.error('[admin/settings/firestore-put]', error);
    return NextResponse.json({ error:'Pengaturan gagal disimpan ke Firestore.' }, { status:503 });
  }
}
