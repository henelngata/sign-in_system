import { requireAdmin } from '@/lib/session';
import { getDeniedLog } from '@/lib/register';
import { allowedNetworks, allowsEverything } from '@/lib/network.mjs';
import { localStamp } from '@/lib/time';
import { goLiveChecks } from '@/lib/checks';
import { Alert, Check } from '@/components/icons';
import { getPasskeyEvents, passkeyExpiryMinutes, oneDevicePerOfficer, passkeyMode, selfResetAllowed, setupCodeRequired, simulateAllowed } from '@/lib/passkeys';

const EVENT_LABELS: Record<string, string> = {
  'set-up': 'Passkey set up',
  used: 'Confirmed with passkey',
  failed: 'Passkey check failed',
  'wrong-passkey': 'Wrong phone / passkey',
  'setup-failed': 'Setup failed',
  'reset-admin': 'Reset by admin',
  'reset-self': 'Reset by officer (demo)',
  expired: 'Expired',
  'code-issued': 'Setup code issued',
  'code-wrong': 'Wrong setup code',
  'device-clash': 'Phone belongs to another officer',
  'new-device': 'Signed from a new device',
};

export default async function SecurityPage() {
  await requireAdmin();
  const [entries, pkEvents, { checks }] = await Promise.all([getDeniedLog(), getPasskeyEvents(), goLiveChecks()]);
  const mode = passkeyMode();
  const expiry = passkeyExpiryMinutes();
  const networks = allowedNetworks().entries;

  return (
    <>
      <h1>Security</h1>
      <div className="card" id="checklist">
        <h2>Go-live checklist</h2>
        <p className="muted">
          What the register promises: only staff inside Parliament can sign in, and nobody can sign in with someone else’s
          number. Each item below must be green before the paper register is retired.
        </p>
        <ul className="checks">
          {checks.map((c) => (
            <li key={c.id} className={c.ok ? 'ok' : 'todo'} data-check={c.id} data-ok={c.ok}>
              <span className="check-icon">{c.ok ? <Check /> : <Alert />}</span>
              <span><strong>{c.title}</strong><small>{c.detail}</small></span>
            </li>
          ))}
        </ul>
      </div>
      {allowsEverything() && (
        <div className="flash warning" role="alert">
          <span>
            Open to every network: anyone on the internet can reach the register. Fine for a demo. Before real use,
            set <code>ALLOWED_NETWORKS</code> to the parliament’s IP address(es).
          </span>
        </div>
      )}
      <div className="card">
        <h2>Allowed networks</h2>
        <p className="muted">Set with the <code>ALLOWED_NETWORKS</code> setting (the <code>.env</code> file, or Vercel → Settings → Environment Variables). Restart or redeploy after changing it.</p>
        <ul className="nets">{networks.map((n) => <li key={n}><code>{n}</code></li>)}</ul>
      </div>
      <div className="card">
        <h2>Passkeys</h2>
        <p className="muted">
          Mode: <strong>{mode}</strong>
          {mode === 'optional' && ' (officers are offered a passkey; once set up, it is required for them)'}
          {mode === 'required' && ' (every officer must set up a passkey before signing in)'}
          {' · '}Expiry: <strong>{expiry ? `${expiry} min` : 'never'}</strong>
          {' · '}Self-reset: <strong>{selfResetAllowed() ? 'on (demo only)' : 'off'}</strong>
          {' · '}Setup codes: <strong>{setupCodeRequired() ? 'required' : 'off'}</strong>
          {' · '}One device per officer: <strong>{oneDevicePerOfficer() ? 'on' : 'off'}</strong>
          {' · '}Simulated passkeys: <strong>{simulateAllowed() ? 'on (demo only)' : 'off'}</strong>
        </p>
        {selfResetAllowed() && (
          <div className="flash warning" role="alert">
            <span>
              Officers can reset their own passkey with just their PIN, so a shared PIN still works. Fine for a demo.
              Before real use, set <code>PASSKEY_SELF_RESET=false</code>.
            </span>
          </div>
        )}
        {simulateAllowed() && (
          <div className="flash warning" role="alert">
            <span>
              Simulated passkeys are on, for demos over plain http. They show the real process and still reject
              another phone, but have no hardware key behind them. For real use, serve the register over HTTPS and
              set <code>PASSKEY_DEMO_SIMULATE=false</code>.
            </span>
          </div>
        )}
        <table>
          <thead><tr><th>When</th><th>Officer</th><th>Event</th><th>Detail</th><th>IP address</th></tr></thead>
          <tbody>
            {pkEvents.length === 0 && <tr><td colSpan={5} className="muted center">No passkey activity yet.</td></tr>}
            {pkEvents.map((e) => (
              <tr key={e.id}>
                <td>{localStamp(e.at)}</td>
                <td>{e.full_name ? `${e.full_name} (${e.staff_no})` : '—'}</td>
                <td>{EVENT_LABELS[e.event] ?? e.event}</td>
                <td className="muted">{e.detail}</td>
                <td><code>{e.ip}</code></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="card">
        <h2>Blocked attempts (latest 200)</h2>
        <table>
          <thead><tr><th>When</th><th>IP address</th><th>Request</th></tr></thead>
          <tbody>
            {entries.length === 0 && <tr><td colSpan={3} className="muted center">No blocked attempts recorded.</td></tr>}
            {entries.map((e) => (
              <tr key={e.id}><td>{localStamp(e.at)}</td><td><code>{e.ip}</code></td><td>{e.method} {e.path}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
