import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { getAppSettings, getUserProfile, setUserProfile } from '@/lib/firestore-repository';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const FIREBASE_WEB_API_KEY = 'AIzaSyCU1iMsYt08mvp79Ix9Dyoww_nT_gn8doU';
const IDENTITY = 'https://identitytoolkit.googleapis.com/v1';
const SECURE_TOKEN = 'https://securetoken.googleapis.com/v1/token';

async function firebasePost(endpoint: string, body: Record<string, unknown>) {
  const response = await fetch(`${IDENTITY}/${endpoint}?key=${FIREBASE_WEB_API_KEY}`,{
    method:'POST',headers:{ 'Content-Type':'application/json' },
    body:JSON.stringify(body),cache:'no-store',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = String(data?.error?.message || 'AUTH_ERROR');
    const messages: Record<string,string> = {
      EMAIL_EXISTS:'Email sudah terdaftar.',
      INVALID_LOGIN_CREDENTIALS:'Email atau password salah.',
      EMAIL_NOT_FOUND:'Akun tidak ditemukan.',
      INVALID_PASSWORD:'Password salah.',
      USER_DISABLED:'Akun dinonaktifkan.',
      WEAK_PASSWORD:'Password terlalu lemah.',
      TOO_MANY_ATTEMPTS_TRY_LATER:'Terlalu banyak percobaan. Coba lagi nanti.',
    };
    throw new Error(messages[code] || code.replaceAll('_',' ').toLowerCase());
  }
  return data;
}

async function verifyToken(req: NextRequest) {
  const header = req.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;
  try {
    const data = await firebasePost('accounts:lookup',{ idToken:token });
    const user = data?.users?.[0];
    return user?.localId && user?.email ? {
      uid:String(user.localId),email:String(user.email).toLowerCase(),
      username:String(user.displayName || user.email.split('@')[0]),
      photoURL:String(user.photoUrl || ''),token,
    } : null;
  } catch { return null; }
}

async function ensureProfile(uid: string,email: string,displayName: string) {
  const { db } = firebaseAdminFirestore();
  let profile = await getUserProfile(uid);
  if (!profile) {
    const matching = await db.collection('users').where('email','==',email).limit(1).get();
    let migratedFromId = '';
    if (!matching.empty) {
      profile = { ...matching.docs[0].data(),uid,email };
      if (matching.docs[0].id !== uid) migratedFromId = matching.docs[0].id;
    } else {
      const settings = await getAppSettings(['general']);
      profile = {
        uid,email,displayName:displayName || email.split('@')[0],role:'user',
        plan:settings.general?.defaultPlan === 'premium' ? 'premium' : 'free',
        status:'active',expiresAt:null,featureOverrides:null,limitOverrides:{},
        licenseId:null,createdAt:new Date().toISOString(),
      };
    }
    await setUserProfile(uid,profile);
    if (migratedFromId) await db.collection('users').doc(migratedFromId).delete();
  } else {
    profile = {
      ...profile,email,
      displayName:profile.displayName || displayName || email.split('@')[0],
    };
    await setUserProfile(uid,profile);
  }
  return profile;
}

function activePlan(profile: any) {
  const expiry = profile?.expiresAt?.toDate ? profile.expiresAt.toDate() : profile?.expiresAt ? new Date(profile.expiresAt) : null;
  return profile?.plan === 'premium' && profile?.status === 'active' && (!expiry || expiry.getTime() > Date.now()) ? 'premium' : 'free';
}
function userResponse(profile: any,extra: Record<string,unknown> = {}) {
  const plan = activePlan(profile);
  const expiry = profile?.expiresAt?.toDate ? profile.expiresAt.toDate() : profile?.expiresAt ? new Date(profile.expiresAt) : null;
  return {
    success:true,isActivated:plan === 'premium',
    user:{
      uid:profile.uid,email:profile.email,
      username:profile.displayName || profile.email?.split('@')[0] || 'TG Player',
      photoURL:profile.photoURL || '',tier:plan,
      expiresAt:expiry && Number.isFinite(expiry.getTime()) ? expiry.toISOString() : null,
      activatedAt:profile.createdAt?.toDate ? profile.createdAt.toDate().getTime() : profile.createdAt ? new Date(profile.createdAt).getTime() : null,
    },
    ...extra,
  };
}

function emailDocId(email: string) {
  return createHash('sha256').update(email.toLowerCase()).digest('hex');
}
function otpHash(email: string,code: string) {
  const secret = process.env.OTP_HASH_SECRET || process.env.RESEND_API_KEY || 'tg-launcher-otp-fallback';
  return createHash('sha256').update(email + ':' + code + ':' + secret).digest('hex');
}
function constantTimeEqual(left: string,right: string) {
  const a = Buffer.from(left),b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a,b);
}
function toDate(value: any): Date | null {
  if (!value) return null;
  if (typeof value?.toDate === 'function') return value.toDate();
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function clientIp(req: NextRequest): string {
  const value = req.headers.get('x-real-ip')
    || req.headers.get('x-vercel-forwarded-for')
    || req.headers.get('x-forwarded-for')?.split(',')[0]
    || '';
  return value.trim().slice(0,128);
}

async function enforceIpRateLimit(
  db: ReturnType<typeof firebaseAdminFirestore>['db'],
  req: NextRequest,
  purpose: 'otp-send' | 'register',
  maximum: number,
): Promise<NextResponse | null> {
  const ip = clientIp(req);
  if (!ip) return null; // Vercel normally supplies x-real-ip; do not trust client-provided body fields.
  const now = Date.now();
  const id = createHash('sha256').update(purpose + ':' + ip).digest('hex');
  const ref = db.collection('authIpRateLimits').doc(id);
  return db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    const windowStart = toDate(snapshot.get('windowStart'))?.getTime() || 0;
    const count = windowStart && now - windowStart < 3_600_000
      ? Number(snapshot.get('requestCount') || 0)
      : 0;
    if (count >= maximum) {
      return NextResponse.json(
        { error:'Terlalu banyak permintaan dari jaringan ini. Coba lagi dalam satu jam.' },
        { status:429, headers:{ 'Retry-After':'3600' } },
      );
    }
    tx.set(ref, {
      windowStart: count ? new Date(windowStart) : new Date(now),
      requestCount: count + 1,
      lastSeenAt: new Date(now),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge:true });
    return null;
  });
}

