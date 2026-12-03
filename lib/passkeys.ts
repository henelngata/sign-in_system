// Passkeys (WebAuthn) as a second step after staff number + PIN.
//
// Why: a PIN can be texted to a colleague who is already in the building. A passkey lives inside
// the officer's own phone and only unlocks with that phone's screen lock (PIN, fingerprint or
// face), so the colleague's phone can't sign in for them even with the right PIN.
//
// Settings (see .env.example):
//   PASSKEYS                 required (default) | optional | off
//                            required: nobody signs in without a passkey on their own phone
//   PASSKEY_EXPIRY_MINUTES   0 = keep forever; otherwise forget a passkey after this long so
//                            the officer is asked to set it up again (handy for demos)
//   PASSKEY_SELF_RESET       true = officers can delete their own passkey after entering their PIN.
//                            DEMO ONLY: it lets a PIN-sharer replace the passkey with their own.
//   PASSKEY_DEMO_SIMULATE    true = where the browser can't do real passkeys (plain http:// on an
//                            IP address), show a simulated phone prompt instead. The phone keeps a
//                            random secret in its browser, so another phone is still rejected, but
//                            there is no hardware key or screen-lock check behind it. DEMO ONLY.
//   PASSKEY_REQUIRE_SETUP_CODE   true (default) = setting up a passkey needs a one-time code from
//                            an admin, so a shared PIN can't be used to grab someone's passkey first
//   PASSKEY_SETUP_CODE_MINUTES   how long a setup code stays valid (default 30)
//   PASSKEY_ONE_DEVICE       true (default) = a phone/browser belongs to one officer; it can't set
//                            up or use a passkey for anyone else
//   PASSKEY_RP_ID / PASSKEY_ORIGIN   override the domain/origin worked out from the request
import crypto from 'node:crypto';
import { headers } from 'next/headers';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { get, run, all, type Officer } from './db';
import { nowIso } from './time';
import { hashSecret, safeEqual, verifySecret } from './hash.mjs';
import { setPasskeyChallenge, takePasskeyChallenge } from './session';

export type PasskeyMode = 'off' | 'optional' | 'required';

export function passkeyMode(): PasskeyMode {
  // Anything other than an explicit "optional" or "off" means required, so a typo can't weaken it.
  const m = (process.env.PASSKEYS || 'required').trim().toLowerCase();
  return m === 'off' || m === 'optional' ? m : 'required';
}
export const passkeyExpiryMinutes = () => Math.max(0, Number(process.env.PASSKEY_EXPIRY_MINUTES || 0) || 0);
export const selfResetAllowed = () => process.env.PASSKEY_SELF_RESET === 'true';
export const simulateAllowed = () => process.env.PASSKEY_DEMO_SIMULATE === 'true';
export const setupCodeRequired = () => process.env.PASSKEY_REQUIRE_SETUP_CODE !== 'false';
export const setupCodeMinutes = () => Math.max(1, Number(process.env.PASSKEY_SETUP_CODE_MINUTES || 30) || 30);
export const oneDevicePerOfficer = () => process.env.PASSKEY_ONE_DEVICE !== 'false';
const MAX_CODE_ATTEMPTS = 5;

/** Simulated (demo) passkeys are stored like real ones, with this prefix on the credential id. */
const DEMO_PREFIX = 'demo-';
export const isSimulated = (credentialId: string) => credentialId.startsWith(DEMO_PREFIX);
const hashDemoSecret = (secret: string) => crypto.createHash('sha256').update(secret).digest('base64url');
const validDemoSecret = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_-]{40,100}$/.test(s);

type PasskeyRow = {
  id: number;
  officer_id: number;
  credential_id: string;
  public_key: string;
  counter: number;
  transports: string;
  created_at: string;
  last_used_at: string | null;
};

export async function logPasskeyEvent(officerId: number, event: string, detail = '', ip = '') {
  try {
    await run('INSERT INTO passkey_events (at, officer_id, event, detail, ip) VALUES (?, ?, ?, ?, ?)',
      [nowIso(), officerId, event, detail.slice(0, 300), ip]);
  } catch {
    // Logging must never break signing in.
  }
}

