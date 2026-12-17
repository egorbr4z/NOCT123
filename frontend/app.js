const icons = {
  pause: '<path d="M8 5v14M16 5v14" stroke-width="3"/>',
  play: '<path d="M7 4v16l13-8Z" fill="currentColor" stroke="none"/>',
  star: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 1C13.1 8.3 15.7 10.9 23 12c-7.3 1.1-9.9 3.7-11 11C10.9 15.7 8.3 13.1 1 12 8.3 10.9 10.9 8.3 12 1Z"/></svg>',
  gift: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v8h14v-8M12 8v12M12 8c-6 0-7-2-5.5-3.5S11 4 12 8c1-4 4-5 5.5-3.5S18 8 12 8Z"/>',
  at: '<circle cx="11" cy="12" r="3"/><path d="M14 9v5a2 2 0 0 0 4 0v-2a7 7 0 1 0-4 6.3"/>',
  ton: '<path d="M5 6h14a1 1 0 0 1 .9 1.5L12 20 4.1 7.5A1 1 0 0 1 5 6Zm7 0v14"/>',
  heart: '<path d="M20.8 8.8c0 3.9-8.8 9.5-8.8 9.5S3.2 12.7 3.2 8.8a4.5 4.5 0 0 1 8.8-1 4.5 4.5 0 0 1 8.8 1Z"/>',
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4 4"/>',
  sort: '<path d="M4 6h16M7 12h10m-7 6h4"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/>',
  telegram: '<path d="m3 11 17-6-4 14-5-4-3 3v-6l8-5-10 6z" fill="currentColor" stroke="none"/>'
};

const icon = name => icons[name].startsWith('<svg') ? icons[name] :
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`;
const symbol = name => `<span aria-hidden="true" data-icon="${name}">${icon(name)}</span>`;
document.querySelectorAll('[data-icon]').forEach(element => {
  element.innerHTML = icon(element.dataset.icon);
  element.setAttribute('aria-hidden', 'true');
});
const gifts = [
  { slug: 'plushpepe-239', name: 'Plush Pepe', serial: 239, category: 'characters' },
  { slug: 'lolpop-12548', name: 'Lol Pop', serial: 12548, category: 'treats' },
  { slug: 'durovscap-96', name: 'Durov’s Cap', serial: 96, category: 'accessories' },
  { slug: 'diamondring-5087', name: 'Diamond Ring', serial: 5087, category: 'accessories' },
  { slug: 'preciouspeach-1', name: 'Precious Peach', serial: 1, category: 'treats' },
  { slug: 'santahat-12686', name: 'Santa Hat', serial: 12686, category: 'accessories' },
  { slug: 'snoopdogg-301', name: 'Snoop Dogg', serial: 301, category: 'characters' },
  { slug: 'snakebox-175486', name: 'Snake Box', serial: 175486, category: 'characters' }
];
const $ = selector => document.querySelector(selector);
const accountPage = 'accountPage' in document.documentElement.dataset;
const accountUrl = location.protocol === 'file:' ? 'http://127.0.0.1:3000/account' : '/account';
const previewGrid = $('#preview-grid');
const grid = $('#gift-grid');
const catalogResults = $('#catalog-results');
const catalogSkeleton = $('#catalog-skeleton');
const search = $('#search');
if (accountPage) search.value = (new URLSearchParams(location.search).get('q') ?? '').slice(0, search.maxLength);
const sort = $('#sort');
const empty = $('#empty');
const savedToggle = $('#saved-toggle');
const accountToggle = $('#account-toggle');
const accountCatalog = $('#account-gifts');
const catalogFreshness = $('#catalog-freshness');
const catalogRefresh = $('#catalog-refresh');
const catalogTail = $('#catalog-tail');
const catalogProgress = $('#catalog-progress');
const catalogRetry = $('#catalog-retry');
const modal = $('#modal');
const modalContent = $('#modal-content');
const modalFrame = $('.modal-frame');
const header = $('.header');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const pointerEffects = window.matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
const formatRate = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const sorters = {
  name: (a, b) => a.name.localeCompare(b.name),
  serial: (a, b) => a.serial - b.serial
};
const officialArtwork = slug => `assets/${slug}.webp`;
let shopGifts = [];
let remoteCatalog = false;
let feed;
let accountLoaded = false;
let previewGifts = [];
let savedOnly = false;
let catalogSearchTimer;
let closingModal = false;
let scrollFrame = 0;
let quote;
let quoteLoading = true;
let toastTimer;
let favoriteSlugs = new Set();
try {
  const saved = JSON.parse(localStorage.getItem('noct:favorites') || '[]');
  if (Array.isArray(saved)) favoriteSlugs = new Set(saved);
} catch {}

function currentCatalogFilters() {
  return { query: search.value.trim(), sort: sort.value, favorites: savedOnly };
}

function usingCatalogFilters(state) {
  const filters = currentCatalogFilters();
  return state.query === filters.query && state.sort === filters.sort && state.favorites === filters.favorites;
}

const normalizeGiftSearch = value => value.toLowerCase().replaceAll('’', "'").trim().replace(/\s+/g, ' ');

function localGiftQuery(value) {
  const link = /^(?:https?:\/\/)?t\.me\/nft\/([a-z0-9]+-[0-9]+)(?:[/?#].*)?$/i.exec(value);
  return normalizeGiftSearch((link?.[1] ?? value).replace(/#\s*(?=\d)/g, ' '));
}

const animations = new WeakMap();
async function fade(element, opacity, duration) {
  const start = Number(getComputedStyle(element).opacity);
  animations.get(element)?.cancel();
  if (reducedMotion.matches || start === opacity) {
    element.style.opacity = String(opacity);
    return;
  }
  const animation = element.animate([{ opacity: start }, { opacity }], { duration, fill: 'both', easing: 'ease-in-out' });
  animations.set(element, animation);
  try { await animation.finished; } catch { return; }
  element.style.opacity = String(opacity);
  animations.delete(element);
  animation.cancel();
}

const clamp = value => Math.max(0, Math.min(1, value));
const showcase = $('.showcase');
const deck = $('.deck');
const slides = $('.slides');
const playback = $('.playback');
const giftsSection = $('#gifts');
const namesSection = $('#usernames');
const navigation = [...document.querySelectorAll('.navigation a')];
const selection = [gifts[2], gifts[4], gifts[0], gifts[3], gifts[1]];
let featured = 0;
let paused = reducedMotion.matches;
let pointerStart;

selection.forEach((gift, index) => {
  const card = document.createElement('button');
  card.className = 'collectible';
  card.type = 'button';
  card.innerHTML = `<img src="${officialArtwork(gift.slug)}" alt="">
    <span class="caption">${gift.name}<small>#${gift.serial}</small></span>`;
  card.addEventListener('click', () => {
    if (featured === index) openGift(gift);
    else selectGift(index);
  });
  deck.append(card);
  const marker = document.createElement('button');
  marker.type = 'button';
  marker.setAttribute('aria-label', `Показать ${gift.name}`);
  marker.innerHTML = '<i></i>';
  marker.addEventListener('click', () => selectGift(index));
  slides.append(marker);
});

