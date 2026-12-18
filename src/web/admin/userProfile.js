export function profileInitials(name) {
  const parts = String(name || 'Unknown')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '?';
  return parts
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase();
}

export function safeProfilePictureUrl(value, baseUrl) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value, baseUrl);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Creates a reusable profile avatar with a hover/focus profile card.
 * @param {{ name?: string|null, pictureUrl?: string|null, size?: number, card?: boolean }} options
 */
export function createUserProfile({ name = null, pictureUrl = null, size = 28, card = true } = {}) {
  const displayName =
    typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : 'Unknown';
  const wrapper = document.createElement('span');
  wrapper.className = 'user-profile';
  wrapper.style.setProperty('--profile-size', `${size}px`);
  wrapper.tabIndex = card ? 0 : -1;
  wrapper.setAttribute('aria-label', displayName);

  const avatar = document.createElement('span');
  avatar.className = 'user-profile-avatar';
  const picture = safeProfilePictureUrl(pictureUrl, globalThis.location?.href);
  if (picture) {
    const image = document.createElement('img');
    image.src = picture;
    image.alt = '';
    image.loading = 'lazy';
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('error', () => {
      image.remove();
      avatar.textContent = profileInitials(displayName);
    });
    avatar.append(image);
  } else {
    avatar.textContent = profileInitials(displayName);
  }
  wrapper.append(avatar);

  if (card) {
    const profileCard = document.createElement('span');
    profileCard.className = 'user-profile-card';
    profileCard.setAttribute('role', 'tooltip');

    const cardName = document.createElement('strong');
    cardName.textContent = displayName;
    profileCard.append(cardName);

    wrapper.append(profileCard);
  }

  return wrapper;
}
