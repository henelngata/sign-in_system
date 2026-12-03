'use client';

import { useState } from 'react';
import { openBoardAction } from '@/app/actions';
import { usePasskeyConfirm } from './passkey-client';
import * as I from './icons';

/** Directors on their registered phone: open "Who's in" with one tap and their passkey. */
export default function BoardQuickButton({ firstName, simulated, storageKey }: {
  firstName: string; simulated: boolean; storageKey: string;
}) {
  const { confirm, prompt } = usePasskeyConfirm({ simulated, storageKey });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function open() {
    setError('');
    setBusy(true);
    try {
      const answer = await confirm();
      if ('error' in answer) { setError(answer.error); return; }
      const res = await openBoardAction(answer.json);
      if ('error' in res) { setError(res.error); return; }
      window.location.assign('/whos-in');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="quick-board">
      {prompt}
      {error && <div className="alert error" role="alert"><I.Alert /> <span>{error}</span></div>}
      <button type="button" className="btn primary xl" onClick={open} disabled={busy}>
        {busy ? <span className="spinner" /> : <><I.Fingerprint /> Continue as {firstName}</>}
      </button>
      <p className="muted small center">Your phone will ask for your fingerprint, face or screen PIN.</p>
    </div>
  );
}