function selectGift(index) {
  featured = (index + selection.length) % selection.length;
  selection.forEach((gift, i) => {
    const distance = (i - featured + selection.length) % selection.length;
    const slot = ['front', 'right', 'back', 'back', 'left'][distance];
    const card = deck.children[i];
    card.dataset.slot = slot;
    card.inert = slot === 'back';
    card.setAttribute('aria-label', `${distance ? 'Показать' : 'Открыть'} ${gift.name} №${gift.serial}`);
    slides.children[i].setAttribute('aria-current', String(i === featured));
  });
}

function updatePlayback() {
  const hold = paused || document.hidden || modal.open;
  showcase.style.setProperty('--running', hold ? 'paused' : 'running');
  showcase.classList.toggle('paused', paused);
}

async function setPaused(value, animate = true) {
  paused = value;
  updatePlayback();
  playback.setAttribute('aria-label', paused ? 'Запустить показ' : 'Приостановить показ');
  if (animate) await fade(playback, 0, 170);
  playback.innerHTML = symbol(paused ? 'play' : 'pause');
  if (animate) await fade(playback, 1, 230);
}

playback.addEventListener('click', () => setPaused(!paused));
slides.addEventListener('animationend', event => {
  if (event.animationName === 'fill-track' && !paused) selectGift(featured + 1);
});
deck.addEventListener('pointermove', event => {
  if (reducedMotion.matches || event.pointerType !== 'mouse') return;
  const box = showcase.getBoundingClientRect();
  deck.style.setProperty('--yaw', `${((event.clientX - box.left) / box.width - .5) * 18}deg`);
  deck.style.setProperty('--pitch', `${(.5 - (event.clientY - box.top) / box.height) * 14}deg`);
});
deck.addEventListener('pointerleave', () => {
  deck.style.removeProperty('--pitch');
  deck.style.removeProperty('--yaw');
});
deck.addEventListener('touchstart', event => {
  pointerStart = event.touches[0];
}, { passive: true });
deck.addEventListener('touchend', event => {
  if (!pointerStart) return;
  const dx = event.changedTouches[0].clientX - pointerStart.clientX;
  const dy = event.changedTouches[0].clientY - pointerStart.clientY;
  if (Math.abs(dx) > Math.max(40, Math.abs(dy))) {
    if (event.cancelable) event.preventDefault();
    selectGift(featured - Math.sign(dx));
  }
  pointerStart = undefined;
});
document.addEventListener('visibilitychange', updatePlayback);
modal.addEventListener('close', updatePlayback);
reducedMotion.addEventListener('change', () => setPaused(reducedMotion.matches, false));
selectGift(0);
setPaused(paused, false);

function updateScrollEffects() {
  scrollFrame = 0;
  if (accountPage) return;
  const height = window.innerHeight;
  const headerBottom = header.getBoundingClientRect().bottom;
  const nearEnd = window.scrollY + height >= document.documentElement.scrollHeight - 3;
  const activeSection = namesSection.getBoundingClientRect().top < height * .48 || (nearEnd && window.scrollY > 0)
    ? '#usernames' : giftsSection.getBoundingClientRect().top < height * .4 ? '#gifts' : '';
  for (const link of navigation) {
    if (link.hash === activeSection) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
  if (reducedMotion.matches) {
    showcase.style.removeProperty('opacity');
    showcase.style.removeProperty('translate');
    showcase.style.removeProperty('--spread');
    return;
  }
  const elements = [...document.querySelectorAll('[data-scroll]')];
  const bounds = elements.map(element => element.getBoundingClientRect());
  const heroHeight = showcase.offsetHeight || 400;
  const collapse = clamp((headerBottom - showcase.offsetTop + window.scrollY + 45) / (heroHeight * .95));
  showcase.style.setProperty('--spread', (1 - collapse * .94).toFixed(3));
  showcase.style.opacity = String(1 - collapse ** 2);
  showcase.style.translate = `0 ${collapse * 45}px`;
  elements.forEach((element, index) => {
    const box = bounds[index];
    const offset = parseFloat(element.style.getPropertyValue('--scroll-offset')) || 0;
    const exit = clamp((box.bottom - offset - headerBottom - 16) / Math.min(330, box.height * .92 + 20));
    const enter = clamp((height - box.top + offset - 6) / Math.min(235, height * .29, box.height + 75));
    const progress = Math.min(enter, exit);
    element.style.setProperty('--scroll-opacity', (progress * progress * (3 - 2 * progress)).toFixed(3));
    element.style.setProperty('--scroll-offset', `${((1 - enter) * 48 - (1 - exit) * 36).toFixed(1)}px`);
  });
}

function scheduleScrollEffects() {
  if (!scrollFrame) scrollFrame = requestAnimationFrame(updateScrollEffects);
}

function picture(gift, extraClass = '') {
  const image = gift.imageUrl ? safeHttps(gift.imageUrl) : officialArtwork(gift.slug);
  return `<span class="gift-picture ${extraClass}">
    <span class="gift-placeholder" ${image ? 'hidden' : ''}>${symbol('gift')}<span>Изображение недоступно</span></span>
    ${image ? `<img src="${escapeHtml(image)}" alt="" decoding="async" ${extraClass ? '' : 'loading="lazy"'}>` : ''}
  </span>`;
}

function handleArtwork(container) {
  for (const img of container.querySelectorAll('img')) {
    img.addEventListener('error', () => {
      img.hidden = true;
      img.previousElementSibling.hidden = false;
    }, { once: true });
  }
}

catalogSkeleton.innerHTML = Array.from({ length: 4 }, () => `<div class="noct-card gift-loading">
  <div class="gift-picture noct-skeleton"></div>
  <div class="gift-info"><span class="noct-skeleton"></span><span class="noct-skeleton"></span></div>
</div>`).join('');

const giftCard = (gift, index, stagger = true, favorites = true) => `<article class="noct-card gift-card"${stagger && index < 12 ? ` data-enter style="--gift-delay:${index * 30}ms"` : ''}>
    <button class="gift-open" type="button" data-open-gift="${gift.slug}" aria-label="Открыть ${escapeHtml(gift.name)} №${gift.serial}">
      ${picture(gift)}
      <span class="gift-info"><span class="gift-name">${escapeHtml(gift.name)}</span><span class="gift-serial noct-number">#${gift.serial}</span>
      ${Number.isSafeInteger(gift.amountRubKopecks) ? `<strong class="listing-price noct-number">${gift.estimated ? '≈ ' : ''}${money(gift.amountRubKopecks)}</strong>` : ''}</span>
    </button>
    ${favorites ? `<button class="icon-button favorite" type="button" aria-label="Избранное: ${escapeHtml(gift.name)}" aria-pressed="${favoriteSlugs.has(gift.slug)}" data-favorite="${gift.slug}">${symbol('heart')}</button>` : ''}
  </article>`;

function renderGifts(animate = true, initialPage) {
  clearTimeout(catalogSearchTimer);
  const filters = currentCatalogFilters();
  savedToggle.setAttribute('aria-pressed', String(filters.favorites));
  $('#account-gift-title').textContent = filters.favorites ? 'Избранное' : 'Каталог подарков';
  animations.get(catalogResults)?.cancel();
  catalogResults.style.opacity = animate && !reducedMotion.matches ? '0.7' : '1';
  if (remoteCatalog) {
    startFeed(filters, initialPage);
    if (animate) void fade(catalogResults, 1, 250);
    return;
  }
  const query = localGiftQuery(filters.query);
  const filtered = shopGifts.filter(gift => {
    if (filters.favorites && !favoriteSlugs.has(gift.slug)) return false;
    const label = normalizeGiftSearch(`${gift.name} ${gift.serial}`);
    return label.includes(query) || gift.slug.toLowerCase().includes(query) ||
      Boolean(gift.telegramUrl && localGiftQuery(gift.telegramUrl).includes(query));
  });
  if (sorters[filters.sort]) filtered.sort(sorters[filters.sort]);
  grid.innerHTML = filtered.map((gift, index) => giftCard(gift, index)).join('');
  handleArtwork(grid);
  showCatalogEmpty(filtered.length);
  if (animate) void fade(catalogResults, 1, 250);
}

function toast(text) {
  const element = $('#toast');
  element.textContent = text;
  element.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove('show'), 2600);
}

