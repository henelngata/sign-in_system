import crypto from 'node:crypto';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { get, type Officer } from './db';
import { safeEqual } from './hash.mjs';

/**
 * Two kinds of login, each in its own signed cookie:
 *  - admin:  clerks who manage officers and the register
 *  - viewer: directors (officers with can_view_board) who may see who is signed in.
 *            Short-lived, because directors may log in on a shared tablet.
 *  - kiosk:  an officer who just entered their PIN on the sign-in screen and is looking at
 *            their status. Lasts 2 minutes at most and ends as soon as they sign in or out.
 */
const KINDS = {
  admin: { cookie: 'reg_admin', maxAgeS: 8 * 60 * 60 },
  viewer: { cookie: 'reg_viewer', maxAgeS: 60 * 60 },
  kiosk: { cookie: 'reg_kiosk', maxAgeS: 2 * 60 },
} as const;
type Kind = keyof typeof KINDS;

export type Admin = { id: number; username: string };
export type Viewer = { id: number; full_name: string; title: string };

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s) {
    throw new Error(process.env.VERCEL === '1'
      ? 'SESSION_SECRET is not set. Add it in Vercel → Project → Settings → Environment Variables.'
      : 'SESSION_SECRET missing: start the app with "npm start" (server.mjs).');
  }
  return s;
}

// The kind is part of the signature, so an officer's viewer cookie can never pass as an admin cookie.
const sign = (kind: Kind | 'passkey', data: string) =>
  crypto.createHmac('sha256', secret()).update(`${kind}.${data}`).digest('base64url');

async function setSession(kind: Kind, id: number) {
  const { cookie, maxAgeS } = KINDS[kind];
  const payload = Buffer.from(JSON.stringify({ id, exp: Date.now() + maxAgeS * 1000 })).toString('base64url');
  (await cookies()).set(cookie, `${payload}.${sign(kind, payload)}`, {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.SECURE_COOKIES === 'true',
    path: '/',
    maxAge: maxAgeS,
  });
}

async function sessionId(kind: Kind): Promise<number | null> {
  const raw = (await cookies()).get(KINDS[kind].cookie)?.value;
  if (!raw) return null;
  const [payload, mac] = raw.split('.');
  if (!payload || !mac || !safeEqual(mac, sign(kind, payload))) return null;
  try {
    const { id, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return typeof id === 'number' && typeof exp === 'number' && exp > Date.now() ? id : null;
  } catch {
    return null;
  }
}

export const setAdminSession = (admin: Admin) => setSession('admin', admin.id);
export const setViewerSession = (officerId: number) => setSession('viewer', officerId);
export const setKioskSession = (officerId: number) => setSession('kiosk', officerId);
export const clearAdminSession = async () => (await cookies()).delete(KINDS.admin.cookie);
export const clearViewerSession = async () => (await cookies()).delete(KINDS.viewer.cookie);
export const clearKioskSession = async () => (await cookies()).delete(KINDS.kiosk.cookie);

// ---------------------------------------------------------------- Passkey challenges
//
// A passkey ceremony is two round trips: the server hands out a random one-time challenge, the
// phone signs it, and the server checks the signature. The challenge is kept in a short-lived
// signed cookie tied to the officer and purpose, and is deleted as soon as it is used.
const PASSKEY_COOKIE = 'reg_pk';
const PASSKEY_MAX_AGE_S = 3 * 60;
export type PasskeyPurpose = 'register' | 'sign';

export async function setPasskeyChallenge(purpose: PasskeyPurpose, officerId: number, challenge: string) {
  const payload = Buffer.from(JSON.stringify({ purpose, officerId, challenge, exp: Date.now() + PASSKEY_MAX_AGE_S * 1000 }))
    .toString('base64url');
  (await cookies()).set(PASSKEY_COOKIE, `${payload}.${sign('passkey', payload)}`, {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.SECURE_COOKIES === 'true',
    path: '/',
    maxAge: PASSKEY_MAX_AGE_S,
  });
}

/** Read and delete the pending challenge. Returns null unless it matches this purpose and officer. */
export async function takePasskeyChallenge(purpose: PasskeyPurpose, officerId: number): Promise<string | null> {
  const jar = await cookies();
  const raw = jar.get(PASSKEY_COOKIE)?.value;
  if (!raw) return null;
  jar.delete(PASSKEY_COOKIE);
  const [payload, mac] = raw.split('.');
  if (!payload || !mac || !safeEqual(mac, sign('passkey', payload))) return null;
  try {
    const c = JSON.parse(Buffer.from(payload, 'base64url').toString());
    const ok = c.purpose === purpose && c.officerId === officerId && typeof c.challenge === 'string' && c.exp > Date.now();
    return ok ? c.challenge : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- Device id
//
// A random id per browser, kept for years. Not a secret and not proof on its own (clearing site
// data makes a new one), but it lets the register refuse and flag one phone being used for several
// officers. Stored as a hash in the database.
const DEVICE_COOKIE = 'reg_device';

/** Make sure this browser has a device id. Call from a Server Function (cookies can't be set while rendering). */
export async function ensureDeviceId(): Promise<string> {
  const jar = await cookies();
  const existing = jar.get(DEVICE_COOKIE)?.value;
  if (existing && /^[A-Za-z0-9_-]{43}$/.test(existing)) return existing;
  const id = crypto.randomBytes(32).toString('base64url');
  jar.set(DEVICE_COOKIE, id, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.SECURE_COOKIES === 'true',
    path: '/',
    maxAge: 5 * 365 * 24 * 60 * 60,
  });
  return id;
}

export async function getDeviceId(): Promise<string | null> {
  const v = (await cookies()).get(DEVICE_COOKIE)?.value;
  return v && /^[A-Za-z0-9_-]{43}$/.test(v) ? v : null;
}

export async function userAgent() {
  return ((await headers()).get('user-agent') ?? '').slice(0, 200);
}

/** The officer currently identified on the sign-in screen, or null. */
export async function getKioskOfficer(): Promise<Officer | null> {
  const id = await sessionId('kiosk');
  if (id === null) return null;
  return (await get<Officer>('SELECT * FROM officers WHERE id = ? AND active = 1', [id])) ?? null;
}

/** The logged-in admin, or null. Re-checks the database so removed admins lose access at once. */
export async function getAdmin(): Promise<Admin | null> {
  const id = await sessionId('admin');
  if (id === null) return null;
  return (await get<Admin>('SELECT id, username FROM admins WHERE id = ?', [id])) ?? null;
}

/** The logged-in director, or null. Loses access as soon as the admin removes permission. */
export async function getViewer(): Promise<Viewer | null> {
  const id = await sessionId('viewer');
  if (id === null) return null;
  return (await get<Viewer>(
    'SELECT id, full_name, title FROM officers WHERE id = ? AND active = 1 AND can_view_board = 1', [id],
  )) ?? null;
}

/** Use at the top of every admin page and every admin Server Function. */
export async function requireAdmin(): Promise<Admin> {
  const admin = await getAdmin();
  if (!admin) redirect('/admin/login');
  return admin;
}

/** The "who's in" list: open to directors with permission, and to admins. */
export async function requireBoardAccess(): Promise<{ admin: Admin | null; viewer: Viewer | null }> {
  const [admin, viewer] = await Promise.all([getAdmin(), getViewer()]);
  if (!admin && !viewer) redirect('/whos-in/login');
  return { admin, viewer };
}

/** Client IP verified by server.mjs, or by proxy.ts on Vercel. */
export async function clientIp() {
  return (await headers()).get('x-client-ip') ?? 'unknown';
}
