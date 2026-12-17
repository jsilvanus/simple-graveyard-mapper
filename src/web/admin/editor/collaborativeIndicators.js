/**
 * Collaborative editing indicators for real-time user activity.
 * Shows who's editing the map and what elements they're working on.
 */

import { api, mapPath } from '../api.js';

/**
 * Create collaborative indicator panel.
 * @param {string} tenant - Tenant ID
 * @param {string} graveyardId - Graveyard ID
 * @returns {HTMLElement}
 */
export function createCollaborativeIndicator(tenant, graveyardId) {
  const panel = document.createElement('div');
  panel.className = 'collaborative-indicator';
  panel.style.cssText = `
    position: fixed;
    top: 58px;
    right: 10px;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 0.3em;
    padding: 0.5em;
    max-width: 200px;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
    z-index: 1000;
  `;

  const title = document.createElement('div');
  title.style.cssText = `
    font-size: 0.75em;
    font-weight: bold;
    color: var(--mute);
    margin-bottom: 0.3em;
    cursor: move;
    user-select: none;
    touch-action: none;
  `;
  title.textContent = 'Active Users';
  title.title = 'Drag to move';

  const usersList = document.createElement('div');
  usersList.className = 'collaborative-users-list';
  usersList.style.cssText = `
    display: flex;
    flex-direction: column;
    gap: 0.2em;
  `;

  panel.append(title, usersList);

  let drag = null;
  const onPointerMove = (event) => {
    if (!drag) return;
    const maxX = Math.max(0, window.innerWidth - panel.offsetWidth);
    const maxY = Math.max(0, window.innerHeight - panel.offsetHeight);
    panel.style.left = `${Math.max(0, Math.min(maxX, event.clientX - drag.x))}px`;
    panel.style.top = `${Math.max(0, Math.min(maxY, event.clientY - drag.y))}px`;
    panel.style.right = 'auto';
  };
  const endDrag = () => {
    drag = null;
  };
  title.addEventListener('pointerdown', (event) => {
    const rect = panel.getBoundingClientRect();
    drag = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    title.setPointerCapture(event.pointerId);
  });
  title.addEventListener('pointermove', onPointerMove);
  title.addEventListener('pointerup', endDrag);
  title.addEventListener('pointercancel', endDrag);

  // Store references
  panel._graveyardId = graveyardId;
  panel._usersList = usersList;

  let activityLoading = false;
  // Load initial activity
  activityLoading = true;
  loadUserActivity(tenant, graveyardId, usersList).finally(() => {
    activityLoading = false;
  });

  // Auto-refresh every 3 seconds
  const refreshInterval = setInterval(() => {
    if (!activityLoading) {
      activityLoading = true;
      loadUserActivity(tenant, graveyardId, usersList).finally(() => {
        activityLoading = false;
      });
    }
  }, 3000);

  // Cleanup function
  panel.dispose = () => {
    clearInterval(refreshInterval);
    title.removeEventListener('pointermove', onPointerMove);
  };

  return panel;
}

/**
 * Load and display current user activity.
 * @param {string} tenant
 * @param {string} graveyardId
 * @param {HTMLElement} container
 */
async function loadUserActivity(tenant, graveyardId, container) {
  try {
    const base = mapPath(tenant, graveyardId);
    // Fetch current user activity from recent edits
    const response = await api(`${base}map/history?limit=1&page=0`);

    if (!response.edits || response.edits.length === 0) {
      showNoActivity(container);
      return;
    }

    container.innerHTML = '';

    // Group by user (from most recent edits)
    const userMap = new Map();

    // Get last 10 edits to show active users
    const historyResponse = await api(`${base}map/history?limit=10&page=0`);

    if (historyResponse.edits) {
      for (const edit of historyResponse.edits) {
        if (!userMap.has(edit.user_id)) {
          userMap.set(edit.user_id, {
            userId: edit.user_id,
            userName: edit.user_name ?? null,
            lastEdit: edit.created_at,
            recentElements: [],
            editCount: 0,
          });
        }

        const user = userMap.get(edit.user_id);
        user.editCount++;
        if (user.recentElements.length < 2) {
          user.recentElements.push({
            elementId: edit.element_id,
            operation: edit.operation,
          });
        }
      }
    }

    // Display active users
    if (userMap.size === 0) {
      showNoActivity(container);
      return;
    }

    const sortedUsers = Array.from(userMap.values()).sort(
      (a, b) => new Date(b.lastEdit) - new Date(a.lastEdit),
    );

    for (const user of sortedUsers) {
      const userEl = createUserIndicator(user);
      container.append(userEl);
    }
  } catch (err) {
    console.error('Failed to load user activity:', err);
    showNoActivity(container);
  }
}

/**
 * Create user activity indicator element.
 * @param {Object} user - User activity data
 * @returns {HTMLElement}
 */