async function openModal(html, { themed = false, previewOrigin } = {}) {
  if (closingModal) return;
  const replacing = modal.open;
  if (replacing) await fade(modalContent, 0, 190);
  if (closingModal) return;
  modal.classList.toggle('noct-theme', themed);
  modalContent.innerHTML = html;
  handleArtwork(modalContent);
  if (replacing) {
    await fade(modalContent, 1, 290);
  } else {
    modalContent.style.opacity = '';
    modalFrame.style.opacity = '0';
    modal.showModal();
    updatePlayback();
    const preview = previewOrigin && modalContent.querySelector('.detail-picture');
    if (preview && !reducedMotion.matches) {
      const target = preview.getBoundingClientRect();
      const scale = previewOrigin.width / target.width;
      preview.animate([
        { transform: `translate(${previewOrigin.left - target.left}px, ${previewOrigin.top - target.top}px) scale(${scale})`, opacity: 0.3 },
        { transform: 'none', opacity: 1 }
      ], { duration: 450, easing: getComputedStyle(modal).getPropertyValue('--ease-out') });
    }
    await fade(modalFrame, 1, 200);
  }
}

async function closeModal() {
  if (closingModal || !modal.open) return;
  closingModal = true;
  await fade(modalFrame, 0, 210);
  modal.close();
  closingModal = false;
}

function traitValue(trait) {
  if (!trait?.name) return '<span class="detail-muted">Недоступно</span>';
  const rarityLabels = { uncommon: 'Необычный', rare: 'Редкий', epic: 'Эпический', legendary: 'Легендарный' };
  const rarity = Number.isInteger(trait.rarityPermille) ?
    new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 1 }).format(trait.rarityPermille / 1000) :
    rarityLabels[trait.rarity];
  return `${escapeHtml(trait.name)}${rarity ? ` <span class="noct-badge detail-rarity">${escapeHtml(rarity)}</span>` : ''}`;
}

function ownerValue(owner) {
  if (!owner?.value) return '<span class="detail-muted">Недоступно</span>';
  const full = escapeHtml(owner.value);
  if (owner.type === 'username' && /^[a-zA-Z0-9_]{3,32}$/.test(owner.value)) {
    return `<a href="https://t.me/${full}" target="_blank" rel="noreferrer">@${full}</a>`;
  }
  if (owner.type === 'address' && owner.value.length > 23) {
    return `<code class="detail-address" title="${full}" aria-label="${full}">${escapeHtml(owner.value.slice(0, 12))}…${escapeHtml(owner.value.slice(-8))}</code>`;
  }
  return full;
}

function giftDetail(gift, actions = '') {
  const marketUrl = safeHttps(gift.marketUrl) || safeHttps(gift.telegramUrl) ||
    (gift.sourceId ? '' : `https://t.me/nft/${gift.slug}`);
  const details = gift.details;
  const traits = details?.traits;
  const count = new Intl.NumberFormat('ru-RU');
  const issued = Number.isSafeInteger(details?.issued) ? count.format(details.issued) +
    (Number.isSafeInteger(details.total) ? ' из ' + count.format(details.total) : '') :
    '<span class="detail-muted">Недоступно</span>';
  const rows = details ? [
    ['Владелец', ownerValue(details.owner)], ['Модель', traitValue(traits?.model)],
    ['Фон', traitValue(traits?.backdrop)], ['Символ', traitValue(traits?.symbol)], ['Выпущено', issued]
  ] : [];
  const price = Number.isSafeInteger(gift.amountRubKopecks);
  return `<div class="gift-detail">
    <header class="gift-detail-heading"><h2 id="modal-title">${escapeHtml(gift.name)} <span class="noct-number">#${gift.serial}</span></h2>
      ${gift.priceNanoTon ? '<span class="noct-badge" data-variant="success">В продаже</span>' : ''}</header>
    ${picture(gift, 'detail-picture')}
    <div class="gift-detail-info">
      ${price || gift.priceTon ? `<div class="gift-detail-price">
        <span class="detail-muted">Цена лота</span>
        ${price ? `<strong class="noct-number" data-total>${gift.estimated ? '≈ ' : ''}${money(gift.amountRubKopecks)}</strong>` : ''}
        ${gift.priceTon ? `<span class="noct-number">${escapeHtml(gift.priceTon)} TON</span>` : ''}
      </div>` : ''}
      ${actions}
      ${rows.length ? `<dl class="noct-card gift-facts">${rows.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>` : ''}
      ${marketUrl ? `<a class="noct-action" data-variant="secondary" href="${escapeHtml(marketUrl)}" rel="noreferrer" target="_blank">Открыть подарок</a>` : ''}
    </div>
  </div>`;
}

function openGift(gift, trigger) {
  const previewOrigin = trigger?.querySelector('.gift-picture')?.getBoundingClientRect();
  if (accountPage && gift.checkout) return openCheckout(gift, previewOrigin);
  const action = accountPage ? '' : `<a class="noct-action" href="${accountUrl}">Перейти в полный каталог</a>`;
  return openModal(giftDetail(gift, action), { themed: true, previewOrigin });
}

grid.addEventListener('pointermove', event => {
  if (!pointerEffects.matches || event.pointerType !== 'mouse') return;
  const card = event.target.closest('.gift-card');
  if (!card) return;
  const bounds = card.getBoundingClientRect();
  card.style.setProperty('--spot-x', `${event.clientX - bounds.left}px`);
  card.style.setProperty('--spot-y', `${event.clientY - bounds.top}px`);
});

previewGrid.addEventListener('click', event => {
  const trigger = event.target.closest('[data-open-gift]');
  const gift = trigger && previewGifts.find(item => item.slug === trigger.dataset.openGift);
  if (gift) openGift(gift, trigger);
});

grid.addEventListener('click', event => {
  const favorite = event.target.closest('[data-favorite]');
  if (favorite) {
    const id = favorite.dataset.favorite;
    if (favoriteSlugs.has(id)) favoriteSlugs.delete(id);
    else favoriteSlugs.add(id);
    try { localStorage.setItem('noct:favorites', JSON.stringify([...favoriteSlugs])); } catch {}
    const saved = favoriteSlugs.has(id);
    favorite.setAttribute('aria-pressed', String(saved));
    if (saved && !reducedMotion.matches) {
      favorite.querySelector('svg').animate([
        { transform: 'scale(0.82)' }, { transform: 'scale(1.24)', offset: 0.52 }, { transform: 'scale(1)' }
      ], { duration: 250, easing: 'ease-out' });
    }
    if (savedOnly) renderGifts();
    toast(saved ? 'Подарок в избранном' : 'Подарок убран из избранного');
    return;
  }
  const target = event.target.closest('[data-open-gift]');
  if (target) {
    const slug = target.dataset.openGift;
    const gift = feed?.gifts.get(slug) ?? shopGifts.find(item => item.slug === slug);
    if (gift) openGift(gift, target);
  }
});

search.addEventListener('input', () => {
  const url = new URL(location.href);
  if (search.value.trim()) url.searchParams.set('q', search.value.trim());
  else url.searchParams.delete('q');
  history.replaceState(history.state, '', url);
  clearTimeout(catalogSearchTimer);
  if (remoteCatalog) catalogSearchTimer = setTimeout(renderGifts, 150);
  else renderGifts();
});
sort.addEventListener('change', () => renderGifts());
savedToggle.addEventListener('click', () => {
  savedOnly = !savedOnly;
  renderGifts();
  accountCatalog.scrollIntoView();
});

$('#close-modal').addEventListener('click', closeModal);
modal.addEventListener('close', () => clearTimeout(orderPoll));
modal.addEventListener('click', event => { if (event.target === modal) closeModal(); });
modal.addEventListener('cancel', event => {
  event.preventDefault();
  closeModal();
});
$('#request-name').addEventListener('click', async () => {
  await openModal(`<h2 id="modal-title">Подбор юзернейма</h2>
    <p>Укажи желаемое имя и контакт в Telegram.</p>
    <form id="username-form">
      <label>Желаемый @юзернейм<input name="username" placeholder="@username" required maxlength="33" autocapitalize="off" spellcheck="false"></label>
      <label>Твой контакт в Telegram<input name="telegramContact" placeholder="@contact" required maxlength="33"></label>
      <p class="form-feedback" role="status"></p>
      <button class="button primary" type="submit">Отправить заявку</button>
    </form>`);
});
modalContent.addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  if (form.id === 'checkout-form') return submitCheckout(form);
  if (form.id !== 'username-form') return;
  const button = form.querySelector('button');
  const feedback = form.querySelector('.form-feedback');
  button.disabled = true;
  try {
    const data = await api('/username-requests', {
      username: form.elements.username.value,
      telegramContact: form.elements.telegramContact.value
    });
    if (form.isConnected && modal.open) await openModal(`<h2 id="modal-title">Заявка отправлена</h2>
      <p>Подбор @${escapeHtml(data.username)} принят. Номер заявки <code>${escapeHtml(data.id)}</code>.</p>`);
  } catch (error) {
    feedback.textContent = messages[error.code] ?? 'Не удалось отправить заявку. Попробуй ещё раз.';
    button.disabled = false;
  }
});

