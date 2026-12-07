/**
 * Found 2026-12-07 in a real-browser walk of the administrator screens: the user list turned a missing phone into the sentence
 * "No phone on file", and the edit form saved what it held, so opening a user without a phone and pressing Save wrote that sentence into
 * their record (it is long enough to pass the phone length rule). The screen is fixed; the server also reads those sentences as
 * "not provided", so a browser still running the old build cannot write them.
 */
import { describe, expect, it } from '@jest/globals';
import { createUserSchema, updateUserSchema } from '../modules/users/user.schema';

const base = { email: 'someone@examplecorp.example', password: 'secret1', roles: ['reception'] };

describe('user schemas: placeholder sentences are not data', () => {
  it('reads "No phone on file" as no phone on update', () => {
    const parsed = updateUserSchema.parse({ body: { phone: 'No phone on file', full_name: 'Some One' } });
    expect(parsed.body.phone).toBe('');
  });

  it('reads it as no phone on create', () => {
    const parsed = createUserSchema.parse({ body: { ...base, phone: 'No phone on file' } });
    expect(parsed.body.phone).toBe('');
  });

  it('keeps a real number, and still refuses one that is too short', () => {
    expect(updateUserSchema.parse({ body: { phone: '+1555911000111' } }).body.phone).toBe('+1555911000111');
    expect(() => updateUserSchema.parse({ body: { phone: '12345' } })).toThrow();
  });

  it('leaves the phone out when it is not sent', () => {
    expect(updateUserSchema.parse({ body: { full_name: 'Some One' } }).body.phone).toBeUndefined();
  });
});
