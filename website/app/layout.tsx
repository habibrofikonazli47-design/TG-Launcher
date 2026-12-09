import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'TG Launcher — Minecraft, tanpa batas',
  description: 'Launcher Minecraft Android dengan kontrol lengkap, performa, mod, dan fitur Premium. Klaim kode Premium TG Launcher di sini.',
  applicationName: 'TG Launcher',
  openGraph: { title: 'TG Launcher', description: 'Your Minecraft. Your way.', type: 'website' },
};
export const viewport: Viewport = { themeColor: '#080d18', width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="id"><body>{children}</body></html>;
}
