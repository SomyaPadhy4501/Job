// The site's real address: the one registered with Google sign-in.
export const SITE_HOST = 'job-two-xi.vercel.app';

// The branch that is the test site (docs/environments.md).
export const TEST_BRANCH = 'dev';

/// Where this build runs: 'production' (the real site), 'test' (the dev
/// branch's preview), 'preview' (any other branch) or 'local' (dev server).
/// Test and preview read production's database but can't change it
/// (docs/environments.md).
export const APP_ENV =
  __VERCEL_ENV__ === 'production' ? 'production'
    : __VERCEL_ENV__ === 'preview' && __GIT_BRANCH__ === TEST_BRANCH ? 'test'
      : __VERCEL_ENV__ === 'preview' ? 'preview'
        : 'local';

/// Google sign-in works only on addresses registered with the Google client:
/// the real site, localhost, and the test site's fixed branch address.
export function signInWorksHere() {
  const host = window.location.hostname;
  if (host === SITE_HOST || host === 'localhost' || host === '127.0.0.1') return true;
  return APP_ENV === 'test' && host === __BRANCH_HOST__;
}
