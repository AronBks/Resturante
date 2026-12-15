export function backendOrigin(): string {
  if (typeof window === 'undefined') return 'http://localhost:3000';
  const configured = (window as Window & { __TUKUY_API_ORIGIN__?: string }).__TUKUY_API_ORIGIN__;
  if (configured) return configured.replace(/\/$/, '');
  return `http://${window.location.hostname || 'localhost'}:3000`;
}
