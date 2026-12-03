'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import {
  clearKioskSession, clientIp, ensureDeviceId, getDeviceId, getKioskOfficer, setKioskSession, setViewerSession, userAgent,
} from '@/lib/session';
import { authenticateOfficer, signInOut } from '@/lib/register';
import { localTime, nowIso } from '@/lib/time';
import {
  beginPasskeyCheck, beginPasskeySetup, bindDevice, checkDevice, checkPasskey, checkSetupCode, consumeSetupCode,
  deletePasskey, finishDemoSetup, finishPasskeySetup, getPasskey, officerForDevice, passkeyMode, selfResetAllowed,
} from '@/lib/passkeys';
import type { Officer } from '@/lib/db';
import type {
  PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON,
} from '@simplewebauthn/server';

export type IdentifyState = { error: string } | null;

/**
 * Who is signing: the officer who just entered their PIN, or else the officer this phone belongs
 * to ("remembered" phone with a passkey). In the second case the passkey check is what proves it.
 */
async function currentOfficer(): Promise<Officer | null> {
  return (await getKioskOfficer()) ?? (await officerForDevice(await getDeviceId()));
}

/** Step 1: staff number + PIN. On success the page re-renders showing that officer's status. */
export async function identifyAction(_prev: IdentifyState, form: FormData): Promise<IdentifyState> {
  await ensureDeviceId(); // give this phone/browser its id before anything else
  const auth = await authenticateOfficer(form.get('staff_no'), form.get('pin'));
  if ('error' in auth) return { error: auth.error.text };
  await setKioskSession(auth.officer.id);
  revalidatePath('/');
  return null;
}

export type SignResult = {
  id: string;
  type: 'success' | 'warning' | 'error';
  action: 'in' | 'out' | null;
  text: string;
  time: string;
  firstName: string;
} | null;

/** Step 2: sign the identified officer in or out. Always ends the kiosk session afterwards. */
export async function signAction(_prev: SignResult, form: FormData): Promise<SignResult> {
  const id = randomUUID();
  const officer = await currentOfficer();
  if (!officer) {
    return { id, type: 'error', action: null, time: '', firstName: '', text: 'Your session timed out. Please enter your staff number and PIN again.' };
  }
  const action = form.get('action');
  const ip = await clientIp();
  const fail = (text: string): SignResult => ({ id, type: 'error', action: null, time: '', firstName: officer.full_name.split(/\s+/)[0], text });

  // Passkey step. On failure the officer stays identified so they can try again.
  if (passkeyMode() !== 'off') {
    // A phone that belongs to another officer can't sign for this one, passkey or not.
    const device = await getDeviceId();
    const deviceError = await checkDevice(officer, device, 'sign', ip);
    if (deviceError) return fail(deviceError);
    if (await getPasskey(officer.id)) {
      const error = await checkPasskey(officer, form.get('passkey'), ip);
      if (error) return fail(error);
      await bindDevice(officer, device, await userAgent(), ip);
    } else if (passkeyMode() === 'required') {
      return fail('Set up your passkey on this phone before signing in.');
    }
  }

  const msg = await signInOut(officer, action, ip);
  await clearKioskSession();
  revalidatePath('/');
  return {
    id,
    type: msg.type,
    action: action === 'in' || action === 'out' ? action : null,
    text: msg.text,
    time: localTime(nowIso()),
    firstName: officer.full_name.split(/\s+/)[0],
  };
}

/** "Not you?" / "Done" / idle timeout: forget the identified officer. */
export async function endKioskAction() {
  await clearKioskSession();
  revalidatePath('/');
}

// ---------------------------------------------------------------- Passkeys

type Options<T> = { options: T } | { error: string };
const notIdentified = { error: 'Your session timed out. Please enter your staff number and PIN again.' };

/** Step 1 of setting up a passkey: the server's one-time challenge for the phone to sign. */
export async function passkeySetupOptionsAction(code: string): Promise<Options<PublicKeyCredentialCreationOptionsJSON>> {
  const officer = await getKioskOfficer();
  if (!officer) return notIdentified;
  const blocked = await setupBlocked(officer, code);
  if (blocked) return { error: blocked };
  return beginPasskeySetup(officer);
}

/** Step 2 of setting up a passkey: check the phone's answer and save the public key. */
export async function passkeySetupFinishAction(response: RegistrationResponseJSON, code: string): Promise<{ ok: true } | { error: string }> {
  const officer = await getKioskOfficer();
  if (!officer) return notIdentified;
  const blocked = await setupBlocked(officer, code);
  if (blocked) return { error: blocked };
  const result = await finishPasskeySetup(officer, response, await clientIp());
  if ('ok' in result) await afterSetup(officer);
  revalidatePath('/');
  return result;
}

/** DEMO: check the setup code and device before showing the simulated phone prompt. */
export async function passkeyDemoPrecheckAction(code: string): Promise<{ ok: true } | { error: string }> {
  const officer = await getKioskOfficer();
  if (!officer) return notIdentified;
  const blocked = await setupBlocked(officer, code);
  return blocked ? { error: blocked } : { ok: true };
}

/** DEMO (PASSKEY_DEMO_SIMULATE=true): save a simulated passkey for this phone. */
export async function passkeyDemoSetupAction(secret: string, code: string): Promise<{ ok: true } | { error: string }> {
  const officer = await getKioskOfficer();
  if (!officer) return notIdentified;
  const blocked = await setupBlocked(officer, code);
  if (blocked) return { error: blocked };
  const result = await finishDemoSetup(officer, secret, await clientIp());
  if ('ok' in result) await afterSetup(officer);
  revalidatePath('/');
  return result;
}

/** The rules for setting up a passkey: switched on, this phone isn't someone else's, and a valid setup code. */
async function setupBlocked(officer: Officer, code: string): Promise<string | null> {
  if (passkeyMode() === 'off') return 'Passkeys are switched off.';
  const ip = await clientIp();
  return (await checkDevice(officer, await getDeviceId(), 'setup', ip)) ?? (await checkSetupCode(officer.id, code, ip));
}

/** Passkey saved: use up the setup code and record that this phone is the officer's. */
async function afterSetup(officer: Officer) {
  await consumeSetupCode(officer.id);
  await bindDevice(officer, await getDeviceId(), await userAgent(), await clientIp());
}

/** Challenge for confirming a sign-in/out with the passkey. The answer goes with signAction. */
export async function passkeySignOptionsAction(): Promise<Options<PublicKeyCredentialRequestOptionsJSON>> {
  const officer = await currentOfficer();
  if (!officer) return notIdentified;
  return beginPasskeyCheck(officer);
}

/** DEMO ONLY (PASSKEY_SELF_RESET=true): an officer deletes their own passkey. */
export async function resetMyPasskeyAction() {
  const officer = await getKioskOfficer();
  if (!officer || !selfResetAllowed()) return;
  await deletePasskey(officer.id, 'reset-self', 'demo self-reset', await clientIp());
  revalidatePath('/');
}

/**
 * Directors: open the "Who's in" list straight from the sign-in screen. Needs the same proof as
 * signing in: the PIN they just entered and/or their passkey.
 */
export async function openBoardAction(passkeyJson: string | null): Promise<{ ok: true } | { error: string }> {
  const officer = await currentOfficer();
  if (!officer) return notIdentified;
  if (!officer.can_view_board) return { error: 'Your account does not have access to the Who’s in list.' };
  if (passkeyMode() !== 'off' && (await getPasskey(officer.id))) {
    const error = await checkPasskey(officer, passkeyJson, await clientIp());
    if (error) return { error };
  }
  await setViewerSession(officer.id);
  return { ok: true };
}
