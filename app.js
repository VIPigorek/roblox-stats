const API_OFFICIAL_HOSTS = {
  users: 'https://users.roblox.com/v1',
  friends: 'https://friends.roblox.com/v1',
  thumbnails: 'https://thumbnails.roblox.com/v1'
};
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
const searchStatus = document.querySelector('#search-status');
const searchStatusText = document.querySelector('#search-status-text');
const pageLoader = document.querySelector('#site-loader');
let activeSearch = 0;

if (pageLoader) {
  pageLoader.hidden = false;
  requestAnimationFrame(() => pageLoader.classList.add('is-visible'));
  window.setTimeout(() => {
    pageLoader.classList.add('is-leaving');
    window.setTimeout(() => { pageLoader.hidden = true; }, 500);
  }, 900);
}

async function fetchApi(api, path, options = {}) {
  const officialUrl = `${API_OFFICIAL_HOSTS[api]}${path}`;
  const urls = [
    `https://api.allorigins.win/raw?url=${encodeURIComponent(officialUrl)}`,
    ...API_HOSTS[api].map((baseUrl) => `${baseUrl}${path}`)
  ];
  const controllers = urls.map(() => new AbortController());
  const attempts = urls.map((url, index) => {
    const controller = controllers[index];
    const timeout = window.setTimeout(() => controller.abort(), 3500);
    return fetch(url, { ...options, signal: controller.signal })
      .then((response) => {
        if (!response.ok) {
          const error = new Error(`Roblox API returned ${response.status}`);
          error.response = response;
          throw error;
        }
        return { response, controller };
      })
      .finally(() => window.clearTimeout(timeout));
  });

  let winnerController = null;
  try {
    const winner = await Promise.any(attempts);
    winnerController = winner.controller;
    return winner.response;
  } catch (error) {
    const responseError = error.errors?.find((attemptError) => attemptError.response);
    if (responseError) return responseError.response;
    throw error;
  } finally {
    controllers.forEach((controller) => {
      if (controller !== winnerController) controller.abort();
    });
  }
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

async function findUser(username) {
  const searchResults = await getJson(
    'users',
    `/users/search?keyword=${encodeURIComponent(username)}&limit=10`
  );
  const user = searchResults.data?.find(
    (candidate) => candidate.name?.toLowerCase() === username.toLowerCase()
  );
  if (!user) throw new Error('Игрок с таким ником не найден. Проверь написание и попробуй снова.');
  return user;
}

function setProgress(requestId, text, state = 'loading') {
  if (requestId !== activeSearch) return;
  searchStatus.dataset.state = state;
  searchStatusText.textContent = text;
  searchStatus.hidden = false;
}

function setCountLoading(id) {
  const value = document.querySelector(`#${id}`);
  value.textContent = '';
  value.classList.add('is-skeleton');
  value.closest('.stat-card').classList.add('is-loading');
}

function setCount(id, count) {
  const value = document.querySelector(`#${id}`);
  value.textContent = count ?? 'Недоступно';
  value.classList.remove('is-skeleton');
  value.classList.toggle('unavailable', count === null);
  value.closest('.stat-card').classList.remove('is-loading');
  value.classList.remove('value-pop');
  void value.offsetWidth;
  value.classList.add('value-pop');
}

function formatCount(data) {
  return typeof data.count === 'number' ? new Intl.NumberFormat('ru-RU').format(data.count) : null;
}

function showProfileShell(user, requestId) {
  document.querySelector('#display-name').textContent = user.displayName || user.name;
  document.querySelector('#profile-username').textContent = `@${user.name}`;
  document.querySelector('#description').textContent = 'Загружаю описание профиля…';
  document.querySelector('#description').classList.add('copy-loading');
  document.querySelector('#created-date').textContent = 'Загружаю…';
  document.querySelector('#created-date').classList.add('copy-loading');
  document.querySelector('#account-id').textContent = `ID ${user.id}`;

  const profileLink = document.querySelector('#profile-link');
  profileLink.href = `https://www.roblox.com/users/${encodeURIComponent(user.id)}/profile`;

  const avatar = document.querySelector('#avatar');
  avatar.hidden = true;
  avatar.removeAttribute('src');
  document.querySelector('#avatar-placeholder').hidden = false;
  for (const id of ['friends-count', 'followers-count', 'following-count']) setCountLoading(id);

  statsNote.hidden = true;
  result.setAttribute('aria-busy', 'true');
  result.hidden = false;
  setProgress(requestId, 'Нашёл аккаунт — загружаю профиль и счётчики…');
}

function showAvatar(avatarResult) {
  const avatar = document.querySelector('#avatar');
  const placeholder = document.querySelector('#avatar-placeholder');
  const avatarUrl = avatarResult.data?.[0]?.imageUrl;
  if (!avatarUrl) return;
  avatar.onload = () => { avatar.hidden = false; placeholder.hidden = true; };
  avatar.onerror = () => { avatar.hidden = true; placeholder.hidden = false; };
  avatar.src = avatarUrl;
}

async function loadProfileData(user, requestId) {
  let pending = 5;
  let unavailable = 0;

  function finishTask(label, failed = false) {
    if (requestId !== activeSearch) return;
    pending -= 1;
    if (failed) unavailable += 1;
    if (pending > 0) {
      setProgress(requestId, `${label} готово · загружаю ещё ${pending} ${pending === 1 ? 'показатель' : 'показателя'}…`);
      return;
    }

    result.setAttribute('aria-busy', 'false');
    statsNote.hidden = unavailable === 0;
    statsNote.textContent = unavailable
      ? 'Часть данных временно недоступна. Остальная статистика уже загружена.'
      : '';
    setProgress(requestId, unavailable ? 'Готово · часть данных недоступна' : 'Готово · профиль и статистика обновлены', 'done');
  }

  async function loadTask(label, promise, onSuccess, onFailure) {
    try {
      const data = await promise;
      if (requestId !== activeSearch) return;
      onSuccess(data);
      finishTask(label);
    } catch {
      if (requestId !== activeSearch) return;
      onFailure();
      finishTask(label, true);
    }
  }

  await Promise.all([
    loadTask('Профиль', getJson('users', `/users/${user.id}`), (profile) => {
      document.querySelector('#display-name').textContent = profile.displayName || user.displayName || user.name;
      document.querySelector('#description').textContent = profile.description || 'У этого игрока нет описания профиля.';
      document.querySelector('#description').classList.remove('copy-loading');
      document.querySelector('#created-date').textContent = new Intl.DateTimeFormat('ru-RU', {
        day: 'numeric', month: 'long', year: 'numeric'
      }).format(new Date(profile.created));
      document.querySelector('#created-date').classList.remove('copy-loading');
    }, () => {
      document.querySelector('#description').textContent = 'Описание профиля сейчас недоступно.';
      document.querySelector('#description').classList.remove('copy-loading');
      document.querySelector('#created-date').textContent = 'Недоступно';
      document.querySelector('#created-date').classList.remove('copy-loading');
    }),
    loadTask('Друзья', getJson('friends', `/users/${user.id}/friends/count`), (data) => {
      setCount('friends-count', formatCount(data));
    }, () => setCount('friends-count', null)),
    loadTask('Подписчики', getJson('friends', `/users/${user.id}/followers/count`), (data) => {
      setCount('followers-count', formatCount(data));
    }, () => setCount('followers-count', null)),
    loadTask('Подписки', getJson('friends', `/users/${user.id}/followings/count`), (data) => {
      setCount('following-count', formatCount(data));
    }, () => setCount('following-count', null)),
    loadTask('Аватар', getJson('thumbnails', `/users/avatar?userIds=${encodeURIComponent(user.id)}&size=150x150&format=Png&isCircular=false`), showAvatar, () => {})
  ]);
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

  const requestId = ++activeSearch;
  button.disabled = true;
  button.querySelector('span').textContent = 'Ищем…';
  message.hidden = true;
  searchStatus.hidden = true;
  result.hidden = true;

  try {
    setProgress(requestId, 'Ищу аккаунт Roblox…');
    const user = await findUser(username);
    if (requestId !== activeSearch) return;
    showProfileShell(user, requestId);
    button.disabled = false;
    button.querySelector('span').textContent = 'Найти игрока';
    void loadProfileData(user, requestId);
  } catch (error) {
    if (requestId !== activeSearch) return;
    searchStatus.hidden = true;
    message.textContent = error instanceof TypeError || error.name === 'AggregateError'
      ? 'Не удалось подключиться к Roblox. Возможно, Roblox или прокси временно недоступны.'
      : error.message;
    message.hidden = false;
  } finally {
    if (requestId === activeSearch) {
      button.disabled = false;
      button.querySelector('span').textContent = 'Найти игрока';
    }
  }
});
