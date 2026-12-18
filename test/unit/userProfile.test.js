import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { profileInitials, safeProfilePictureUrl } from '../../src/web/admin/userProfile.js';

describe('createUserProfile', () => {
  it('accepts only HTTP(S) profile picture URLs', () => {
    assert.equal(
      safeProfilePictureUrl('https://accounts.example/avatar.jpg', 'https://sigma.example/admin/'),
      'https://accounts.example/avatar.jpg',
    );
    assert.equal(
      safeProfilePictureUrl('javascript:alert(1)', 'https://sigma.example/admin/'),
      null,
    );
  });

  it('falls back to useful initials', () => {
    assert.equal(profileInitials('Aino Virtanen'), 'AV');
    assert.equal(profileInitials('Unknown'), 'U');
  });
});
