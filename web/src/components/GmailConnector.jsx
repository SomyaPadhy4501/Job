import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, formatDate, usePrivateQuery } from '../account.js';

// What Google's redirect back means (`?gmail=<result>` from
// /api/connectors/gmail/callback). Only these words are shown; anything else
// in the address is ignored.
const GMAIL_RESULTS = {
  connected: ['success', 'Gmail connected. The extension can now fill codes from it.'],
  denied: ['notice', "You didn't allow access on Google's screen, so nothing was connected."],
  scope: ['error', "Gmail read access wasn't ticked on Google's screen, so nothing was connected. Connect again and allow it."],
  state: ['error', "That sign-in didn't come from this page, so it was refused. Start again here."],
  expired: ['error', 'That sign-in took too long or started in another browser. Start again here.'],
  limit: ['error', "That's more Gmail accounts than can be connected, so it wasn't added. Disconnect one first."],
  error: ['error', "Google sign-in didn't complete. Try again."],
  unavailable: ['error', "Gmail isn't set up on this server yet."],
};

function useGmailResult() {
  const [result] = useState(() => {
    const word = new URLSearchParams(window.location.search).get('gmail');
    return Object.hasOwn(GMAIL_RESULTS, word || '') ? word : null;
  });
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has('gmail')) return;
    // Drop the result from the address so a reload doesn't show it again.
    const url = new URL(window.location.href);
    url.searchParams.delete('gmail');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }, []);
  return result;
}

// The Gmail box inside the Connectors card (Alerts & Connectors tab). Up to
// `gmail.max` accounts; the extension's code lookup reads each of them.
export function GmailConnector() {
  const qc = useQueryClient();
  const result = useGmailResult();
  const [shown, setShown] = useState(result);
  const { data, isLoading, error } = usePrivateQuery(['connectors'], '/api/me/connectors');
  // `account`: the id of a connection to reconnect; none adds another.
  const connect = useMutation({
    mutationFn: async (account) => {
      const { url } = await api('/api/me/connectors/gmail/start', { method: 'POST', body: account ? { account } : {} });
      // Only ever Google's own consent page, on Google's own address.
      const target = new URL(url);
      if (target.protocol !== 'https:' || target.hostname !== 'accounts.google.com') throw new Error('Unexpected sign-in address.');
      window.location.assign(target.href);
    },
  });
  const disconnect = useMutation({
    mutationFn: (id) => api(`/api/me/connectors/gmail/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      setShown(null);
      qc.invalidateQueries({ queryKey: ['connectors'] });
    },
  });
  useEffect(() => {
    if (result || window.location.hash === '#connectors') document.getElementById('connectors')?.scrollIntoView({ block: 'start' });
  }, [result]);

  const gmail = data?.gmail;
  const accounts = Array.isArray(gmail?.accounts) ? gmail.accounts : [];
  const max = gmail?.max || 5;
  const busy = connect.isPending || disconnect.isPending;
  const [tone, message] = shown ? GMAIL_RESULTS[shown] : [];
  return (
    <div className="connector">
      <div className="connector-head">
        <strong>Gmail</strong>
        {accounts.length > 0 && (
          <span className="pill pill-entry">{accounts.length === 1 ? 'Connected' : `${accounts.length} connected`}</span>
        )}
      </div>
      <p className="muted small">
        When Workday or Greenhouse emails you a security code or a "verify your account" link mid-application, the
        extension asks this site for it and fills it in (it never presses submit). Read-only access through Google's
        own consent screen; only mail from those sites from the last 15 minutes is looked at, and only the code or
        link is used. No email is stored.
      </p>
      <p className="muted small">
        You can connect up to {max} Gmail accounts, if your applications go to more than one inbox. Each account is
        read the same way, and the newest matching code or link from any of them is used.
      </p>
      {message && (
        <p className={tone} role="status">
          {message}
        </p>
      )}
      {isLoading ? (
        <div className="skeleton skeleton-row" />
      ) : error ? (
        <p className="error">{error.message}</p>
      ) : !gmail?.available ? (
        <p className="muted small">Not set up on this server yet.</p>
      ) : (
        <>
          {accounts.map((a) => (
            <div key={a.id} className="connector-account">
              <dl className="parsed-grid connector-facts">
                <dt>Account</dt>
                <dd>{a.email}</dd>
                <dt>Access</dt>
                <dd>Read Gmail (read-only)</dd>
                <dt>Connected</dt>
                <dd>{formatDate(a.connectedAt)}</dd>
                <dt>Last used</dt>
                <dd>{a.lastUsedAt ? formatDate(a.lastUsedAt) : 'Not yet'}</dd>
              </dl>
              <div className="row-actions">
                <button className="btn btn-small btn-ghost" disabled={busy} onClick={() => connect.mutate(a.id)}>
                  Reconnect
                </button>
                <button
                  className="btn btn-small btn-danger"
                  disabled={busy}
                  aria-label={`Disconnect ${a.email}`}
                  onClick={() => disconnect.mutate(a.id)}
                >
                  Disconnect
                </button>
              </div>
            </div>
          ))}
          {disconnect.error && <p className="error">{disconnect.error.message}</p>}
          {connect.error && <p className="error">{connect.error.message}</p>}
          {accounts.length < max ? (
            <div className="row-actions">
              <button
                className={accounts.length ? 'btn btn-small btn-ghost' : 'btn btn-small'}
                disabled={busy}
                onClick={() => connect.mutate(null)}
              >
                {connect.isPending ? 'Opening Google…' : accounts.length ? 'Add another Gmail account' : 'Connect Gmail'}
              </button>
            </div>
          ) : (
            <p className="muted small">That's the most accounts that can be connected. Disconnect one to add another.</p>
          )}
        </>
      )}
    </div>
  );
}