const refreshInterval = 120000;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const rubles = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB' });
const money = kopecks => rubles.format(kopecks / 100);
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = value => String(value).replace(/[&<>"']/g, char => entities[char]);
const safeHttps = value => typeof value === 'string' && value.startsWith('https://') ? value : '';
const messages = {
  invalid_username: 'Проверь написание желаемого юзернейма.',
  invalid_telegram_contact: 'Проверь контакт в Telegram.',
  invalid_recipient: 'Укажи числовой Telegram ID получателя.',
  portals_recipient_unavailable: 'Получатель должен быть зарегистрирован в Portals.',
  telegram_recipient_unavailable: 'Не удалось найти получателя. Проверь публичный @username в Telegram.',
  listing_checkout_pending: 'Этот подарок сейчас оформляют. Выбери другой лот или попробуй позже.',
  listing_unavailable: 'Подарок больше недоступен. Обнови каталог и выбери другой.',
  order_expired: 'Срок цены истёк. Обнови каталог и создай новый заказ.',
  price_changed: 'Цена изменилась. Обнови каталог и подтверди новую сумму.',
  marketplace_unavailable: 'Площадка временно недоступна.',
  rate_unavailable: 'Свежий курс пока недоступен.',
  payment_provider_unavailable: 'Платёжный сервис временно недоступен. Проверь статус заказа перед повтором.'
};
const states = {
  quoted: 'Заказ создан', expired: 'Срок заказа истёк',
  payment_starting: 'Создаём платёж', payment_pending: 'Ожидаем оплату',
  payment_canceled: 'Платёж отменён', paid: 'Платёж подтверждён',
  queued: 'Платёж подтверждён. Готовим подарок', purchasing: 'Закупаем подарок',
  purchased: 'Подарок куплен', sending: 'Отправляем подарок',
  delivering: 'Ожидаем подтверждение доставки', delivered: 'Подарок доставлен',
  needs_review: 'Заказ на ручной проверке', refund_starting: 'Оформляем возврат',
  refund_pending: 'Ожидаем возврат', refunded: 'Деньги возвращены'
};
let orderPoll;
let lastOrderId;
try { lastOrderId = localStorage.getItem('noct:last-order'); } catch {}

async function api(path, body, key, signal) {
  if (location.protocol === 'file:') throw new Error('Open the storefront from the API server');
  const timeout = AbortSignal.timeout(24000);
  const response = await fetch('/api/v1' + path, {
    ...(body !== undefined && { method: 'POST', body: JSON.stringify(body), headers: {
      'Content-Type': 'application/json', ...(key && { 'Idempotency-Key': key })
    } }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), { code: data.error, status: response.status, data });
  return data;
}

function showAccountState(state) {
  accountToggle.classList.toggle('signed-in', Boolean(state.account));
  accountToggle.setAttribute('aria-label', state.enabled && !state.account ? 'Войти через Telegram' : 'Личный кабинет');
  return state;
}

async function readAccount() {
  return showAccountState(await api('/account'));
}

async function openAccountModal(html) {
  await openModal(html, { themed: true });
  if (!modal.open || closingModal || !modal.classList.contains('noct-theme')) return;
  const heading = modalContent.querySelector('h2');
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

async function openAccount(message = '', state = null) {
  try { state ??= await readAccount(); }
  catch { /* The same dialog lets the customer retry when the API is reachable. */ }
  const notice = message ? `<p role="status">${escapeHtml(message)}</p>` : '';
  if (!state) {
    return openAccountModal(`<h2 id="modal-title">Личный кабинет</h2>
      <p class="noct-error" role="status">Не удалось загрузить личный кабинет.</p>
      <button class="noct-action" id="account-retry" type="button">Повторить</button>`);
  }
  if (state.account || state.demoAccess) {
    if (!accountPage) return location.assign(accountUrl);
    showAccountPage(state);
    if (modal.open) await closeModal();
    return;
  }
  if (!state.enabled) {
    return openAccountModal('<h2 id="modal-title">Личный кабинет</h2><p>Вход временно недоступен. Попробуй позже.</p>');
  }
  return openAccountModal(`<h2 id="modal-title">Личный кабинет</h2>${notice}
    <button class="noct-action" id="account-connect" type="button">${symbol('telegram')} Войти через Telegram</button>
    <p id="account-feedback" role="status"></p>`);
}

function showAccountPage(state, message = '') {
  const profile = state?.account;
  const access = Boolean(profile || state?.demoAccess);
  $('#account-summary').hidden = !access;
  accountCatalog.hidden = !access;
  savedToggle.hidden = !access;
  $('#account-logout').hidden = !profile;
  $('#account-page-connect').hidden = access || state?.enabled === false;
  const notice = $('#account-page-status');
  notice.textContent = message || (access ? '' : state?.enabled === false ? 'Вход временно недоступен.' :
    'Войди через Telegram, чтобы открыть полный каталог и баланс.');
  notice.hidden = !notice.textContent;
  if (!access) {
    if (accountLoaded) {
      accountLoaded = false;
      stopFeed();
      shopGifts = [];
      grid.replaceChildren();
    }
    return;
  }
  $('#account-profile-name').textContent = profile ? profile.name || (profile.username ? '@' + profile.username : 'Аккаунт Telegram') : 'Деморежим';
  $('#account-profile-detail').textContent = profile ?
    [profile.username && '@' + profile.username, 'Telegram ID ' + profile.telegramId].filter(Boolean).join(' · ') : 'Заказы и платежи тестовые.';
  $('#account-balance').textContent = money(state.balanceRubKopecks ?? 0);
  if (!accountLoaded) {
    accountLoaded = true;
    void loadCatalog();
  }
}

let loginPoll;
let loginCheck;
function stopAccountLogin() {
  clearTimeout(loginPoll);
  loginCheck?.abort();
}

async function beginAccountLogin(button) {
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  const feedback = $('#account-feedback');
  feedback.classList.remove('noct-error');
  feedback.textContent = 'Готовим вход через Telegram…';
  try {
    const login = await api('/auth/telegram', {});
    if (!button.isConnected || !modal.open) return;
    await openAccountModal(`<h2 id="modal-title">Подтверди вход</h2>
      <p>Открой бота NOCT, нажми «Старт» и отправь ему этот код. Затем вернись в эту вкладку.</p>
      <div class="account-login-code">
        <output class="noct-number" id="account-login-code">${escapeHtml(login.code)}</output>
        <button class="noct-action" data-variant="secondary" id="account-copy-code" type="button">Копировать</button>
      </div>
      <a class="noct-action" href="${escapeHtml(login.url)}" target="_blank" rel="noopener noreferrer">
        ${symbol('telegram')} Открыть бота
      </a>
      <p id="account-login-status" role="status">Ждём подтверждения. Код действует 5 минут.</p>`);
    const status = $('#account-login-status');
    if (!status || !modal.open) return;
    stopAccountLogin();
    const checkController = new AbortController();
    loginCheck = checkController;
    const expiresAt = Date.parse(login.expiresAt);
    const active = () => status.isConnected && modal.open && !closingModal && !checkController.signal.aborted;
    async function check() {
      if (!active()) return;
      try {
        const result = await api('/auth/telegram/complete', {}, undefined, checkController.signal);
        if (!active()) return;
        if (result.status === 'signed_in') {
          return openAccount('', showAccountState({ enabled: true, account: result.account, balanceRubKopecks: result.balanceRubKopecks }));
        }
        if (result.status === 'expired') return openAccount('Запрос входа истёк. Начни вход заново.');
        status.textContent = 'Ждём подтверждения. Код действует 5 минут.';
      } catch {
        if (!active()) return;
        if (Date.now() >= expiresAt) return openAccount('Запрос входа истёк. Начни вход заново.');
        status.textContent = 'Связь с магазином прервалась. Проверяем вход ещё раз.';
      }
      loginPoll = setTimeout(check, 2000);
    }
    loginPoll = setTimeout(check, 1500);
  } catch (error) {
    if (button.isConnected) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      feedback.classList.add('noct-error');
      feedback.textContent = error.code === 'telegram_bot_unavailable'
        ? 'Бот NOCT временно недоступен. Попробуй ещё раз позже.'
        : 'Не удалось начать вход. Проверь подключение и попробуй ещё раз.';
    }
  }
}

modal.addEventListener('close', stopAccountLogin);
accountToggle.addEventListener('click', () => openAccount());
modalContent.addEventListener('click', async event => {
  const retry = event.target.closest('#account-retry');
  if (retry) {
    retry.disabled = true;
    return openAccount();
  }
  const connect = event.target.closest('#account-connect');
  if (connect) return beginAccountLogin(connect);
  const copy = event.target.closest('#account-copy-code');
  if (copy) {
    try {
      await navigator.clipboard.writeText($('#account-login-code').textContent);
      if (copy.isConnected) copy.textContent = 'Скопировано';
    } catch {
      if (copy.isConnected) $('#account-login-status').textContent = 'Скопируй или набери код вручную.';
    }
    return;
  }
});

$('#account-page-connect').addEventListener('click', () => openAccount());
$('#account-logout').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await api('/auth/logout', {});
    location.replace('/');
  } catch {
    button.disabled = false;
    const notice = $('#account-page-status');
    notice.hidden = false;
    notice.textContent = 'Не удалось выйти. Попробуй ещё раз.';
  }
});

