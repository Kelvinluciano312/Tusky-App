// Changing the password from Settings (issue #98). Pure: the words for each
// answer of the `change-password` Edge Function, which checks the current
// password, counts wrong guesses, checks known breaches and signs out every
// other device. The screen and the mutation live in account.tsx / queries.ts.

/** What the success dialog says. AI connections are separate grants and stay on. */
export const PASSWORD_CHANGED_TITLE = 'Password changed';
export const PASSWORD_CHANGED_BODY =
  'Every other device was signed out, so sign in there with the new password. AI apps you connected stay connected; manage them in Settings → Connected AI.';
export const PASSWORD_CHANGED_BODY_PARTIAL =
  'Use the new one next time you sign in. We could not confirm every other device was signed out; if you are worried, change it again in a few minutes.';

/** The sentence the sheet shows for a function error code (null = keep the caller's wording). */
export function passwordChangeMessage(code: string | undefined, body?: Record<string, unknown>): string {
  switch (code) {
    case 'missing_current':
      return 'Enter your current password.';
    case 'wrong_password':
      return 'Your current password is not right. Nothing was changed.';
    case 'too_many_attempts': {
      const minutes = typeof body?.retry_after_minutes === 'number' ? body.retry_after_minutes : 15;
      return `Too many wrong tries. Wait ${minutes} minutes and try again, or sign out and use "Forgot password".`;
    }
    case 'weak_password':
      return 'That password does not meet the rules above.';
    case 'too_long':
      return 'That password is too long. Use at most 72 characters.';
    case 'same_password':
      return 'Choose a password different from your current one.';
    case 'pwned_password':
      return 'That password has appeared in a known data breach. Choose a different one.';
    case 'reauthentication_needed':
    case 'session_expired':
      return 'For your security, sign out and sign back in, then change your password.';
    case 'auth_unavailable':
      return 'We could not check your password right now. Try again in a minute.';
    default:
      return 'Your password was not changed. Check your connection and try again.';
  }
}
