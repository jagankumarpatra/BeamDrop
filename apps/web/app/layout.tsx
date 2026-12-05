import type { Metadata, Viewport } from 'next';
import './globals.css';
const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';
export const metadata: Metadata = { title: 'BeamDrop — Private file transfer', description: 'Send files and text directly between your devices. No cloud storage, no account needed.', manifest: `${basePath}/manifest.json` };
export const viewport: Viewport = { themeColor: '#090c10' };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