async function initializeAccount() {
  const url = new URL(location.href);
  const action = url.searchParams.get('account');
  if (action === 'open') {
    location.replace('/account');
    return;
  }
  if (!accountPage) {
    await readAccount().catch(() => {});
    return;
  }
  $('#account-view').hidden = false;
  for (const brand of document.querySelectorAll('.brand')) brand.href = '/';
  $('.nav-gifts').href = '#account-gifts';
  $('.nav-names').href = '/#usernames';
  $('.footer-gifts').href = '#account-gifts';
  $('.footer-names').href = '/#usernames';
  try { showAccountPage(await readAccount()); }
  catch { showAccountPage(null, 'Не удалось загрузить кабинет. Попробуй войти ещё раз.'); }
}
window.addEventListener('pageshow', event => {
  if (event.persisted) void initializeAccount();
});

const feedPageSize = 24;
const pageMargin = 720;
const catalogPages = new Map();
const pageObserver = new IntersectionObserver(entries => {
  for (const entry of entries) {
    const page = catalogPages.get(entry.target);
    if (!page) continue;
    page.near = entry.isIntersecting;
    updateCatalogPage(page);
  }
}, { rootMargin: `${pageMargin}px 0px` });
const tailObserver = new IntersectionObserver(([entry]) => {
  if (entry.isIntersecting) scheduleNextPage();
}, { rootMargin: '550px 0px' });
tailObserver.observe(catalogTail);

function reservePageSpace(page) {
  const width = grid.clientWidth;
  const layout = getComputedStyle(giftsSection);
  const columns = Number(layout.getPropertyValue('--gift-columns')) || 4;
  const gap = parseFloat(layout.getPropertyValue('--gift-gap')) || 0;
  const rows = Math.ceil(page.items.length / columns);
  const cardWidth = (width - (columns - 1) * gap) / columns;
  const height = page.width === width && page.measured
    ? page.measured : rows * (cardWidth / 1.08 + 99) + (rows - 1) * gap;
  page.element.style.height = `${height}px`;
}

function updateCatalogPage(page) {
  if (page.near && !page.mounted) {
    page.element.style.height = '';
    page.element.innerHTML = page.items.map((gift, index) => giftCard(gift, index, !page.measured)).join('');
    handleArtwork(page.element);
    page.mounted = true;
  } else if (!page.near && page.mounted && !page.element.contains(document.activeElement)) {
    page.measured = page.element.offsetHeight;
    page.measuredCount = page.items.length;
    page.width = grid.clientWidth;
    reservePageSpace(page);
    page.element.replaceChildren();
    page.mounted = false;
  }
}

grid.addEventListener('focusout', event => {
  const page = catalogPages.get(event.target.closest('.catalog-page'));
  if (page) queueMicrotask(() => updateCatalogPage(page));
});
window.addEventListener('resize', () => {
  for (const page of catalogPages.values()) if (!page.mounted) reservePageSpace(page);
});

