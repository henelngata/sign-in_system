import Link from 'next/link';
import { requireAdmin } from '@/lib/session';
import { listOfficers } from '@/lib/register';
import { resetPasskeyAction, toggleOfficerAction, unlockOfficerAction } from '../../actions';
import { officersWithPasskeys, passkeyMode, pendingSetupCodes, setupCodeRequired } from '@/lib/passkeys';
import { localTime } from '@/lib/time';
import SetupCodeButton from '@/components/SetupCodeButton';
import { initials } from '@/lib/format';
import { Plus } from '@/components/icons';

const NOTICES: Record<string, string> = {
  added: 'Officer added.',
  updated: 'Officer updated.',
  pin: 'Officer updated and PIN reset.',
};

export default async function OfficersPage({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  await requireAdmin();
  const { notice } = await searchParams;
  const [officers, withPasskey, codes] = await Promise.all([listOfficers(), officersWithPasskeys(), pendingSetupCodes()]);
  const passkeysOn = passkeyMode() !== 'off';
  const codesOn = passkeysOn && setupCodeRequired();
  const now = new Date();

  return (
    <>
      {notice && NOTICES[notice] && <div className="flash success" role="status">{NOTICES[notice]}</div>}
      <div className="pagehead">
        <div>
          <h1>Directors &amp; officers</h1>
          {passkeysOn && (
            <p className="muted">
              {officers.filter((o) => o.active && withPasskey.has(o.id)).length} of {officers.filter((o) => o.active).length} have
              set up a passkey.{codesOn && ' To set one up: “Issue setup code”, then the officer enters it on their own phone at your desk.'}
            </p>
          )}
        </div>
        <Link className="btn primary" href="/admin/officers/new"><Plus /> Add officer</Link>
      </div>
      <div className="card">
        <table>
          <thead><tr><th className="hide-sm">Staff no</th><th>Name</th><th className="hide-sm">Title</th><th className="hide-sm">Department</th><th className="hide-sm">Who’s in access</th>{passkeysOn && <th>Passkey</th>}<th>Status</th><th></th></tr></thead>
          <tbody>
            {officers.length === 0 && <tr><td colSpan={passkeysOn ? 8 : 7} className="muted center">No officers yet.</td></tr>}
            {officers.map((o) => {
              const locked = !!o.locked_until && new Date(o.locked_until) > now;
              return (
                <tr key={o.id} className={o.active ? '' : 'inactive'}>
                  <td className="hide-sm">{o.staff_no}</td>
                  <td>
                    <span className="person-cell">
                      <span className="avatar">{initials(o.full_name)}</span>
                      <span>{o.full_name}<small className="show-sm">{o.title} · {o.staff_no}</small></span>
                    </span>
                  </td>
                  <td className="hide-sm">{o.title}</td>
                  <td className="hide-sm">{o.department}</td>
                  <td className="hide-sm">{o.can_view_board ? 'Yes' : '—'}</td>
                  {passkeysOn && (
                    <td>
                      {withPasskey.has(o.id) ? <span className="pill ok">Set up</span>
                        : codes.has(o.id) ? <span className="pill">Code until {localTime(codes.get(o.id))}</span>
                        : <span className="muted">Not set up</span>}
                    </td>
                  )}
                  <td>
                    {!o.active ? <span className="pill">Inactive</span>
                      : locked ? <span className="pill bad">Locked</span>
                      : <span className="pill ok">Active</span>}
                  </td>
                  <td className="rowactions">
                    <Link href={`/admin/officers/${o.id}`}>Edit / reset PIN</Link>
                    {locked && (
                      <form action={unlockOfficerAction.bind(null, o.id)} className="inline">
                        <button className="link">Unlock</button>
                      </form>
                    )}
                    {codesOn && o.active && !withPasskey.has(o.id) && (
                      <SetupCodeButton officerId={o.id} pendingUntil={codes.has(o.id) ? localTime(codes.get(o.id)) : ''} />
                    )}
                    {passkeysOn && withPasskey.has(o.id) && (
                      <form action={resetPasskeyAction.bind(null, o.id)} className="inline">
                        <button className="link">Reset passkey</button>
                      </form>
                    )}
                    <form action={toggleOfficerAction.bind(null, o.id)} className="inline">
                      <button className="link">{o.active ? 'Deactivate' : 'Reactivate'}</button>
                    </form>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
