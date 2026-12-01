/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PASSWORD_CHANGED_BODY, passwordChangeMessage } from './password-change.ts';

test('a wrong current password says nothing changed', () => {
  assert.match(passwordChangeMessage('wrong_password'), /current password is not right/);
  assert.match(passwordChangeMessage('wrong_password'), /Nothing was changed/);
});

test('the limit names the wait and the way out', () => {
  assert.match(passwordChangeMessage('too_many_attempts', { retry_after_minutes: 15 }), /Wait 15 minutes/);
  assert.match(passwordChangeMessage('too_many_attempts'), /Forgot password/);
});

test('breach, reuse and session answers each have words', () => {
  assert.match(passwordChangeMessage('pwned_password'), /data breach/);
  assert.match(passwordChangeMessage('same_password'), /different/);
  assert.match(passwordChangeMessage('reauthentication_needed'), /sign back in/);
  assert.match(passwordChangeMessage('session_expired'), /sign back in/);
  assert.match(passwordChangeMessage('missing_current'), /current password/);
  assert.match(passwordChangeMessage('too_long'), /72/);
});

test('anything else is a calm generic line', () => {
  assert.match(passwordChangeMessage(undefined), /not changed/);
  assert.match(passwordChangeMessage('something_new'), /not changed/);
});

test('the success text mentions other devices and AI apps', () => {
  assert.match(PASSWORD_CHANGED_BODY, /other device/);
  assert.match(PASSWORD_CHANGED_BODY, /Connected AI/);
});