function createUserIndicator(user) {
  const el = document.createElement('div');
  el.className = 'collaborative-user-item';
  el.style.cssText = `
    padding: 0.3em 0.4em;
    background: var(--bg);
    border-radius: 0.2em;
    font-size: 0.75em;
    display: flex;
    align-items: center;
    gap: 0.3em;
  `;

  // User avatar (colored dot)
  const avatar = document.createElement('div');
  avatar.style.cssText = `
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: ${getColorForUser(user.userId)};
    flex-shrink: 0;
    animation: pulse 2s infinite;
  `;
  avatar.classList.add('active-user-avatar');

  // User info
  const info = document.createElement('div');
  info.style.cssText = `
    flex: 1;
    min-width: 0;
  `;

  const userId = document.createElement('div');
  userId.style.cssText = `
    color: var(--text);
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  `;
  userId.textContent = user.userName ? formatUserName(user.userName) : formatUserId(user.userId);

  const activity = document.createElement('div');
  activity.style.cssText = `
    color: var(--mute);
    font-size: 0.7em;
  `;

  if (user.recentElements.length > 0) {
    const elements = user.recentElements.map((e) => `${e.operation} ${e.elementId}`).join(', ');
    activity.textContent = elements;
  } else {
    activity.textContent = `${user.editCount} edits`;
  }

  info.append(userId, activity);
  el.append(avatar, info);

  return el;
}

/**
 * Format user ID for display (extract username or email).
 * @param {string} userId
 * @returns {string}
 */
function formatUserName(name) {
  return name.trim().slice(0, 80) || 'Unknown';
}

function formatUserId(userId) {
  if (!userId) return 'Unknown';

  // If it's an email
  if (userId.includes('@')) {
    return userId.split('@')[0];
  }

  // If it's a UUID/long ID, show first 8 chars
  if (userId.length > 12) {
    return userId.substring(0, 8);
  }

  return userId;
}

/**
 * Get consistent color for user based on ID.
 * @param {string} userId
 * @returns {string}
 */
function getColorForUser(userId) {
  const colors = ['#3498db', '#e74c3c', '#2ecc71', '#f39c12', '#9b59b6', '#1abc9c', '#34495e'];
  let hash = 0;

  for (let i = 0; i < userId.length; i++) {
    hash = (hash << 5) - hash + userId.charCodeAt(i);
    hash = hash & hash; // Convert to 32-bit integer
  }

  return colors[Math.abs(hash) % colors.length];
}

/**
 * Show no activity message.
 * @param {HTMLElement} container
 */
function showNoActivity(container) {
  container.innerHTML = '';

  const empty = document.createElement('div');
  empty.style.cssText = `
    color: var(--mute);
    font-size: 0.75em;
    padding: 0.3em;
  `;
  empty.textContent = 'No active users';

  container.append(empty);
}

/**
 * Highlight an element being edited by another user.
 * @param {HTMLElement} svgElement - SVG element in map
 * @param {string} userId - User ID editing element
 */
export function highlightUserElement(svgElement, userId) {
  if (!svgElement) return;

  const color = getColorForUser(userId);

  // Add glow effect
  svgElement.style.filter = `drop-shadow(0 0 3px ${color})`;
  svgElement.style.strokeWidth = (Number(svgElement.getAttribute('stroke-width')) || 1) + 1;
  svgElement.style.stroke = color;
  svgElement.style.opacity = '0.8';

  // Auto-remove after 2 seconds of inactivity
  setTimeout(() => {
    svgElement.style.filter = '';
    svgElement.style.strokeWidth = '';
    svgElement.style.stroke = '';
    svgElement.style.opacity = '';
  }, 2000);
}

/**
 * Show real-time edit notification.
 * @param {Object} edit - Edit data
 * @param {string} userId - User who made edit
 */
export function showEditNotification(edit, userId) {
  const notification = document.createElement('div');
  notification.style.cssText = `
    position: fixed;
    bottom: 20px;
    left: 20px;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 0.3em;
    padding: 0.5em 0.8em;
    font-size: 0.85em;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
    z-index: 999;
    max-width: 250px;
  `;

  const color = getColorForUser(userId);
  const userDisplay = formatUserId(userId);

  notification.innerHTML = `
    <div style="display: flex; gap: 0.3em; align-items: center;">
      <div style="width: 6px; height: 6px; border-radius: 50%; background: ${color}; flex-shrink: 0;"></div>
      <div>
        <strong>${userDisplay}</strong> ${edit.operation.toLowerCase()} 
        <code style="background: var(--bg); padding: 0.1em 0.2em; border-radius: 0.1em;">${edit.element_id}</code>
      </div>
    </div>
  `;

  document.body.append(notification);

  // Auto-dismiss after 3 seconds
  setTimeout(() => {
    notification.remove();
  }, 3000);
}