/** When this passkey stops being accepted, or null if it never expires. */
export function expiresAt(createdAt: string): Date | null {
  const mins = passkeyExpiryMinutes();
  return mins ? new Date(new Date(createdAt).getTime() + mins * 60_000) : null;
}

/** The officer's passkey, if they have one that hasn't expired. Expired ones are deleted. */
export async function getPasskey(officerId: number): Promise<PasskeyRow | null> {
  const row = await get<PasskeyRow>('SELECT * FROM passkeys WHERE officer_id = ?', [officerId]);
  if (!row) return null;
  const exp = expiresAt(row.created_at);
  if (exp && exp <= new Date()) {
    await run('DELETE FROM passkeys WHERE id = ?', [row.id]);
    await logPasskeyEvent(officerId, 'expired', `after ${passkeyExpiryMinutes()} min`);
    return null;
  }
  return row;
}

export async function deletePasskey(officerId: number, event: 'reset-admin' | 'reset-self', detail = '', ip = '') {
  const { changes } = await run('DELETE FROM passkeys WHERE officer_id = ?', [officerId]);
  // A reset frees the officer's devices too (e.g. a phone handed down to a colleague).
  if (event === 'reset-admin') await run('DELETE FROM devices WHERE officer_id = ?', [officerId]);
  if (changes) await logPasskeyEvent(officerId, event, detail, ip);
  return changes > 0;
}

/** Officer ids that currently have a passkey (expiry applied lazily when they next sign in). */
export async function officersWithPasskeys(): Promise<Set<number>> {
  const rows = await all<{ officer_id: number; created_at: string }>('SELECT officer_id, created_at FROM passkeys');
  const now = new Date();
  return new Set(rows.filter((r) => { const e = expiresAt(r.created_at); return !e || e > now; }).map((r) => r.officer_id));
}

export type PasskeyEvent = { id: number; at: string; event: string; detail: string; ip: string; staff_no: string | null; full_name: string | null };
export const getPasskeyEvents = () => all<PasskeyEvent>(`
  SELECT e.id, e.at, e.event, e.detail, e.ip, o.staff_no, o.full_name
  FROM passkey_events e LEFT JOIN officers o ON o.id = e.officer_id
  ORDER BY e.id DESC LIMIT 200
`);

// ---------------------------------------------------------------- Setup codes

/** Admin issues a one-time code. Any earlier code for this officer stops working. */
export async function issueSetupCode(officerId: number, adminName: string, ip: string) {
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const expires = new Date(Date.now() + setupCodeMinutes() * 60_000).toISOString();
  await run(`INSERT INTO setup_codes (officer_id, code_hash, attempts, expires_at, created_by, created_at)
             VALUES (?, ?, 0, ?, ?, ?)
             ON CONFLICT (officer_id) DO UPDATE SET code_hash = excluded.code_hash, attempts = 0,
               expires_at = excluded.expires_at, created_by = excluded.created_by, created_at = excluded.created_at`,
    [officerId, hashSecret(code), expires, adminName, nowIso()]);
  await logPasskeyEvent(officerId, 'code-issued', `by ${adminName}, valid ${setupCodeMinutes()} min`, ip);
  return { code, expires };
}

/**
 * Check an officer's setup code. Wrong codes count towards a limit, after which the code is
 * cancelled and the admin must issue a new one. A correct code is used up by consumeSetupCode.
 */
