'use client';

import { FormEvent, useEffect, useState } from 'react';

const defaultDownloadUrl = 'https://github.com/habibrofikonazli47-design/TG-Launcher/releases/download/tg-launcher-preview-pr30-run347/TG-Launcher-v1.1.7-tg427.apk';

export default function Home() {
  const [downloadUrl, setDownloadUrl] = useState(defaultDownloadUrl);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string; detail?: string } | null>(null);

  useEffect(() => {
    fetch('/api/site-config', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(data => {
      if (typeof data?.downloadUrl === 'string' && data.downloadUrl.startsWith('https://')) setDownloadUrl(data.downloadUrl);
    }).catch(() => {});
  }, []);

  async function redeem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setResult(null);
    try {
      const response = await fetch('/api/redeem', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, code }), cache: 'no-store',
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Kode gagal diklaim.');
      const expiry = data.expiresAt === 'lifetime' ? 'Premium Lifetime' : 'Premium sampai ' + new Date(data.expiresAt).toLocaleString('id-ID', { dateStyle: 'long', timeStyle: 'short' });
      setResult({ ok: true, message: data.message, detail: expiry + ' · Maksimal ' + data.maxDevices + ' perangkat' });
      setCode('');
    } catch (error) {
      setResult({ ok: false, message: error instanceof Error ? error.message : 'Terjadi kesalahan.' });
    } finally { setBusy(false); }
  }

  return (
    <main>
      <nav className="nav wrap">
        <a className="brand" href="#"><span className="brand-mark">TG</span><span>TG <b>LAUNCHER</b></span></a>
        <div className="nav-links"><a href="#features">Fitur</a><a href="#premium">Premium</a><a href="#redeem">Redeem Code</a></div>
        <a className="nav-cta" href={downloadUrl}>Download <span>↗</span></a>
      </nav>

      <section className="hero wrap">
        <div className="hero-copy">
          <div className="eyebrow"><i /> BUILT FOR ANDROID MINECRAFT</div>
          <h1>Your Minecraft.<br /><span>Your way.</span></h1>
          <p className="hero-lead">Satu launcher untuk pengalaman Minecraft Android yang lebih bebas. Kelola versi, mod, renderer, dan dunia bermainmu dari satu tempat.</p>
          <div className="hero-actions"><a className="primary" href={downloadUrl}>Download TG Launcher <span>↓</span></a><a className="secondary" href="#redeem">Punya kode Premium?</a></div>
          <div className="hero-meta"><span><i className="dot blue" /> Android</span><span><i className="dot green" /> Free to start</span><span><i className="dot violet" /> Premium ready</span></div>
        </div>
        <div className="hero-art" aria-label="TG Launcher futuristic dashboard preview">
          <div className="orb orb-one" /><div className="orb orb-two" />
          <div className="device-frame"><div className="device-top"><span>◈ TG LAUNCHER</span><span>● ● ●</span></div><div className="device-banner"><small>YOUR NEXT ADVENTURE</small><strong>PLAY<br />WITHOUT<br /><em>LIMITS.</em></strong><span className="banner-chip">MINECRAFT READY</span></div><div className="device-stats"><div><small>STATUS</small><b>ONLINE</b></div><div><small>RENDERER</small><b>SMART AUTO</b></div><div><small>PROFILE</small><b>PREMIUM</b></div></div><div className="device-bottom"><span>◉ HOME</span><span>▦ MODS</span><span>⚙ SETTINGS</span></div></div>
          <div className="float-tag tag-a">✦ PERFORMANCE FIRST</div><div className="float-tag tag-b">TG / 01 — ANDROID</div>
        </div>
      </section>

      <section className="ticker"><div className="ticker-inner"><span>JAVA RUNTIMES</span><b>✳</b><span>MOD SUPPORT</span><b>✳</b><span>SMART RENDERING</span><b>✳</b><span>PLAYER SOCIAL</span><b>✳</b><span>PREMIUM FEATURES</span><b>✳</b><span>JAVA RUNTIMES</span></div></section>

      <section id="features" className="section wrap">
        <div className="section-head"><div><div className="eyebrow">ONE LAUNCHER. MORE POSSIBILITIES.</div><h2>Everything starts<br />with <span>your setup.</span></h2></div><p>Atur pengalaman bermain sesuai perangkat dan gaya bermainmu. Mulai gratis, lalu buka fitur tambahan saat kamu siap.</p></div>
        <div className="feature-grid">
          <article className="feature-card feature-large"><div className="feature-icon">▧</div><span className="card-index">01 / LIBRARY</span><h3>Versions<br />under control.</h3><p>Pilih versi Minecraft dari release hingga versi eksperimental yang didukung.</p><div className="version-pills"><span>1.21.x</span><span>FABRIC</span><span>FORGE</span><span>MORE</span></div></article>
          <article className="feature-card"><div className="feature-icon">⌘</div><span className="card-index">02 / MODS</span><h3>Make it yours.</h3><p>Kelola mod dan modloader untuk pengalaman yang lebih personal.</p><div className="mini-lines"><i /><i /><i /></div></article>
          <article className="feature-card"><div className="feature-icon">◉</div><span className="card-index">03 / GRAPHICS</span><h3>Find your<br />best frame.</h3><p>Opsi renderer untuk menyesuaikan kompatibilitas dan performa perangkat.</p><div className="meter"><i /><i /><i /><i /><i /><i /><i /><i /></div></article>
          <article className="feature-card feature-wide"><div><div className="feature-icon">✧</div><span className="card-index">04 / TG SOCIAL</span><h3>Play together.</h3><p>Temukan teman, lihat status, dan terhubung lewat fitur sosial TG Launcher yang tersedia.</p></div><div className="social-orbit"><span>PLAYER</span><i>✦</i><b>ONLINE</b></div></article>
        </div>
      </section>

      <section id="premium" className="premium-band"><div className="wrap premium-inner"><div><div className="eyebrow">LEVEL UP YOUR LAUNCHER</div><h2>More freedom.<br /><span>More Premium.</span></h2><p>Mulai dengan fitur Free. Buka pengalaman Premium saat kamu punya akses.</p><a className="secondary light" href="#redeem">Punya kode akses? Klaim di sini ↗</a></div><div className="premium-list"><div><span>01</span><b>Fitur Premium sesuai paket aktif</b><i>✦</i></div><div><span>02</span><b>Kontrol akses dari akun TG Launcher</b><i>✦</i></div><div><span>03</span><b>Aktivasi terhubung ke perangkatmu</b><i>✦</i></div></div></div></section>

      <section id="redeem" className="section redeem-section wrap">
        <div className="redeem-copy"><div className="eyebrow">GOT A PREMIUM CODE?</div><h2>Unlock your<br /><span>next level.</span></h2><p>Masukkan email akun yang terdaftar di TG Launcher dan kode redeem Premium kamu. Setelah berhasil, Premium langsung terhubung ke akunmu.</p><div className="redeem-note"><span>ⓘ</span><p>Belum punya akun? Daftar melalui aplikasi TG Launcher terlebih dahulu. Kode hanya dapat digunakan sesuai batas klaim dan perangkat yang ditetapkan admin.</p></div></div>
        <form className="redeem-card" onSubmit={redeem}>
          <div className="form-top"><div><small>TG LAUNCHER / ACCESS PORTAL</small><h3>Redeem Premium</h3></div><span className="secure-mark">✦ SECURE</span></div>
          <label htmlFor="email">Email akun TG Launcher</label><input id="email" type="email" autoComplete="email" placeholder="nama@email.com" value={email} onChange={e => setEmail(e.target.value)} required maxLength={254} />
          <label htmlFor="code">Premium redeem code</label><input id="code" type="text" autoComplete="off" placeholder="XXXX-XXXX-XXXX-XXXX" value={code} onChange={e => setCode(e.target.value.toUpperCase())} required minLength={16} maxLength={19} />
          <button className="primary redeem-button" type="submit" disabled={busy}>{busy ? 'Memeriksa kode...' : 'Klaim Premium'} <span>↗</span></button>
          {result && <div className={result.ok ? 'result success' : 'result error'} role="status"><b>{result.ok ? '✓ Berhasil' : 'Perlu diperiksa'}</b><p>{result.message}</p>{result.detail && <small>{result.detail}</small>}</div>}
          <p className="form-foot">Dengan melanjutkan, kamu menyetujui bahwa kode tunduk pada ketentuan aktivasi TG Launcher.</p>
        </form>
      </section>

      <footer className="footer"><div className="wrap footer-inner"><a className="brand" href="#"><span className="brand-mark">TG</span><span>TG <b>LAUNCHER</b></span></a><span>Built for players. Designed for freedom.</span><span>© {new Date().getFullYear()} TG Launcher</span></div></footer>
    </main>
  );
}
