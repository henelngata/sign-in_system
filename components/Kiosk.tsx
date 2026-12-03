'use client';

import type React from 'react';
import { useActionState, useEffect, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { browserSupportsWebAuthn, platformAuthenticatorIsAvailable, startRegistration } from '@simplewebauthn/browser';
import {
  endKioskAction, identifyAction, openBoardAction, passkeyDemoPrecheckAction, passkeyDemoSetupAction,
  passkeySetupFinishAction, passkeySetupOptionsAction, resetMyPasskeyAction, signAction,
  type IdentifyState, type SignResult,
} from '@/app/actions';
import { newDemoSecret, passkeyError, saveDemoSecret, usePasskeyConfirm, type PasskeyInfo } from './passkey-client';
import Clock from './Clock';
import * as I from './icons';

export type KioskOfficer = {
  fullName: string;
  firstName: string;
  initials: string;
  title: string;
  department: string;
  status: 'none' | 'in' | 'done';
  signInAt: string;
  signOutAt: string;
  /** This phone belongs to the officer (passkey set up on it): no PIN needed, no idle timeout. */
  remembered: boolean;
  canViewBoard: boolean;
  passkey: PasskeyInfo;
};

type Props = { orgName: string; today: string; greeting: string; timeZone: string; officer: KioskOfficer | null };

const IDLE_SECONDS = 60; // a PIN session on a shared device closes itself after this long

/**
 * One screen, three steps:
 *  1. Identify: staff number + PIN (skipped on the officer's own registered phone)
 *  2. Status:   "Good morning, Jane", today's times and the one button that applies
 *  3. Result:   confirmation, then back to step 2 (own phone) or step 1 (shared device)
 */
export default function Kiosk({ orgName, today, greeting, timeZone, officer }: Props) {
  const [idState, identify, identifying] = useActionState(identifyAction, null);
  const [result, sign, signing] = useActionState(signAction, null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const showResult = !!result && result.id !== dismissed;
  const step = showResult ? 'result' : officer ? 'status' : 'identify';

  return (
    <div className="kiosk">
      <aside className="kiosk-hero">
        <div className="hero-time">
          <p className="hero-date">{today}</p>
          <Clock className="hero-clock" timeZone={timeZone} />
          <p className="hero-sub">Sign in when you arrive and sign out when you leave.</p>
        </div>
        <p className="hero-foot"><I.Lock /> Works only on the {orgName} network</p>
      </aside>

      <section className="kiosk-panel">
        <div className="kiosk-card" key={step} data-step={step}>
          {step === 'result' && result ? (
            <ResultView result={result} onDone={() => setDismissed(result.id)} />
          ) : step === 'status' && officer ? (
            <StatusView officer={officer} greeting={greeting} sign={sign} signing={signing} />
          ) : (
            <IdentifyView state={idState} action={identify} pending={identifying} />
          )}
        </div>
      </section>
    </div>
  );
}

function IdentifyView({ state, action, pending }: { state: IdentifyState; action: (f: FormData) => void; pending: boolean }) {
  const formRef = useRef<HTMLFormElement>(null);

  // Clear half-typed details after a minute idle so the next person doesn't see them.
  useEffect(() => {
    let idle: ReturnType<typeof setTimeout>;
    const reset = () => {
      clearTimeout(idle);
      idle = setTimeout(() => formRef.current?.reset(), 60_000);
    };
    const events = ['input', 'click', 'keydown'] as const;
    events.forEach((e) => document.addEventListener(e, reset));
    reset();
    return () => {
      clearTimeout(idle);
      events.forEach((e) => document.removeEventListener(e, reset));
    };
  }, []);

  return (
    <>
      <p className="eyebrow">Welcome</p>
      <h1 className="card-title">Sign in or out</h1>
      <p className="muted">Enter your staff number and PIN to continue.</p>
      {state?.error && <div className="alert error" role="alert"><I.Alert /> <span>{state.error}</span></div>}
      <form ref={formRef} action={action} autoComplete="off" className="stack">
        <label className="field">
          <span>Staff number</span>
          <div className="input-wrap">
            <I.User />
            <input name="staff_no" required maxLength={30} autoCapitalize="characters" autoFocus placeholder="e.g. DIR-001" />
          </div>
        </label>
        <label className="field">
          <span>PIN</span>
          <div className="input-wrap">
            <I.Key />
            <input name="pin" type="password" inputMode="numeric" pattern="\d{4,8}" required maxLength={8} placeholder="••••" className="pin" />
          </div>
        </label>
        <button className="btn primary xl" disabled={pending}>
          {pending ? <span className="spinner" /> : <>Continue <I.ArrowRight /></>}
        </button>
      </form>
      <p className="muted small identify-hint">
        Once you set up a passkey, this phone remembers you and you just tap Sign in.
      </p>
    </>
  );
}

function StatusView({ officer, greeting, sign, signing }: {
  officer: KioskOfficer; greeting: string; sign: (f: FormData) => void; signing: boolean;
}) {
  const pk = officer.passkey;
  const remembered = officer.remembered;
  const usePasskey = pk.mode !== 'off' && pk.has;
  const mustSetUp = pk.mode === 'required' && !pk.has;
  const { confirm, askPhone, prompt } = usePasskeyConfirm(pk);

  const [left, setLeft] = useState(IDLE_SECONDS);
  const [, startTransition] = useTransition();
  // Which action is waiting on the phone's passkey prompt: all buttons pause, only that one spins.
  const [busyOn, setBusyOn] = useState<'sign' | 'setup' | 'board' | null>(null);
  const busy = busyOn !== null;
  const [platformOk, setPlatformOk] = useState(true); // false on e.g. Firefox on a Linux PC
  const [pkError, setPkError] = useState('');
  const [supported, setSupported] = useState(true);
  const [code, setCode] = useState(''); // one-time setup code from the admin

  useEffect(() => {
    setSupported(browserSupportsWebAuthn());
    platformAuthenticatorIsAvailable().then(setPlatformOk).catch(() => setPlatformOk(false));
  }, []);
  // Shared devices: close the officer's screen after a minute idle. Not on their own phone.
  useEffect(() => {
    if (remembered || busy) return;
    const id = setInterval(() => setLeft((s) => s - 1), 1000);
    return () => clearInterval(id);
  }, [busy, remembered]);
  useEffect(() => { if (busy) setLeft(IDLE_SECONDS); }, [busy]);
  useEffect(() => {
    if (!remembered && left <= 0) startTransition(() => endKioskAction());
  }, [left, remembered]);

  /** Without a passkey the form submits as normal (works without JavaScript). With one, the phone confirms first. */
  function onSignSubmit(e: React.FormEvent<HTMLFormElement>, action: 'in' | 'out') {
    if (!usePasskey) return;
    e.preventDefault();
    void signWithPasskey(action);
  }

  async function signWithPasskey(action: 'in' | 'out') {
    setPkError('');
    setBusyOn('sign');
    const answer = await confirm();
    setBusyOn(null);
    if ('error' in answer) { setPkError(answer.error); return; }
    const fd = new FormData();
    fd.set('action', action);
    fd.set('passkey', answer.json);
    startTransition(() => sign(fd));
  }

  async function openBoard() {
    setPkError('');
    setBusyOn('board');
    try {
      let json: string | null = null;
      if (usePasskey) {
        const answer = await confirm();
        if ('error' in answer) { setPkError(answer.error); return; }
        json = answer.json;
      }
      const res = await openBoardAction(json);
      if ('error' in res) { setPkError(res.error); return; }
      window.location.assign('/whos-in');
    } finally {
      setBusyOn(null);
    }
  }

  async function setUpPasskey() {
    setPkError('');
    if (pk.needsCode && code.length !== 6) {
      setPkError('Enter the 6-digit setup code from the administrator first.');
      return;
    }
    setBusyOn('setup');
    try {
      if (!supported && pk.canSimulate) {
        const pre = await passkeyDemoPrecheckAction(code);
        if ('error' in pre) { setPkError(pre.error); return; }
        if (!(await askPhone('setup'))) { setPkError('Passkey setup was cancelled.'); return; }
        const secret = newDemoSecret();
        if (!saveDemoSecret(pk.storageKey, secret)) { setPkError('This browser blocks storage (private mode?).'); return; }
        const done = await passkeyDemoSetupAction(secret, code);
        if ('error' in done) setPkError(done.error);
        return;
      }
      const res = await passkeySetupOptionsAction(code);
      if ('error' in res) { setPkError(res.error); return; }
      const answer = await startRegistration({ optionsJSON: res.options });
      const done = await passkeySetupFinishAction(answer, code);
      if ('error' in done) setPkError(done.error);
    } catch (err) {
      setPkError(passkeyError(err, 'setup'));
    } finally {
      setBusyOn(null);
    }
  }

  const label = {
    none: 'Not signed in yet today',
    in: `Signed in at ${officer.signInAt}`,
    done: `Signed out at ${officer.signOutAt}`,
  }[officer.status];

  return (
    <>
      <div className="person">
        <div className="avatar xl">{officer.initials}</div>
        <div>
          <p className="eyebrow">{greeting},</p>
          <h1 className="card-title">{officer.firstName}</h1>
          <p className="muted">{officer.title}{officer.department ? ` · ${officer.department}` : ''}</p>
        </div>
      </div>

      <div className={`status-chip ${officer.status}`} data-status={officer.status}>
        <span className="dot" /> {label}
      </div>

      <ol className="timeline">
        <li className={officer.signInAt ? 'done' : ''}>
          <span className="tl-icon"><I.LogIn /></span>
          <span className="tl-label">Signed in</span>
          <strong>{officer.signInAt || '—'}</strong>
        </li>
        <li className={officer.signOutAt ? 'done' : ''}>
          <span className="tl-icon"><I.LogOut /></span>
          <span className="tl-label">Signed out</span>
          <strong>{officer.signOutAt || '—'}</strong>
        </li>
      </ol>

      {/* Setting up (or resetting) a passkey needs the PIN, so it's not offered on a remembered phone. */}
      {pk.mode !== 'off' && !remembered && (
        <PasskeyPanel pk={pk} supported={supported} platformOk={platformOk} busy={busy} settingUp={busyOn === 'setup'}
          mustSetUp={mustSetUp} onSetUp={setUpPasskey}
          code={code} setCode={setCode} />
      )}
      {prompt}
      {pkError && <div className="alert error" role="alert"><I.Alert /> <span>{pkError}</span></div>}

      {!mustSetUp && officer.status === 'none' && (
        <form action={sign} onSubmit={(e) => onSignSubmit(e, 'in')}>
          <button name="action" value="in" className="btn success xl" disabled={signing || busy}>
            {signing || busyOn === 'sign' ? <span className="spinner" /> : <><I.LogIn /> Sign in</>}
          </button>
        </form>
      )}
      {!mustSetUp && officer.status === 'in' && (
        <form action={sign} onSubmit={(e) => onSignSubmit(e, 'out')}>
          <button name="action" value="out" className="btn danger xl" disabled={signing || busy}>
            {signing || busyOn === 'sign' ? <span className="spinner" /> : <><I.LogOut /> Sign out</>}
          </button>
        </form>
      )}
      {usePasskey && officer.status !== 'done' && !mustSetUp && (
        <p className="muted small center confirm-hint"><I.Fingerprint /> Your phone will ask for your fingerprint, face or screen PIN.</p>
      )}
      {officer.status === 'in' && <p className="muted small center">Remember to sign out when you leave the building.</p>}
      {officer.status === 'done' && (
        <p className="done-note">Your register for today is complete. See you tomorrow!</p>
      )}

      {officer.canViewBoard && (
        <button type="button" className="btn secondary block board-btn" onClick={openBoard} disabled={busy}>
          {busyOn === 'board' ? <span className="spinner" /> : <><I.Users /> View who’s in today</>}
        </button>
      )}

      {remembered ? (
        <div className="card-foot">
          <span className="muted small"><I.Lock /> This phone is registered to you</span>
          <Link className="small" href="/?pin=1">Not {officer.firstName}?</Link>
        </div>
      ) : (
        <form action={endKioskAction} className="card-foot">
          <button className="btn ghost">{officer.status === 'done' ? 'Done' : `Not ${officer.firstName}? Cancel`}</button>
          <span className="muted small">Closes in {Math.max(left, 0)}s</span>
        </form>
      )}
    </>
  );
}

function PasskeyPanel({ pk, supported, platformOk, busy, settingUp, mustSetUp, onSetUp, code, setCode }: {
  pk: PasskeyInfo; supported: boolean; platformOk: boolean; busy: boolean; settingUp: boolean; mustSetUp: boolean; onSetUp: () => void;
  code: string; setCode: (c: string) => void;
}) {
  if (pk.has) {
    return (
      <div className="passkey on" data-passkey="on">
        <I.Key />
        <div>
          <strong>Passkey on this account{pk.simulated ? ' (simulated for demo)' : ''}</strong>
          <span className="muted small">
            Signing in needs your own phone.{pk.expires ? ` Expires ${pk.expires} (demo).` : ''}
          </span>
          {pk.selfReset && (
            <form action={resetMyPasskeyAction}>
              <button className="link small" disabled={busy}>Reset my passkey (demo only)</button>
            </form>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className={`passkey off ${mustSetUp ? 'required' : ''}`} data-passkey="off">
      <I.Lock />
      <div>
        <strong>{mustSetUp ? 'Passkey required: set it up to sign in' : 'Set up a passkey'}</strong>
        <span className="muted small">
          {mustSetUp
            ? 'Signing in needs a passkey on your own phone, so nobody can sign in for you with your staff PIN. It takes a minute, once.'
            : 'Links your account to this phone: nobody can sign in for you with your staff PIN.'}
          {' '}Next time, this phone signs you in with one tap.
          {pk.needsCode ? ' Get a one-time setup code from the administrator, then enter it below.' : ''}
        </span>
        {supported || pk.canSimulate ? (
          <>
            {pk.needsCode && (
              <label className="field setup-code">
                <span className="small">Setup code from the administrator</span>
                {/* No maxLength: a pasted "060 202" would be cut to "060 20". Keep the digits, then the first 6. */}
                <input name="setup_code" inputMode="numeric" autoComplete="one-time-code" placeholder="6 digits"
                  value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
              </label>
            )}
            <button type="button" className="btn secondary" onClick={onSetUp} disabled={busy}>
              {settingUp ? <><span className="spinner" /> Waiting for your phone…</> : <><I.Key /> Set up passkey on this phone</>}
            </button>
            {supported && !platformOk && (
              <span className="alert warning small" data-no-platform>
                This device can’t store a passkey itself (common on computers, e.g. Firefox on Linux), so the browser
                will ask for a USB security key. Set up your passkey on your phone instead.
              </span>
            )}
          </>
        ) : (
          <span className="alert warning small">
            This browser can’t use passkeys here. Open the register on its https:// address (or localhost) in an
            up-to-date browser.
          </span>
        )}
      </div>
    </div>
  );
}

function ResultView({ result, onDone }: { result: NonNullable<SignResult>; onDone: () => void }) {
  useEffect(() => {
    const id = setTimeout(onDone, 7000);
    return () => clearTimeout(id);
  }, [onDone]);

  const ok = result.type === 'success';
  const heading = ok ? (result.action === 'in' ? 'You’re signed in' : 'You’re signed out') : 'Nothing changed';
  const line = ok
    ? result.action === 'in' ? `Have a great day, ${result.firstName}.` : `Thank you, ${result.firstName}. Safe journey home.`
    : result.text;

  return (
    <div className={`result ${ok ? `ok ${result.action}` : 'warn'}`} data-type={result.type} data-message={result.text} role="status">
      <div className="result-icon">{ok ? <I.Check /> : <I.Alert />}</div>
      <h1 className="card-title">{heading}</h1>
      {ok && <p className="result-time"><I.Clock /> {result.time}</p>}
      <p className="muted">{line}</p>
      <button className="btn primary" onClick={onDone}>Done</button>
      <div className="countdown" aria-hidden><span /></div>
    </div>
  );
}
