import { Link } from 'react-router-dom';
import { useStore } from '../lib/store';
import { useApi } from './ui';
import { fdatetime } from '../lib/format';

const STALE_MS = 2 * 24 * 3600 * 1000; // a nightly backup more than 2 days old means it has stopped
/** Shop time stamps from the Drive job are Dhaka time without a zone ("2026-12-13T00:05:12"). */
const whenMs = (stamp) => { const t = Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(stamp) ? stamp : `${stamp}+06:00`); return Number.isFinite(t) ? t : 0; };

/** Why the Drive backup needs the owner, or '' when it is fine (or was never set up: that is the owner's choice). */
export function driveProblem(d, now = Date.now()) {
  if (!d || !d.connected) return '';
  if (d.needs_reconnect) return 'expired';
  if (d.last?.status === 'failed') return 'failed';
  const at = whenMs(d.last?.at || d.connected_at || '');
  if (at && now - at > STALE_MS) return 'stale';
  return '';
}

/** Dashboard warning for the shop's Administrator: the Google Drive backup has stopped. */
export default function DriveBackupAlert() {
  const owner = useStore((s) => s.user?.owner === true);
  const on = useStore((s) => !!s.apiCapabilities?.driveBackup);
  const { data } = useApi('backup.drive.status', {}, [], { skip: !(owner && on) });
  const why = driveProblem(data);
  if (!why) return null;
  const last = data.last?.status === 'ok' ? data.last.at : '';
  const text = {
    expired: 'Google access expired, so backups to your Google Drive have stopped.',
    failed: `The last backup to Google Drive failed${data.last?.error ? `: ${data.last.error}` : '.'}`,
    stale: 'No backup has reached your Google Drive for more than 2 days.'
  }[why];
  return (
    <div className="drive-alert" role="alert">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 18a4.6 4.4 0 0 1 0-9h.5A5 5 0 0 1 17 8a4 4 0 0 1 1 7.9" /><path d="M3 3l18 18" /></svg>
      <div className="drive-alert-text">
        <b>Google Drive backup stopped</b>
        <span>{text} {last ? <>Last backup: {fdatetime(last)}. </> : null}{why === 'expired' ? 'Connect Google Drive again.' : 'Open Database settings to check.'}</span>
      </div>
      <Link className="btn btn-sm" to="/settings?tab=database">{why === 'expired' ? 'Connect Google Drive' : 'Open Database settings'}</Link>
    </div>
  );
}
