import Link from 'next/link';
import { requireAdmin } from '@/lib/session';
import { getRegister } from '@/lib/register';
import { isDay, isLate, localDay, localTime, longDate, reportingTime, shiftDay } from '@/lib/time';
import { goLiveChecks } from '@/lib/checks';
import { initials } from '@/lib/format';
import { Alert, Download } from '@/components/icons';

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  await requireAdmin();
  const { date } = await searchParams;
  const today = localDay();
  const day = isDay(date) && date <= today ? date : today;
  const [rows, { checks }] = await Promise.all([getRegister(day), goLiveChecks()]);
  const todo = checks.filter((c) => !c.ok);
  const late = rows.filter((r) => isLate(r.sign_in_at)).length;
  const present = rows.filter((r) => r.sign_in_at && !r.sign_out_at).length;
  const left = rows.filter((r) => r.sign_out_at).length;
  const absent = rows.filter((r) => !r.sign_in_at).length;
  const next = day < today ? shiftDay(day, 1) : null;

  return (
    <>
      {todo.length > 0 && (
        <Link href="/admin/security" className="flash warning golive-banner" role="status">
          <Alert />
          <span>
            <strong>{todo.length} of {checks.length} go-live checks need attention.</strong> See the checklist →
          </span>
        </Link>
      )}
      <div className="pagehead">
        <div>
          <p className="eyebrow">Daily register</p>
          <h1>{longDate(day)}</h1>
          {day === today && <p className="muted">Today. Refresh to see new sign-ins.</p>}
        </div>
        <div className="daynav">
          <Link className="btn secondary" href={`/admin?date=${shiftDay(day, -1)}`}>← Previous</Link>
          <form method="get" action="/admin" className="inline">
            <input type="date" name="date" defaultValue={day} max={today} />
            <button className="btn secondary">Go</button>
          </form>
          {next && <Link className="btn secondary" href={`/admin?date=${next}`}>Next →</Link>}
          {day !== today && <Link className="btn secondary" href="/admin">Today</Link>}
        </div>
      </div>

      <div className="stats">
        <div className="stat ok"><span>{present}</span>In the building</div>
        {reportingTime() && <div className="stat warn"><span>{late}</span>Late (after {reportingTime()})</div>}
        <div className="stat"><span>{left}</span>Signed out</div>
        <div className="stat bad"><span>{absent}</span>Not signed in <small>of {rows.length}</small></div>
      </div>

      <div className="card">
        <table>
          <thead>
            <tr><th className="hide-sm">Staff no</th><th>Name</th><th className="hide-sm">Title</th><th className="hide-sm">Department</th><th>In</th><th className="hide-sm">Out</th><th>Status</th></tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr><td colSpan={7} className="muted center">
                No officers registered yet. <Link href="/admin/officers/new">Add one</Link>.
              </td></tr>
            )}
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="hide-sm">{r.staff_no}</td>
                <td>
                  <span className="person-cell">
                    <span className="avatar">{initials(r.full_name)}</span>
                    <span>{r.full_name}<small className="show-sm">{r.title} · {r.staff_no}</small></span>
                  </span>
                </td>
                <td className="hide-sm">{r.title}</td>
                <td className="hide-sm">{r.department}</td>
                <td title={r.sign_in_ip ?? ''}>
                  {localTime(r.sign_in_at) || '—'}
                  {isLate(r.sign_in_at) && <span className="pill warn late">Late</span>}
                </td>
                <td className="hide-sm" title={r.sign_out_ip ?? ''}>{localTime(r.sign_out_at) || '—'}</td>
                <td>
                  {r.sign_out_at ? <span className="pill">Signed out<span className="show-sm-inline">&nbsp;{localTime(r.sign_out_at)}</span></span>
                    : r.sign_in_at ? <span className="pill ok">Present</span>
                    : <span className="pill bad">Absent</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card">
        <h2>Export to spreadsheet (CSV)</h2>
        <form method="get" action="/admin/export" className="row">
          <label>From <input type="date" name="from" defaultValue={day} max={today} required /></label>
          <label>To <input type="date" name="to" defaultValue={day} max={today} required /></label>
          <button className="btn primary"><Download /> Download CSV</button>
        </form>
      </div>
    </>
  );
}
