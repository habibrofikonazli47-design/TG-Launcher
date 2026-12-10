"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import "./verify-email.css";

export default function VerifyEmailSuccessPage() {
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); }, []);

  return (
    <main className="verify-page">
      <div className="verify-orb verify-orb-one" />
      <div className="verify-orb verify-orb-two" />
      <section className="verify-card">
        <div className="verify-brand">
          <span className="verify-logo">TG</span>
          <span>TG <b>LAUNCHER</b></span>
        </div>
        <div className={ready ? "verify-check verify-check-ready" : "verify-check"}>
          <svg viewBox="0 0 64 64" aria-hidden="true"><path d="M17 33.5 27 43l21-23" /></svg>
        </div>
        <p className="verify-eyebrow">ACCOUNT SECURITY · EMAIL CONFIRMATION</p>
        <h1>Email berhasil<br /><span>diverifikasi.</span></h1>
        <p className="verify-description">
          Mantap! Alamat email kamu sudah terkonfirmasi. Akun TG Launcher
          sekarang siap digunakan. Silakan kembali ke aplikasi dan masuk
          menggunakan akunmu.
        </p>
        <div className="verify-info">
          <span className="verify-info-icon">✦</span>
          <div>
            <b>Akun kamu lebih aman</b>
            <small>Verifikasi membantu melindungi komunitas TG Launcher dari akun palsu dan bot.</small>
          </div>
        </div>
        <Link className="verify-button" href="https://tg-launcher-website.vercel.app">
          KEMBALI KE WEBSITE TG LAUNCHER <span>↗</span>
        </Link>
        <p className="verify-footer">PLAY. EXPLORE. CREATE. <span>© TG LAUNCHER</span></p>
      </section>
    </main>
  );
}