export async function checkSetupCode(officerId: number, codeRaw: unknown, ip: string): Promise<string | null> {
  if (!setupCodeRequired()) return null;
  const code = String(codeRaw ?? '').replace(/\s+/g, '');
  const row = await get<{ code_hash: string; attempts: number; expires_at: string }>(
    'SELECT code_hash, attempts, expires_at FROM setup_codes WHERE officer_id = ?', [officerId]);
  if (!row) return 'Ask the administrator for a setup code. Passkeys are set up at their desk.';
  if (new Date(row.expires_at) <= new Date()) {
    await run('DELETE FROM setup_codes WHERE officer_id = ?', [officerId]);
    return 'That setup code has expired. Ask the administrator for a new one.';
  }
  if (!/^\d{6}$/.test(code) || !verifySecret(code, row.code_hash)) {
    if (row.attempts + 1 >= MAX_CODE_ATTEMPTS) {
      await run('DELETE FROM setup_codes WHERE officer_id = ?', [officerId]);
      await logPasskeyEvent(officerId, 'code-wrong', 'too many wrong codes: code cancelled', ip);
      return 'Too many wrong codes. Ask the administrator for a new one.';
    }
    await run('UPDATE setup_codes SET attempts = attempts + 1 WHERE officer_id = ?', [officerId]);
    await logPasskeyEvent(officerId, 'code-wrong', '', ip);
    return 'That setup code is not right.';
  }
  return null;
}

/** Use up the code once the passkey has been saved. */
export const consumeSetupCode = (officerId: number) => run('DELETE FROM setup_codes WHERE officer_id = ?', [officerId]);

/** For the admin list: officers with a code that is still valid. */
export async function pendingSetupCodes(): Promise<Map<number, string>> {
  const rows = await all<{ officer_id: number; expires_at: string }>('SELECT officer_id, expires_at FROM setup_codes');
  const now = new Date();
  return new Map(rows.filter((r) => new Date(r.expires_at) > now).map((r) => [r.officer_id, r.expires_at]));
}

// ---------------------------------------------------------------- One device, one officer

const hashDevice = (id: string) => crypto.createHash('sha256').update(`device:${id}`).digest('base64url');

/**
 * Refuse when this phone/browser already belongs to a different officer. Logged either way, so
 * the admin sees who tried. Returns an error message, or null when it's fine.
 */
export async function checkDevice(officer: Officer, deviceId: string | null, purpose: 'setup' | 'sign', ip: string): Promise<string | null> {
  if (!oneDevicePerOfficer()) return null;
  if (!deviceId) return 'This browser is blocking cookies. Allow cookies for the register and try again.';
  const row = await get<{ officer_id: number; staff_no: string }>(
    'SELECT d.officer_id, o.staff_no FROM devices d JOIN officers o ON o.id = d.officer_id WHERE d.device_hash = ?',
    [hashDevice(deviceId)]);
  if (row && row.officer_id !== officer.id) {
    await logPasskeyEvent(officer.id, 'device-clash', `${purpose} on a device that belongs to ${row.staff_no}`, ip);
    await logPasskeyEvent(row.officer_id, 'device-clash', `their device was used to ${purpose} for ${officer.staff_no}`, ip);
    return purpose === 'setup'
      ? 'This phone is already registered to another officer. Each officer must use their own phone.'
      : 'This phone is registered to another officer. Use your own phone.';
  }
  return null;
}

/**
 * The officer this phone belongs to, if they still have a passkey. Such a phone is "remembered":
 * it opens straight on that officer, and the passkey (phone + its screen lock) replaces the PIN.
 */
export async function officerForDevice(deviceId: string | null): Promise<Officer | null> {
  if (!deviceId || passkeyMode() === 'off') return null;
  const officer = await get<Officer>(
    'SELECT o.* FROM devices d JOIN officers o ON o.id = d.officer_id WHERE d.device_hash = ? AND o.active = 1',
    [hashDevice(deviceId)]);
  if (!officer) return null;
  return (await getPasskey(officer.id)) ? officer : null;
}