export async function POST(req: NextRequest,context: { params: Promise<{ path:string[] }> }) {
  const path = (await context.params).path.join('/');
  try {
    const body = await req.json().catch(() => ({}));

    if (path === 'send-otp') {
      const email = String(body.email || '').trim().toLowerCase();
      const username = String(body.username || '').trim().slice(0,32);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error:'Alamat email tidak valid.' },{ status:400 });
      const settings = await getAppSettings(['accounts']);
      const cfg = settings.accounts || {};
      if (cfg.otpEnabled !== true) return NextResponse.json({ error:'Verifikasi OTP belum diaktifkan administrator.' },{ status:403 });
      const apiKey = process.env.RESEND_API_KEY;
      const from = process.env.OTP_FROM_EMAIL;
      if (!apiKey || !from) return NextResponse.json({ error:'Layanan email belum dikonfigurasi administrator.' },{ status:503 });
      const { db } = firebaseAdminFirestore();
      const ipLimit = await enforceIpRateLimit(db,req,'otp-send',10);
      if (ipLimit) return ipLimit;
      const id = emailDocId(email);
      const verificationRef = db.collection('emailOtpVerifications').doc(id);
      const rateRef = db.collection('emailOtpRateLimits').doc(id);
      const now = Date.now();
      const cooldown = Math.max(30,Number(cfg.otpCooldownSeconds) || 60) * 1000;
      const maxPerHour = Math.max(1,Number(cfg.otpMaxPerHour) || 5);
      let earlyResponse: NextResponse | null = null;
      await db.runTransaction(async (tx) => {
        const [verification,rate] = await Promise.all([tx.get(verificationRef),tx.get(rateRef)]);
        if (verification.exists && verification.get('verifiedAt')) {
          earlyResponse = NextResponse.json({ success:true,message:'Email sudah diverifikasi. Silakan lanjutkan pendaftaran.' });
          return;
        }
        const lastSentAt = toDate(rate.get('lastSentAt'))?.getTime() || 0;
        const windowStart = toDate(rate.get('windowStart'))?.getTime() || 0;
        const sentCount = windowStart && now-windowStart < 3_600_000 ? Number(rate.get('sentCount') || 0) : 0;
        if (lastSentAt && now-lastSentAt < cooldown) {
          earlyResponse = NextResponse.json({ error:'Tunggu sebelum meminta kode OTP berikutnya.' },{ status:429 });
          return;
        }
        if (sentCount >= maxPerHour) {
          earlyResponse = NextResponse.json({ error:'Batas pengiriman OTP per jam tercapai.' },{ status:429 });
          return;
        }
        tx.set(rateRef,{
          lastSentAt:new Date(now),
          windowStart:sentCount ? new Date(windowStart) : new Date(now),
          sentCount:sentCount+1,
          updatedAt:FieldValue.serverTimestamp(),
        },{ merge:true });
      });
      if (earlyResponse) return earlyResponse;
      const code = String(randomInt(0,1_000_000)).padStart(6,'0');
      const expiresMinutes = Math.max(1,Number(cfg.otpExpiryMinutes) || 5);
      await verificationRef.set({
        email,username,codeHash:otpHash(email,code),
        expiresAt:new Date(now+expiresMinutes*60_000),
        sentAt:new Date(now),attempts:0,verifiedAt:null,
        updatedAt:FieldValue.serverTimestamp(),schemaVersion:1,
      });
      const sent = await fetch('https://api.resend.com/emails',{
        method:'POST',
        headers:{ Authorization:'Bearer '+apiKey,'Content-Type':'application/json' },
        body:JSON.stringify({
          from,to:[email],subject:'Kode verifikasi TG Launcher',
          html:`<div style="font-family:Arial,sans-serif"><h2>Verifikasi email TG Launcher</h2><p>Kode OTP kamu:</p><div style="font-size:32px;font-weight:bold;letter-spacing:8px">${code}</div><p>Kode berlaku ${expiresMinutes} menit. Jangan bagikan kode ini kepada siapa pun.</p></div>`,
        }),
        cache:'no-store',
      });
      if (!sent.ok) {
        await verificationRef.delete();
        return NextResponse.json({ error:'Email OTP gagal dikirim. Periksa konfigurasi layanan email.' },{ status:502 });
      }
      return NextResponse.json({ success:true,message:'Kode OTP telah dikirim ke email.' });
    }

    if (path === 'verify-otp') {
      const email = String(body.email || '').trim().toLowerCase();
      const code = String(body.code || '').trim();
      if (!/^\d{6}$/.test(code)) return NextResponse.json({ error:'Masukkan kode OTP 6 digit.' },{ status:400 });
      const settings = await getAppSettings(['accounts']);
      const maxAttempts = Math.max(1,Number(settings.accounts?.otpMaxAttempts) || 5);
      const { db } = firebaseAdminFirestore();
      const ref = db.collection('emailOtpVerifications').doc(emailDocId(email));
      const outcome = await db.runTransaction(async (tx) => {
        const snapshot = await tx.get(ref);
        if (!snapshot.exists) return 'missing' as const;
        const data = snapshot.data() || {};
        if (data.verifiedAt) return 'verified' as const;
        const expiresAt = toDate(data.expiresAt);
        if (!expiresAt || expiresAt.getTime() < Date.now()) { tx.delete(ref); return 'expired' as const; }
        const attempts = Number(data.attempts || 0);
        if (attempts >= maxAttempts) { tx.delete(ref); return 'limited' as const; }
        if (!constantTimeEqual(otpHash(email,code),String(data.codeHash || ''))) {
          if (attempts+1 >= maxAttempts) { tx.delete(ref); return 'limited' as const; }
          tx.update(ref,{ attempts:attempts+1,updatedAt:FieldValue.serverTimestamp() });
          return 'invalid' as const;
        }
        tx.update(ref,{ verifiedAt:new Date(),updatedAt:FieldValue.serverTimestamp() });
        return 'verified' as const;
      });
      if (outcome !== 'verified') {
        const messages: Record<string,string> = {
          missing:'Kode OTP tidak tersedia atau sudah kedaluwarsa.',
          expired:'Kode OTP tidak tersedia atau sudah kedaluwarsa.',
          limited:'Batas percobaan OTP tercapai. Minta kode baru.',
          invalid:'Kode OTP salah.',
        };
        return NextResponse.json({ error:messages[outcome] || 'Kode OTP tidak valid.' },{ status:outcome === 'limited' ? 429 : 400 });
      }
      return NextResponse.json({ success:true,message:'Email berhasil diverifikasi. Silakan buat akun.' });
    }

    if (path === 'android/login') {
      const auth = await firebasePost('accounts:signInWithPassword',{
        email:String(body.email || '').trim().toLowerCase(),
        password:String(body.password || ''),returnSecureToken:true,
      });
      const profile = await ensureProfile(String(auth.localId),String(auth.email).toLowerCase(),String(auth.displayName || auth.email.split('@')[0]));
      if (profile.status === 'blocked') return NextResponse.json({ error:'Akun ini diblokir oleh administrator.' },{ status:403 });
      return NextResponse.json(userResponse(profile,{ idToken:auth.idToken,refreshToken:auth.refreshToken,message:'Login berhasil.' }));
    }

    if (path === 'android/register') {
      const policies = await getAppSettings(['general','accounts']);
      if (policies.general?.allowRegistration === false || policies.accounts?.registrationEnabled === false) {
        return NextResponse.json({ error:'Pendaftaran akun sedang dinonaktifkan oleh administrator.' },{ status:403 });
      }
      const email = String(body.email || '').trim().toLowerCase();
      if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) return NextResponse.json({ error:'Alamat email tidak valid.' },{ status:400 });
      const { db } = firebaseAdminFirestore();
      const ipLimit = await enforceIpRateLimit(db,req,'register',5);
      if (ipLimit) return ipLimit;
      const requireOtp = policies.accounts?.otpRequireEmailVerification === true;
      if (requireOtp) {
        const verification = await db.collection('emailOtpVerifications').doc(emailDocId(email)).get();
        const expiresAt = toDate(verification.get('expiresAt'));
        if (!verification.exists || !verification.get('verifiedAt') || !expiresAt || expiresAt.getTime() <= Date.now()) {
          return NextResponse.json({ error:'Verifikasi email OTP diperlukan sebelum membuat akun.' },{ status:403 });
        }
      }
      const auth = await firebasePost('accounts:signUp',{
        email,password:String(body.password || ''),returnSecureToken:true,
      });
      const displayName = String(body.username || auth.email.split('@')[0]).trim().slice(0,32);
      await firebasePost('accounts:update',{ idToken:auth.idToken,displayName,returnSecureToken:true });
      const profile = await ensureProfile(String(auth.localId),String(auth.email).toLowerCase(),displayName);
      if (requireOtp) {
        await db.collection('emailOtpVerifications').doc(emailDocId(email)).delete();
      }
      return NextResponse.json(userResponse(profile,{ idToken:auth.idToken,refreshToken:auth.refreshToken,message:'Registrasi berhasil.' }));
    }

    if (path === 'reset-password') {
      await firebasePost('accounts:sendOobCode',{ requestType:'PASSWORD_RESET',email:String(body.email || '').trim().toLowerCase() });
      return NextResponse.json({ success:true,message:'Link reset password telah dikirim ke email.' });
    }

    if (path === 'android/session-token') {
      const refreshToken = String(body.refreshToken || '');
      if (!refreshToken) return NextResponse.json({ error:'Refresh token diperlukan' },{ status:400 });
      const response = await fetch(`${SECURE_TOKEN}?key=${FIREBASE_WEB_API_KEY}`,{
        method:'POST',headers:{ 'Content-Type':'application/x-www-form-urlencoded' },
        body:new URLSearchParams({ grant_type:'refresh_token',refresh_token:refreshToken }),
        cache:'no-store',
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return NextResponse.json({ error:'Sesi kedaluwarsa. Silakan login kembali.' },{ status:401 });
      return NextResponse.json({ success:true,idToken:data.id_token,refreshToken:data.refresh_token });
    }

    if (path === 'android/activate') {
      return NextResponse.json({ error:'Gunakan endpoint aktivasi Premium terbaru dengan identitas perangkat.' },{ status:410 });
    }

    if (path === 'android/update-profile') {
      const identity = await verifyToken(req);
      if (!identity) return NextResponse.json({ error:'Sesi tidak valid' },{ status:401 });
      if (String(body.uid || '') !== identity.uid) return NextResponse.json({ error:'UID tidak cocok dengan sesi' },{ status:403 });
      const displayName = String(body.newUsername || identity.username).trim().slice(0,32);
      const photoURL = String(body.photoURL || identity.photoURL).trim().slice(0,2048);
      await firebasePost('accounts:update',{ idToken:identity.token,displayName,photoUrl:photoURL,returnSecureToken:true });
      const profile = await getUserProfile(identity.uid);
      if (profile) await setUserProfile(identity.uid,{ ...profile,displayName,photoURL });
      return NextResponse.json({ success:true,user:{ uid:identity.uid,username:displayName,photoURL } });
    }

    return NextResponse.json({ error:'Endpoint tidak ditemukan' },{ status:404 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Permintaan gagal';
    return NextResponse.json({ error:message },{ status:400 });
  }
}
