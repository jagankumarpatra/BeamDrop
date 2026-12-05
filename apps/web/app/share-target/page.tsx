const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';

export default function ShareTargetFallback() {
  return <main style={{ padding: 32, fontFamily: 'system-ui', color: '#edf3fa', background: '#0a0d12', minHeight: '100vh' }}><h1>Opening BeamDrop…</h1><p>If this page stays open, launch BeamDrop from your home screen and choose the shared file there.</p><a href={`${basePath}/`} style={{ color: '#a7f3d0' }}>Open BeamDrop</a></main>;
}
