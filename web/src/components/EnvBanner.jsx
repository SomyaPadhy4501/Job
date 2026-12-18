import { useEffect } from 'react';
import { APP_ENV, TEST_BRANCH } from '../site.js';

const LABEL = {
  test: `TEST SITE · ${TEST_BRANCH} branch · own database, data may be wiped`,
  preview: 'PREVIEW BUILD · not the real site',
  local: 'LOCAL · dev server',
};

/// A tab pinned to the top of every page that isn't production, so nobody
/// mistakes the test site (or a dev server) for the real one. The browser tab
/// title says it too. Production renders nothing.
export default function EnvBanner() {
  const label = LABEL[APP_ENV];
  useEffect(() => {
    const tag = `[${APP_ENV.toUpperCase()}] `;
    if (label && !document.title.startsWith(tag)) document.title = tag + document.title;
  }, [label]);
  if (!label) return null;
  return <div className={`env-banner env-${APP_ENV}`} role="status">{label}</div>;
}
