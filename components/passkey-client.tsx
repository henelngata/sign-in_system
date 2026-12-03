'use client';

// Browser side of passkeys, shared by the sign-in screen and the directors' "Who's in" button.
import { useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { startAuthentication } from '@simplewebauthn/browser';
import { passkeySignOptionsAction } from '@/app/actions';
import * as I from './icons';

export type PasskeyInfo = {
  mode: 'off' | 'optional' | 'required'; has: boolean; expires: string; selfReset: boolean;
  simulated: boolean; canSimulate: boolean; storageKey: string; needsCode: boolean;
};

// ---- Simulated (demo) passkeys: a random secret kept in this phone's browser storage.
export function newDemoSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32)); // works on plain http, unlike crypto.subtle
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function readDemoSecret(key: string) {
  try { return localStorage.getItem(key) ?? ''; } catch { return ''; }
}
export function saveDemoSecret(key: string, secret: string) {
  try { localStorage.setItem(key, secret); return true; } catch { return false; }
}

/** Turn the browser's WebAuthn errors into something an officer can act on. */
export function passkeyError(err: unknown, purpose: 'setup' | 'sign') {
  const name = (err as { cause?: { name?: string }; name?: string })?.cause?.name ?? (err as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'AbortError') {
    return purpose === 'sign'
      ? 'Cancelled, or this phone doesn’t have your passkey. Use the phone you set it up on.'
      : 'Passkey setup was cancelled.';
  }
  if (name === 'SecurityError') return 'Passkeys need the register to be opened on its proper https:// address, not an IP address.';
  if (name === 'InvalidStateError') return 'This phone already has a passkey for you.';
  return String((err as Error)?.message || err);
}

/**
 * Ask the phone to confirm with its passkey. Returns the signed answer (JSON) to send with the
 * request, or an error message. `prompt` must be rendered: it is the simulated phone sheet (demo).
 */
export function usePasskeyConfirm(pk: Pick<PasskeyInfo, 'simulated' | 'storageKey'>) {
  const [sheet, setSheet] = useState<'setup' | 'sign' | null>(null);
  const answer = useRef<(ok: boolean) => void>(() => {});

  /** Show the simulated phone prompt and wait for Confirm or Cancel. */
  const askPhone = (kind: 'setup' | 'sign') => new Promise<boolean>((resolve) => {
    answer.current = (ok) => { setSheet(null); resolve(ok); };
    setSheet(kind);
  });

  async function confirm(): Promise<{ json: string } | { error: string }> {
    try {
      if (pk.simulated) {
        if (!(await askPhone('sign'))) return { error: 'Cancelled.' };
        // A colleague's phone has no secret for this officer: the server rejects it and logs the attempt.
        return { json: JSON.stringify({ demo: readDemoSecret(pk.storageKey) }) };
      }
      const res = await passkeySignOptionsAction();
      if ('error' in res) return { error: res.error };
      return { json: JSON.stringify(await startAuthentication({ optionsJSON: res.options })) };
    } catch (err) {
      return { error: passkeyError(err, 'sign') };
    }
  }

  const prompt: ReactNode = sheet ? <PhonePrompt kind={sheet} onAnswer={(ok) => answer.current(ok)} /> : null;
  return { confirm, askPhone, prompt };
}

/**
 * DEMO ONLY: imitates the phone's own passkey prompt, for browsers that can't do real passkeys
 * (plain http:// on an IP address). On the real system this sheet is drawn by Android/iOS.
 */
function PhonePrompt({ kind, onAnswer }: { kind: 'setup' | 'sign'; onAnswer: (ok: boolean) => void }) {
  const [usePin, setUsePin] = useState(false);
  const [pin, setPin] = useState('');
  const [checking, setChecking] = useState(false);
  const host = typeof location === 'undefined' ? '' : location.host;

  const confirm = () => {
    setChecking(true);
    setTimeout(() => onAnswer(true), 700); // brief "reading fingerprint" pause, like the real thing
  };

  return createPortal(
    <div className="phone-prompt" role="dialog" aria-modal="true" aria-label="Confirm with your screen lock">
      <div className="sheet">
        <p className="sheet-demo">Demo simulation of the phone’s own prompt</p>
        <h2>{kind === 'setup' ? 'Create a passkey?' : 'Use your passkey?'}</h2>
        <p className="muted small">
          {kind === 'setup' ? 'Save a passkey for' : 'Sign in to'} <strong>Daily Register</strong> · {host}
        </p>
        {usePin ? (
          <form className="sheet-pin" onSubmit={(e) => { e.preventDefault(); if (pin.length >= 4) confirm(); }}>
            <label className="muted small" htmlFor="phone-pin">Enter your phone’s screen PIN</label>
            <input id="phone-pin" type="password" inputMode="numeric" autoFocus maxLength={12} value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} className="pin" />
            <button className="btn primary" disabled={pin.length < 4 || checking}>
              {checking ? <span className="spinner" /> : 'Confirm'}
            </button>
          </form>
        ) : (
          <>
            <button type="button" className={`sheet-finger ${checking ? 'checking' : ''}`} onClick={confirm} disabled={checking}
              aria-label="Touch the fingerprint sensor">
              {checking ? <I.Check /> : <I.Fingerprint />}
            </button>
            <p className="muted small">{checking ? 'Verified' : 'Touch the fingerprint sensor'}</p>
            <button type="button" className="link small" onClick={() => setUsePin(true)}>Use screen PIN instead</button>
          </>
        )}
        <button type="button" className="btn ghost" onClick={() => onAnswer(false)} disabled={checking}>Cancel</button>
      </div>
    </div>,
    document.body,
  );
}
