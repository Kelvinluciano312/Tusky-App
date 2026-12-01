import { useQueryClient } from '@tanstack/react-query';
import { ChevronRight, KeyRound, LogOut } from 'lucide-react-native';
import { type ReactNode, useState } from 'react';
import { Pressable, ScrollView } from 'react-native';
import { dialog } from '@/components/ui/dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { DeleteAccountSheet } from '@/components/delete-account-sheet';
import { PasswordSheet } from '@/components/password-sheet';
import { AiSwitch, CrowdSwitch, TwoFactorSwitch } from '@/components/privacy-switches';
import { AppText } from '@/components/ui/app-text';
import { Card } from '@/components/ui/card';
import { DELETE_URL, PRIVACY_URL, TERMS_URL } from '@/constants/legal';
import { Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { openLink } from '@/lib/links';
import { releasePushToken } from '@/lib/push';
import { deleteWarning } from '@/lib/paywall';
import { PASSWORD_CHANGED_BODY, PASSWORD_CHANGED_BODY_PARTIAL, PASSWORD_CHANGED_TITLE } from '@/lib/password-change';
import { useChangePassword, useDeleteAccount, usePlan } from '@/lib/queries';
import { useSession } from '@/lib/session';
import { supabase } from '@/lib/supabase';

/**
 * Account & privacy (Phase 15f): the things you set once and rarely revisit,
 * kept off the main Settings screen. Deleting the account is the last, quiet
 * line here: findable, as the stores require, but never in the way.
 */
export default function AccountScreen() {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const { session } = useSession();
  const email = session?.user.email ?? '';
  const { data: plan } = usePlan(session?.user.id);
  const deleteAccount = useDeleteAccount();
  const changePassword = useChangePassword();
  const [changing, setChanging] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const signOut = async () => {
    await releasePushToken();
    await supabase.auth.signOut();
    // The next person to sign in on this device must never see this one's cached data.
    queryClient.clear();
  };

  // The server checks the current password and signs out every other device (issue #98).
  const savePassword = (current: string, next: string) =>
    changePassword.mutate(
      { current, next },
      {
        onSuccess: ({ signedOutOthers }) => {
          setChanging(false);
          dialog.alert(PASSWORD_CHANGED_TITLE, signedOutOthers ? PASSWORD_CHANGED_BODY : PASSWORD_CHANGED_BODY_PARTIAL);
        },
      },
    );

  const warning = plan ? deleteWarning(plan, new Date()) : null;

  // The sheet shows the failure inline (a wrong password most often).
  const doDelete = (password: string) =>
    deleteAccount.mutate(password, {
      onSuccess: async () => {
        setDeleting(false);
        await releasePushToken();
        await supabase.auth.signOut();
        queryClient.clear();
      },
    });

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.bg }}
      contentContainerStyle={{ ...Layout.column, padding: Spacing.md, paddingBottom: insets.bottom + Spacing.xl, gap: Spacing.md }}>
      <Card style={{ gap: Spacing.sm }}>
        <AppText variant="section" tone="dim">
          Sign-in
        </AppText>
        <AppText tone="dim">{email}</AppText>
        <Row icon={<KeyRound size={20} color={colors.brand} strokeWidth={1.75} />} label="Change password" onPress={() => {
          changePassword.reset();
          setChanging(true);
        }} />
        <TwoFactorSwitch />
        <Row icon={<LogOut size={20} color={colors.brand} strokeWidth={1.75} />} label="Sign out" onPress={() => void signOut()} />
      </Card>

      <Card style={{ gap: Spacing.sm }}>
        <AppText variant="section" tone="dim">
          Privacy and AI
        </AppText>
        <AiSwitch />
        <CrowdSwitch />
      </Card>

      <Card style={{ gap: Spacing.xs }}>
        <AppText variant="section" tone="dim">
          Legal
        </AppText>
        {[
          { label: 'Terms of Service', url: TERMS_URL },
          { label: 'Privacy Policy', url: PRIVACY_URL },
          { label: 'How deletion works', url: DELETE_URL },
        ].map((l) => (
          <Pressable key={l.label} accessibilityRole="link" onPress={() => void openLink(l.url)} style={{ paddingVertical: Spacing.xs }}>
            <AppText tone="brand">{l.label}</AppText>
          </Pressable>
        ))}
      </Card>

      <Pressable
        accessibilityRole="button"
        onPress={() => {
          deleteAccount.reset();
          setDeleting(true);
        }}
        style={{ alignSelf: 'center', padding: Spacing.sm, marginTop: Spacing.lg }}>
        <AppText variant="caption" tone="dim" style={{ textDecorationLine: 'underline' }}>
          Delete my account
        </AppText>
      </Pressable>

      <DeleteAccountSheet
        key={`delete-${deleting}`}
        visible={deleting}
        warning={warning}
        isDeleting={deleteAccount.isPending}
        error={deleteAccount.error?.message ?? null}
        onDelete={doDelete}
        onClose={() => setDeleting(false)}
      />

      <PasswordSheet
        key={String(changing)}
        visible={changing}
        email={email}
        isSaving={changePassword.isPending}
        error={changePassword.error?.message ?? null}
        onSave={savePassword}
        onClose={() => setChanging(false)}
      />
    </ScrollView>
  );
}

function Row({ icon, label, onPress }: { icon: ReactNode; label: string; onPress: () => void }) {
  const colors = useTheme();
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: Spacing.sm,
        paddingVertical: Spacing.xs,
        backgroundColor: pressed ? colors.elevated : 'transparent',
      })}>
      {icon}
      <AppText variant="label" style={{ flex: 1 }}>
        {label}
      </AppText>
      <ChevronRight size={18} color={colors.textDim} strokeWidth={1.75} />
    </Pressable>
  );
}