/** Record that this device belongs to this officer (after a successful setup or sign). */
export async function bindDevice(officer: Officer, deviceId: string | null, userAgentStr: string, ip: string) {
  if (!deviceId) return;
  const hash = hashDevice(deviceId);
  const now = nowIso();
  const known = await get<{ officer_id: number }>('SELECT officer_id FROM devices WHERE device_hash = ?', [hash]);
  if (known) {
    if (known.officer_id === officer.id) await run('UPDATE devices SET last_seen = ? WHERE device_hash = ?', [now, hash]);
    return;
  }
  const others = await get<{ n: number }>('SELECT COUNT(*) AS n FROM devices WHERE officer_id = ?', [officer.id]);
  await run('INSERT INTO devices (device_hash, officer_id, user_agent, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)',
    [hash, officer.id, userAgentStr, now, now]);
  // A second device for the same officer is allowed (cleared browser, laptop + phone) but flagged.
  if (others && others.n > 0) await logPasskeyEvent(officer.id, 'new-device', userAgentStr.slice(0, 120), ip);
}

// ---------------------------------------------------------------- Relying party (this site)

/**
 * The domain and origin passkeys are bound to. A passkey made for one domain can't be used on
 * another, which is also what makes passkeys phishing-proof. Browsers only allow passkeys on
 * https:// sites or http://localhost, and never on a bare IP address.
 */
async function relyingParty(): Promise<{ rpID: string; origin: string } | { error: string }> {
  if (process.env.PASSKEY_RP_ID && process.env.PASSKEY_ORIGIN) {
    return { rpID: process.env.PASSKEY_RP_ID, origin: process.env.PASSKEY_ORIGIN };
  }
  const h = await headers();
  const host = h.get('host') ?? '';
  const origin = h.get('origin') ?? '';
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return { error: 'Could not tell which address this page was opened on. Reload and try again.' };
  }
  if (url.host !== host) return { error: 'This request came from a different site.' };
  return { rpID: process.env.PASSKEY_RP_ID || url.hostname, origin };
}

const RP_NAME = () => `${process.env.ORG_NAME || 'Parliament'} Daily Register`;

// ---------------------------------------------------------------- Setting up a passkey

export async function beginPasskeySetup(officer: Officer) {
  const rp = await relyingParty();
  if ('error' in rp) return rp;
  const options = await generateRegistrationOptions({
    rpName: RP_NAME(),
    rpID: rp.rpID,
    // Same id every time for this officer, so setting up again on the same phone replaces the
    // old passkey there instead of piling up copies.
    userID: new TextEncoder().encode(`officer-${officer.id}`),
    userName: officer.staff_no,
    userDisplayName: officer.full_name,
    attestationType: 'none',
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    timeout: 120_000,
  });
  await setPasskeyChallenge('register', officer.id, options.challenge);
  return { options };
}

export async function finishPasskeySetup(officer: Officer, response: RegistrationResponseJSON, ip: string) {
  const rp = await relyingParty();
  if ('error' in rp) return rp;
  const challenge = await takePasskeyChallenge('register', officer.id);
  if (!challenge) return { error: 'Setup took too long. Please try again.' };

  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
    });
  } catch (err) {
    await logPasskeyEvent(officer.id, 'setup-failed', String((err as Error)?.message ?? err), ip);
    return { error: 'The passkey could not be verified. Please try again.' };
  }
  if (!verification.verified) return { error: 'The passkey could not be verified. Please try again.' };

  const { credential } = verification.registrationInfo;
  const clash = await get<{ officer_id: number }>('SELECT officer_id FROM passkeys WHERE credential_id = ?', [credential.id]);
  if (clash && clash.officer_id !== officer.id) return { error: 'That passkey already belongs to another officer.' };

  // One passkey per officer: a new one replaces the old.
  await run(`INSERT INTO passkeys (officer_id, credential_id, public_key, counter, transports, created_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (officer_id) DO UPDATE SET credential_id = excluded.credential_id,
               public_key = excluded.public_key, counter = excluded.counter,
               transports = excluded.transports, created_at = excluded.created_at, last_used_at = NULL`,
    [officer.id, credential.id, Buffer.from(credential.publicKey).toString('base64url'), credential.counter,
      (credential.transports ?? []).join(','), nowIso()]);
  await logPasskeyEvent(officer.id, 'set-up', verification.registrationInfo.credentialDeviceType, ip);
  return { ok: true as const };
}

