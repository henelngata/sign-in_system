// Go-live checklist: is the register actually enforcing what it promises?
//  1. Only inside Parliament (network)
//  2. Nobody can sign with someone else's number (passkeys, setup codes, one device per officer)
//  3. No demo shortcuts left on
import { allowedNetworks, allowsEverything } from './network.mjs';
import { all } from './db';
import {
  officersWithPasskeys, oneDevicePerOfficer, passkeyExpiryMinutes, passkeyMode, selfResetAllowed,
  setupCodeRequired, simulateAllowed,
} from './passkeys';
import { reportingTime } from './time';

export type Check = { id: string; ok: boolean; title: string; detail: string };

// Whole private address blocks: these match any internal network, usually including VPN users at home.
const BROAD = new Set(['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7']);

export async function goLiveChecks(): Promise<{ checks: Check[]; enrolled: number; total: number }> {
  const entries = allowedNetworks().entries;
  const broad = entries.filter((e) => BROAD.has(e));
  const active = await all<{ id: number }>('SELECT id FROM officers WHERE active = 1');
  const withKey = await officersWithPasskeys();
  const enrolled = active.filter((o) => withKey.has(o.id)).length;
  const total = active.length;
  const mode = passkeyMode();
  const demo = [
    simulateAllowed() && 'simulated passkeys (PASSKEY_DEMO_SIMULATE)',
    selfResetAllowed() && 'self-reset (PASSKEY_SELF_RESET)',
    passkeyExpiryMinutes() > 0 && 'passkey expiry (PASSKEY_EXPIRY_MINUTES)',
  ].filter(Boolean) as string[];
  const https = process.env.SECURE_COOKIES === 'true' || process.env.VERCEL === '1';

  const checks: Check[] = [
    {
      id: 'network',
      ok: !allowsEverything() && broad.length === 0,
      title: 'Only Parliament’s staff network can sign in',
      detail: allowsEverything()
        ? 'ALLOWED_NETWORKS lets every address in, including the internet.'
        : broad.length
          ? `ALLOWED_NETWORKS includes whole private blocks (${broad.join(', ')}). These usually include VPN users at home and guest Wi-Fi. Ask ICT for the staff Wi-Fi/LAN ranges and list only those.`
          : `Limited to: ${entries.join(', ')}.`,
    },
    {
      id: 'passkeys',
      ok: mode === 'required',
      title: 'A passkey is required for every officer',
      detail: mode === 'required'
        ? `Every sign-in needs the officer’s own phone. ${enrolled} of ${total} officers are set up.`
        : mode === 'off'
          ? 'Passkeys are off: a shared PIN is enough to sign for someone else.'
          : `Officers without a passkey can still sign in with just a PIN, so a shared PIN still works for them. ${enrolled} of ${total} officers are set up. When everyone is, set PASSKEYS=required.`,
    },
    {
      id: 'setup',
      ok: mode === 'off' || (setupCodeRequired() && oneDevicePerOfficer()),
      title: 'Passkeys are set up in person, one phone per officer',
      detail: setupCodeRequired() && oneDevicePerOfficer()
        ? 'Setting up needs a one-time code from an admin, and a phone can’t be used for two officers.'
        : `Turn on ${[!setupCodeRequired() && 'PASSKEY_REQUIRE_SETUP_CODE', !oneDevicePerOfficer() && 'PASSKEY_ONE_DEVICE'].filter(Boolean).join(' and ')}.`,
    },
    {
      id: 'demo',
      ok: demo.length === 0,
      title: 'No demo shortcuts',
      detail: demo.length ? `Turn off: ${demo.join(', ')}.` : 'All demo settings are off.',
    },
    {
      id: 'https',
      ok: https,
      title: 'Served over HTTPS with a proper name',
      detail: https
        ? 'Real passkeys can run.'
        : 'The register runs on plain http, where phones refuse real passkeys. Ask ICT for an internal name (e.g. attendance.parliament.local) and an HTTPS certificate, then set SECURE_COOKIES=true.',
    },
    {
      id: 'late',
      ok: reportingTime() !== null,
      title: 'Late arrivals are flagged',
      detail: reportingTime()
        ? `Sign-ins after ${reportingTime()} are marked late (REPORTING_TIME, LATE_GRACE_MINUTES).`
        : 'REPORTING_TIME is off, so nobody is marked late.',
    },
  ];
  return { checks, enrolled, total };
}
