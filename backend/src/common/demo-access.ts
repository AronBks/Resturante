import { createHmac, timingSafeEqual } from 'crypto';
import { IncomingMessage } from 'http';

/** Protección compartida de la demostración, incluidas conexiones Socket.IO. */
export function demoCookieValue(): string {
  return createHmac('sha256', process.env.DEMO_ACCESS_PASSWORD || '').update('tukuypaj-demo-access-v1').digest('hex');
}

export function demoAccessAllowed(authorization?: string, cookie?: string): boolean {
  if (process.env.DEMO_MODE !== 'true') return true;
  const username = process.env.DEMO_ACCESS_USER || '';
  const password = process.env.DEMO_ACCESS_PASSWORD || '';
  if (!username || !password) return false;
  const cookieValue = cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith('tukuy_demo='))?.slice('tukuy_demo='.length);
  if (cookieValue) {
    const received = Buffer.from(cookieValue);
    const expected = Buffer.from(demoCookieValue());
    if (received.length === expected.length && timingSafeEqual(received, expected)) return true;
  }
  if (!authorization?.startsWith('Basic ')) return false;
  const received = Buffer.from(authorization.slice(6), 'base64');
  const expected = Buffer.from(`${username}:${password}`);
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export function allowDemoSocketRequest(req: IncomingMessage, callback: (error: string | null, allowed: boolean) => void): void {
  callback(null, demoAccessAllowed(req.headers.authorization, req.headers.cookie));
}
