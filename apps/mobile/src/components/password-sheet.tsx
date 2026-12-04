import { useState } from 'react';

import { PasswordChecklist } from '@/components/password-checklist';
import { AppText } from '@/components/ui/app-text';
import { Button } from '@/components/ui/button';
import { Sheet, SheetScroll } from '@/components/ui/sheet';
import { TextField } from '@/components/ui/text-field';
import { Spacing } from '@/constants/theme';
import { PASSWORD_MIN, passwordOk, passwordsMatch } from '@/lib/password';

type Props = {
  visible: boolean;
  email: string;
  /** `set` is an Apple-only account's first password: there is no current one to check. */
  mode?: 'change' | 'set';
  isSaving?: boolean;
  error?: string | null;
  onSave: (current: string, next: string) => void;
  onClose: () => void;
};

/**
 * Change the password (Phase 15f; current password required since issue #98).
 * The server checks the current password, limits wrong guesses, refuses
 * breached passwords and signs out every other device; the new one follows the
 * same rules as sign-up.
 */
export function PasswordSheet({ visible, email, mode = 'change', isSaving, error, onSave, onClose }: Props) {
  // Empty on each opening; the screen keys this sheet by visibility.
  const [current, setCurrent] = useState('');
  const [value, setValue] = useState('');
  const [confirm, setConfirm] = useState('');

  const close = () => {
    if (!isSaving) onClose();
  };

  const setting = mode === 'set';
  const ready =
    passwordOk(value, email) &&
    passwordsMatch(value, confirm) &&
    (setting || (current.length > 0 && value !== current));

  return (
    <Sheet visible={visible} onClose={close} style={{ paddingTop: Spacing.lg, paddingHorizontal: Spacing.md }}>
      <SheetScroll contentContainerStyle={{ gap: Spacing.md }}>
        <AppText variant="title">{setting ? 'Set a password' : 'Change password'}</AppText>
        <AppText tone="dim">
          {setting
            ? 'You can then sign in with this password as well as with Apple.'
            : 'Enter your current password first. Changing it signs out every other device.'}
        </AppText>
        {setting ? null : (
          <TextField
            label="Current password"
            value={current}
            onChangeText={setCurrent}
            password
            autoComplete="current-password"
            placeholder="Your current password"
            autoFocus
          />
        )}
        <TextField
          label="New password"
          value={value}
          onChangeText={setValue}
          password
          autoComplete="new-password"
          placeholder={`At least ${PASSWORD_MIN} characters`}
          autoFocus={setting}
        />
        <TextField
          label="Confirm new password"
          value={confirm}
          onChangeText={setConfirm}
          password
          autoComplete="new-password"
          placeholder="Type it again"
        />
        <PasswordChecklist password={value} email={email} confirm={confirm} />
        {current.length > 0 && value.length > 0 && value === current ? (
          <AppText variant="caption" tone="dim">
            The new password must be different from your current one.
          </AppText>
        ) : null}
        {error ? (
          <AppText variant="caption" tone="negative">
            {error}
          </AppText>
        ) : null}
        <Button
          title={setting ? 'Set password' : 'Change password'}
          loading={isSaving}
          disabled={!ready}
          onPress={() => onSave(setting ? '' : current, value)}
        />
        {setting ? null : (
          <AppText variant="caption" tone="dim">
            Forgot your current password? Sign out, then tap “Forgot password” on the sign-in screen.
          </AppText>
        )}
      </SheetScroll>
    </Sheet>
  );
}
