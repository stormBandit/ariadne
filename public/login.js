// ---------- Sign in (login.html) ----------

const LOGIN_ERRORS = {
  not_allowed: 'That Google account does not have access.',
  cancelled: 'Sign-in was cancelled.',
  state: 'The sign-in attempt expired. Please try again.',
  google: 'Google sign-in did not work. Please try again.',
};

(async function initLogin() {
  const error = qs('login-error');
  const code = new URLSearchParams(window.location.search).get('error');
  if (code) error.textContent = LOGIN_ERRORS[code] || LOGIN_ERRORS.google;
  try {
    const status = await api('/auth/status');
    if (status.problems) {
      error.textContent = `Sign-in is not fully set up: ${status.problems.join('; ')}.`;
      qs('login-button').hidden = true;
    } else if (!status.enabled || status.signedIn) {
      window.location.replace('/');
    }
  } catch {
    error.textContent = 'Could not reach the server.';
  }
})();