function appendCatalogCards(state, items) {
  for (const gift of items) {
    if (state.gifts.has(gift.slug)) continue;
    state.gifts.set(gift.slug, gift);
    let page = state.lastPage;
    if (!page || page.items.length === feedPageSize) {
      const element = document.createElement('div');
      element.className = 'catalog-page gift-grid';
      page = { element, items: [] };
      state.lastPage = page;
      catalogPages.set(element, page);
      grid.append(element);
      pageObserver.observe(element);
    }
    page.items.push(gift);
  }
  // Only the last page of the previous response can already have mounted cards.
  for (let element = state.appendFrom ?? grid.firstElementChild; element; element = element.nextElementSibling) {
    const page = catalogPages.get(element);
    if (page.mounted) {
      const count = element.childElementCount;
      element.insertAdjacentHTML('beforeend', page.items.slice(count).map((gift, index) => giftCard(gift, count + index, false)).join(''));
      for (const card of [...element.children].slice(count)) handleArtwork(card);
    } else {
      if (page.measuredCount !== page.items.length) page.measured = null;
      reservePageSpace(page);
    }
  }
  state.appendFrom = state.lastPage?.element;
}

function parseCatalogItems(response) {
  const checkout = ['demo', 'live'].includes(response.mode);
  return response.items.map(item => ({
    ...item, checkout, estimated: !checkout && !response.exactPreview, slug: item.sourceId ?? item.slug, source: response.source,
    amountRubKopecks: item.amountRubKopecks ?? item.estimatedPriceRubKopecks
  })).filter(item => /^[a-z0-9-]+$/.test(item.slug) && Number.isSafeInteger(item.serial) && typeof item.name === 'string');
}

async function loadPreview() {
  const status = $('#preview-status');
  if (location.protocol === 'file:') {
    previewGifts = gifts.slice(0, 6);
    previewGrid.innerHTML = previewGifts.map((gift, index) => giftCard(gift, index, true, false)).join('');
    handleArtwork(previewGrid);
    $('#gifts .noct-action').href = accountUrl;
    $('#preview-search').action = accountUrl;
    status.textContent = 'Примеры подарков. Цены доступны в запущенном магазине.';
    return;
  }
  try {
    const response = await api('/catalog/preview');
    previewGifts = parseCatalogItems(response).slice(0, 6);
    previewGrid.innerHTML = previewGifts.map((gift, index) => giftCard(gift, index, true, false)).join('');
    handleArtwork(previewGrid);
    status.textContent = !previewGifts.length ? 'Подарки появятся после обновления каталога.' :
      response.stale ? 'Подборка по последним доступным данным.' : 'От недорогих лотов до самых дорогих.';
  } catch {
    status.textContent = 'Подборка временно недоступна.';
  }
}

function showCatalogEmpty(count, finished = true) {
  empty.hidden = Boolean(count) || !finished;
  empty.textContent = savedOnly && !favoriteSlugs.size ? 'Здесь появятся подарки, отмеченные сердцем.' :
    savedOnly || search.value.trim() ? 'Подарки по этим условиям не найдены.' : 'Пока нет доступных подарков.';
}

function showCatalogTime(response) {
  const time = response.observedAt && new Date(response.observedAt);
  const timestamp = time && Number.isFinite(time.getTime()) ?
    'Данные каталога на ' + new Intl.DateTimeFormat('ru-RU', { timeStyle: 'medium' }).format(time) : '';
  if (catalogFreshness.textContent !== timestamp) catalogFreshness.textContent = timestamp;
}

function catalogNote(response) {
  const note = response.stale ? 'Показываем последнее обновление. Наличие и цена проверяются при заказе.' :
    response.mode === 'demo' ? 'Деморежим. Покупки и доставка тестовые.' :
      response.mode === 'catalog' ? `Лоты ${response.source}. Оформление заказа пока недоступно.` :
        response.source === 'Fragment' ? 'Лоты Fragment. Рублёвые цены справочные.' : '';
  if ($('#catalog-note').textContent !== note) $('#catalog-note').textContent = note;
  showCatalogTime(response);
}

function scheduleNextPage() {
  const state = feed;
  if (!state || !usingCatalogFilters(state) || document.hidden || !accountLoaded || catalogRefreshing || state.loading || state.finished || state.failed || state.timer) return;
  if (catalogTail.getBoundingClientRect().top > innerHeight + 550) return;
  state.timer = setTimeout(() => {
    state.timer = undefined;
    if (state === feed && usingCatalogFilters(state) && !document.hidden && catalogTail.getBoundingClientRect().top <= innerHeight + 550) void loadFeedPage(state);
  }, state.waiting ? 4000 : 0);
}

async function loadFeedPage(state, initialPage) {
  if (state.loading || !usingCatalogFilters(state)) return;
  state.loading = true;
  state.failed = false;
  catalogRetry.hidden = true;
  catalogProgress.textContent = 'Загружаем подарки…';
  catalogSkeleton.hidden = Boolean(state.gifts.size);
  grid.setAttribute('aria-busy', 'true');
  const params = new URLSearchParams({ q: state.query, sort: state.sort });
  const fetchPage = () => readFullCatalog(params, state.abort.signal);
  try {
    if (state.favorites) {
      const slugs = [...favoriteSlugs].filter(slug => /^[a-z0-9]{1,80}-[1-9][0-9]{0,15}$/.test(slug));
      const items = [];
      for (let from = 0; from < slugs.length; from += feedPageSize) {
        params.set('slugs', slugs.slice(from, from + feedPageSize).join(','));
        const response = await fetchPage();
        if (feed !== state || !usingCatalogFilters(state)) return;
        catalogNote(response);
        items.push(...parseCatalogItems(response));
      }
      if (feed !== state || !usingCatalogFilters(state)) return;
      if (sorters[state.sort]) items.sort(sorters[state.sort]);
      appendCatalogCards(state, items);
      state.finished = true;
    } else {
      if (state.cursor) params.set('cursor', state.cursor);
      const response = initialPage ?? await fetchPage();
      if (feed !== state || !usingCatalogFilters(state)) return;
      catalogNote(response);
      appendCatalogCards(state, parseCatalogItems(response));
      state.cursor = response.nextCursor;
      state.waiting = response.waiting;
      state.finished = !state.cursor && !state.waiting;
    }
    catalogProgress.textContent = state.waiting && !state.gifts.size ?
      (state.query ? 'Пока нет совпадений. Каталог ещё обновляется.' : 'Ждём загрузки каталога…') : '';
    catalogTail.hidden = state.finished;
    showCatalogEmpty(state.gifts.size, state.finished);
  } catch (error) {
    if (feed !== state || !usingCatalogFilters(state) || state.abort.signal.aborted) return;
    if (error.status === 401) return requireAccount();
    state.failed = true;
    catalogProgress.textContent = messages[error.code] ?? 'Не удалось загрузить подарки.';
    catalogRetry.hidden = false;
  } finally {
    state.loading = false;
    if (feed === state && usingCatalogFilters(state)) {
      catalogSkeleton.hidden = Boolean(state.gifts.size) || state.finished || state.failed;
      if (catalogSkeleton.hidden) grid.removeAttribute('aria-busy');
      scheduleNextPage();
    }
  }
}

function stopFeed() {
  clearTimeout(feed?.timer);
  feed?.abort.abort();
  feed = undefined;
  pageObserver.disconnect();
  catalogPages.clear();
}

