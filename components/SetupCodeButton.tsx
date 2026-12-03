'use client';

import { useActionState } from 'react';
import { issueSetupCodeAction, type SetupCodeState } from '@/app/admin/actions';

/**
 * Issues a one-time passkey setup code for an officer and shows it once, here only.
 * The officer types it on their own phone, at the admin's desk, to set up their passkey.
 */
export default function SetupCodeButton({ officerId, pendingUntil }: { officerId: number; pendingUntil: string }) {
  const [state, issue, pending] = useActionState<SetupCodeState>(issueSetupCodeAction.bind(null, officerId), null);

  if (state && 'code' in state) {
    return (
      <span className="setup-code-shown" data-setup-code={state.code}>
        Setup code <strong>{state.code.slice(0, 3)} {state.code.slice(3)}</strong>
        <small>valid until {state.until}</small>
      </span>
    );
  }
  return (
    <form action={issue} className="inline">
      <button className="link" disabled={pending}>
        {pendingUntil ? 'New setup code' : 'Issue setup code'}
      </button>
      {state && 'error' in state && <small className="muted"> {state.error}</small>}
    </form>
  );
}