/** DEMO: save a simulated passkey (the hash of a random secret kept in this phone's browser). */
export async function finishDemoSetup(officer: Officer, secret: unknown, ip: string) {
  if (!simulateAllowed()) return { error: 'Simulated passkeys are switched off.' };
  if (!validDemoSecret(secret)) return { error: 'Setup failed. Please try again.' };
  await run(`INSERT INTO passkeys (officer_id, credential_id, public_key, counter, transports, created_at)
             VALUES (?, ?, ?, 0, 'demo', ?)
             ON CONFLICT (officer_id) DO UPDATE SET credential_id = excluded.credential_id,
               public_key = excluded.public_key, counter = 0, transports = 'demo',
               created_at = excluded.created_at, last_used_at = NULL`,
    [officer.id, DEMO_PREFIX + crypto.randomUUID(), hashDemoSecret(secret), nowIso()]);
  await logPasskeyEvent(officer.id, 'set-up', 'simulated (demo)', ip);
  return { ok: true as const };
}

// ---------------------------------------------------------------- Confirming with a passkey

export async function beginPasskeyCheck(officer: Officer) {
  const rp = await relyingParty();
  if ('error' in rp) return rp;
  const pk = await getPasskey(officer.id);
  if (!pk) return { error: 'You have no passkey set up.' };
  const options = await generateAuthenticationOptions({
    rpID: rp.rpID,
    // Only this officer's passkey is acceptable, so another officer's phone can't answer.
    allowCredentials: [{ id: pk.credential_id, transports: pk.transports ? pk.transports.split(',') : undefined }],
    userVerification: 'required',
    timeout: 120_000,
  });
  await setPasskeyChallenge('sign', officer.id, options.challenge);
  return { options };
}

/** Check a passkey response for this officer. Returns null when it's valid, else an error message. */
export async function checkPasskey(officer: Officer, responseJson: unknown, ip: string): Promise<string | null> {
  const pk = await getPasskey(officer.id);
  if (!pk) return 'Your passkey has expired or was reset. Set it up again.';
  let response: AuthenticationResponseJSON;
  try {
    response = JSON.parse(String(responseJson ?? ''));
  } catch {
    return 'Confirm with your passkey to continue.';
  }

  if (isSimulated(pk.credential_id)) {
    if (!simulateAllowed()) return 'Simulated passkeys are switched off. Ask the administrator to reset your passkey.';
    const secret = (response as unknown as { demo?: unknown })?.demo;
    const ok = validDemoSecret(secret) && safeEqual(hashDemoSecret(secret), pk.public_key);
    if (!ok) {
      await logPasskeyEvent(officer.id, 'wrong-passkey', 'simulated (demo): another phone', ip);
      return 'That passkey is not yours. Use the phone you set your passkey up on.';
    }
    await run('UPDATE passkeys SET last_used_at = ? WHERE id = ?', [nowIso(), pk.id]);
    await logPasskeyEvent(officer.id, 'used', 'simulated (demo)', ip);
    return null;
  }

  const rp = await relyingParty();
  if ('error' in rp) return rp.error;
  const challenge = await takePasskeyChallenge('sign', officer.id);
  if (!challenge) return 'That took too long. Please try again.';
  if (response?.id !== pk.credential_id) {
    await logPasskeyEvent(officer.id, 'wrong-passkey', 'a passkey that is not this officer’s', ip);
    return 'That passkey is not yours. Use the phone you set your passkey up on.';
  }

  try {
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      credential: {
        id: pk.credential_id,
        publicKey: new Uint8Array(Buffer.from(pk.public_key, 'base64url')),
        counter: pk.counter,
      },
      requireUserVerification: true,
    });
    if (!verified) throw new Error('not verified');
    await run('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?', [authenticationInfo.newCounter, nowIso(), pk.id]);
    await logPasskeyEvent(officer.id, 'used', '', ip);
    return null;
  } catch (err) {
    await logPasskeyEvent(officer.id, 'failed', String((err as Error)?.message ?? err), ip);
    return 'Your passkey could not be verified. Please try again.';
  }
}
