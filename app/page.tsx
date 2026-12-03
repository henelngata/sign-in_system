import { connection } from 'next/server';
import { getDeviceId, getKioskOfficer } from '@/lib/session';
import { statusOf, todayRecord } from '@/lib/register';
import { greeting, localDay, localStamp, localTime, longDate, timezone } from '@/lib/time';
import {
  expiresAt, getPasskey, isSimulated, officerForDevice, passkeyMode, selfResetAllowed, setupCodeRequired, simulateAllowed,
} from '@/lib/passkeys';
import { initials } from '@/lib/format';
import Kiosk, { type KioskOfficer } from '@/components/Kiosk';

export default async function KioskPage({ searchParams }: { searchParams: Promise<{ pin?: string }> }) {
  await connection(); // render per request so "today" is always current
  const { pin } = await searchParams;

  // 1. Someone just entered their staff number + PIN on this device.
  // 2. Otherwise, the officer this phone is registered to (unless "Not you?" asked for the PIN form).
  const kioskOfficer = await getKioskOfficer();
  const officer = kioskOfficer ?? (pin ? null : await officerForDevice(await getDeviceId()));

  let view: KioskOfficer | null = null;
  if (officer) {
    const [record, passkey] = await Promise.all([todayRecord(officer.id), getPasskey(officer.id)]);
    const expiry = passkey ? expiresAt(passkey.created_at) : null;
    view = {
      fullName: officer.full_name,
      firstName: officer.full_name.split(/\s+/)[0]!,
      initials: initials(officer.full_name),
      title: officer.title,
      department: officer.department,
      status: statusOf(record),
      signInAt: localTime(record?.sign_in_at),
      signOutAt: localTime(record?.sign_out_at),
      remembered: !kioskOfficer,
      canViewBoard: !!officer.can_view_board,
      passkey: {
        mode: passkeyMode(),
        has: !!passkey,
        expires: expiry ? localStamp(expiry.toISOString()) : '',
        selfReset: selfResetAllowed(),
        simulated: !!passkey && isSimulated(passkey.credential_id),
        canSimulate: simulateAllowed(),
        needsCode: setupCodeRequired(),
        storageKey: `reg-demo-passkey-${officer.id}`,
      },
    };
  }
  return (
    <Kiosk
      orgName={process.env.ORG_NAME || 'Parliament'}
      today={longDate(localDay())}
      greeting={greeting()}
      timeZone={timezone}
      officer={view}
    />
  );
}