function startFeed(options, initialPage) {
  stopFeed();
  grid.classList.remove('gift-grid');
  grid.replaceChildren();
  empty.hidden = true;
  catalogTail.hidden = false;
  feed = { ...options, abort: new AbortController(), gifts: new Map() };
  void loadFeedPage(feed, initialPage);
}

catalogRetry.addEventListener('click', () => { if (feed) void loadFeedPage(feed); else void loadCatalog(); });

function readFullCatalog(params = new URLSearchParams(), signal) {
  return api('/account/catalog?' + params, undefined, undefined, signal);
}

function requireAccount() {
  showAccountState({ enabled: true, account: null });
  showAccountPage({ enabled: true }, 'Сеанс закончился. Войди через Telegram ещё раз.');
  if (modal.open) void closeModal();
}

let catalogLoading = false;

async function loadCatalog() {
  if (!accountLoaded || catalogLoading) return;
  catalogLoading = true;
  catalogRefresh.disabled = true;
  const note = $('#catalog-note');
  note.textContent = 'Загружаем подарки…';
  catalogSkeleton.hidden = Boolean(grid.childElementCount);
  grid.setAttribute('aria-busy', 'true');
  try {
    const filters = currentCatalogFilters();
    const response = await readFullCatalog(new URLSearchParams({ q: filters.query, sort: filters.sort }));
    if (!accountLoaded) return;
    remoteCatalog = response.paginated === true;
    catalogTail.hidden = true;
    if (remoteCatalog) {
      const initialPage = !filters.favorites && usingCatalogFilters(filters) ? response : undefined;
      renderGifts(false, initialPage);
      return;
    }
    stopFeed();
    grid.classList.add('gift-grid');
    shopGifts = parseCatalogItems(response);
    catalogNote(response);
    renderGifts(false);
  } catch (error) {
    if (error.status === 401) return requireAccount();
    note.textContent = messages[error.code] ?? 'Каталог временно недоступен. Попробуй обновить.';
  } finally {
    catalogLoading = false;
    catalogRefresh.disabled = false;
    if (!feed) {
      catalogSkeleton.hidden = true;
      grid.removeAttribute('aria-busy');
    }
  }
}

const sameGift = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function reconcileCatalogPage(state, page, response) {
  const fresh = new Map(parseCatalogItems(response).map(item => [item.slug, item]));
  const previous = page.items;
  const cards = page.mounted ? [...page.element.children] : [];
  page.items = previous.flatMap((item, index) => {
    const update = fresh.get(item.slug);
    const card = cards[index];
    if (!update) {
      state.gifts.delete(item.slug);
      if (card?.contains(document.activeElement)) catalogRefresh.focus();
      card?.remove();
      markDraftUnavailable(item.slug);
      return [];
    }
    state.gifts.set(item.slug, update);
    if (card && !sameGift(item, update)) {
      const focused = card.contains(document.activeElement) && document.activeElement;
      card.insertAdjacentHTML('beforebegin', giftCard(update, index, false));
      const replacement = card.previousElementSibling;
      handleArtwork(replacement);
      card.remove();
      if (focused) replacement.querySelector(focused.hasAttribute('data-favorite') ? '[data-favorite]' : '[data-open-gift]')
        .focus({ preventScroll: true });
    }
    return [update];
  });
  if (page.items.length !== previous.length) {
    page.measured = null;
    if (!page.mounted) reservePageSpace(page);
  }
}

let catalogRefreshing = false;

async function refreshAccountCatalog() {
  if (!accountLoaded || document.hidden || catalogLoading || catalogRefreshing || feed?.loading) return;
  catalogRefreshing = true;
  const state = feed;
  try {
    if (!state) {
      const response = await readFullCatalog();
      if (!accountLoaded || catalogLoading || feed) return;
      if (response.paginated) {
        remoteCatalog = true;
        renderGifts(false);
        return;
      }
      catalogNote(response);
      const updated = parseCatalogItems(response);
      if (!sameGift(updated, shopGifts)) {
        if (draft && !updated.some(item => item.slug === draft.gift.slug)) markDraftUnavailable(draft.gift.slug);
        const selection = document.activeElement?.dataset;
        const focusedGift = grid.contains(document.activeElement) && (selection?.openGift || selection?.favorite);
        shopGifts = updated;
        renderGifts(false);
        if (focusedGift) {
          const action = selection.favorite ? 'favorite' : 'open-gift';
          (grid.querySelector(`[data-${action}="${focusedGift}"]`) ?? catalogRefresh).focus({ preventScroll: true });
        }
      }
      return;
    }
    if (!usingCatalogFilters(state)) return;
    const firstPageVisible = grid.getBoundingClientRect().top >= header.getBoundingClientRect().bottom;
    if (firstPageVisible && !state.favorites && !modal.open && !grid.contains(document.activeElement)) {
      const firstPage = await readFullCatalog(new URLSearchParams({ q: state.query, sort: state.sort }), state.abort.signal);
      if (feed !== state || !usingCatalogFilters(state) || !accountLoaded) return;
      catalogNote(firstPage);
      if (parseCatalogItems(firstPage).some(item => !state.gifts.has(item.slug))) {
        startFeed({ query: state.query, sort: state.sort, favorites: false }, firstPage);
        return;
      }
    }
    let remainingChecks = 6;
    for (const page of catalogPages.values()) {
      if (!page.near || !page.items.length) continue;
      const params = new URLSearchParams({ slugs: page.items.map(item => item.slug).join(',') });
      if (page.mounted && remainingChecks > 0) {
        const visible = [...page.element.querySelectorAll('[data-open-gift]')].filter(card => {
          const bounds = card.getBoundingClientRect();
          return bounds.top < innerHeight && bounds.bottom > 0;
        }).slice(0, remainingChecks).map(card => card.dataset.openGift);
        if (visible.length) params.set('verify', visible.join(','));
        remainingChecks -= visible.length;
      }
      const response = await readFullCatalog(params, state.abort.signal);
      if (feed !== state || !usingCatalogFilters(state) || !accountLoaded) return;
      reconcileCatalogPage(state, page, response);
      catalogNote(response);
    }
    showCatalogEmpty(state.gifts.size, state.finished);
  } catch (error) {
    if (state?.abort.signal.aborted || !accountLoaded) return;
    if (error.status === 401) return requireAccount();
    catalogFreshness.textContent = 'Не удалось обновить каталог. Наличие будет проверено при заказе.';
  } finally {
    catalogRefreshing = false;
    scheduleNextPage();
  }
}

catalogRefresh.addEventListener('click', () => { void loadCatalog(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && accountLoaded) void refreshAccountCatalog();
});

let draft;
function markDraftUnavailable(slug) {
  const form = $('#checkout-form');
  if (draft?.gift.slug !== slug || !modal.open || !form) return;
  draft.unavailable = true;
  form.querySelector('button').disabled = true;
  form.querySelector('.form-feedback').textContent = messages.listing_unavailable;
}
function openCheckout(gift, previewOrigin) {
  draft = { gift, key: crypto.randomUUID(), priceNanoTon: gift.priceNanoTon, amount: gift.amountRubKopecks };
  return openModal(giftDetail(gift, `<form id="checkout-form">
      ${gift.source === 'Telegram'
        ? '<label>Публичный @username получателя<input class="noct-input" name="recipient" placeholder="@username" autocomplete="off" maxlength="33" required></label>'
        : '<label>Telegram ID получателя<input class="noct-input" name="recipient" inputmode="numeric" pattern="[0-9]+" maxlength="16" required></label>'}
      <p class="form-feedback" role="status"></p>
      <button class="noct-action" type="submit">Оформить заказ</button>
    </form>`), { themed: true, previewOrigin });
}

