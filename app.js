const API = 'https://users.roblox.com/v1';
const FRIENDS_API = 'https://friends.roblox.com/v1';

const form = document.querySelector('#search-form');
const input = document.querySelector('#username');
const button = document.querySelector('#search-button');
const message = document.querySelector('#message');
const result = document.querySelector('#result');
const statsNote = document.querySelector('#stats-note');

async function getJson(url) {
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) {
    if (response.status === 404) throw new Error('Профиль не найден. Проверь ник и попробуй ещё раз.');
    if (response.status === 429) throw new Error('Roblox временно ограничил запросы. Подожди немного и попробуй снова.');
    throw new Error(`Roblox вернул ошибку (${response.status}). Попробуй позже.`);
  }
  return response.json();
}

async function findUser(username) {
  const data = await getJson(`${API}/usernames/users`);
  return data;
}

async function searchUser(username) {
  const response = await fetch(`${API}/usernames/users`, {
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

  const profile = await getJson(`${API}/users/${user.id}`);
  const counts = await Promise.allSettled([
    getJson(`${FRIENDS_API}/users/${user.id}/friends/count`),
    getJson(`${FRIENDS_API}/users/${user.id}/followers/count`),
    getJson(`${FRIENDS_API}/users/${user.id}/followings/count`)
  ]);
  return { user, profile, counts };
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

function showProfile({ user, profile, counts }) {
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
  avatar.hidden = true;
  placeholder.hidden = false;
  avatar.onload = () => { avatar.hidden = false; placeholder.hidden = true; };
  avatar.onerror = () => { avatar.hidden = true; placeholder.hidden = false; };
  avatar.src = `https://thumbnails.roblox.com/v1/users/avatar?userIds=${encodeURIComponent(user.id)}&size=150x150&format=Png&isCircular=false`;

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
      ? 'Не удалось связаться с Roblox. Проверь подключение и попробуй ещё раз.'
      : error.message;
    message.hidden = false;
  } finally {
    button.disabled = false;
    button.querySelector('span').textContent = 'Найти игрока';
  }
});
