const API_HOSTS = {
  users: ['https://users.roproxy.com/v1', 'https://users.roblox.com/v1'],
  friends: ['https://friends.roproxy.com/v1', 'https://friends.roblox.com/v1'],
  thumbnails: ['https://thumbnails.roproxy.com/v1', 'https://thumbnails.roblox.com/v1']
};

const form = document.querySelector('#search-form');
const input = document.querySelector('#username');
const button = document.querySelector('#search-button');
const message = document.querySelector('#message');
const result = document.querySelector('#result');
const statsNote = document.querySelector('#stats-note');

async function fetchApi(api, path, options = {}) {
  let lastResponse = null;
  let lastError = null;

  for (const baseUrl of API_HOSTS[api]) {
    try {
      const response = await fetch(`${baseUrl}${path}`, options);
      if (response.status < 500 && response.status !== 429) return response;
      lastResponse = response;
    } catch (error) {
      lastError = error;
    }
  }

  if (lastResponse) return lastResponse;
  throw lastError ?? new Error('Roblox API is unavailable.');
}

async function getJson(api, path) {
  const response = await fetchApi(api, path, { headers: { Accept: 'application/json' } });
  if (!response.ok) {
    if (response.status === 404) throw new Error('Профиль не найден. Проверь ник и попробуй ещё раз.');
    if (response.status === 429) throw new Error('Roblox временно ограничил запросы. Подожди немного и попробуй снова.');
    throw new Error(`Roblox вернул ошибку (${response.status}). Попробуй позже.`);
  }
  return response.json();
}

async function searchUser(username) {
  const response = await fetchApi('users', '/usernames/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ usernames: [username], excludeBannedUsers: false })
  });
  if (!response.ok) {
    if (response.status === 429) throw new Error('Roblox временно ограничил запросы. Подожди немного и попробуй снова.');
    throw new Error(`Не удалось выполнить поиск в Roblox (${response.status}). Попробуй позже.`);
  }
  const data = await response.json();
  const user = data.data?.[0];
  if (!user) throw new Error('Игрок с таким ником не найден. Проверь написание и попробуй снова.');

  const [profile, friends, followers, following, avatar] = await Promise.allSettled([
    getJson('users', `/users/${user.id}`),
    getJson('friends', `/users/${user.id}/friends/count`),
    getJson('friends', `/users/${user.id}/followers/count`),
    getJson('friends', `/users/${user.id}/followings/count`),
    getJson('thumbnails', `/users/avatar?userIds=${encodeURIComponent(user.id)}&size=150x150&format=Png&isCircular=false`)
  ]);
  if (profile.status === 'rejected') throw profile.reason;
  return { user, profile: profile.value, counts: [friends, followers, following], avatar };
}

function formatCount(resultItem) {
  if (resultItem.status !== 'fulfilled' || typeof resultItem.value.count !== 'number') return null;
  return new Intl.NumberFormat('ru-RU').format(resultItem.value.count);
}

function setCount(id, count) {
  const element = document.querySelector(`#${id}`);
  element.textContent = count ?? 'Недоступно';
  element.classList.toggle('unavailable', count === null);
}

function showProfile({ user, profile, counts, avatar: avatarResult }) {
  document.querySelector('#display-name').textContent = profile.displayName || user.displayName || user.name;
  document.querySelector('#profile-username').textContent = `@${profile.name || user.name}`;
  document.querySelector('#description').textContent = profile.description || 'У этого игрока нет описания профиля.';
  document.querySelector('#created-date').textContent = new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric', month: 'long', year: 'numeric'
  }).format(new Date(profile.created));
  document.querySelector('#account-id').textContent = `ID ${user.id}`;

  const profileLink = document.querySelector('#profile-link');
  profileLink.href = `https://www.roblox.com/users/${encodeURIComponent(user.id)}/profile`;

  const avatar = document.querySelector('#avatar');
  const placeholder = document.querySelector('#avatar-placeholder');
  const avatarUrl = avatarResult.status === 'fulfilled' ? avatarResult.value.data?.[0]?.imageUrl : null;
  avatar.hidden = true;
  placeholder.hidden = false;
  if (avatarUrl) {
    avatar.onload = () => { avatar.hidden = false; placeholder.hidden = true; };
    avatar.onerror = () => { avatar.hidden = true; placeholder.hidden = false; };
    avatar.src = avatarUrl;
  } else {
    avatar.removeAttribute('src');
  }

  const values = counts.map(formatCount);
  setCount('friends-count', values[0]);
  setCount('followers-count', values[1]);
  setCount('following-count', values[2]);
  const unavailableCount = values.filter((value) => value === null).length;
  statsNote.hidden = unavailableCount === 0;
  statsNote.textContent = unavailableCount
    ? 'Некоторые счётчики сейчас недоступны в Roblox. Остальные данные профиля показаны.'
    : '';
  result.hidden = false;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const username = input.value.trim();
  if (!username) {
    message.textContent = 'Введи ник игрока Roblox.';
    message.hidden = false;
    input.focus();
    return;
  }

  button.disabled = true;
  button.querySelector('span').textContent = 'Ищем…';
  message.hidden = true;
  result.hidden = true;
  statsNote.hidden = true;
  try {
    const data = await searchUser(username);
    showProfile(data);
  } catch (error) {
    message.textContent = error instanceof TypeError
      ? 'Не удалось подключиться к Roblox. Возможно, Roblox или прокси временно недоступны.'
      : error.message;
    message.hidden = false;
  } finally {
    button.disabled = false;
    button.querySelector('span').textContent = 'Найти игрока';
  }
});