async function submitCheckout(form) {
  const current = draft;
  if (current.unavailable) return;
  const button = form.querySelector('button');
  const feedback = form.querySelector('.form-feedback');
  const telegram = current.gift.source === 'Telegram';
  const value = form.elements.recipient.value.trim();
  const recipient = telegram ? value.toLowerCase() : Number(value);
  if (current.recipient !== undefined && current.recipient !== recipient) current.key = crypto.randomUUID();
  current.recipient = recipient;
  button.disabled = true;
  try {
    const order = await api('/orders', { listingId: current.gift.id,
      ...(telegram ? { recipient } : { recipientTelegramId: recipient }),
      expectedPriceNanoTon: current.priceNanoTon, expectedAmountRubKopecks: current.amount }, current.key);
    rememberOrder(order.id);
    if (form.isConnected && modal.open) await showOrder(order.id);
  } catch (error) {
    if (error.code === 'listing_unavailable') {
      markDraftUnavailable(current.gift.slug);
      void refreshAccountCatalog();
      return;
    }
    if (error.code === 'price_changed' && Number.isSafeInteger(error.data.amountRubKopecks)) {
      current.priceNanoTon = error.data.priceNanoTon;
      current.amount = error.data.amountRubKopecks;
      current.key = crypto.randomUUID();
      const total = form.parentElement?.querySelector('[data-total]');
      if (total) total.textContent = money(current.amount);
      feedback.textContent = 'Цена изменилась. Подтверди новую сумму.';
      button.textContent = 'Подтвердить цену';
    } else {
      feedback.textContent = messages[error.code] ?? 'Не удалось создать заказ. Попробуй ещё раз.';
    }
    button.disabled = false;
  }
}

function rememberOrder(id) {
  lastOrderId = id;
  $('#last-order').hidden = false;
  try { localStorage.setItem('noct:last-order', id); } catch {}
}

async function showOrder(id) {
  if (!uuid.test(id ?? '')) return;
  clearTimeout(orderPoll);
  await openModal(`<h2 id="modal-title">Статус заказа</h2>
    <div data-order="${id}" aria-live="polite">Загружаем заказ…</div>`);
  await refreshOrder(id);
}

async function refreshOrder(id) {
  const view = modalContent.querySelector('[data-order]');
  if (!view || view.dataset.order !== id) return;
  try {
    const order = await api('/orders/' + id);
    if (!view.isConnected || !modal.open) return;
    const url = safeHttps(order.payment?.confirmationUrl);
    const control = order.status === 'quoted' ? '<button class="button primary" data-order-action="start">Перейти к оплате</button>' :
      order.status === 'payment_pending' && order.payment?.mode === 'demo' ?
        `<button class="button primary" data-order-action="demo" data-payment="${escapeHtml(order.payment.id)}">Подтвердить тестовую оплату</button>` :
        order.status === 'payment_pending' && url ? `<a class="button primary" href="${escapeHtml(url)}">Оплатить через Anore</a>` : '';
    const stateKey = order.status + '|' + control;
    if (view.dataset.state !== stateKey) {
      view.dataset.state = stateKey;
      view.innerHTML = `<p>${escapeHtml(order.title)} · ${money(order.amountRubKopecks)}</p>
        <p><strong>${states[order.status] ?? 'Проверяем заказ'}</strong></p><p class="form-feedback" role="status"></p>${control}`;
    }
    if (!['delivered', 'refunded', 'expired', 'payment_canceled'].includes(order.status)) {
      orderPoll = setTimeout(() => refreshOrder(id), 2800);
    }
  } catch {
    if (!view.isConnected || !modal.open) return;
    view.innerHTML = '<p>Статус временно недоступен.</p><button class="button secondary" data-order-action="refresh">Обновить</button>';
    delete view.dataset.state;
  }
}

modalContent.addEventListener('click', async event => {
  const button = event.target.closest('button[data-order-action]');
  if (!button) return;
  const id = button.closest('[data-order]').dataset.order;
  button.disabled = true;
  clearTimeout(orderPoll);
  try {
    if (button.dataset.orderAction === 'start') {
      const order = await api('/orders/' + id + '/payment', {});
      const url = safeHttps(order.payment?.confirmationUrl);
      if (url) { location.assign(url); return; }
    }
    if (button.dataset.orderAction === 'demo') await api('/demo/confirm', { paymentId: button.dataset.payment });
    await refreshOrder(id);
  } catch (error) {
    const feedback = button.parentElement?.querySelector('.form-feedback');
    if (feedback) feedback.textContent = messages[error.code] ?? 'Не удалось выполнить действие. Проверь статус заказа.';
  } finally { button.disabled = false; }
});

$('#last-order').addEventListener('click', event => { event.preventDefault(); showOrder(lastOrderId); });

function quoteDetails() {
  if (!quote) return quoteLoading ? 'Загружаем биржевые котировки.' : 'Курс пока недоступен.';
  if (quote.mode === 'demo') return 'Фиксированный курс деморежима.';
  const time = new Intl.DateTimeFormat('ru-RU', { timeStyle: 'short' }).format(new Date(quote.updatedAt));
  return `${quote.stale ? 'Последний доступный курс' : 'Курс по спотовым котировкам'} · ${time}. GRAM/USDT — ${quote.sources.join(', ')}. USDT/RUB — CoinGecko.`;
}

function showQuote() {
  const rate = quote ? `${formatRate.format(quote.rate)} ₽` : 'TON / ₽';
  const value = quote ? `1 TON = ${rate}` : rate;
  $('.quote-unit').hidden = !quote;
  $('#quote').textContent = rate;
  $('#exchange').title = quoteDetails();
  $('#exchange').setAttribute('aria-label', `Курс Toncoin. ${value}. ${quoteDetails()}`);
  $('#quote-state').className = `quote-state${quote ? (quote.stale ? ' stale' : ' live') : ''}`;
  if (modal.open && $('#rate-description')) {
    $('#modal-title').textContent = quote ? value : 'Курс TON';
    $('#rate-description').textContent = quoteDetails();
  }
}

async function refreshQuote() {
  try { quote = await api('/rates/ton-rub'); }
  catch { quote = undefined; }
  quoteLoading = false;
  showQuote();
}

$('#exchange').addEventListener('click', async () => {
  await openModal('<h2 id="modal-title">Курс TON</h2><p id="rate-description"></p>');
  showQuote();
});

window.addEventListener('scroll', scheduleScrollEffects, { passive: true });
window.addEventListener('resize', scheduleScrollEffects);
reducedMotion.addEventListener('change', scheduleScrollEffects);
if (!accountPage) loadPreview();
initializeAccount();
refreshQuote();
if (uuid.test(lastOrderId ?? '')) $('#last-order').hidden = false;
const returnedOrderId = new URLSearchParams(location.search).get('orderId');
if (uuid.test(returnedOrderId ?? '')) {
  rememberOrder(returnedOrderId);
  showOrder(returnedOrderId);
}
setInterval(() => { if (!document.hidden) refreshQuote(); }, refreshInterval);
if (accountPage) setInterval(refreshAccountCatalog, 15_000);
