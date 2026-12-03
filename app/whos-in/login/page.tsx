import { redirect } from 'next/navigation';
import { getAdmin, getDeviceId, getViewer } from '@/lib/session';
import { getPasskey, isSimulated, officerForDevice } from '@/lib/passkeys';
import ViewerLoginForm from '@/components/ViewerLoginForm';
import BoardQuickButton from '@/components/BoardQuickButton';

export default async function ViewerLoginPage({ searchParams }: { searchParams: Promise<{ pin?: string }> }) {
  if ((await getViewer()) || (await getAdmin())) redirect('/whos-in');
  const { pin } = await searchParams;

  // A director on their own registered phone: one tap + passkey instead of staff number and PIN.
  const officer = pin ? null : await officerForDevice(await getDeviceId());
  const passkey = officer?.can_view_board ? await getPasskey(officer.id) : null;

  return (
    <main>
      <section className="card narrow">
        <h1>Who’s in today</h1>
        {officer && passkey ? (
          <>
            <p className="muted">For directors. This phone is registered to {officer.full_name}.</p>
            <BoardQuickButton firstName={officer.full_name.split(/\s+/)[0]!} simulated={isSimulated(passkey.credential_id)}
              storageKey={`reg-demo-passkey-${officer.id}`} />
            <p className="center small"><a href="/whos-in/login?pin=1">Use staff number and PIN instead</a></p>
          </>
        ) : (
          <>
            <p className="muted">For directors. Log in with your staff number and PIN.</p>
            <ViewerLoginForm />
          </>
        )}
      </section>
    </main>
  );
}
