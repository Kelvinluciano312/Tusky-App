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
export function PasswordSheet({ visible, email, isSaving, error, onSave, onClose }: Props) {
  // Empty on each opening; the screen keys this sheet by visibility.
  const [current, setCurrent] = useState('');
  const [value, setValue] = useState('');
  const [confirm, setConfirm] = useState('');

  const close = () => {
    if (!isSaving) onClose();
  };

  const ready = current.length > 0 && passwordOk(value, email) && passwordsMatch(value, confirm) && value !== current;

  return (
    <Sheet visible={visible} onClose={close} style={{ paddingTop: Spacing.lg, paddingHorizontal: Spacing.md }}>
      <SheetScroll contentContainerStyle={{ gap: Spacing.md }}>
        <AppText variant="title">Change password</AppText>
        <AppText tone="dim">
          Enter your current password first. Changing it signs out every other device.
        </AppText>
        <TextField
          label="Current password"
          value={current}
          onChangeText={setCurrent}
          password
          autoComplete="current-password"
          placeholder="Your current password"
          autoFocus
        />
        <TextField
          label="New password"
          value={value}
          onChangeText={setValue}
          password
          autoComplete="new-password"
          placeholder={`At least ${PASSWORD_MIN} characters`}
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
        <Button title="Change password" loading={isSaving} disabled={!ready} onPress={() => onSave(current, value)} />
        <AppText variant="caption" tone="dim">
          Forgot your current password? Sign out, then tap “Forgot password” on the sign-in screen.
        </AppText>
      </SheetScroll>
    </Sheet>
  );
}
