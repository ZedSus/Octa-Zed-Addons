/* ZedAddons: combined entry point. Original modules are isolated to avoid global name collisions. */

/* ---- Quick Repost ---- */
;(function QuickRepostModule() {
'use strict';

let activated = false;
let enabled = true;
let pageRunBusy = false;
let pageRunQueued = false;
let offVideoChange = null;
let currentTheme = null;

// Runs inside TikTok's isolated page world. It adds one cloned action item
// after Share and delegates the actual action to TikTok's own Share menu.
const PAGE_BOOTSTRAP = String.raw`(() => {
  // Stop every previous page-world implementation before installing this
  // version. The V4 key ensures an already-running manager is replaced when
  // the plugin is updated without changing its public package version.
  const PREVIOUS_KEYS = ['__octoZedQuickRepostV1', '__octoZedQuickRepostV2', '__octoZedQuickRepostV3'];
  for (const previousKey of PREVIOUS_KEYS) {
    const previous = globalThis[previousKey];
    if (previous && typeof previous.stop === 'function') {
      try { previous.stop(); } catch (_) {}
    }
    try { delete globalThis[previousKey]; } catch (_) {}
  }
  const KEY = '__octoZedQuickRepostV4';
  const existing = globalThis[KEY];
  if (existing) {
    existing.setTheme(args && args.theme);
    existing.setEnabled(Boolean(args && args.enabled));
    existing.refresh();
    return true;
  }

  const ATTR = 'data-octo-quick-repost';
  const STATE_ATTR = 'data-octo-quick-repost-state';
  const STYLE_ID = '__octo_zed_quick_repost_style';
  function setTheme(theme) {
    const tokens = theme && theme.tokens && typeof theme.tokens === 'object' ? theme.tokens : {};
    const primary = typeof tokens.primary === 'string' && tokens.primary.trim() ? tokens.primary : '#8b80f9';
    document.documentElement.style.setProperty('--octo-quick-repost-active', primary);
  }
  const LIKE_SELECTOR = '[data-e2e="like-icon"], [data-e2e="browse-like-icon"]';
  const COMMENT_SELECTOR = '[data-e2e="comment-icon"], [data-e2e="browse-comment-icon"]';
  const FAVORITE_SELECTOR = '[data-e2e="collect-icon"], [data-e2e="browse-collect-icon"], [data-e2e="favorite-icon"], [data-e2e="browse-favorite-icon"]';
  const SHARE_SELECTOR = '[data-e2e="share-icon"], [data-e2e="browse-share-icon"]';
  const NATIVE_REPOST_SELECTOR = '[data-e2e="repost-icon"], [data-e2e="browse-repost-icon"]';
  const ACTION_GROUPS = [LIKE_SELECTOR, COMMENT_SELECTOR, FAVORITE_SELECTOR, SHARE_SELECTOR];
  const SHARE_PANEL_TEXT = /поделиться|отправить друзьям|отправить ссылку|копировать ссылку|скопировать ссылку|share to|share with|send to friends|send to|copy link|share this video/i;
  const REPOST_ACTION = /^(?:(?:убрать|удалить|отменить|remove|undo|delete|выдаліць|прыбраць|видалити|прибрати|скасувати)\s+)?(?:репост|repost|рэпост|қайта бөлісу)(?:\s+video)?[.!?:]*$/i;
  const REPOST_WORD = /(^|\s)(репост|repost|рэпост|қайта бөлісу)/i;
  const REMOVE_WORD = /(убрать|удалить|отменить|remove|undo|delete|выдаліць|прыбраць|адмяніць|видалити|прибрати|скасувати|алып тастау)/i;
  const CONFIRM_REMOVE = /^(удалить|убрать|отменить репост|remove|delete|undo|выдаліць|прыбраць|видалити|прибрати|скасувати|алып тастау|жою)$/i;
  const REPOST_ICON = '<polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>';
  const SHARE_WORDS = /^(поделиться|share|поділитися|бөлісу)$/i;
  const states = new Map();
  const ephemeralIds = new WeakMap();
  let nextEphemeralId = 0;
  const busyIds = new Set();
  let enabled = false;
  let stopped = false;
  let observer = null;
  let debounceTimer = 0;
  let style = null;

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  function normalize(value) {
    return String(value || '').replace(/\s+/g, ' ').replace(/[·•|]/g, '').trim();
  }

  function visible(element) {
    if (!element || !element.isConnected) return false;
    try {
      if (typeof element.checkVisibility === 'function' && !element.checkVisibility({
        checkOpacity: true, checkVisibilityCSS: true,
        visibilityProperty: true, opacityProperty: true
      })) return false;
    } catch (_) {
      const cs = getComputedStyle(element);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    }
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    return rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
  }

  function directItem(icon, section) {
    let item = icon;
    while (item && item.parentElement && item.parentElement !== section) item = item.parentElement;
    return item && item.parentElement === section ? item : null;
  }

  function findActionSections() {
    const found = new Set();
    for (const seed of document.querySelectorAll(LIKE_SELECTOR)) {
      if (!visible(seed) || seed.closest('[' + ATTR + ']')) continue;
      let node = seed.parentElement;
      for (let depth = 0; depth < 8 && node && node !== document.body; depth++, node = node.parentElement) {
        let count = 1;
        for (let group = 1; group < ACTION_GROUPS.length; group++) {
          if (node.querySelector(ACTION_GROUPS[group])) count++;
        }
        if (count >= 3) {
          const rect = node.getBoundingClientRect();
          if (rect.width > 0 && Math.min(rect.width, rect.height) <= 150 && Math.max(rect.width, rect.height) <= 760) {
            found.add(node);
          }
          break;
        }
      }
    }
    return found;
  }

  function itemId(section) {
    const card = section.closest('article[data-e2e="recommend-list-item-container"]') ||
      section.closest('[data-e2e="feed-video"]') || section.closest('article') || section.parentElement;
    const scope = card || section;
    const parts = [];

    // Resolve the content ID from the nearest ancestor that actually contains
    // the action column and its video/photo link. The action column itself is
    // frequently re-mounted when Like/Collect updates; using only its parent
    // produced an ephemeral key, so a fresh button could lose its active color.
    // Stop at the first matching ancestor to avoid accidentally taking an ID
    // from a neighbouring card in a large feed container.
    let ancestor = section;
    for (let depth = 0; depth < 9 && ancestor && ancestor !== document.body; depth++, ancestor = ancestor.parentElement) {
      const links = ancestor.querySelectorAll
        ? ancestor.querySelectorAll('a[href*="/video/"], a[href*="/photo/"]')
        : [];
      const foundIds = new Set();
      for (const link of links) {
        const href = link.getAttribute('href') || '';
        const match = /\/(?:video|photo)\/(\d+)/.exec(href);
        if (match) foundIds.add(match[1]);
      }
      if (foundIds.size === 1) {
        parts.push('id:' + [...foundIds][0]);
        break;
      }
    }

    // Prefer stable TikTok content IDs over media URLs. On a video detail
    // route the pathname ID is stable across returning to the same video,
    // while currentSrc/poster can change whenever TikTok reloads its player.
    if (parts.length) return parts[0];
    // Only use the route ID on a video-detail page. On feed routes this
    // would incorrectly assign the same key to every recycled video card.
    const routeMatch = /^\/@[^/]+\/(?:video|photo)\/(\d+)/.exec(location.pathname);
    const main = document.querySelector('main');
    if (routeMatch && main && main.contains(scope)) return 'id:' + routeMatch[1];

    let video = scope.querySelector ? scope.querySelector('video') : null;
    if (!video) {
      let parent = section.parentElement;
      for (let depth = 0; depth < 7 && parent && parent !== document.body && !video; depth++, parent = parent.parentElement) {
        video = parent.querySelector ? parent.querySelector('video') : null;
      }
    }
    if (video) {
      // Poster URLs are usually stable across CDN stream refreshes; use the
      // media stream only when no poster identity is available.
      const poster = video.poster || video.getAttribute('poster');
      if (poster) parts.push('poster:' + String(poster).split('?')[0]);
      else {
        const source = video.currentSrc || video.src || video.getAttribute('src');
        if (source && source !== location.href) parts.push('src:' + String(source).split('?')[0]);
      }
    }

    if (parts.length) return parts.join('|');
    // Last-resort identity is tied to this action section, never to the page
    // route. It prevents unrelated controls from sharing a single state.
    if (!ephemeralIds.has(section)) ephemeralIds.set(section, 'ephemeral:' + (++nextEphemeralId));
    return ephemeralIds.get(section);
  }

  function setState(section, button, on) {
    const id = itemId(section);
    if (id) {
      states.set(id, Boolean(on));
      while (states.size > 400) states.delete(states.keys().next().value);
    }
    if (button && button.isConnected) {
      button.setAttribute(STATE_ATTR, on ? 'on' : 'off');
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
      button.setAttribute('data-state', on ? 'on' : 'off');
    }
  }

  function nativeState(section) {
    const icon = section.querySelector(NATIVE_REPOST_SELECTOR);
    if (!icon) return null;
    const control = icon.closest('button, [role="button"]') || icon;
    const pressed = control.getAttribute('aria-pressed');
    if (pressed === 'true') return true;
    if (pressed === 'false') return false;
    const label = [control.getAttribute('aria-label'), icon.getAttribute('aria-label'), control.getAttribute('title')]
      .filter(Boolean).join(' ');
    if (REPOST_WORD.test(label) && REMOVE_WORD.test(label)) return true;
    const classState = [control, icon].some(node =>
      /(^|[\s_-])(active|selected|checked|reposted)([\s_-]|$)/i.test(String(node.getAttribute('class') || ''))
    );
    if (classState) return true;
    return null;
  }

  function currentState(section) {
    const id = itemId(section);
    // Once this plugin has acted on a known video, its state is authoritative.
    // This prevents TikTok's transient native ARIA/class updates from clearing
    // or reactivating the icon after the Share menu closes.
    if (id && states.has(id)) return states.get(id) === true;
    // A positive native signal can initialize state on videos reposted outside
    // this plugin. Unknown / ambiguous state starts neutral.
    return nativeState(section) === true;
  }

  function findLabelTemplate(section, sourceItem) {
    // Reuse a native action-count/label node only for typography. Its text and
    // event handlers are never copied, so the Share counter cannot duplicate.
    const actionItems = [sourceItem];
    for (const selector of ACTION_GROUPS) {
      const icon = section.querySelector(selector);
      const item = icon && directItem(icon, section);
      if (item && !actionItems.includes(item)) actionItems.push(item);
    }

    let best = null;
    let bestScore = -Infinity;
    for (const item of actionItems) {
      const nodes = [...item.querySelectorAll('span, strong, p, div')];
      for (const node of nodes) {
        if (node.children.length || node.querySelector('svg')) continue;
        const text = normalize(node.textContent);
        if (!text || text.length > 32) continue;
        const rect = node.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0 || rect.height > 32) continue;
        const score = (/[\d]/.test(text) ? 100 : 0) + Math.min(rect.height, 20) - text.length * 0.05;
        if (score > bestScore) {
          best = node;
          bestScore = score;
        }
      }
    }
    return best;
  }

  function setButtonContent(button, section, sourceItem) {
    const sourceSvg = sourceItem && (sourceItem.matches('svg') ? sourceItem : sourceItem.querySelector('svg'));
    const svg = sourceSvg ? sourceSvg.cloneNode(false) : document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.removeAttribute('class');
    svg.removeAttribute('style');
    svg.removeAttribute('data-e2e');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '26');
    svg.setAttribute('height', '26');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.7');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.innerHTML = REPOST_ICON;

    const template = findLabelTemplate(section, sourceItem);
    // Build a clean label instead of cloning TikTok's count node. Some TikTok
    // count classes apply asymmetric padding/translation, which shifts the
    // word to the right even when text-align:center is set.
    const label = document.createElement('span');
    label.setAttribute('data-octo-quick-repost-label', '1');
    label.textContent = 'Репост';
    if (template) {
      const typography = getComputedStyle(template);
      for (const property of ['font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing']) {
        const value = typography.getPropertyValue(property);
        if (value) label.style.setProperty(property, value);
      }
    }
    // Keep the label's native TikTok text color independent from the button
    // state. Only the SVG icon should receive the active repost accent color.
    const labelColor = template
      ? getComputedStyle(template).color
      : getComputedStyle(sourceItem).color;
    if (labelColor) {
      label.style.setProperty('color', labelColor, 'important');
      label.style.setProperty('-webkit-text-fill-color', labelColor, 'important');
    }
    label.style.setProperty('opacity', '1', 'important');
    button.replaceChildren(svg, label);
  }

  function syncButtonMetrics(button, section, sourceItem) {
    const sizes = [];
    for (const selector of ACTION_GROUPS) {
      const icon = section.querySelector(selector);
      const item = icon && directItem(icon, section);
      if (!item) continue;
      const rect = item.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) sizes.push({ width: rect.width, height: rect.height });
    }
    const rect = sourceItem.getBoundingClientRect();
    if (!sizes.length && rect.width > 0 && rect.height > 0) sizes.push({ width: rect.width, height: rect.height });
    const median = key => {
      const values = sizes.map(size => size[key]).sort((a, b) => a - b);
      return values.length ? values[Math.floor(values.length / 2)] : rect[key];
    };
    const width = median('width');
    const height = median('height');
    if (Number.isFinite(width) && width > 0) {
      button.style.setProperty('width', String(width) + 'px', 'important');
      button.style.setProperty('min-width', String(width) + 'px', 'important');
      button.style.setProperty('max-width', String(width) + 'px', 'important');
    }
    if (Number.isFinite(height) && height > 0) {
      button.style.setProperty('height', String(height) + 'px', 'important');
      button.style.setProperty('min-height', String(height) + 'px', 'important');
      button.style.setProperty('max-height', String(height) + 'px', 'important');
    }
  }

  function buildButton(section, sourceItem) {
    // Keep only the outer action item's layout class. Never deep-clone it:
    // TikTok's Share node contains a counter and a circular button surface.
    const button = sourceItem.cloneNode(false);
    for (const attr of ['data-e2e', 'data-key-interaction', 'id', 'href', 'aria-label',
      'aria-pressed', 'aria-describedby', 'title', 'tabindex', 'style', 'data-state']) {
      button.removeAttribute(attr);
    }
    button.setAttribute(ATTR, '1');
    button.setAttribute('role', 'button');
    button.setAttribute('tabindex', '0');
    button.setAttribute('aria-label', 'Быстрый репост');
    button.setAttribute('title', 'Быстрый репост');
    button.setAttribute('aria-pressed', 'false');
    if (button.tagName === 'BUTTON') button.type = 'button';
    setButtonContent(button, section, sourceItem);

    const activate = event => {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      void performRepost(section, button);
    };
    button.addEventListener('click', activate, true);
    button.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      activate(event);
    }, true);
    return button;
  }

  function findSharePanel() {
    const seeds = document.querySelectorAll(
      '[role="dialog"], [role="menu"], [class*="ShareModal"], [class*="ShareMenu"], ' +
      '[class*="SharePanel"], [class*="share-modal"], [class*="share-menu"], [data-e2e*="share" i]'
    );
    let best = null;
    let bestScore = Infinity;
    const seen = new Set();
    for (const seed of seeds) {
      if (!visible(seed)) continue;
      const seedText = normalize(seed.innerText || seed.textContent);
      const explicitShare = /share/i.test((seed.getAttribute('data-e2e') || '') + ' ' + String(seed.className || ''));
      if (!SHARE_PANEL_TEXT.test(seedText) && !explicitShare) continue;
      let node = seed;
      for (let depth = 0; depth < 8 && node && node !== document.body; depth++, node = node.parentElement) {
        if (seen.has(node) || !visible(node)) continue;
        const rect = node.getBoundingClientRect();
        if (rect.width < 160 || rect.height < 70 || rect.width > Math.min(1200, innerWidth * .95) || rect.height > Math.min(1100, innerHeight * .98)) continue;
        const text = normalize(node.innerText || node.textContent);
        if (text.length < 4 || text.length > 2600 || (!SHARE_PANEL_TEXT.test(text) && !explicitShare)) continue;
        const controls = node.querySelectorAll('button, [role="button"], [role="menuitem"], a, [tabindex="0"]').length;
        if (controls < 1) continue;
        const cls = String(node.className || '');
        const role = node.getAttribute('role') || '';
        if (/CreatorPageHeaderShareContainer|DivShareTitleContainer/i.test(cls) && role !== 'dialog' && role !== 'menu') {
          seen.add(node);
          continue;
        }
        const style = getComputedStyle(node);
        const floating = style.position === 'fixed' || style.position === 'absolute';
        const popupRole = role === 'dialog' || role === 'menu';
        const popupClass = /(?:share.*(?:modal|menu|panel|popup|popover)|(?:modal|menu|panel|popup|popover).*share)/i.test(cls);
        if (!popupRole && !(floating && popupClass)) {
          seen.add(node);
          continue;
        }
        const score = rect.width * rect.height + depth * 4200 - (floating ? 90000 : 0) - (popupRole ? 150000 : 0) - (explicitShare ? 180000 : 0) - Math.min(controls, 16) * 1800;
        seen.add(node);
        if (score < bestScore) { bestScore = score; best = node; }
      }
    }
    return best;
  }

  function findRepostMenuItem() {
    const panel = findSharePanel();
    if (!panel) return null;
    const controls = panel.querySelectorAll('button, [role="menuitem"], [role="button"], a, [tabindex="0"]');
    let best = null;
    let bestScore = Infinity;
    for (const node of controls) {
      if (!visible(node)) continue;
      const labels = [node.getAttribute('aria-label'), node.getAttribute('title'), node.innerText, node.textContent]
        .filter(Boolean).map(value => normalize(value));
      const label = labels.find(value => value.length <= 64 && REPOST_ACTION.test(value));
      if (!label) continue;
      const rect = node.getBoundingClientRect();
      const score = rect.width * rect.height + label.length * 3;
      if (score < bestScore) { best = node; bestScore = score; }
    }
    return best;
  }

  function menuItemState(entry) {
    if (!entry) return null;
    const text = normalize((entry.textContent || '') + ' ' + (entry.getAttribute('aria-label') || ''));
    const hasRepost = REPOST_WORD.test(text);
    if (hasRepost && REMOVE_WORD.test(text)) return true;
    let explicitFalse = false;
    const nodes = [entry, ...entry.querySelectorAll('*')].slice(0, 12);
    for (const node of nodes) {
      for (const name of ['aria-pressed', 'aria-checked', 'aria-selected']) {
        const value = node.getAttribute(name);
        if (value === 'true') return true;
        if (value === 'false') explicitFalse = true;
      }
      if (/(^|[\s_-])(active|selected|checked|reposted)([\s_-]|$)/i.test(String(node.getAttribute('class') || ''))) return true;
    }
    if (explicitFalse) return false;
    return hasRepost ? false : null;
  }

  async function waitForMenuItem(attempts = 18) {
    for (let i = 0; i < attempts; i++) {
      const item = findRepostMenuItem();
      if (item) return item;
      await sleep(120);
    }
    return null;
  }

  async function confirmRemoveDialog(attempts = 12) {
    for (let i = 0; i < attempts; i++) {
      await sleep(120);
      const dialogs = document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"], [class*="Modal"], [class*="modal"]');
      for (const dialog of dialogs) {
        if (!visible(dialog)) continue;
        for (const node of dialog.querySelectorAll('button, [role="button"]')) {
          if (!visible(node)) continue;
          const text = normalize(node.innerText || node.textContent);
          if (text.length <= 40 && CONFIRM_REMOVE.test(text)) {
            node.click();
            await sleep(220);
            return true;
          }
        }
      }
    }
    return false;
  }

  function readNativeState(section) {
    const icon = section.querySelector(NATIVE_REPOST_SELECTOR);
    if (!icon) return null;
    const control = icon.closest('button, [role="button"]') || icon;
    const pressed = control.getAttribute('aria-pressed');
    if (pressed === 'true') return true;
    // Do not trust aria-pressed=false as proof that no repost exists. In some
    // TikTok builds this attribute stays false / resets briefly after the
    // Share-menu action even though the repost has already been committed.
    // Positive signals remain authoritative; otherwise use this plugin's
    // per-video state, which is reset naturally when the video identity changes.
    const label = [control.getAttribute('aria-label'), icon.getAttribute('aria-label'), control.getAttribute('title')].filter(Boolean).join(' ');
    if (REPOST_WORD.test(label) && REMOVE_WORD.test(label)) return true;
    return null;
  }

  async function performRepost(section, button) {
    if (!section || !section.isConnected || !button || !button.isConnected) return false;
    const id = itemId(section);
    if (busyIds.has(id)) return false;
    busyIds.add(id);
    button.setAttribute('aria-busy', 'true');
    let remembered = currentState(section);
    let optimisticState = !remembered;
    // Reflect the tap immediately, even while TikTok is opening its share menu.
    setState(section, button, optimisticState);
    try {
      const shareIcon = section.querySelector(SHARE_SELECTOR);
      const shareButton = shareIcon && (shareIcon.closest('button, [role="button"]') || shareIcon);
      const nativeIcon = section.querySelector(NATIVE_REPOST_SELECTOR);
      const nativeButton = nativeIcon && (nativeIcon.closest('button, [role="button"]') || nativeIcon);

      let menuItem = findRepostMenuItem();
      if (!menuItem && shareButton) {
        shareButton.click();
        menuItem = await waitForMenuItem();
      }

      if (!menuItem && nativeButton) {
        const target = !remembered;
        optimisticState = target;
        setState(section, button, target);
        nativeButton.click();
        if (remembered) await confirmRemoveDialog(12);
        return true;
      }

      if (!menuItem) {
        setState(section, button, remembered);
        console.warn('[Octo Quick Repost] Не удалось найти пункт «Репост» в меню TikTok.');
        return false;
      }

      const beforeMenu = menuItemState(menuItem);
      const actualBefore = beforeMenu !== null ? beforeMenu : remembered;
      const targetState = !actualBefore;
      // Paint immediately; DOM observers and unrelated TikTok actions must
      // not control this video's visual state while the native action settles.
      optimisticState = targetState;
      setState(section, button, targetState);
      menuItem.click();

      await sleep(180);
      if (actualBefore) await confirmRemoveDialog(12);

      // The selected Share-menu action is the source of truth. Keep this
      // result for the current video ID and do not immediately replace it with
      // TikTok's transient native ARIA state after the popup closes.
      setState(section, button, targetState);
      return true;
    } catch (error) {
      if (optimisticState !== null && section && section.isConnected) setState(section, button, remembered);
      console.warn('[Octo Quick Repost] Ошибка выполнения репоста:', error);
      return false;
    } finally {
      busyIds.delete(id);
      if (button && button.isConnected) {
        button.removeAttribute('aria-busy');
      }
    }
  }

  function installStyle() {
    if (style && style.isConnected) return;
    style = document.getElementById(STYLE_ID);
    if (style) return;
    style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = [
      '[' + ATTR + '] { box-sizing:border-box !important; display:flex !important; flex-direction:column !important; align-items:center !important; justify-content:center !important; gap:2px !important; cursor:pointer !important; user-select:none !important; position:relative !important; top:auto !important; margin:0 !important; padding:0 !important; color:#fff !important; background:transparent !important; background-color:transparent !important; background-image:none !important; box-shadow:none !important; border:0 !important; border-radius:0 !important; outline:0 !important; appearance:none !important; -webkit-appearance:none !important; opacity:1 !important; flex:0 0 auto !important; }',
      '[' + ATTR + ']::before, [' + ATTR + ']::after { content:none !important; display:none !important; background:none !important; box-shadow:none !important; border:0 !important; }',
      '[' + ATTR + '] svg { display:block !important; align-self:center !important; flex:0 0 26px !important; width:26px !important; height:26px !important; min-width:26px !important; min-height:26px !important; max-width:26px !important; max-height:26px !important; margin:0 auto !important; padding:0 !important; background:transparent !important; border:0 !important; border-radius:0 !important; box-shadow:none !important; fill:none !important; stroke:currentColor !important; pointer-events:none !important; opacity:1 !important; }',
      '[' + ATTR + '] svg * { stroke:currentColor !important; fill:none !important; stroke-width:2.7px !important; stroke-linecap:round !important; stroke-linejoin:round !important; }',
      '[' + ATTR + '] [data-octo-quick-repost-label] { display:block !important; position:static !important; align-self:center !important; justify-self:center !important; flex:0 0 auto !important; box-sizing:border-box !important; width:max-content !important; min-width:0 !important; max-width:none !important; margin:0 !important; padding:0 !important; left:auto !important; right:auto !important; transform:none !important; translate:none !important; overflow:visible !important; white-space:nowrap !important; text-align:center !important; text-indent:0 !important; color:inherit !important; -webkit-text-fill-color:currentColor !important; opacity:1 !important; visibility:visible !important; background:transparent !important; border:0 !important; box-shadow:none !important; pointer-events:none !important; }',
      '[' + ATTR + '][' + STATE_ATTR + '="on"] { color:var(--octo-quick-repost-active, #8b80f9) !important; }',
      '[' + ATTR + '][' + STATE_ATTR + '="on"] svg, [' + ATTR + '][' + STATE_ATTR + '="on"] svg * { color:var(--octo-quick-repost-active, #8b80f9) !important; stroke:var(--octo-quick-repost-active, #8b80f9) !important; }',
      '[' + ATTR + '][aria-busy="true"] { cursor:progress !important; opacity:1 !important; }',
      '[' + ATTR + ']:focus-visible { outline:2px solid rgba(44,200,255,.65) !important; outline-offset:3px !important; }'
    ].join('\n');
    (document.head || document.documentElement).appendChild(style);
  }

  function removeButtons() {
    document.querySelectorAll('[' + ATTR + ']').forEach(node => node.remove());
  }

  function scan() {
    if (stopped || !enabled || !document.body) return;
    installStyle();
    const sections = findActionSections();
    for (const section of sections) {
      if (!visible(section)) continue;
      const share = section.querySelector(SHARE_SELECTOR);
      if (!share) continue;
      const sourceItem = directItem(share, section);
      if (!sourceItem) continue;

      let button = section.querySelector(':scope > [' + ATTR + ']');
      if (button && button.previousElementSibling !== sourceItem) {
        button.remove();
        button = null;
      }
      if (!button) {
        button = buildButton(section, sourceItem);
        sourceItem.after(button);
      }
      syncButtonMetrics(button, section, sourceItem);
      const id = itemId(section);
      const hasRemembered = Boolean(id && states.has(id));
      const remembered = hasRemembered ? states.get(id) : false;
      const actual = readNativeState(section);
      // Do not let TikTok's intermediate DOM/ARIA mutations overwrite the
      // visible state while the share-menu action is still being committed.
      // performRepost updates this video's state before releasing its lock.
      if (busyIds.has(id) && button.hasAttribute(STATE_ATTR)) continue;
      // Per-video in-memory state wins after a user action. Native state
      // initializes only videos that have no saved state yet.
      setState(section, button, hasRemembered ? remembered : actual === true);
    }
    // Remove controls whose action column was replaced by TikTok.
    for (const button of document.querySelectorAll('[' + ATTR + ']')) {
      if (!button.isConnected || !button.parentElement || !sections.has(button.parentElement)) button.remove();
    }
  }

  function scheduleScan() {
    if (stopped || !enabled || debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = 0;
      scan();
    }, 140);
  }

  function mutationHasActions(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node.closest && node.closest('[' + ATTR + ']')) return false;
    const selector = ACTION_GROUPS.join(',');
    if (node.matches && node.matches(selector)) return true;
    return Boolean(node.querySelector && node.querySelector(selector));
  }

  function start() {
    if (stopped || !enabled) return;
    installStyle();
    if (!observer && document.body) {
      observer = new MutationObserver(mutations => {
        for (const mutation of mutations) {
          const target = mutation.target && mutation.target.nodeType === 1
            ? mutation.target : mutation.target && mutation.target.parentElement;
          if (target && target.closest && target.closest('[' + ATTR + ']')) continue;
          if (mutation.type === 'attributes') {
            if (mutationHasActions(target)) { scheduleScan(); break; }
          } else {
            let relevant = mutationHasActions(target);
            if (!relevant) {
              for (const node of mutation.addedNodes || []) {
                if (mutationHasActions(node)) { relevant = true; break; }
              }
            }
            if (relevant) { scheduleScan(); break; }
          }
        }
      });
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        // Avoid watching generic class churn from likes, animations and hover.
        attributeFilter: ['data-e2e', 'aria-pressed', 'href', 'src', 'poster', 'data-video-id', 'data-item-id']
      });
    }
    window.addEventListener('resize', scheduleScan, { passive: true });
    document.addEventListener('visibilitychange', scheduleScan);
    scan();
  }

  function stopWatching() {
    if (observer) observer.disconnect();
    observer = null;
    clearTimeout(debounceTimer);
    debounceTimer = 0;
    window.removeEventListener('resize', scheduleScan);
    document.removeEventListener('visibilitychange', scheduleScan);
    removeButtons();
    const oldStyle = document.getElementById(STYLE_ID);
    if (oldStyle) oldStyle.remove();
    style = null;
  }

  const manager = {
    setTheme,
    setEnabled(value) {
      enabled = Boolean(value);
      if (enabled) start();
      else stopWatching();
    },
    refresh() {
      if (!enabled || stopped) return;
      scheduleScan();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      stopWatching();
      states.clear();
      try { delete globalThis[KEY]; } catch (_) { globalThis[KEY] = null; }
    }
  };
  globalThis[KEY] = manager;
  manager.setTheme(args && args.theme);
  manager.setEnabled(Boolean(args && args.enabled));
  return true;
})()`;

const PAGE_UPDATE = String.raw`(() => {
  const manager = globalThis.__octoZedQuickRepostV4;
  if (!manager) return false;
  manager.setEnabled(Boolean(args && args.enabled));
  manager.refresh();
  return true;
})()`;

const PAGE_REFRESH = String.raw`(() => {
  const manager = globalThis.__octoZedQuickRepostV4;
  if (manager) manager.refresh();
  return Boolean(manager);
})()`;

const PAGE_STOP = String.raw`(() => {
  const manager = globalThis.__octoZedQuickRepostV4;
  if (manager) manager.stop();
  return true;
})()`;

function readEnabled(values) {
  return values && typeof values.show_quick_repost === 'boolean'
    ? values.show_quick_repost
    : true;
}

async function runPage(code, args) {
  try {
    return await octo.page.run(code, args || {});
  } catch (error) {
    octo.log('Быстрый репост: ошибка работы со страницей', String(error && error.message || error));
    return false;
  }
}

async function mountOrUpdate() {
  if (!activated || !enabled) {
    await runPage(PAGE_UPDATE, { enabled: false });
    return;
  }
  if (pageRunBusy) {
    pageRunQueued = true;
    return;
  }
  pageRunBusy = true;
  try {
    try { currentTheme = await octo.theme.get(); } catch (_) {}
    await runPage(PAGE_BOOTSTRAP, { enabled: true, theme: currentTheme });
  } finally {
    pageRunBusy = false;
    if (pageRunQueued) {
      pageRunQueued = false;
      await mountOrUpdate();
    }
  }
}

octo.onActivate(async () => {
  activated = true;
  enabled = readEnabled(octo.settings.get());
  if (typeof octo.page.onVideoChange === 'function') {
    try {
      offVideoChange = octo.page.onVideoChange(() => {
        if (enabled) runPage(PAGE_REFRESH);
      });
    } catch (error) {
      octo.log('Быстрый репост: не удалось подписаться на смену видео', String(error && error.message || error));
    }
  }
  await mountOrUpdate();
});

octo.onPageReady(() => mountOrUpdate());
octo.onPageNavigate(() => mountOrUpdate());

octo.onSettingsChange(async values => {
  enabled = readEnabled(values);
  await mountOrUpdate();
});
octo.onThemeChange(theme => {
  currentTheme = theme || null;
  if (activated) return runPage(PAGE_BOOTSTRAP, { enabled, theme: currentTheme });
});

octo.onDeactivate(async () => {
  activated = false;
  pageRunQueued = false;
  if (typeof offVideoChange === 'function') {
    try { offVideoChange(); } catch (_) {}
  }
  offVideoChange = null;
  await runPage(PAGE_STOP);
});

})();

/* ---- Video Rotate ---- */
;(function VideoRotateModule() {
'use strict';

const MANAGER_KEY = '__octoZedVideoRotateV1';
let activated = false;
let enabled = true;
let pageRunBusy = false;
let pageRunQueued = false;
let offVideoChange = null;

// Runs in TikTok's isolated page world. The manager is idempotent so SPA
// navigation and page-ready callbacks never create duplicate buttons/timers.
const PAGE_BOOTSTRAP = String.raw`(() => {
  const KEY = '__octoZedVideoRotateV1';
  const existing = globalThis[KEY];
  if (existing) {
    existing.setEnabled(Boolean(args && args.enabled));
    existing.refresh();
    return true;
  }

  const BUTTON_ID = '__octo_zed_rotate_button';
  const MARK = 'data-octo-zed-rot';
  const MODE = 'data-octo-zed-rot-mode';
  const rotations = new WeakMap();
  const originalStyles = new WeakMap();
  const posterOriginals = new WeakMap();
  let button = null;
  let timer = 0;
  let observer = null;
  let raf = 0;
  let enabled = false;
  let stopped = false;
  let activeContext = null;

  const STYLE_PROPS = [
    'translate', 'rotate', 'scale', 'transform', 'transform-origin',
    'transform-box', 'position', 'left', 'top', 'right', 'bottom',
    'width', 'height', 'min-width', 'min-height', 'max-width',
    'max-height', 'margin', 'object-fit', 'z-index'
  ];
  const CUSTOM_PROPS = [
    '--octo-zed-base-x', '--octo-zed-base-y', '--octo-zed-base-z',
    '--octo-zed-fix-x', '--octo-zed-fix-y'
  ];

  function isVideo(video) {
    return Boolean(video && video.tagName === 'VIDEO' && video.isConnected);
  }

  function mediaWidth(video) {
    return Math.max(1, Number(video.videoWidth) || video.getBoundingClientRect().width || video.clientWidth || 1);
  }

  function mediaHeight(video) {
    return Math.max(1, Number(video.videoHeight) || video.getBoundingClientRect().height || video.clientHeight || 1);
  }

  function isHidden(element, includeSelf) {
    // A decoder may be transparent while TikTok paints its frame into a sibling
    // Canvas. In that case the video itself must remain a candidate, while its
    // hidden/transparent ancestors still exclude it.
    let node = includeSelf ? element : (element && element.parentElement);
    for (let depth = 0; node && depth < 16 && node !== document.documentElement; depth++, node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || Number.parseFloat(style.opacity || '1') <= 0.001) return true;
    }
    return false;
  }

  function clippedRect(element) {
    if (!element || !element.isConnected) return null;
    const rect = element.getBoundingClientRect();
    let left = Math.max(0, rect.left);
    let top = Math.max(0, rect.top);
    let right = Math.min(innerWidth, rect.right);
    let bottom = Math.min(innerHeight, rect.bottom);
    let parent = element.parentElement;
    for (let depth = 0; parent && depth < 12; depth++, parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      const clipsX = /(hidden|clip|scroll|auto)/.test(style.overflowX);
      const clipsY = /(hidden|clip|scroll|auto)/.test(style.overflowY);
      if (clipsX || clipsY) {
        const pr = parent.getBoundingClientRect();
        if (clipsX) { left = Math.max(left, pr.left); right = Math.min(right, pr.right); }
        if (clipsY) { top = Math.max(top, pr.top); bottom = Math.min(bottom, pr.bottom); }
      }
    }
    if (right <= left || bottom <= top) return null;
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  }

  function getItemKey(video) {
    const card = video.closest('article[data-e2e="recommend-list-item-container"]') ||
      video.closest('[data-e2e="feed-video"]') || video.parentElement;
    const link = card && card.querySelector('a[href*="/video/"], a[href*="/photo/"]');
    return [
      card && card.id,
      card && card.getAttribute('data-video-id'),
      card && card.getAttribute('data-item-id'),
      link && link.getAttribute('href'),
      video.getAttribute('poster'),
      video.poster
    ].map(value => String(value || '')).join('|');
  }

  function getSourceKey(video) {
    const sources = Array.from(video.querySelectorAll('source[src]'))
      .map(source => source.src || source.getAttribute('src') || '').filter(Boolean);
    return [video.currentSrc || '', video.src || '', video.getAttribute('src') || '',
      ...sources, mediaWidth(video), mediaHeight(video), getItemKey(video)].join('|');
  }

  function pickActiveVideo() {
    let best = null;
    let bestScore = -1;
    const now = performance.now();
    for (const video of document.querySelectorAll('video')) {
      if (!isVideo(video) || (button && button.contains(video)) || isHidden(video, false)) continue;
      const rect = clippedRect(video);
      if (!rect || rect.width < 80 || rect.height < 80) continue;
      const area = rect.width * rect.height;
      if (area < 8000) continue;
      const playing = !video.paused && !video.ended;
      const ready = video.readyState >= 1;
      const opacity = Number.parseFloat(getComputedStyle(video).opacity || '1');
      const visibleBonus = opacity > 0.05 ? 1.12 : 1;
      const route = location.pathname;
      const mediaRoute = /(^|\/)(friends|explore|watch|foryou|following)(\/|$)/i.test(route) || /^\/@[^/]+/.test(route);
      const linkedPreview = Boolean(video.closest('a[href]'));
      if (linkedPreview && !playing && !mediaRoute) continue;
      if (linkedPreview && !playing && area < Math.max(42000, innerWidth * innerHeight * 0.035)) continue;
      if (area < Math.max(20000, innerWidth * innerHeight * 0.02) && !playing) continue;
      const score = area * (playing ? 8 : 1) * (ready ? 1.15 : 0.05) * visibleBonus;
      if (score > bestScore) { bestScore = score; best = { video, playing, ready, area, at: now }; }
    }
    return best;
  }

  function rememberStyles(target) {
    if (originalStyles.has(target)) return;
    const saved = {};
    for (const prop of STYLE_PROPS) {
      saved[prop] = {
        value: target.style.getPropertyValue(prop),
        priority: target.style.getPropertyPriority(prop)
      };
    }
    for (const prop of CUSTOM_PROPS) {
      saved[prop] = { value: target.style.getPropertyValue(prop), priority: target.style.getPropertyPriority(prop) };
    }
    originalStyles.set(target, saved);
  }

  function restoreProperty(target, prop, record) {
    if (record && record.value) target.style.setProperty(prop, record.value, record.priority || '');
    else target.style.removeProperty(prop);
  }

  function restorePosters(target) {
    const saved = target && posterOriginals.get(target);
    if (!saved) return;
    for (const [image, original] of saved) {
      if (!image) continue;
      restoreProperty(image, 'opacity', original.opacity);
      restoreProperty(image, 'visibility', original.visibility);
      restoreProperty(image, 'pointer-events', original.pointerEvents);
    }
    posterOriginals.delete(target);
  }

  function hidePosterImages(video, target) {
    if (!video || !video.isConnected || posterOriginals.has(target)) return;
    const videoRect = video.getBoundingClientRect();
    const videoArea = Math.max(1, videoRect.width * videoRect.height);
    let boundary = video.closest('article[data-e2e="recommend-list-item-container"]') ||
      video.closest('[data-e2e="feed-video"]') || video.parentElement;
    if (!boundary) return;
    const saved = new Map();
    for (const image of boundary.querySelectorAll('img')) {
      if (!image.isConnected || (button && button.contains(image)) || isHidden(image)) continue;
      const rect = image.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (area < videoArea * 0.55 || area > videoArea * 4.5) continue;
      const overlapW = Math.max(0, Math.min(videoRect.right, rect.right) - Math.max(videoRect.left, rect.left));
      const overlapH = Math.max(0, Math.min(videoRect.bottom, rect.bottom) - Math.max(videoRect.top, rect.top));
      if ((overlapW * overlapH) / videoArea < 0.94) continue;
      saved.set(image, {
        opacity: { value: image.style.getPropertyValue('opacity'), priority: image.style.getPropertyPriority('opacity') },
        visibility: { value: image.style.getPropertyValue('visibility'), priority: image.style.getPropertyPriority('visibility') },
        pointerEvents: { value: image.style.getPropertyValue('pointer-events'), priority: image.style.getPropertyPriority('pointer-events') }
      });
      image.style.setProperty('opacity', '0', 'important');
      image.style.setProperty('pointer-events', 'none', 'important');
    }
    if (saved.size) posterOriginals.set(target, saved);
  }

  function resetRotation(target) {
    if (!target) return;
    target.removeAttribute(MARK);
    target.removeAttribute(MODE);
    restorePosters(target);
    const saved = originalStyles.get(target);
    if (saved) {
      for (const prop of STYLE_PROPS) restoreProperty(target, prop, saved[prop]);
      for (const prop of CUSTOM_PROPS) restoreProperty(target, prop, saved[prop]);
      originalStyles.delete(target);
    } else {
      for (const prop of CUSTOM_PROPS) target.style.removeProperty(prop);
    }
  }

  function resetForVideo(video) {
    if (!video) return;
    const record = rotations.get(video);
    if (record && record.target) resetRotation(record.target);
    rotations.delete(video);
  }

  function resetActiveContext() {
    if (activeContext && activeContext.video) resetForVideo(activeContext.video);
    activeContext = null;
  }

  function syncActiveContext(video) {
    if (!isVideo(video)) { resetActiveContext(); return null; }
    const next = { video, sourceKey: getSourceKey(video), itemKey: getItemKey(video), route: location.pathname };
    const old = activeContext;
    if (old && (old.video !== next.video || old.sourceKey !== next.sourceKey || old.itemKey !== next.itemKey || old.route !== next.route)) {
      resetForVideo(old.video);
    }
    const record = rotations.get(video);
    if (record && (record.sourceKey !== next.sourceKey || record.itemKey !== next.itemKey || record.route !== next.route)) {
      resetForVideo(video);
    }
    activeContext = next;
    return next;
  }

  function visibleCanvasFor(video) {
    const vr = video.getBoundingClientRect();
    const area = Math.max(1, vr.width * vr.height);
    let node = video.parentElement;
    let best = null;
    let bestScore = 0;
    for (let depth = 0; node && depth < 9; depth++, node = node.parentElement) {
      for (const canvas of node.querySelectorAll('canvas')) {
        if (canvas.id === BUTTON_ID || !canvas.isConnected || isHidden(canvas)) continue;
        const style = getComputedStyle(canvas);
        if (Number.parseFloat(style.opacity || '1') <= 0.05) continue;
        const rect = canvas.getBoundingClientRect();
        const canvasArea = rect.width * rect.height;
        if (canvasArea < area * 0.55 || canvasArea > area * 1.8) continue;
        const overlapW = Math.max(0, Math.min(vr.right, rect.right) - Math.max(vr.left, rect.left));
        const overlapH = Math.max(0, Math.min(vr.bottom, rect.bottom) - Math.max(vr.top, rect.top));
        const overlap = (overlapW * overlapH) / area;
        if (overlap < 0.88) continue;
        const score = overlap / (1 + Math.abs(Math.log(Math.max(0.1, canvasArea / area))) * 0.5);
        if (score > bestScore) { best = canvas; bestScore = score; }
      }
    }
    return best;
  }

  function rotateTargetFor(video) {
    const style = getComputedStyle(video);
    const rect = video.getBoundingClientRect();
    if (style.display !== 'none' && style.visibility !== 'hidden' &&
      Number.parseFloat(style.opacity || '1') > 0.05 && rect.width >= 80 && rect.height >= 80) return video;
    const canvas = visibleCanvasFor(video);
    if (canvas) return canvas;
    const parent = video.parentElement;
    if (parent) {
      const outer = parent.getBoundingClientRect();
      if (Math.abs(outer.width - rect.width) < 8 && Math.abs(outer.height - rect.height) < 8 && outer.width >= 80 && outer.height >= 80) return parent;
    }
    return video;
  }

  function getTranslateParts(target) {
    const raw = String(getComputedStyle(target).translate || 'none').trim();
    if (!raw || raw === 'none') return ['0px', '0px', '0px'];
    const parts = raw.match(/(?:calc\([^)]*\)|[+-]?(?:\d*\.\d+|\d+\.?\d*)(?:[a-z%]+)?)/gi) || [];
    return [parts[0] || '0px', parts[1] || '0px', parts[2] || '0px'];
  }

  function measureCentreCorrection(target, record) {
    target.style.setProperty('--octo-zed-fix-x', '0px');
    target.style.setProperty('--octo-zed-fix-y', '0px');
    const base = target.getBoundingClientRect();
    const baseX = base.left + base.width / 2;
    const baseY = base.top + base.height / 2;
    target.style.setProperty('--octo-zed-fix-x', '1px');
    const xRect = target.getBoundingClientRect();
    const xx = xRect.left + xRect.width / 2 - baseX;
    const xy = xRect.top + xRect.height / 2 - baseY;
    target.style.setProperty('--octo-zed-fix-x', '0px');
    target.style.setProperty('--octo-zed-fix-y', '1px');
    const yRect = target.getBoundingClientRect();
    const yx = yRect.left + yRect.width / 2 - baseX;
    const yy = yRect.top + yRect.height / 2 - baseY;
    const determinant = xx * yy - xy * yx;
    const wantedX = record.centerX - baseX;
    const wantedY = record.centerY - baseY;
    let fixX = wantedX;
    let fixY = wantedY;
    if (Math.abs(determinant) > 0.0001) {
      fixX = (wantedX * yy - yx * wantedY) / determinant;
      fixY = (xx * wantedY - xy * wantedX) / determinant;
    }
    target.style.setProperty('--octo-zed-fix-x', fixX.toFixed(3) + 'px');
    target.style.setProperty('--octo-zed-fix-y', fixY.toFixed(3) + 'px');
    const finalRect = target.getBoundingClientRect();
    const residualX = record.centerX - (finalRect.left + finalRect.width / 2);
    const residualY = record.centerY - (finalRect.top + finalRect.height / 2);
    if ((Math.abs(residualX) > 0.02 || Math.abs(residualY) > 0.02) && Math.abs(determinant) > 0.0001) {
      fixX += (residualX * yy - yx * residualY) / determinant;
      fixY += (xx * residualY - xy * residualX) / determinant;
      target.style.setProperty('--octo-zed-fix-x', fixX.toFixed(3) + 'px');
      target.style.setProperty('--octo-zed-fix-y', fixY.toFixed(3) + 'px');
    }
  }

  function recommendationsMode() {
    const path = String(location.pathname || '/').replace(/\/+$/, '') || '/';
    return path === '/' || /^\/(foryou|for-you|recommendations)$/i.test(path);
  }

  function recommendationsFrame(video) {
    const vr = video.getBoundingClientRect();
    const candidates = [];
    const article = video.closest('article[data-e2e="recommend-list-item-container"]');
    const feed = video.closest('[data-e2e="feed-video"]');
    const livePlayer = video.closest('[class*="DivRecommendLivePlayerContainer"]');
    for (const node of [article, feed, livePlayer, video.parentElement]) {
      if (node && node.isConnected && node.contains(video) && !candidates.includes(node)) candidates.push(node);
    }
    let node = video.parentElement;
    for (let depth = 0; node && depth < 6; depth++, node = node.parentElement) {
      if (node.contains(video) && !candidates.includes(node)) candidates.push(node);
    }
    let chosen = null;
    let chosenArea = 0;
    for (const candidate of candidates) {
      const rect = candidate.getBoundingClientRect();
      if (rect.width < vr.width * 1.05 || rect.height < vr.height * 0.85) continue;
      if (rect.width > innerWidth * 1.35 || rect.height > innerHeight * 1.35) continue;
      const w = Math.max(0, Math.min(innerWidth, rect.right) - Math.max(0, rect.left));
      const h = Math.max(0, Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top));
      const area = w * h;
      if (area > chosenArea) { chosenArea = area; chosen = rect; }
    }
    if (!chosen) chosen = vr;
    const left = Math.max(0, chosen.left);
    const top = Math.max(0, chosen.top);
    const right = Math.min(innerWidth, chosen.right);
    const bottom = Math.min(innerHeight, chosen.bottom);
    return {
      left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top),
      centerX: vr.left + vr.width / 2, centerY: vr.top + vr.height / 2
    };
  }

  function applyRecommendationsRotation(video, target, record, angle) {
    const frame = recommendationsFrame(video);
    const sourceWidth = mediaWidth(video);
    const sourceHeight = mediaHeight(video);
    const quarterTurn = Math.abs(angle % 180) === 90;
    const aspect = quarterTurn ? sourceHeight / sourceWidth : sourceWidth / sourceHeight;
    let displayWidth = Math.min(frame.width, frame.height * aspect);
    let displayHeight = displayWidth / aspect;
    if (displayHeight > frame.height) { displayHeight = frame.height; displayWidth = displayHeight * aspect; }
    const boxWidth = Math.max(1, quarterTurn ? displayHeight : displayWidth);
    const boxHeight = Math.max(1, quarterTurn ? displayWidth : displayHeight);

    rememberStyles(target);
    target.setAttribute(MODE, 'recommendations');
    target.style.setProperty('position', 'fixed', 'important');
    target.style.setProperty('left', frame.centerX + 'px', 'important');
    target.style.setProperty('top', frame.centerY + 'px', 'important');
    target.style.setProperty('right', 'auto', 'important');
    target.style.setProperty('bottom', 'auto', 'important');
    target.style.setProperty('width', boxWidth + 'px', 'important');
    target.style.setProperty('height', boxHeight + 'px', 'important');
    target.style.setProperty('min-width', '0', 'important');
    target.style.setProperty('min-height', '0', 'important');
    target.style.setProperty('max-width', 'none', 'important');
    target.style.setProperty('max-height', 'none', 'important');
    target.style.setProperty('margin', '0', 'important');
    target.style.setProperty('object-fit', 'contain', 'important');
    target.style.setProperty('transform', 'none', 'important');
    target.style.setProperty('transform-origin', '50% 50%', 'important');
    target.style.setProperty('transform-box', 'border-box', 'important');
    target.style.setProperty('translate', '-50% -50%', 'important');
    target.style.setProperty('rotate', angle + 'deg', 'important');
    target.style.setProperty('scale', '1', 'important');
    target.style.setProperty('z-index', '2', 'important');
    target.setAttribute(MARK, String(angle));

    record.mode = 'recommendations';
    record.frame = frame;
    record.centerX = frame.centerX;
    record.centerY = frame.centerY;
    const current = target.getBoundingClientRect();
    const dx = frame.centerX - (current.left + current.width / 2);
    const dy = frame.centerY - (current.top + current.height / 2);
    if (Math.abs(dx) > 0.25 || Math.abs(dy) > 0.25) {
      target.style.setProperty('left', (frame.centerX + dx) + 'px', 'important');
      target.style.setProperty('top', (frame.centerY + dy) + 'px', 'important');
    }
    hidePosterImages(video, target);
  }

  function rotateActiveVideo() {
    const picked = pickActiveVideo();
    const video = picked && picked.video;
    if (!isVideo(video)) return;
    const context = syncActiveContext(video);
    if (!context) return;
    const recMode = recommendationsMode();
    let record = rotations.get(video);
    if (!record || !record.target || !record.target.isConnected || record.sourceKey !== context.sourceKey ||
      record.itemKey !== context.itemKey || record.route !== context.route) {
      if (record && record.target && record.target.isConnected) resetRotation(record.target);
      const target = rotateTargetFor(video);
      if (!target) return;
      const rect = target.getBoundingClientRect();
      record = {
        target, angle: 0, sourceKey: context.sourceKey, itemKey: context.itemKey, route: context.route,
        mode: recMode ? 'recommendations' : 'standard',
        baseWidth: Math.max(1, rect.width || target.clientWidth || 1),
        baseHeight: Math.max(1, rect.height || target.clientHeight || 1),
        centerX: rect.left + rect.width / 2, centerY: rect.top + rect.height / 2,
        baseTranslate: getTranslateParts(target)
      };
      rotations.set(video, record);
    }

    const target = record.target;
    const next = (record.angle + 90) % 360;
    if (next === 0) {
      resetRotation(target);
      record.angle = 0;
      record.mode = recMode ? 'recommendations' : 'standard';
      rotations.set(video, record);
    } else if (recMode) {
      applyRecommendationsRotation(video, target, record, next);
      record.angle = next;
      rotations.set(video, record);
    } else {
      if (record.mode === 'recommendations' || target.hasAttribute(MODE)) {
        resetRotation(target);
        record.target = rotateTargetFor(video) || video;
        record.mode = 'standard';
      }
      rememberStyles(record.target);
      const width = record.baseWidth;
      const height = record.baseHeight;
      const scale = next % 180 === 0 ? 1 : Math.min(width / height, height / width);
      record.target.style.setProperty('transform-origin', '50% 50%', 'important');
      record.target.style.setProperty('transform-box', 'border-box', 'important');
      record.target.style.setProperty('--octo-zed-base-x', record.baseTranslate[0]);
      record.target.style.setProperty('--octo-zed-base-y', record.baseTranslate[1]);
      record.target.style.setProperty('--octo-zed-base-z', record.baseTranslate[2]);
      record.target.style.setProperty('translate', 'calc(var(--octo-zed-base-x, 0px) + var(--octo-zed-fix-x, 0px)) calc(var(--octo-zed-base-y, 0px) + var(--octo-zed-fix-y, 0px)) var(--octo-zed-base-z, 0px)', 'important');
      record.target.style.setProperty('rotate', next + 'deg', 'important');
      record.target.style.setProperty('scale', String(scale), 'important');
      record.target.setAttribute(MARK, String(next));
      record.angle = next;
      rotations.set(video, record);
      measureCentreCorrection(record.target, record);
    }
    refresh();
  }

  function ensureButton() {
    if (button && button.isConnected) return;
    button = document.getElementById(BUTTON_ID);
    if (button) button.remove();
    button = document.createElement('button');
    button.id = BUTTON_ID;
    button.type = 'button';
    button.title = 'Повернуть видео на 90°';
    button.setAttribute('aria-label', 'Повернуть видео на 90°');
    button.setAttribute('data-octo-plugin-ui', 'video-rotate');
    button.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 12a8.5 8.5 0 1 1-2.6-6.1"/><polyline points="20.5 3.5 20.5 8 16 8"/></svg>';
    Object.assign(button.style, {
      position: 'fixed', left: '0px', top: '0px', zIndex: '2147483000',
      width: '40px', height: '40px', padding: '0', display: 'none',
      alignItems: 'center', justifyContent: 'center', borderRadius: '50%',
      color: '#fff', cursor: 'pointer', background: 'transparent',
      border: 'none', borderRadius: '0', boxShadow: 'none',
      appearance: 'none', WebkitAppearance: 'none', outline: 'none',
      transition: 'none', pointerEvents: 'auto',
      transform: 'translate(-10000px,-10000px)'
    });
    const svg = button.querySelector('svg');
    if (svg) svg.style.transition = 'transform .3s ease';
    button.addEventListener('mouseenter', () => { if (svg) svg.style.transform = 'rotate(90deg)'; });
    button.addEventListener('mouseleave', () => { if (svg) svg.style.transform = ''; });
    button.addEventListener('click', event => {
      event.preventDefault(); event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      rotateActiveVideo();
    }, true);
    (document.body || document.documentElement).appendChild(button);
  }

  function updateButton() {
    if (stopped || !enabled || document.hidden) {
      if (button) button.style.display = 'none';
      if (!enabled) resetActiveContext();
      return;
    }
    ensureButton();
    const picked = pickActiveVideo();
    const video = picked && picked.video;
    const context = syncActiveContext(video);
    const frame = context ? clippedRect(video) : null;
    if (!frame) { button.style.display = 'none'; return; }

    const record = rotations.get(video);
    if (record && record.angle && record.mode === 'recommendations' && record.target && record.target.isConnected) {
      // Keep the rotated frame aligned after viewport/layout changes.
      applyRecommendationsRotation(video, record.target, record, record.angle);
    }
    const size = 40;
    button.style.display = 'flex';
    // Stable viewport position: main feed = upper-right; profile/video detail = lower-left.
    const alternativePage = /^\/@[^/]+\/(?:video|photo)\//i.test(String(location.pathname || ''));
    button.style.left = alternativePage ? '16px' : 'auto';
    button.style.right = alternativePage ? 'auto' : '16px';
    button.style.top = alternativePage ? 'auto' : '16px';
    button.style.bottom = alternativePage ? '16px' : 'auto';
    button.style.transform = 'none';
  }

  function scheduleRefresh() {
    if (raf || stopped) return;
    raf = requestAnimationFrame(() => { raf = 0; updateButton(); });
  }

  function startWatching() {
    if (timer || stopped || !enabled) return;
    ensureButton();
    timer = setInterval(updateButton, 300);
    if (document.body && typeof MutationObserver === 'function') {
      observer = new MutationObserver(scheduleRefresh);
      observer.observe(document.body, { childList: true, subtree: true });
    }
    window.addEventListener('resize', scheduleRefresh, { passive: true });
    window.addEventListener('scroll', scheduleRefresh, { capture: true, passive: true });
    document.addEventListener('visibilitychange', scheduleRefresh);
    scheduleRefresh();
  }

  function stopWatching() {
    if (timer) clearInterval(timer);
    timer = 0;
    if (observer) observer.disconnect();
    observer = null;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    window.removeEventListener('resize', scheduleRefresh);
    window.removeEventListener('scroll', scheduleRefresh, true);
    document.removeEventListener('visibilitychange', scheduleRefresh);
    resetActiveContext();
    if (button) button.style.display = 'none';
  }

  const manager = {
    setEnabled(value) {
      enabled = Boolean(value);
      if (enabled) startWatching();
      else stopWatching();
    },
    refresh() { if (enabled && !stopped) scheduleRefresh(); },
    stop() {
      if (stopped) return;
      stopped = true;
      stopWatching();
      if (button) button.remove();
      button = null;
      try { delete globalThis[KEY]; } catch (_) { globalThis[KEY] = null; }
    }
  };
  globalThis[KEY] = manager;
  manager.setEnabled(Boolean(args && args.enabled));
  return true;
})()`;

const PAGE_UPDATE = String.raw`(() => {
  const manager = globalThis.__octoZedVideoRotateV1;
  if (!manager) return false;
  manager.setEnabled(Boolean(args && args.enabled));
  manager.refresh();
  return true;
})()`;

const PAGE_REFRESH = String.raw`(() => {
  const manager = globalThis.__octoZedVideoRotateV1;
  if (manager) manager.refresh();
  return Boolean(manager);
})()`;

const PAGE_STOP = String.raw`(() => {
  const manager = globalThis.__octoZedVideoRotateV1;
  if (manager) manager.stop();
  return true;
})()`;

function readEnabled(values) {
  return values && typeof values.show_rotate_button === 'boolean'
    ? values.show_rotate_button
    : true;
}

async function runPage(code, args) {
  try {
    return await octo.page.run(code, args || {});
  } catch (error) {
    octo.log('Поворот видео: ошибка работы со страницей', String(error && error.message || error));
    return false;
  }
}

async function mountOrUpdate() {
  if (!activated || !enabled) {
    await runPage(PAGE_UPDATE, { enabled: false });
    return;
  }
  if (pageRunBusy) {
    pageRunQueued = true;
    return;
  }
  pageRunBusy = true;
  try {
    await runPage(PAGE_BOOTSTRAP, { enabled: true });
  } finally {
    pageRunBusy = false;
    if (pageRunQueued) {
      pageRunQueued = false;
      await mountOrUpdate();
    }
  }
}

octo.onActivate(async () => {
  activated = true;
  enabled = readEnabled(octo.settings.get());

  if (typeof octo.page.onVideoChange === 'function') {
    try {
      offVideoChange = octo.page.onVideoChange(() => {
        if (enabled) runPage(PAGE_REFRESH);
      });
    } catch (error) {
      octo.log('Поворот видео: не удалось подписаться на смену видео', String(error && error.message || error));
    }
  }
  await mountOrUpdate();
});

octo.onPageReady(() => mountOrUpdate());
octo.onPageNavigate(() => mountOrUpdate());

octo.onSettingsChange(async values => {
  enabled = readEnabled(values);
  await mountOrUpdate();
});

octo.onDeactivate(async () => {
  activated = false;
  pageRunQueued = false;
  if (typeof offVideoChange === 'function') {
    try { offVideoChange(); } catch (_) {}
  }
  offVideoChange = null;
  await runPage(PAGE_STOP);
});

})();

/* ---- Image Zoom & Comment Stickers ---- */
;(function ImageZoomModule() {
'use strict';
const KEY = '__octoZedImageZoomV105';
const DOWNLOAD_CHANNEL = 'zedaddons-image-zoom-download';
const DOWNLOAD_RESULT_CHANNEL = 'zedaddons-image-zoom-download-result';
let activated = false;
let enabled = true;
let busy = false;
let queued = false;
let offDownloadMessage = null;
let currentTheme = null;

const PAGE_BOOTSTRAP = String.raw`(() => {
  const KEY = '__octoZedImageZoomV105';
  const old = globalThis[KEY];
  if (old) { old.setTheme(args && args.theme); old.setEnabled(Boolean(args && args.enabled)); return true; }
  const OVERLAY_ID = '__octo_zed_image_zoom_overlay';
  const DOWNLOAD_CHANNEL = 'zedaddons-image-zoom-download';
  const DOWNLOAD_RESULT_CHANNEL = 'zedaddons-image-zoom-download-result';
  let overlay = null, image = null, scale = 1, panX = 0, panY = 0;
  let pointer = null, enabled = false, stopped = false;
  let imagePlaceholder = null, imageOriginalStyle = null, imageOriginalDraggable = null, imageEvents = null;
  let commentContext = null;
  let themeTokens = (args && args.theme && args.theme.tokens) || {};
  let downloadSequence = 0;
  function token(name, fallback) {
    const value = themeTokens && themeTokens[name];
    return typeof value === 'string' && value.trim() ? value : fallback;
  }
  const pendingDownloads = new Map();
  const MIN_SCALE = 1, MAX_SCALE = 6;

  function setTransform() {
    if (!image) return;
    image.style.transform = 'translate(' + panX + 'px,' + panY + 'px) scale(' + scale + ')';
  }
  function setScale(next) {
    scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, Number(next) || 1));
    if (scale === 1) { panX = 0; panY = 0; }
    setTransform();
    const value = overlay && overlay.querySelector('[data-zoom-value]');
    if (value) value.textContent = Math.round(scale * 100) + '%';
  }
  function close() {
    if (!overlay) return;
    // Return the original DOM image to its exact position. Reusing the already-rendered
    // element avoids a second CDN request, which often fails for TikTok signed URLs.
    if (image && imagePlaceholder && imagePlaceholder.parentNode) {
      if (imageOriginalStyle === null) image.removeAttribute('style'); else image.setAttribute('style', imageOriginalStyle);
      if (imageOriginalDraggable === null) image.removeAttribute('draggable'); else image.setAttribute('draggable', imageOriginalDraggable);
      imagePlaceholder.parentNode.replaceChild(image, imagePlaceholder);
    } else if (imagePlaceholder && imagePlaceholder.parentNode) {
      imagePlaceholder.remove();
    }
    overlay.remove(); overlay = null; image = null; pointer = null; imagePlaceholder = null;
    imageOriginalStyle = null; imageOriginalDraggable = null; commentContext = null;
    if (imageEvents) { imageEvents.abort(); imageEvents = null; }
    document.removeEventListener('keydown', onKeyDown, true);
  }
  function onKeyDown(event) { if (event.key === 'Escape' && overlay) { event.preventDefault(); close(); } }
  function onWheel(event) {
    if (!overlay) return;
    event.preventDefault(); event.stopPropagation();
    const direction = event.deltaY < 0 ? 1 : -1;
    setScale(scale + direction * (event.ctrlKey ? 0.35 : 0.2));
  }
  function makeButton(label, title, action) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.title = title;
    Object.assign(b.style, { minWidth:'38px', height:'36px', padding:'0 11px', border:'1px solid ' + token('outlineVariant', 'rgba(255,255,255,.25)'), borderRadius:'10px', background:token('surfaceContainerHigh', token('surfaceContainer', 'rgba(30,30,35,.92)')), color:token('onSurface', '#fff'), font:'600 14px system-ui', cursor:'pointer', whiteSpace:'nowrap' });
    b.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); action(); });
    return b;
  }
  function downloadName(url, mime) {
    let ext = '';
    try { ext = new URL(url, location.href).pathname.split('.').pop().split(/[~?]/)[0].toLowerCase(); } catch (_) {}
    if (!/^(png|jpe?g|gif|webp|awebp|avif|bmp|mp4|webm)$/.test(ext)) {
      const type = String(mime || '').toLowerCase();
      ext = type.includes('gif') ? 'gif' : type.includes('png') ? 'png' : type.includes('jpeg') ? 'jpg' : type.includes('mp4') ? 'mp4' : type.includes('webm') ? 'webm' : type.includes('avif') ? 'avif' : 'webp';
    }
    return 'tiktok-media-' + Date.now() + '.' + ext;
  }
  function downloadImage(button) {
    if (!image) return;
    const source = image.currentSrc || image.getAttribute('src') || image.getAttribute('data-src') || '';
    if (!source) {
      button.textContent = '!'; button.title = 'Не найден исходный файл';
      return;
    }
    const requestId = 'zed-image-' + Date.now() + '-' + (++downloadSequence);
    const originalLabel = button.textContent;
    pendingDownloads.set(requestId, { button, originalLabel });
    button.disabled = true; button.textContent = '…'; button.title = 'Подготовка файла';
    try {
      octoBridge.emit(DOWNLOAD_CHANNEL, {
        id: requestId,
        url: source,
        filename: downloadName(source, image.getAttribute('type') || '')
      });
    } catch (error) {
      pendingDownloads.delete(requestId);
      button.disabled = false; button.textContent = '!';
      button.title = 'Не удалось начать скачивание';
    }
  }
  octoBridge.on(DOWNLOAD_RESULT_CHANNEL, result => {
    const requestId = String(result && result.id || '');
    const pending = pendingDownloads.get(requestId);
    if (!pending) return;
    pendingDownloads.delete(requestId);
    const button = pending.button;
    if (!button || !button.isConnected) return;
    button.disabled = false;
    button.textContent = result && result.ok ? '✓' : '!';
    button.title = result && result.ok
      ? 'Сохранено: ' + String(result.filename || 'файл')
      : 'Ошибка скачивания: ' + String(result && result.error || 'не удалось сохранить файл');
    setTimeout(() => {
      if (button.isConnected) {
        button.textContent = pending.originalLabel;
        button.title = 'Скачать изображение, стикер или GIF';
      }
    }, 2400);
  });
  function cleanText(value) { return String(value || '').replace(/\s+/g, ' ').trim(); }
  const AUTHOR_SELECTOR = '[data-e2e*="comment-username" i], [data-e2e*="comment-author" i], [class*="CommentUsername"], [class*="commentUsername"], a[href*="/@"]';
  const TEXT_SELECTOR = '[data-e2e^="comment-level-" i], [data-e2e*="comment-text" i], [class*="CommentText"], [class*="commentText"]';
  function findCommentContext(img) {
    if (!img) return null;
    // Do not inspect large feed ancestors for every image. Only enter the
    // comment path when the image is inside a recognizable comment/sticker node.
    const marker = img.closest(
      '[data-e2e*="comment" i], [class*="Comment"], [class*="comment"], [class*="Sticker"], [class*="sticker"]'
    );
    if (!marker) return null;
    let root = marker;
    // Find the smallest nearby wrapper that contains both author and text.
    for (let depth = 0; root && depth < 5; depth++, root = root.parentElement) {
      const authorNode = root.querySelector(AUTHOR_SELECTOR);
      const textNode = root.querySelector(TEXT_SELECTOR);
      if (authorNode || textNode) {
        const boundedRoot = root;
        const replyNodes = boundedRoot.querySelectorAll('button, [role="button"], [data-e2e*="reply" i]');
        const replyTarget = Array.from(replyNodes).find(el => {
          const label = cleanText(el.getAttribute('aria-label') || el.innerText || el.textContent);
          return /reply/i.test(String(el.getAttribute('data-e2e') || '')) || /^(ответить|reply)$/i.test(label);
        }) || null;
        let author = cleanText(authorNode && (authorNode.innerText || authorNode.textContent)).replace(/^@/, '');
        if (!author && authorNode && authorNode.getAttribute) {
          const match = String(authorNode.getAttribute('href') || '').match(/\/@([^/?]+)/);
          if (match) author = match[1];
        }
        let text = cleanText(textNode && (textNode.innerText || textNode.textContent));
        if (!text && textNode) text = cleanText(textNode.textContent);
        return { root: boundedRoot, author, text, replyTarget };
      }
    }
    return null;
  }
  function replyToComment() {
    const target = commentContext && commentContext.replyTarget;
    close();
    if (!target || !target.isConnected) return;
    try { target.scrollIntoView({ block:'center', behavior:'instant' }); } catch (_) {}
    try { target.click(); } catch (_) {}
  }
  function makeCommentPanel(context) {
    if (!context || (!context.author && !context.text && !context.replyTarget)) return null;
    const panel = document.createElement('div');
    Object.assign(panel.style, { position:'absolute', left:'50%', bottom:'14px', transform:'translateX(-50%)', zIndex:'3', display:'flex', alignItems:'center', gap:'12px', width:'min(900px, calc(100vw - 32px))', maxHeight:'23vh', boxSizing:'border-box', padding:'12px 14px', border:'1px solid ' + token('outlineVariant', 'rgba(255,255,255,.16)'), borderRadius:'14px', background:token('surfaceContainerHigh', token('surfaceContainer', 'rgba(20,20,24,.94)')), color:token('onSurface', '#fff'), boxShadow:'0 10px 35px rgba(0,0,0,.35)', fontFamily:'system-ui, sans-serif', textAlign:'left', cursor:'default' });
    const body = document.createElement('div');
    Object.assign(body.style, { flex:'1 1 auto', minWidth:'0', overflow:'auto', maxHeight:'calc(23vh - 24px)' });
    if (context.author) {
      const author = document.createElement('div');
      author.textContent = '@' + context.author;
      Object.assign(author.style, { fontSize:'12px', fontWeight:'700', color:token('onSurfaceVariant', 'rgba(255,255,255,.72)'), marginBottom:'4px' });
      body.appendChild(author);
    }
    if (context.text) {
      const text = document.createElement('div');
      text.textContent = context.text;
      Object.assign(text.style, { fontSize:'14px', lineHeight:'1.4', overflowWrap:'anywhere', whiteSpace:'pre-wrap' });
      body.appendChild(text);
    }
    panel.appendChild(body);
    if (context.replyTarget) {
      const replyButton = makeButton('Ответить', 'Ответить на этот комментарий', replyToComment);
      Object.assign(replyButton.style, {
        background: token('primary', '#8b80f9'),
        color: token('onPrimary', '#fff'),
        borderColor: token('primary', '#8b80f9'),
        flex: '0 0 auto'
      });
      replyButton.textContent = 'Ответить на комментарий';
      panel.appendChild(replyButton);
    }
    return panel;
  }
  function open(sourceImage, alt, context) {
    if (!sourceImage || stopped || !sourceImage.isConnected) return;
    close(); scale = 1; panX = 0; panY = 0;
    image = sourceImage;
    commentContext = context || null;
    imageOriginalStyle = image.getAttribute('style');
    imageOriginalDraggable = image.getAttribute('draggable');
    imagePlaceholder = document.createComment('octo-image-zoom-placeholder');
    image.parentNode.insertBefore(imagePlaceholder, image);
    overlay = document.createElement('div'); overlay.id = OVERLAY_ID;
    Object.assign(overlay.style, { position:'fixed', inset:'0', zIndex:'2147483646', display:'flex', alignItems:'center', justifyContent:'center', padding:'64px 24px 76px', background:'rgba(0,0,0,.94)', cursor:'zoom-out', touchAction:'none', overflow:'hidden' });
    overlay.addEventListener('wheel', onWheel, { passive:false, capture:true });
    const toolbar = document.createElement('div');
    Object.assign(toolbar.style, { position:'absolute', top:'14px', right:'14px', zIndex:'3', display:'flex', alignItems:'center', gap:'8px', padding:'8px', borderRadius:'14px', background:'rgba(15,15,18,.82)', maxWidth:'calc(100vw - 28px)', overflowX:'auto' });
    const value = document.createElement('span'); value.dataset.zoomValue='1'; value.textContent='100%';
    Object.assign(value.style, { minWidth:'56px', textAlign:'center', color:'#fff', font:'600 12px system-ui' });
    toolbar.appendChild(makeButton('−','Уменьшить', () => setScale(scale - .25)));
    toolbar.appendChild(value);
    toolbar.appendChild(makeButton('+','Увеличить', () => setScale(scale + .25)));
    toolbar.appendChild(makeButton('↺','Сбросить масштаб', () => setScale(1)));
    const downloadButton = makeButton('Скачать','Скачать изображение, стикер или GIF', () => downloadImage(downloadButton));
    toolbar.appendChild(downloadButton);
    toolbar.appendChild(makeButton('×','Закрыть', close));
    image.alt = String(alt || image.alt || 'Изображение TikTok');
    // Move the already-loaded DOM image into the viewer instead of requesting its CDN URL again.
    Object.assign(image.style, { display:'block', maxWidth:'min(94vw, 1500px)', maxHeight:commentContext ? 'calc(100vh - 260px)' : 'calc(100vh - 150px)', width:'auto', height:'auto', objectFit:'contain', transformOrigin:'center center', transition:'transform .08s linear', cursor:'grab', userSelect:'none', pointerEvents:'auto' });
    image.draggable = false;
    imageEvents = new AbortController();
    const imageEventOptions = { signal: imageEvents.signal };
    image.addEventListener('click', event => event.stopPropagation(), imageEventOptions);
    image.addEventListener('pointerdown', event => { if (scale <= 1) return; pointer = { id:event.pointerId, x:event.clientX, y:event.clientY, px:panX, py:panY }; image.setPointerCapture(event.pointerId); image.style.cursor='grabbing'; }, imageEventOptions);
    image.addEventListener('pointermove', event => { if (!pointer || pointer.id !== event.pointerId) return; panX = pointer.px + event.clientX - pointer.x; panY = pointer.py + event.clientY - pointer.y; setTransform(); }, imageEventOptions);
    const endDrag = () => { pointer = null; if (image) image.style.cursor='grab'; };
    image.addEventListener('pointerup', endDrag, imageEventOptions); image.addEventListener('pointercancel', endDrag, imageEventOptions);
    overlay.appendChild(image); overlay.appendChild(toolbar);
    const commentPanel = makeCommentPanel(commentContext);
    if (commentPanel) overlay.appendChild(commentPanel);
    overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKeyDown, true);
  }
  function sourcesFromImage(img) {
    if (!img) return [];
    // Use only URLs attached to the actual img element; never guess parent backgrounds.
    const values = [img.currentSrc, img.getAttribute('src'), img.getAttribute('data-src')];
    const srcset = img.getAttribute('srcset') || img.getAttribute('data-srcset') || '';
    for (const part of srcset.split(',')) {
      const candidate = part.trim().split(/\s+/)[0];
      if (candidate) values.push(candidate);
    }
    return Array.from(new Set(values.map(value => String(value || '').trim()).filter(Boolean)));
  }
  function isAvatar(src, img) {
    const s = String(src || '').toLowerCase();
    return /avt-|avatar|profile|cropcenter:100:100/.test(s) || Boolean(img && img.closest('[data-e2e*="avatar" i], [class*="Avatar"], [class*="avatar"]'));
  }
  function isAllowedImageHost(src) {
    try {
      const host = new URL(src, location.href).hostname.toLowerCase();
      return /(^|\.)(tiktokcdn(?:-[a-z0-9-]+)?\.com|ibyteimg\.com|byteoversea\.com|muscdn\.com|tiktokv\.com|tiktok\.com)$/.test(host);
    } catch (_) { return false; }
  }
  function findCandidate(target) {
    const img = target && target.closest ? target.closest('img') : null;
    if (!img || !img.isConnected) return null;
    if (img.closest('#' + OVERLAY_ID + ', [data-octo-plugin-ui], video, [data-e2e*="avatar" i]')) return null;
    // Never intercept video previews/posters: the video card must retain its
    // native click handler so playback opens normally.
    if (img.closest(
      'a[href*="/video/"], a[href*="/live/"], [data-e2e*="video" i], ' +
      '[class*="VideoCard"], [class*="VideoPreview"], [class*="video-card"], [class*="videoPreview"]'
    )) return null;
    let ancestor = img.parentElement;
    for (let depth = 0; ancestor && depth < 5 && ancestor !== document.body; depth++, ancestor = ancestor.parentElement) {
      if (ancestor.querySelector && ancestor.querySelector('video')) return null;
    }
    const sources = sourcesFromImage(img);
    const src = sources.find(isAllowedImageHost) || '';
    const alt = String(img.getAttribute('alt') || '').toLowerCase();
    const sticker = alt === 'sticker' || /ImgStickerMedia/i.test(String(img.className || '')) || Boolean(img.closest('[data-e2e="comment-sticker-comment"]'));
    if (!src || isAvatar(src, img)) return null;
    // Any actual TikTok CDN image is eligible, including post photos and comment stickers.
    // Exclude tiny interface assets rather than relying on fragile CSS class names.
    if ((img.naturalWidth && img.naturalWidth < 28) || (img.naturalHeight && img.naturalHeight < 28)) return null;
    const rect = img.getBoundingClientRect();
    if (rect.width < 28 || rect.height < 28) return null;
    return { img, alt: sticker ? 'Стикер TikTok' : (img.alt || 'Изображение TikTok'), comment: findCommentContext(img) };
  }
  function onClick(event) {
    if (!enabled || stopped || overlay) return;
    const candidate = findCandidate(event.target);
    if (!candidate) return;
    event.preventDefault(); event.stopPropagation();
    if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
    open(candidate.img, candidate.alt, candidate.comment);
  }
  function start() { if (!document.body || stopped) return; document.addEventListener('click', onClick, true); }
  function stop() { document.removeEventListener('click', onClick, true); close(); }
  const manager = {
    setEnabled(value) { enabled = Boolean(value); if (enabled) start(); else stop(); },
    setTheme(theme) {
      themeTokens = theme && theme.tokens && typeof theme.tokens === 'object' ? theme.tokens : {};
    },
    stop() { if (stopped) return; stopped=true; enabled=false; stop(); try { delete globalThis[KEY]; } catch (_) { globalThis[KEY]=null; } }
  };
  globalThis[KEY] = manager;
  manager.setEnabled(Boolean(args && args.enabled));
  return true;
})()`;
const PAGE_STOP = String.raw`(() => { const m=globalThis.__octoZedImageZoomV105; if(m) m.stop(); return true; })()`;

function isAllowedDownloadUrl(raw) {
  try {
    const url = new URL(String(raw || ''));
    return url.protocol === 'https:' && /(^|\.)(tiktokcdn(?:-[a-z0-9-]+)?\.com|ibyteimg\.com|byteoversea\.com|muscdn\.com|tiktokv\.com|tiktok\.com)$/i.test(url.hostname);
  } catch (_) { return false; }
}
function safeDownloadFilename(raw, url) {
  const allowed = /^(png|jpe?g|gif|webp|awebp|avif|bmp|mp4|webm)$/i;
  let filename = String(raw || '').split(/[\\/]/).pop().replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 90);
  if (!filename || !/\.[a-z0-9]{2,5}$/i.test(filename) || !allowed.test(filename.split('.').pop())) {
    let ext = '';
    try { ext = new URL(url).pathname.split('.').pop().toLowerCase(); } catch (_) {}
    if (!allowed.test(ext)) ext = 'webp';
    filename = 'tiktok-media-' + Date.now() + '.' + ext;
  }
  return filename;
}
function setupDownloadBridge() {
  if (offDownloadMessage) return;
  offDownloadMessage = octo.page.onMessage(DOWNLOAD_CHANNEL, async payload => {
    const id = String(payload && payload.id || '').slice(0, 100);
    const url = String(payload && payload.url || '');
    let result;
    try {
      if (!id || !isAllowedDownloadUrl(url)) throw new Error('Недопустимый адрес файла');
      const filename = safeDownloadFilename(payload && payload.filename, url);
      const file = await octo.downloads.download(url, {
        filename,
        expectedMime: ['image/', 'video/'],
        referer: 'https://www.tiktok.com/',
        useSession: true,
        saveAs: true,
        wait: true,
        timeoutMs: 60000
      });
      result = { id, ok: Boolean(file && file.state === 'completed'), filename: file && file.filename || filename, error: file && file.error || '' };
    } catch (error) {
      result = { id, ok: false, error: String(error && error.message || error).slice(0, 180) };
      octo.log('Скачивание изображения/стикера: ошибка', result.error);
    }
    try { await octo.page.postMessage(DOWNLOAD_RESULT_CHANNEL, result); }
    catch (error) { octo.log('Не удалось передать результат скачивания в просмотрщик', String(error && error.message || error)); }
  });
}
function stopDownloadBridge() {
  if (!offDownloadMessage) return;
  try { offDownloadMessage(); } catch (_) {}
  offDownloadMessage = null;
}
async function sync() {
  if (!activated) return;
  try { currentTheme = await octo.theme.get(); } catch (_) {}
  if (busy) { queued = true; return; }
  busy = true;
  try { await octo.page.run(PAGE_BOOTSTRAP, { enabled, theme: currentTheme }); }
  catch (error) { octo.log('Приближение изображений: ошибка подключения', String(error && error.message || error)); }
  finally { busy = false; if (queued) { queued=false; await sync(); } }
}
function readEnabled(values) { return !values || values.enable_image_zoom !== false; }
octo.onActivate(async () => { activated=true; enabled=readEnabled(octo.settings.get()); setupDownloadBridge(); await sync(); });
octo.onPageReady(() => sync());
octo.onPageNavigate(() => sync());
octo.onSettingsChange(values => { enabled=readEnabled(values); return sync(); });
octo.onThemeChange(theme => {
  currentTheme = theme || null;
  if (activated) return octo.page.run(PAGE_BOOTSTRAP, { enabled, theme: currentTheme }).catch(error => {
    octo.log('Приближение изображений: не удалось обновить тему', String(error && error.message || error));
  });
});
octo.onDeactivate(async () => { activated=false; queued=false; try { await octo.page.run(PAGE_STOP); } catch (_) {} stopDownloadBridge(); });
})();


/* ---- Live Skip ---- */
;(function LiveSkipModule() {
(() => {
  'use strict';

  const SETTING_KEY = 'auto_skip_live';
  const CSS_ID = 'octo-live-skip-toast-style';
  const TOAST_ID = 'octo-live-skip-toast';
  const SKIP_DELAY_MS = 160;
  const VERIFY_DELAY_MS = 380;
  const TOAST_DURATION_MS = 1500;

  // Наблюдаем только за опорными узлами ленты и LIVE-плеера.
  // page.watch использует MutationObserver внутри официального API Octo.
  const WATCH_TARGETS = [
    {
      id: 'live-player-container',
      selector: '[class*="DivRecommendLivePlayerContainer"]',
      attributes: ['class', 'style']
    },
    {
      id: 'live-player-inner',
      selector: '[class*="DivRecommendLivePlayer"]',
      attributes: ['class', 'style']
    },
    {
      id: 'live-frame',
      selector: '[data-e2e="anchoring-live-frame"]',
      attributes: ['class', 'style', 'data-e2e']
    },
    {
      id: 'feed-video',
      selector: '[data-e2e="feed-video"]',
      attributes: ['class', 'style', 'id']
    },
    {
      id: 'recommend-card',
      selector: '[data-e2e="recommend-list-item-container"]',
      attributes: ['class', 'style', 'id']
    },
    {
      id: 'anchoring-player-column',
      selector: '[data-e2e="anchoring-player-column"]',
      attributes: ['class', 'style']
    }
  ];

  let activated = false;
  let enabled = true;
  let currentPageUrl = '';
  let observers = [];
  let scanTimer = null;
  let skipTimer = null;
  let verifyTimer = null;
  let toastTimer = null;
  let lastObservedCardKey = null;
  let switching = false;
  let cssInstalled = false;
  let scanRunning = false;
  let pendingKey = null;
  let watchGeneration = 0;
  const processedKeys = new Set();

  function isFeedUrl(value) {
    try {
      const url = new URL(value || currentPageUrl || '/', 'https://www.tiktok.com/');
      if (!/(^|\.)tiktok\.com$/i.test(url.hostname)) return false;
      const path = url.pathname.replace(/\/$/, '') || '/';
      // Не запускаемся на /live, /@user/live, /video/... и других отдельных страницах.
      return path === '/' || path === '/foryou';
    } catch (_) {
      return false;
    }
  }

  function clearTimer(name) {
    if (name === 'scan' && scanTimer !== null) {
      clearTimeout(scanTimer);
      scanTimer = null;
    }
    if (name === 'skip' && skipTimer !== null) {
      clearTimeout(skipTimer);
      skipTimer = null;
    }
    if (name === 'verify' && verifyTimer !== null) {
      clearTimeout(verifyTimer);
      verifyTimer = null;
    }
    if (name === 'toast' && toastTimer !== null) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
  }

  async function removeToast() {
    clearTimer('toast');
    try {
      await octo.page.run(`
        document.querySelectorAll('[data-octo-live-skip-toast="1"]').forEach((node) => node.remove());
        return true;
      `);
    } catch (_) {
      // Страница могла уже смениться или быть закрыта.
    }
  }

  async function stopObservers() {
    const current = observers;
    observers = [];
    await Promise.all(current.map(async (stop) => {
      try {
        if (typeof stop === 'function') await stop();
      } catch (_) {}
    }));
  }

  async function injectStyles() {
    if (cssInstalled) return;
    try {
      const css = await octo.assets.read('style.css', 'utf8');
      await octo.page.setCSS(CSS_ID, css);
      cssInstalled = true;
    } catch (error) {
      octo.log('Не удалось подключить style.css:', String(error));
    }
  }

  // Возвращает ключ текущей карточки, даже если это обычное видео.
  // Это позволяет забыть старый LIVE после перехода на другой элемент и
  // повторно пропустить его, если пользователь позже вернётся назад.
  async function detectActiveFeedCardKey() {
    return octo.page.run(`
      /* OCTO_LIVE_SKIP_CARD_KEY */
      return (() => {
        const path = location.pathname.replace(/\\/$/, '') || '/';
        if (path !== '/' && path !== '/foryou') return null;
        const width = window.innerWidth || document.documentElement.clientWidth || 0;
        const height = window.innerHeight || document.documentElement.clientHeight || 0;
        if (!width || !height) return null;
        const cx = width / 2;
        const cy = height / 2;
        const visible = (el) => {
          if (!el || !el.isConnected) return false;
          const s = getComputedStyle(el);
          return s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity || 1) >= 0.05;
        };
        const cards = Array.from(document.querySelectorAll('[data-e2e="recommend-list-item-container"]'));
        for (const card of cards) {
          if (!visible(card)) continue;
          const r = card.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0 || r.left > cx || r.right < cx || r.top > cy || r.bottom < cy) continue;
          const section = card.querySelector('[data-e2e="feed-video"]');
          if (!section || !visible(section)) continue;
          const sectionRect = section.getBoundingClientRect();
          if (sectionRect.left > cx || sectionRect.right < cx || sectionRect.top > cy || sectionRect.bottom < cy) continue;
          const link = card.querySelector('a[href]');
          const href = link ? (link.getAttribute('href') || '') : '';
          const video = Array.from(card.querySelectorAll('video')).find((v) => {
            if (!visible(v)) return false;
            const vr = v.getBoundingClientRect();
            return vr.width > 40 && vr.height > 40 && vr.left <= cx && vr.right >= cx && vr.top <= cy && vr.bottom >= cy;
          });
          const identity = [card.id || '', section.id || '', href || ''].join('|');
          // IDs TikTok's media-card/one-column-item remain stable for the item;
          // URL is a fallback for builds where those IDs are empty.
          const key = identity.replace(/\\|/g, '').trim() ? identity : (video && (video.getAttribute('poster') || video.currentSrc)) || '';
          return key ? key.slice(0, 900) : 'active-feed-card';
        }
        return null;
      })();
    `);
  }

  // Возвращает только LIVE из текущей активной карточки For You.
  // Сначала требуется уникальный anchoring-live-frame, затем проверяются
  // внутренний LIVE-плеер, LIVE-контейнер, активное видео и геометрия карточки.
  async function detectActiveLive() {
    // Важно: page.run возвращает результат только через return.
    return octo.page.run(`
      return (() => {
        const path = location.pathname.replace(/\\/$/, '') || '/';
        if (path !== '/' && path !== '/foryou') return null;

        const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 0;
        const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
        if (!viewportWidth || !viewportHeight) return null;

        const centerX = viewportWidth / 2;
        const centerY = viewportHeight / 2;
        const containsCenter = (rect) =>
          !!rect && rect.width > 0 && rect.height > 0 &&
          rect.left <= centerX && rect.right >= centerX &&
          rect.top <= centerY && rect.bottom >= centerY;
        const isVisible = (element) => {
          if (!element || !element.isConnected) return false;
          const style = getComputedStyle(element);
          return style.display !== 'none' && style.visibility !== 'hidden' &&
            Number(style.opacity || 1) >= 0.05;
        };

        // anchoring-live-frame — уникальная метка LIVE из диагностики.
        // По цепочке DOM: feed-video > frame > DivRecommendLivePlayer
        // > DivRecommendLivePlayerContainer > video.
        const frames = Array.from(document.querySelectorAll('[data-e2e="anchoring-live-frame"]'));
        for (const liveFrame of frames) {
          if (!isVisible(liveFrame)) continue;

          const feedSection = liveFrame.closest('[data-e2e="feed-video"]');
          const card = feedSection && feedSection.closest('[data-e2e="recommend-list-item-container"]');
          if (!feedSection || !card || !card.contains(liveFrame)) continue;

          const innerPlayer = liveFrame.querySelector('div[class*="DivRecommendLivePlayer"]:not([class*="DivRecommendLivePlayerContainer"])');
          const liveContainer = liveFrame.querySelector('[class*="DivRecommendLivePlayerContainer"]');
          if (!innerPlayer || !liveContainer) continue;
          if (!liveFrame.contains(innerPlayer) || !innerPlayer.contains(liveContainer)) continue;

          // На обычном ролике будет DivBasicPlayerWrapper; одного feed-video
          // или активного <video> недостаточно для распознавания трансляции.
          const innerClass = String(innerPlayer.className || '');
          const containerClass = String(liveContainer.className || '');
          if (!innerClass.includes('DivRecommendLivePlayer') || innerClass.includes('DivRecommendLivePlayerContainer')) continue;
          if (!containerClass.includes('DivRecommendLivePlayerContainer')) continue;

          if (!isVisible(card) || !isVisible(feedSection) || !isVisible(innerPlayer) || !isVisible(liveContainer)) continue;
          const cardRect = card.getBoundingClientRect();
          const feedRect = feedSection.getBoundingClientRect();
          const containerRect = liveContainer.getBoundingClientRect();
          if (!containsCenter(cardRect) || !containsCenter(feedRect) || !containsCenter(containerRect)) continue;

          // Внутренний LIVE-плеер должен содержать активное видео. Обычные
          // feed-видео здесь не рассматриваются, так как у них нет LIVE-маркеров.
          const videos = Array.from(liveContainer.querySelectorAll('video'));
          let activeVideo = null;
          for (const video of videos) {
            if (!video || !video.isConnected || video.paused || video.ended || video.readyState < 1) continue;
            if (!isVisible(video)) continue;
            const videoRect = video.getBoundingClientRect();
            if (videoRect.width < 60 || videoRect.height < 60 || !containsCenter(videoRect)) continue;
            activeVideo = video;
            break;
          }
          if (!activeVideo) continue;

          const liveLink = card.querySelector('a[href*="/live"]');
          const profileLink = card.querySelector('a[href*="/@"]');
          const liveHref = liveLink ? liveLink.getAttribute('href') || '' : '';
          const profileHref = profileLink ? profileLink.getAttribute('href') || '' : '';
          const poster = activeVideo.getAttribute('poster') || activeVideo.poster || '';
          const fallbackId = (card.id || '') + '|' + (feedSection.id || '');
          const key = [liveHref || profileHref || fallbackId, poster].join('::').slice(0, 900);
          if (!key.replace(/:/g, '').trim()) continue;

          return {
            key,
            cardId: card.id || '',
            activeHint: true,
            liveMarker: 'anchoring-live-frame',
            route: path
          };
        }
        return null;
      })();
    `);
  }

  async function showToast() {
    return octo.page.run(`
      return (() => {
        document.querySelectorAll('[data-octo-live-skip-toast="1"]').forEach((node) => node.remove());

        const frames = Array.from(document.querySelectorAll('[data-e2e="anchoring-live-frame"]'));
        const centerX = (window.innerWidth || document.documentElement.clientWidth || 0) / 2;
        const centerY = (window.innerHeight || document.documentElement.clientHeight || 0) / 2;
        let target = null;
        for (const frame of frames) {
          const inner = frame.querySelector('div[class*="DivRecommendLivePlayer"]:not([class*="DivRecommendLivePlayerContainer"])');
          const container = inner && inner.querySelector('[class*="DivRecommendLivePlayerContainer"]');
          const section = frame.closest('[data-e2e="feed-video"]');
          const card = section && section.closest('[data-e2e="recommend-list-item-container"]');
          if (!container || !inner || !section || !card || !frame.contains(inner) || !inner.contains(container)) continue;
          const r = container.getBoundingClientRect();
          if (!(r.width > 0 && r.height > 0 && r.left <= centerX && r.right >= centerX && r.top <= centerY && r.bottom >= centerY)) continue;
          target = r;
          break;
        }
        if (!target || !document.body) return false;

        const toast = document.createElement('div');
        toast.id = '${TOAST_ID}';
        toast.className = 'octo-live-skip-toast';
        toast.setAttribute('data-octo-live-skip-toast', '1');
        toast.textContent = 'Трансляция пропущена';
        toast.style.setProperty('--octo-live-skip-top', Math.max(8, Math.min(target.top + 16, (window.innerHeight || 800) - 48)) + 'px');
        toast.style.setProperty('--octo-live-skip-left', (target.left + target.width / 2) + 'px');
        document.body.appendChild(toast);
        return true;
      })();
    `);
  }

  function scheduleScan(delay = 120) {
    if (!activated || !enabled || !isFeedUrl(currentPageUrl) || switching) return;
    clearTimer('scan');
    scanTimer = setTimeout(() => {
      scanTimer = null;
      inspectForLive().catch((error) => octo.log('Ошибка проверки LIVE:', String(error)));
    }, delay);
  }

  async function inspectForLive() {
    if (!activated || !enabled || switching || scanRunning || !isFeedUrl(currentPageUrl)) return;
    scanRunning = true;
    try {
      const cardKey = await detectActiveFeedCardKey();
      if (cardKey) {
        if (lastObservedCardKey !== null && cardKey !== lastObservedCardKey) {
          // Обрабатываем только текущий элемент, а не навсегда запоминаем LIVE.
          // После ухода с карточки её ключ можно обработать снова при возврате назад.
          processedKeys.clear();
        }
        lastObservedCardKey = cardKey;
      }

      const live = await detectActiveLive();
      if (!live || live.activeHint !== true || !live.key || processedKeys.has(live.key)) return;
      await beginSkip(live);
    } catch (error) {
      octo.log('Ошибка определения активной трансляции:', String(error));
    } finally {
      scanRunning = false;
    }
  }

  async function beginSkip(live) {
    if (!activated || !enabled || switching || processedKeys.has(live.key)) return;
    processedKeys.add(live.key);
    pendingKey = live.key;
    if (processedKeys.size > 256) {
      const oldest = processedKeys.values().next().value;
      processedKeys.delete(oldest);
    }

    switching = true;
    try {
      const shown = await showToast();
      if (shown) {
        clearTimer('toast');
        toastTimer = setTimeout(() => {
          toastTimer = null;
          removeToast().catch(() => {});
        }, TOAST_DURATION_MS);
      }
    } catch (error) {
      octo.log('Не удалось показать плашку:', String(error));
    }

    if (!activated || !enabled) {
      if (pendingKey) processedKeys.delete(pendingKey);
      pendingKey = null;
      await removeToast();
      switching = false;
      return;
    }

    skipTimer = setTimeout(() => {
      skipTimer = null;
      skipLive(live).catch((error) => {
        octo.log('Ошибка пропуска LIVE:', String(error));
        switching = false;
        removeToast();
      });
    }, SKIP_DELAY_MS);
  }

  async function skipLive(expectedLive) {
    if (!activated || !enabled) {
      if (pendingKey) processedKeys.delete(pendingKey);
      pendingKey = null;
      await removeToast();
      switching = false;
      return;
    }

    // Перед вызовом API ещё раз убеждаемся, что в центре всё тот же активный LIVE.
    let current = null;
    try {
      current = await detectActiveLive();
    } catch (_) {}

    if (!current || current.key !== expectedLive.key || current.activeHint !== true) {
      await removeToast();
      switching = false;
      pendingKey = null;
      scheduleScan(80);
      return;
    }

    pendingKey = null;
    let nextSucceeded = false;
    try {
      await octo.feed.next();
      nextSucceeded = true;
    } catch (error) {
      octo.log('octo.feed.next() завершился ошибкой:', String(error));
    }

    // После успешного переключения плашка остаётся в фиксированной позиции
    // над плеером и самостоятельно исчезает через 2,5 секунды.
    if (!nextSucceeded) await removeToast();

    // Однократная проверка уже после смены карточки; постоянного polling нет.
    verifyTimer = setTimeout(async () => {
      verifyTimer = null;
      switching = false;
      if (activated && enabled && isFeedUrl(currentPageUrl)) {
        await inspectForLive();
      }
    }, VERIFY_DELAY_MS);
  }

  async function startWatching(url) {
    currentPageUrl = url || currentPageUrl;
    const generation = ++watchGeneration;
    if (!activated || !enabled || !isFeedUrl(currentPageUrl)) {
      await stopObservers();
      await removeToast();
      return;
    }

    await injectStyles();
    await stopObservers();
    if (generation !== watchGeneration || !activated || !enabled) return;

    for (const target of WATCH_TARGETS) {
      try {
        const stop = await octo.page.watch(
          'live-skip-' + target.id,
          target.selector,
          () => scheduleScan(100),
          { attributes: target.attributes, limit: 32 }
        );
        if (generation !== watchGeneration) {
          if (typeof stop === 'function') await stop();
          return;
        }
        if (typeof stop === 'function') observers.push(stop);
      } catch (error) {
        octo.log('Не удалось включить наблюдение ' + target.id + ':', String(error));
      }
    }

    scheduleScan(80);
  }

  async function getCurrentPageUrl(page) {
    if (page && typeof page.url === 'string' && page.url) return page.url;
    try {
      const state = await octo.app.getState();
      return state && state.pageUrl ? state.pageUrl : currentPageUrl;
    } catch (_) {
      return currentPageUrl;
    }
  }

  async function handlePageChange(page) {
    const url = await getCurrentPageUrl(page);
    currentPageUrl = url;
    watchGeneration++;
    if (pendingKey) processedKeys.delete(pendingKey);
    pendingKey = null;
    processedKeys.clear();
    lastObservedCardKey = null;
    await removeToast();
    clearTimer('scan');
    clearTimer('skip');
    clearTimer('verify');
    switching = false;
    scanRunning = false;

    if (!isFeedUrl(url)) {
      await stopObservers();
      await removeToast();
      return;
    }
    await startWatching(url);
  }

  async function disableImmediately() {
    watchGeneration++;
    if (pendingKey) processedKeys.delete(pendingKey);
    pendingKey = null;
    processedKeys.clear();
    lastObservedCardKey = null;
    clearTimer('scan');
    clearTimer('skip');
    clearTimer('verify');
    switching = false;
    scanRunning = false;
    await stopObservers();
    await removeToast();
    if (cssInstalled) {
      try { await octo.page.removeCSS(CSS_ID); }
      catch (_) {}
      cssInstalled = false;
    }
  }

  octo.onActivate(async () => {
    activated = true;
    const settings = octo.settings.get();
    enabled = settings[SETTING_KEY] !== false;
    if (enabled) await injectStyles();
    await handlePageChange(null);
  });

  octo.onPageReady((page) => {
    handlePageChange(page).catch((error) => octo.log('Ошибка запуска на странице:', String(error)));
  });

  octo.onPageNavigate((page) => {
    handlePageChange(page).catch((error) => octo.log('Ошибка SPA-навигации:', String(error)));
  });

  octo.onSettingsChange((values) => {
    const nextEnabled = values[SETTING_KEY] !== false;
    enabled = nextEnabled;
    if (!nextEnabled) {
      disableImmediately().catch((error) => octo.log('Ошибка остановки:', String(error)));
    } else if (activated) {
      startWatching(currentPageUrl).catch((error) => octo.log('Ошибка включения:', String(error)));
    }
  });

  octo.onDeactivate(async () => {
    activated = false;
    enabled = false;
    await disableImmediately();
    if (cssInstalled) {
      try {
        await octo.page.removeCSS(CSS_ID);
      } catch (_) {}
      cssInstalled = false;
    }
  });
})();

})();

/* ---- Video Speed ---- */
;(function VideoSpeedModule() {
/* TikTok Octo — Ускорение видео 1.0.19 */
'use strict';

const VERSION = '1.0.1';
const PAGE_STATE_KEY = '__justzixHoldSpeedController119';
const LEGACY_PAGE_KEYS = [
  '__justzixHoldSpeedController119',
  '__justzixHoldSpeedController118',
  '__justzixHoldSpeedController117',
  '__justzixHoldSpeedController116',
  '__justzixHoldSpeedController115',
  '__justzixHoldSpeedController114',
  '__justzixHoldSpeedController113',
  '__justzixHoldSpeedController112',
  '__justzixHoldSpeedController111',
  '__justzixHoldSpeedController110',
  '__justzixHoldSpeedController109',
  '__justzixHoldSpeedController108',
  '__justzixHoldSpeedController107',
  '__justzixHoldSpeedController106',
  '__justzixHoldSpeedController105',
  '__justzixHoldSpeedController104',
  '__justzixHoldSpeedController103',
  '__justzixHoldSpeedController102',
  '__justzixHoldSpeedController101',
  '__justzixHoldSpeedController100',
];
const CSS_ID = 'justzix-hold-speed-119';
const WINDOW_ID = 'main';
const PANEL_ROW_ID = 'justzix-hold-speed-settings';
const FEATURE_SETTING_KEYS = Object.freeze([
  'show_quick_repost',
  'show_rotate_button',
  'auto_skip_live',
  'enable_video_speed',
  'enable_image_zoom'
]);
const DEFAULT_SPEED = 2;
const DEFAULT_SHORTCUT = 'Shift+W';
const MIN_SPEED = 1;
const MAX_SPEED = 5;
const SPEED_STEP = 0.05;

let speed = DEFAULT_SPEED;
let shortcut = DEFAULT_SHORTCUT;
let speedEnabled = true;
let activePageUrl = '';
let pageControllerReady = false;
let cssInstalled = false;
let syncQueue = Promise.resolve();
let syncRevision = 0;
let windowMessageOff = null;
let videoChangeOff = null;
let panelRowRegistered = false;
let lastInstallFailureUrl = '';
let lastInstallFailureAt = 0;

function isSpeedFeatureEnabled(values) {
  return !values || values.enable_video_speed !== false;
}

function normalizeSpeed(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_SPEED;
  const rounded = Math.round(n / SPEED_STEP) * SPEED_STEP;
  return Number(Math.min(MAX_SPEED, Math.max(MIN_SPEED, rounded)).toFixed(2));
}

function formatSpeed(value) {
  return String(normalizeSpeed(value));
}

function normalizeShortcutKey(part) {
  const raw = String(part || '').trim();
  const lower = raw.toLowerCase();
  if (['ctrl', 'control'].includes(lower)) return 'Ctrl';
  if (['alt', 'option'].includes(lower)) return 'Alt';
  if (lower === 'shift') return 'Shift';
  if (['meta', 'cmd', 'command', 'win', 'super'].includes(lower)) return 'Meta';
  if (lower === 'space' || lower === 'spacebar') return 'Space';
  if (/^[a-z]$/i.test(raw)) return raw.toUpperCase();
  if (/^key[a-z]$/i.test(raw)) return raw.slice(3).toUpperCase();
  if (/^[0-9]$/.test(raw)) return raw;
  if (/^digit[0-9]$/i.test(raw)) return raw.slice(-1);
  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(raw)) return raw.toUpperCase();
  const aliases = {
    enter: 'Enter', esc: 'Escape', escape: 'Escape', tab: 'Tab',
    up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
    arrowup: 'ArrowUp', arrowdown: 'ArrowDown', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight',
    pageup: 'PageUp', pagedown: 'PageDown', home: 'Home', end: 'End',
    backspace: 'Backspace', delete: 'Delete', insert: 'Insert'
  };
  return aliases[lower] || raw;
}

function canonicalShortcut(value) {
  const parts = String(value || DEFAULT_SHORTCUT).split('+').map((part) => part.trim()).filter(Boolean);
  if (parts.length < 1 || parts.length > 5) return DEFAULT_SHORTCUT;
  const keys = [];
  for (const part of parts) {
    const key = normalizeShortcutKey(part);
    if (!key || key === 'Space' || keys.includes(key)) return DEFAULT_SHORTCUT;
    keys.push(key);
  }
  return keys.join('+');
}

function isTikTokUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && (url.hostname === 'tiktok.com' || url.hostname.endsWith('.tiktok.com'));
  } catch (_) {
    return false;
  }
}

const PAGE_INSTALL_CODE = String.raw`
const cfg = args || {};
const KEY = '__justzixHoldSpeedController119';
const LEGACY = [
  '__justzixHoldSpeedController119',
  '__justzixHoldSpeedController118',
  '__justzixHoldSpeedController117',
  '__justzixHoldSpeedController116',
  '__justzixHoldSpeedController115',
  '__justzixHoldSpeedController114',
  '__justzixHoldSpeedController113',
  '__justzixHoldSpeedController112',
  '__justzixHoldSpeedController111',
  '__justzixHoldSpeedController110',
  '__justzixHoldSpeedController109',
  '__justzixHoldSpeedController108',
  '__justzixHoldSpeedController107',
  '__justzixHoldSpeedController106',
  '__justzixHoldSpeedController105',
  '__justzixHoldSpeedController104',
  '__justzixHoldSpeedController103',
  '__justzixHoldSpeedController102',
  '__justzixHoldSpeedController101',
  '__justzixHoldSpeedController100',
];
const normalizeRate = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 2;
  return Number(Math.min(5, Math.max(1, Math.round(n * 20) / 20)).toFixed(2));
};

function normalizeToken(token) {
  const raw = String(token || '').trim();
  const lower = raw.toLowerCase();
  if (['ctrl', 'control'].includes(lower)) return 'Ctrl';
  if (['cmd', 'command', 'meta', 'win', 'super'].includes(lower)) return 'Meta';
  if (['alt', 'option'].includes(lower)) return 'Alt';
  if (lower === 'shift') return 'Shift';
  if (lower === 'space' || lower === 'spacebar') return 'Space';
  if (/^[a-z]$/i.test(raw)) return 'Key' + raw.toUpperCase();
  if (/^key[a-z]$/i.test(raw)) return 'Key' + raw.slice(3).toUpperCase();
  if (/^[0-9]$/.test(raw)) return 'Digit' + raw;
  if (/^digit[0-9]$/i.test(raw)) return 'Digit' + raw.slice(-1);
  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(raw)) return raw.toUpperCase();
  const aliases = {
    enter: 'Enter', esc: 'Escape', escape: 'Escape', tab: 'Tab',
    up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
    arrowup: 'ArrowUp', arrowdown: 'ArrowDown', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight',
    pageup: 'PageUp', pagedown: 'PageDown', home: 'Home', end: 'End',
    backspace: 'Backspace', delete: 'Delete', insert: 'Insert',
    shiftleft: 'Shift', shiftright: 'Shift',
    controlleft: 'Ctrl', controlright: 'Ctrl',
    altleft: 'Alt', altright: 'Alt',
    metaleft: 'Meta', metaright: 'Meta'
  };
  return aliases[lower] || raw;
}

function displayToken(token) {
  if (/^Key[A-Z]$/.test(token)) return token.slice(3);
  if (/^Digit[0-9]$/.test(token)) return token.slice(-1);
  return token;
}

function parseShortcut(value) {
  const raw = String(value || 'Shift+W');
  const parts = raw.split('+').map(normalizeToken).filter(Boolean);
  const keys = [];
  let valid = parts.length >= 1 && parts.length <= 5;
  for (const part of parts) {
    if (part === 'Space' || keys.includes(part)) valid = false;
    else keys.push(part);
  }
  if (!valid || !keys.length) {
    const fallback = ['Shift', 'KeyW'];
    return { keys: fallback, label: 'Shift+W' };
  }
  return { keys, label: keys.map(displayToken).join('+') };
}

for (const legacyKey of LEGACY) {
  const legacyState = globalThis[legacyKey];
  if (legacyState && typeof legacyState.dispose === 'function') {
    try { legacyState.dispose(); } catch (_) {}
  }
  try { delete globalThis[legacyKey]; } catch (_) {}
}

let state = globalThis[KEY];
if (state && state.installed) {
  state.configure(cfg);
  state.scheduleRefresh();
  return { installed: true, reused: true, videoCount: document.querySelectorAll('video').length };
}

state = {
  installed: true,
  active: false,
  speed: normalizeRate(cfg.speed),
  shortcut: parseShortcut(cfg.shortcut),
  pressedKeys: new Set(),
  shortcutActivated: false,
  target: null,
  originalRate: null,
  indicator: null,
  raf: 0,
  listeners: [],
  observer: null,
  suppressSpaceKeyup: false,
  blockSpaceUntilKeyup: false,
  spaceHeld: false,
  spaceHandled: false,
  spaceChord: false,
  spaceTarget: null,
  spaceDomTarget: null,
  spaceShortcutActivated: false,
  spaceWasPlaying: false,
  spaceEventCount: 0,
  spaceRecoveryCount: 0,
  pauseBlockedCount: 0,
  pauseGuard: null,
  lastSpaceEvent: 'Пробел ещё не зафиксирован',
  lastKnownPlaying: new WeakMap(),
  recentPauseAt: new WeakMap(),
  lastResult: 'ожидание сочетания клавиш',

  configure(next) {
    const nextSpeed = normalizeRate(next && next.speed);
    const nextShortcut = parseShortcut(next && next.shortcut);
    const changed = nextShortcut.label !== this.shortcut.label;
    this.speed = nextSpeed;
    this.shortcut = nextShortcut;
    if (changed) this.stop();
    else if (this.active) this.refresh();
  },

  add(target, type, fn, options) {
    target.addEventListener(type, fn, options);
    this.listeners.push([target, type, fn, options]);
  },

  removeListeners() {
    for (const item of this.listeners) {
      try { item[0].removeEventListener(item[1], item[2], item[3]); } catch (_) {}
    }
    this.listeners.length = 0;
  },

  ensureIndicator() {
    const indicatorId = 'octo-hold-speed-indicator-117';
    let node = document.getElementById(indicatorId);
    const isNew = !node;
    if (!node && document.documentElement) {
      node = document.createElement('div');
      node.id = indicatorId;
      node.setAttribute('role', 'status');
      node.setAttribute('aria-live', 'off');
    }
    if (node) {
      // Mount at the document body so TikTok's app-root stacking/overflow
      // contexts cannot clip the badge. Re-attach it if the page replaced it.
      const host = document.body || document.documentElement;
      if (host && node.parentNode !== host) host.appendChild(node);
      const set = (name, value) => node.style.setProperty(name, value, 'important');
      set('position', 'fixed');
      set('z-index', '2147483647');
      set('display', 'flex');
      set('align-items', 'center');
      set('justify-content', 'center');
      set('box-sizing', 'border-box');
      set('min-height', '38px');
      set('padding', '0 19px');
      set('margin', '0');
      set('border', '0');
      set('border-radius', '999px');
      set('background', 'rgba(31,31,33,.96)');
      set('color', '#fff');
      set('font', '700 13px/1.2 Arial,Helvetica,sans-serif');
      set('white-space', 'nowrap');
      set('box-shadow', '0 9px 24px rgba(0,0,0,.34),0 2px 7px rgba(0,0,0,.18)');
      set('pointer-events', 'none');
      set('user-select', 'none');
      set('transform', 'translateX(-50%) translateY(-5px)');
      set('transition', 'opacity .3s ease, transform .3s ease, visibility 0s linear .3s');
      if (isNew) {
        set('opacity', '0');
        set('visibility', 'hidden');
        node.dataset.active = '0';
      } else if (node.dataset.active === '1') {
        // Preserve the active state when ensureIndicator is called again.
        set('opacity', '1');
        set('visibility', 'visible');
        set('transform', 'translateX(-50%) translateY(0)');
      }
    }
    this.indicator = node;
    return node;
  },

  isEditable(target) {
    if (!target || target.nodeType !== 1) return false;
    if (target.isContentEditable) return true;
    if (typeof target.closest !== 'function') return false;
    return !!target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [data-e2e*="comment-input"], [data-e2e*="search-input"]');
  },

  visibleIntersection(rect) {
    if (!rect || rect.width < 80 || rect.height < 50) return null;
    const left = Math.max(0, rect.left);
    const top = Math.max(0, rect.top);
    const right = Math.min(window.innerWidth, rect.right);
    const bottom = Math.min(window.innerHeight, rect.bottom);
    const width = Math.max(0, right - left);
    const height = Math.max(0, bottom - top);
    if (width < 40 || height < 30) return null;
    return { left, top, right, bottom, width, height, area: width * height };
  },

  getPlayerRect(video) {
    try {
      const feedCard = video.closest('[data-e2e="feed-video"], section[class*="MediaCardContainer"]');
      if (feedCard) {
        const style = getComputedStyle(feedCard);
        const rect = feedCard.getBoundingClientRect();
        const visible = this.visibleIntersection(rect);
        if (style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0.01 && visible) return rect;
      }
    } catch (_) {}

    let fallback = null;
    let fallbackArea = 0;
    let node = video.parentElement;
    for (let depth = 0; node && depth < 12; depth += 1, node = node.parentElement) {
      try {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) <= 0.01) continue;
        const rect = node.getBoundingClientRect();
        const visible = this.visibleIntersection(rect);
        if (!visible) continue;
        const preferred = /VideoPlayer|BasicPlayerWrapper|MediaCardContainer|feed-video/i.test(String(node.className || '') + ' ' + String(node.getAttribute && node.getAttribute('data-e2e') || ''));
        if (preferred) return rect;
        if (visible.area > fallbackArea && visible.area < window.innerWidth * window.innerHeight * 1.1) {
          fallback = rect;
          fallbackArea = visible.area;
        }
      } catch (_) {}
    }
    return fallback || video.getBoundingClientRect();
  },

  isVisibleVideoForSpace(video) {
    if (!video || !video.isConnected || video.ended) return false;
    try {
      const style = getComputedStyle(video);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      return !!this.visibleIntersection(video.getBoundingClientRect()) &&
        !!this.visibleIntersection(this.getPlayerRect(video));
    } catch (_) {
      return false;
    }
  },

  isUsableVideo(video) {
    if (!video || !video.isConnected || video.readyState < 2 || video.paused || video.ended) return false;
    let ownRect;
    try {
      ownRect = video.getBoundingClientRect();
      const style = getComputedStyle(video);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    } catch (_) { return false; }
    // В TikTok сам video часто имеет opacity:0, но реальный медиапоток активен.
    return !!this.visibleIntersection(ownRect) && !!this.visibleIntersection(this.getPlayerRect(video));
  },

  findActiveVideo() {
    const candidates = Array.from(document.querySelectorAll('video')).filter((video) => this.isUsableVideo(video));
    if (!candidates.length) return null;
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    let best = null;
    let bestScore = -Infinity;
    for (const video of candidates) {
      const rect = this.getPlayerRect(video);
      const visible = this.visibleIntersection(rect);
      if (!visible) continue;
      const centerX = (visible.left + visible.right) / 2;
      const centerY = (visible.top + visible.bottom) / 2;
      const distance = Math.hypot(centerX - cx, centerY - cy);
      const score = visible.area - distance * 1000;
      if (score > bestScore) { bestScore = score; best = video; }
    }
    return best;
  },

  showIndicator(video) {
    const node = this.ensureIndicator();
    if (!node || !video) return;
    const rect = this.getPlayerRect(video);
    const set = (name, value) => node.style.setProperty(name, value, 'important');
    node.textContent = 'Ускорено в ' + String(this.speed) + 'x';
    set('left', Math.round(rect.left + rect.width / 2) + 'px');
    set('top', Math.round(Math.max(8, rect.top + 16)) + 'px');
    set('display', 'flex');
    set('opacity', '1');
    set('visibility', 'visible');
    set('transform', 'translateX(-50%) translateY(0)');
    node.dataset.active = '1';
  },

  hideIndicator() {
    if (!this.indicator) return;
    const node = this.indicator;
    node.dataset.active = '0';
    node.style.setProperty('opacity', '0', 'important');
    node.style.setProperty('visibility', 'hidden', 'important');
    node.style.setProperty('transform', 'translateX(-50%) translateY(-5px)', 'important');
  },

  restoreTarget() {
    if (this.target && this.originalRate !== null) {
      try { this.target.playbackRate = this.originalRate; } catch (_) {}
    }
    this.target = null;
    this.originalRate = null;
    this.hideIndicator();
  },

  applyTo(video) {
    if (!video) return false;
    if (this.target !== video) {
      this.restoreTarget();
      this.target = video;
      const rate = Number(video.playbackRate);
      this.originalRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
    }
    const desired = this.speed;
    try {
      if (Math.abs(Number(video.playbackRate) - desired) > 0.001) video.playbackRate = desired;
    } catch (error) {
      this.lastResult = 'не удалось изменить playbackRate: ' + String(error);
      this.hideIndicator();
      return false;
    }
    const actual = Number(video.playbackRate);
    const applied = Number.isFinite(actual) && Math.abs(actual - desired) <= 0.01;
    if (applied) {
      this.lastResult = 'ускорение активно: ' + String(desired) + 'x';
      this.showIndicator(video);
    } else {
      this.lastResult = 'браузер не принял скорость ' + String(desired) + 'x';
      this.hideIndicator();
    }
    return applied;
  },

  refresh(preferredVideo = null) {
    if (!this.active) return;
    const video = preferredVideo && preferredVideo.isConnected
      ? preferredVideo : this.findActiveVideo();
    if (!video) {
      this.lastResult = 'активное видео не найдено';
      this.restoreTarget();
      return;
    }
    this.applyTo(video);
  },

  scheduleRefresh() {
    if (!this.active || this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.refresh();
    });
  },

  observeWhileActive(enable) {
    if (!this.observer || !document.documentElement) return;
    try {
      if (enable) this.observer.observe(document.documentElement, { childList: true, subtree: true });
      else this.observer.disconnect();
    } catch (_) {}
  },

  start(preferredVideo = null) {
    if (this.active) {
      if (preferredVideo) this.refresh(preferredVideo);
      return;
    }
    this.active = true;
    this.lastResult = 'сочетание удерживается';
    this.observeWhileActive(true);
    this.refresh(preferredVideo);
  },

  resetKeySequence() {
    this.pressedKeys.clear();
    this.shortcutActivated = false;
    this.suppressSpaceKeyup = false;
    this.blockSpaceUntilKeyup = false;
    this.spaceHeld = false;
    this.spaceHandled = false;
    this.spaceChord = false;
    this.spaceTarget = null;
    this.spaceDomTarget = null;
    this.spaceShortcutActivated = false;
    this.spaceWasPlaying = false;
  },

  stopActive() {
    this.active = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.observeWhileActive(false);
    this.restoreTarget();
  },

  stop() {
    this.stopActive();
    this.lastResult = 'ожидание сочетания клавиш';
    this.resetKeySequence();
  },

  stopEvent(event) {
    if (event.cancelable) event.preventDefault();
    event.stopPropagation();
    if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
  },

  eventToken(event) {
    if (!event) return null;
    const code = String(event.code || '');
    if (code === 'ShiftLeft' || code === 'ShiftRight') return 'Shift';
    if (code === 'ControlLeft' || code === 'ControlRight') return 'Ctrl';
    if (code === 'AltLeft' || code === 'AltRight') return 'Alt';
    if (code === 'MetaLeft' || code === 'MetaRight') return 'Meta';
    if (code && code !== 'Unidentified') return normalizeToken(code);
    const key = String(event.key || '');
    return key ? normalizeToken(key) : null;
  },

  isConfiguredSpaceEvent(event) {
    return !!event && event.type === 'keydown' && this.isSpaceEvent(event) &&
      this.shortcut.keys.includes('Space') &&
      !this.isEditable(event.target) && !this.isEditable(document.activeElement);
  },

  isConfiguredKey(event) {
    const token = this.eventToken(event);
    return !!token && this.shortcut.keys.includes(token);
  },

  activateShortcut(preferredVideo = null) {
    if (this.shortcut.keys.includes('Space')) {
      const video = preferredVideo || this.spaceTarget || this.findVideoForSpace() || this.findActiveVideo();
      if (video && !video.paused && !video.ended) this.spaceWasPlaying = true;
      if (!video || !this.spaceWasPlaying) {
        this.lastResult = video ? 'клавиши удерживаются; видео было на паузе' : 'клавиши удерживаются; видео не найдено';
        return false;
      }
      if (!this.spaceTarget) this.spaceTarget = video;
      const activated = this.beginSpaceBoost(video);
      if (activated) {
        this.spaceShortcutActivated = true;
        this.shortcutActivated = true;
      }
      return activated;
    }

    this.start(preferredVideo);
    this.shortcutActivated = !!this.active;
    return this.shortcutActivated;
  },

  handleShortcutKeyDown(event, preferredVideo = null) {
    const token = this.eventToken(event);
    if (!token || !this.shortcut.keys.includes(token)) return false;

    if (token === 'Space') {
      this.spaceEventCount += 1;
      if (!this.spaceHandled) {
        const video = preferredVideo || this.findVideoForSpace() || this.findActiveVideo();
        const pauseAt = video ? this.recentPauseAt.get(video) : null;
        const pauseWasRecent = Number.isFinite(pauseAt) && performance.now() - pauseAt <= 220;
        this.spaceTarget = video || null;
        this.spaceDomTarget = event && event.target && event.target.nodeType === 1 ? event.target : null;
        this.spaceWasPlaying = !!(video && (!video.paused || (this.lastKnownPlaying.get(video) === true && pauseWasRecent)));
        this.spaceHeld = true;
        this.spaceHandled = true;
        this.spaceChord = true;
        this.spaceShortcutActivated = false;
      }
    }

    this.pressedKeys.add(token);
    this.stopEvent(event);

    const complete = this.shortcut.keys.every((key) => this.pressedKeys.has(key));
    if (complete) this.activateShortcut(preferredVideo);
    else if (token === 'Space') this.lastSpaceEvent = 'Space перехвачен; ожидание остальных клавиш сочетания';
    return true;
  },

  isSpaceEvent(event) {
    return !!event && (event.code === 'Space' || event.key === ' ' || event.key === 'Spacebar' || event.keyCode === 32);
  },

  hasAnyModifier(event) {
    return !!event && !!(event.shiftKey || event.altKey || event.ctrlKey || event.metaKey);
  },

  isInteractiveTarget(target) {
    if (!target || target.nodeType !== 1 || typeof target.closest !== 'function') return false;
    return !!target.closest('button, a, [role="button"], [role="link"], [role="menuitem"], input, textarea, select, [role="textbox"]');
  },

  findVideoForSpace() {
    const candidates = Array.from(document.querySelectorAll('video')).filter((video) => {
      if (!video || !video.isConnected || video.ended || video.readyState < 1) return false;
      try {
        const style = getComputedStyle(video);
        return style.display !== 'none' && style.visibility !== 'hidden' &&
          !!this.visibleIntersection(video.getBoundingClientRect()) &&
          !!this.visibleIntersection(this.getPlayerRect(video));
      } catch (_) { return false; }
    });
    if (!candidates.length) return null;
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    let best = null;
    let bestScore = -Infinity;
    for (const video of candidates) {
      const visible = this.visibleIntersection(this.getPlayerRect(video));
      if (!visible) continue;
      const centerX = (visible.left + visible.right) / 2;
      const centerY = (visible.top + visible.bottom) / 2;
      const distance = Math.hypot(centerX - cx, centerY - cy);
      const playingBonus = !video.paused ? 100000000 : 0;
      const score = playingBonus + visible.area - distance * 1000;
      if (score > bestScore) { bestScore = score; best = video; }
    }
    return best;
  },

  togglePlainSpacePlayback(video, originalTarget) {
    try {
      // Space on a focused button normally activates that button on keyup.
      // Reproduce that action after we have temporarily captured Space so a
      // later modifier can still turn the same press into a chord.
      const button = originalTarget && typeof originalTarget.closest === 'function'
        ? originalTarget.closest('button, [role="button"], [role="menuitem"]')
        : null;
      if (button && button.isConnected && typeof button.click === 'function') {
        button.click();
        this.lastResult = 'обычный пробел: активирована сфокусированная кнопка';
        return;
      }
      if (!video || !video.isConnected) {
        this.lastResult = 'обычный пробел: активное видео недоступно';
        return;
      }
      if (video.paused || video.ended) {
        const result = video.play();
        if (result && typeof result.catch === 'function') result.catch(() => {});
        this.lastResult = 'видео запущено обычным пробелом';
      } else {
        video.pause();
        this.lastResult = 'видео приостановлено обычным пробелом';
      }
    } catch (error) {
      this.lastResult = 'не удалось обработать обычный пробел: ' + String(error);
    }
  },

  onKeyDown(event) {
    if (this.isEditable(event.target) || this.isEditable(document.activeElement)) {
      if (this.active) this.stop();
      this.resetKeySequence();
      return;
    }
    this.handleShortcutKeyDown(event);
  },


  beginSpaceBoost(video) {
    if (!video || !video.isConnected || video.ended) {
      this.lastResult = 'сочетание перехвачено, но активное видео не найдено';
      return false;
    }

    const shouldResume = this.spaceWasPlaying || !video.paused;
    if (video.paused && shouldResume) {
      try {
        const playResult = video.play();
        if (playResult && typeof playResult.catch === 'function') playResult.catch(() => {});
      } catch (_) {}
    }

    if (!shouldResume) {
      this.lastResult = 'сочетание перехвачено; видео уже было на паузе';
      return false;
    }

    this.start(video);
    return this.active && this.target === video;
  },

  recoverSpacePause(video) {
    if (!video || !video.isConnected || !this.spaceHeld || !this.spaceChord || !this.spaceWasPlaying) return false;
    if (video.paused) {
      try {
        const playResult = video.play();
        if (playResult && typeof playResult.catch === 'function') playResult.catch(() => {});
      } catch (_) {}
    }
    if (this.active) this.applyTo(video);
    this.lastKnownPlaying.set(video, true);
    this.spaceRecoveryCount += 1;
    this.lastResult = 'пауза TikTok после сочетания отменена повторным запуском';
    this.lastSpaceEvent = 'pause-событие восстановлено во время сочетания';
    return true;
  },

  onKeyPress(event) {
    if (this.spaceHandled && this.spaceHeld && this.isSpaceEvent(event)) {
      this.stopEvent(event);
      this.lastSpaceEvent = 'keypress Space перехвачен';
    }
  },

  onKeyUp(event) {
    const token = this.eventToken(event);
    if (!token || !this.shortcut.keys.includes(token)) return;
    this.stopEvent(event);
    this.pressedKeys.delete(token);

    if (token === 'Space' && this.spaceHandled) {
      const wasActivated = this.spaceShortcutActivated;
      const target = this.spaceTarget;
      const originalTarget = this.spaceDomTarget;
      if (this.active) this.stopActive();

      // If Space was pressed but the complete configured chord never formed,
      // replay its normal TikTok play/pause action instead of swallowing it.
      if (!wasActivated) this.togglePlainSpacePlayback(target, originalTarget);
      this.lastSpaceEvent = wasActivated
        ? 'keyup Space: ускорение остановлено'
        : 'keyup Space: неполное сочетание; обычное действие Space восстановлено';
      this.resetKeySequence();
      return;
    }

    if (this.active) this.stopActive();
    this.shortcutActivated = false;
    if (this.pressedKeys.size === 0 && !this.spaceHandled) {
      this.lastResult = 'ожидание сочетания клавиш';
      this.resetKeySequence();
    }
  },

  onBlur() { this.stop(); },
  installPauseGuard() {
    const proto = window.HTMLMediaElement && window.HTMLMediaElement.prototype;
    if (!proto || typeof proto.pause !== 'function' || this.pauseGuard) return;
    const original = proto.pause;
    const controller = this;
    const guarded = function(...args) {
      // TikTok can register a window-capture keyboard handler before the
      // plugin. In that case it calls video.pause() before our keydown
      // listener gets its turn. Chromium exposes the currently-dispatched
      // event as window.event; use it to identify the configured Space key
      // at the actual pause() call site and block that pause synchronously.
      let currentEvent = null;
      try { currentEvent = window.event || null; } catch (_) {}
      const matchingSpaceDown = controller.isConfiguredSpaceEvent(currentEvent);
      const isVisibleVideo = this && this.tagName === 'VIDEO' &&
        !this.ended && controller.isVisibleVideoForSpace(this);

      if (matchingSpaceDown && isVisibleVideo) {
        controller.pauseBlockedCount += 1;
        controller.lastResult = 'native video.pause() заблокирован до выполнения обработчика TikTok';
        controller.handleShortcutKeyDown(currentEvent, this);
        return;
      }

      // A repeated pause() from the same keyboard dispatch is blocked too.
      if (currentEvent && currentEvent.type === 'keydown' &&
          controller.isSpaceEvent(currentEvent) && controller.spaceHandled &&
          controller.spaceHeld && controller.spaceTarget === this) {
        controller.pauseBlockedCount += 1;
        controller.stopEvent(currentEvent);
        return;
      }
      return original.apply(this, args);
    };
    try {
      proto.pause = guarded;
      if (proto.pause === guarded) this.pauseGuard = { proto, original, guarded };
    } catch (error) {
      this.lastResult = 'не удалось установить защиту video.pause(): ' + String(error);
    }
  },
  removePauseGuard() {
    const guard = this.pauseGuard;
    if (!guard) return;
    try {
      if (guard.proto.pause === guard.guarded) guard.proto.pause = guard.original;
    } catch (_) {}
    this.pauseGuard = null;
  },
  onMediaEvent(event) {
    const video = event && event.target && event.target.tagName === 'VIDEO' ? event.target : null;
    if (!video) return;
    if (event.type === 'playing' || event.type === 'timeupdate') {
      this.lastKnownPlaying.set(video, true);
      this.recentPauseAt.delete(video);
    } else if (event.type === 'pause') {
      const pauseStamp = performance.now();
      this.recentPauseAt.set(video, pauseStamp);
      if (this.recoverSpacePause(video)) return;

      // Keep the last playing flag briefly. If TikTok's own earlier keyboard
      // listener paused the video before our keydown listener, the matching
      // Space event arrives in the same dispatch and can still recover the
      // pre-pause state. A normal pause is marked false after the short grace.
      setTimeout(() => {
        if (this.recentPauseAt.get(video) === pauseStamp && video.paused && !this.spaceHeld) {
          this.lastKnownPlaying.set(video, false);
          this.recentPauseAt.delete(video);
        }
      }, 220);
    } else if (event.type === 'ended' || event.type === 'emptied') {
      this.lastKnownPlaying.set(video, false);
      this.recentPauseAt.delete(video);
    }
    this.scheduleRefresh();
  },
  dispose() {
    this.stop();
    this.removeListeners();
    this.removePauseGuard();
    if (this.observer) { try { this.observer.disconnect(); } catch (_) {} }
    if (this.indicator && this.indicator.isConnected) this.indicator.remove();
    this.indicator = null;
    this.installed = false;
  },
  getStatus() {
    return {
      installed: this.installed,
      active: this.active,
      spaceHeld: this.spaceHeld,
      spaceChord: this.spaceChord,
      speed: this.speed,
      shortcut: this.shortcut.label,
      videoCount: document.querySelectorAll('video').length,
      playingVideos: Array.from(document.querySelectorAll('video')).filter((v) => !v.paused && !v.ended).length,
      targetFound: !!this.target,
      lastResult: this.lastResult,
      spaceEventCount: this.spaceEventCount,
      spaceRecoveryCount: this.spaceRecoveryCount,
      pauseBlockedCount: this.pauseBlockedCount,
      lastSpaceEvent: this.lastSpaceEvent
    };
  }
};

state.boundDown = state.onKeyDown.bind(state);
state.boundUp = state.onKeyUp.bind(state);
state.boundPress = state.onKeyPress.bind(state);
state.boundBlur = state.onBlur.bind(state);
state.boundVisibility = () => { if (document.hidden) state.stop(); };
state.boundRefresh = () => state.scheduleRefresh();
state.boundMedia = (event) => state.onMediaEvent(event);
state.observer = typeof MutationObserver === 'function' ? new MutationObserver(() => state.scheduleRefresh()) : null;

globalThis[KEY] = state;
state.ensureIndicator();
// Record which video was already playing before the first Space key event.
// This is needed if TikTok's own earlier listener pauses it before our handler.
for (const video of document.querySelectorAll('video')) {
  try { state.lastKnownPlaying.set(video, !video.paused && !video.ended); } catch (_) {}
}
state.installPauseGuard();
state.add(window, 'keydown', state.boundDown, true);
state.add(window, 'keypress', state.boundPress, true);
state.add(window, 'keyup', state.boundUp, true);
state.add(window, 'blur', state.boundBlur, true);
state.add(window, 'pagehide', state.boundBlur, true);
state.add(window, 'resize', state.boundRefresh, true);
state.add(window, 'scroll', state.boundRefresh, true);
state.add(window, 'wheel', state.boundRefresh, { capture: true, passive: true });
state.add(document, 'visibilitychange', state.boundVisibility, true);
for (const eventName of ['playing', 'pause', 'timeupdate', 'ended', 'emptied', 'loadedmetadata', 'canplay', 'ratechange']) {
  state.add(document, eventName, state.boundMedia, true);
}
return { installed: true, reused: false, videoCount: document.querySelectorAll('video').length, playingVideos: Array.from(document.querySelectorAll('video')).filter((v) => !v.paused && !v.ended).length };
`;

const PAGE_CONFIG_CODE = String.raw`
const state = globalThis['__justzixHoldSpeedController119'];
if (!state || !state.installed) return { installed: false };
state.configure(args || {});
return state.getStatus();
`;

const PAGE_STATUS_CODE = String.raw`
const state = globalThis['__justzixHoldSpeedController119'];
if (!state || !state.installed) return { installed: false, videoCount: document.querySelectorAll('video').length };
return state.getStatus();
`;

const PAGE_REFRESH_CODE = String.raw`
const state = globalThis['__justzixHoldSpeedController119'];
if (!state || !state.installed) return { installed: false };
state.scheduleRefresh();
return { installed: true, active: state.active };
`;

const PAGE_REMOVE_CODE = String.raw`
const keys = [
  '__justzixHoldSpeedController119',
  '__justzixHoldSpeedController118',
  '__justzixHoldSpeedController117',
  '__justzixHoldSpeedController116',
  '__justzixHoldSpeedController115',
  '__justzixHoldSpeedController114',
  '__justzixHoldSpeedController113',
  '__justzixHoldSpeedController112',
  '__justzixHoldSpeedController111',
  '__justzixHoldSpeedController110',
  '__justzixHoldSpeedController109',
  '__justzixHoldSpeedController108',
  '__justzixHoldSpeedController107',
  '__justzixHoldSpeedController106',
  '__justzixHoldSpeedController105',
  '__justzixHoldSpeedController104',
  '__justzixHoldSpeedController103',
  '__justzixHoldSpeedController102',
  '__justzixHoldSpeedController101',
  '__justzixHoldSpeedController100'
];
for (const key of keys) {
  const state = globalThis[key];
  if (state && typeof state.dispose === 'function') {
    try { state.dispose(); } catch (_) {}
  }
  try { delete globalThis[key]; } catch (_) {}
}
return { removed: true };
`;

async function installCss() {
  if (cssInstalled) return;
  const css = await octo.assets.read('speed-style.css', 'utf8');
  await octo.page.setCSS(CSS_ID, css);
  cssInstalled = true;
}

async function installPageController(url) {
  if (!speedEnabled || !isTikTokUrl(url)) return false;
  // Install keyboard capture first; reading/injecting CSS must not delay it.
  const result = await octo.page.run(PAGE_INSTALL_CODE, { speed, shortcut });
  if (!result || result.installed !== true) {
    throw new Error('page.run не подтвердил установку контроллера: ' + JSON.stringify(result));
  }
  pageControllerReady = true;
  try { await installCss(); }
  catch (error) { octo.log('Контроллер подключён, но CSS плашки не установлен:', String(error)); }
  octo.log('Контроллер ускорения подключён:', result);
  return result;
}

async function removePageController() {
  try { await octo.page.run(PAGE_REMOVE_CODE); }
  catch (error) { octo.log('Не удалось очистить контроллер страницы:', String(error)); }
  pageControllerReady = false;
  if (cssInstalled) {
    try { await octo.page.removeCSS(CSS_ID); }
    catch (error) { octo.log('Не удалось удалить CSS:', String(error)); }
  }
  cssInstalled = false;
}

function queuePageSync(url) {
  const requestedUrl = String(url || '');
  activePageUrl = requestedUrl;
  const revision = ++syncRevision;
  syncQueue = syncQueue.catch(() => {}).then(async () => {
    if (revision !== syncRevision) return null;
    if (!speedEnabled || !isTikTokUrl(requestedUrl)) {
      await removePageController();
      return null;
    }
    try {
      return await installPageController(requestedUrl);
    } catch (error) {
      pageControllerReady = false;
      const message = String(error && error.message || error);
      const now = Date.now();
      // Do not create a top-of-screen toast for an automatic page sync failure.
      // Log the same URL only once per short interval; status remains available in settings.
      if (lastInstallFailureUrl !== requestedUrl || now - lastInstallFailureAt > 60000) {
        lastInstallFailureUrl = requestedUrl;
        lastInstallFailureAt = now;
        octo.log('Ошибка подключения ускорения (без всплывающего уведомления):', message);
      }
      return null;
    }
  });
  return syncQueue;
}

async function applyCurrentSettings() {
  if (!speedEnabled) {
    await removePageController();
    return null;
  }
  if (!pageControllerReady) {
    if (isTikTokUrl(activePageUrl)) return queuePageSync(activePageUrl);
    return null;
  }
  const result = await octo.page.run(PAGE_CONFIG_CODE, { speed, shortcut });
  if (!result || result.installed !== true) {
    pageControllerReady = false;
    throw new Error('Контроллер страницы недоступен при применении настроек');
  }
  return result;
}

async function persistSettings() {
  if (octo.storage && typeof octo.storage.setMany === 'function') {
    await octo.storage.setMany({ speed, shortcut });
  } else {
    await octo.storage.set('speed', speed);
    await octo.storage.set('shortcut', shortcut);
  }
  return applyCurrentSettings();
}

function getFeatureSettings() {
  const current = octo.settings.get() || {};
  const settings = {};
  for (const key of FEATURE_SETTING_KEYS) settings[key] = current[key] !== false;
  return settings;
}

async function sendWindowMessage(type, extra) {
  const message = Object.assign({ type, speed, shortcut, settings: getFeatureSettings() }, extra || {});
  try { await octo.ui.window.postMessage(message); }
  catch (error) { octo.log('Не удалось отправить данные в окно настроек:', String(error)); }
}

async function openSettingsWindow() {
  try {
    await octo.ui.window.open({
      file: 'settings.html',
      title: 'Настройки ZedAddons',
      width: 520,
      height: 760,
      minWidth: 440,
      minHeight: 620,
      resizable: true,
      closeOnEscape: true
    });
  } catch (error) {
    octo.log('Не удалось открыть окно настроек:', String(error));
    await octo.notify('Не удалось открыть окно настроек: ' + String(error));
  }
}

async function handleWindowMessage(event) {
  if (!event || event.id !== WINDOW_ID || !event.data) return;
  const data = event.data;
  if (data.type === 'ready' || data.type === 'request-settings') {
    await sendWindowMessage('init');
    const pageStatus = await getPageStatus();
    await sendWindowMessage('status', { pageStatus });
    return;
  }
  if (data.type === 'set-feature') {
    try {
      if (!FEATURE_SETTING_KEYS.includes(data.key) || typeof data.enabled !== 'boolean') {
        throw new Error('Неизвестная настройка функции');
      }
      await octo.settings.set(data.key, data.enabled);
      // onSettingsChange updates each independent module; refresh local speed state
      // immediately as well, so the settings window receives the authoritative value.
      speedEnabled = getFeatureSettings().enable_video_speed;
      const pageStatus = await getPageStatus();
      await sendWindowMessage('saved', { savedKey: data.key, pageStatus });
    } catch (error) {
      octo.log('Ошибка изменения функции:', String(error));
      await sendWindowMessage('error', {
        message: 'Не удалось изменить настройку функции: ' + String(error)
      });
    }
    return;
  }
  if (data.type === 'set-speed') {
    try {
      speed = normalizeSpeed(data.speed);
      const pageStatus = await persistSettings();
      await sendWindowMessage('saved', { pageStatus });
    } catch (error) {
      octo.log('Ошибка сохранения скорости:', String(error));
      await sendWindowMessage('error', { message: 'Не удалось сохранить скорость: ' + String(error) });
    }
    return;
  }
  if (data.type === 'set-shortcut') {
    try {
      shortcut = canonicalShortcut(data.shortcut);
      const pageStatus = await persistSettings();
      await sendWindowMessage('saved', { pageStatus });
    } catch (error) {
      octo.log('Ошибка сохранения сочетания:', String(error));
      await sendWindowMessage('error', { message: 'Не удалось сохранить сочетание: ' + String(error) });
    }
  }
}

async function getPageStatus() {
  try {
    if (!speedEnabled) return { installed: false, pageUrl: activePageUrl, reason: 'ускорение выключено в настройках плагина' };
    if (!pageControllerReady) return { installed: false, pageUrl: activePageUrl, reason: 'контроллер ещё не подключён' };
    return await octo.page.run(PAGE_STATUS_CODE);
  } catch (error) {
    return { installed: false, pageUrl: activePageUrl, reason: String(error) };
  }
}

async function registerSettingsRow() {
  if (panelRowRegistered) return;
  try {
    await octo.ui.panelRow({
      id: PANEL_ROW_ID,
      label: 'Настройки ZedAddons',
      description: 'Включение функций, скорость ускорения и сочетание клавиш',
      run: openSettingsWindow
    });
    panelRowRegistered = true;
  } catch (error) {
    octo.log('Не удалось зарегистрировать строку настроек плагина:', String(error));
    try { await octo.notify('Не удалось добавить строку «Настройки ZedAddons». ' + String(error)); } catch (_) {}
  }
}

async function initializePlugin() {
  speedEnabled = isSpeedFeatureEnabled(octo.settings.get());

  // Attach the settings-window message bridge before the panel row is shown;
  // clicking the row immediately must never open an unresponsive window.
  if (!windowMessageOff) windowMessageOff = octo.ui.window.onMessage((event) => { void handleWindowMessage(event); });

  // Start page injection as soon as the current URL is known; do not make
  // keyboard listener registration wait for settings UI or asset loading.
  const appStatePromise = octo.app.getState().catch((error) => {
    octo.log('Не удалось получить состояние страницы:', String(error));
    return null;
  });
  const earlyPageSync = appStatePromise.then((appState) => {
    activePageUrl = String(appState && appState.pageUrl || '');
    if (isTikTokUrl(activePageUrl)) return queuePageSync(activePageUrl);
    return null;
  });

  try {
    const stored = await octo.storage.getAll();
    speed = normalizeSpeed(stored && stored.speed !== undefined ? stored.speed : DEFAULT_SPEED);
    const storedShortcut = stored && typeof stored.shortcut === 'string' ? stored.shortcut : '';
    // 1.0.17 used S and 1.0.18 used Shift+S as defaults; migrate either old default to Shift+W.
    const migratedShortcut = (storedShortcut === 'S' || storedShortcut === 'Shift+S') ? DEFAULT_SHORTCUT : (storedShortcut || DEFAULT_SHORTCUT);
    shortcut = canonicalShortcut(migratedShortcut);
    if (storedShortcut !== shortcut) {
      try { await octo.storage.set('shortcut', shortcut); }
      catch (migrationError) { octo.log('Не удалось обновить старое сочетание клавиш:', String(migrationError)); }
    }
  } catch (error) {
    speed = DEFAULT_SPEED;
    shortcut = DEFAULT_SHORTCUT;
    octo.log('Не удалось прочитать настройки:', String(error));
  }

  // The settings row is now ready with persisted values, but does not wait
  // for page.run or CSS injection to finish.
  await registerSettingsRow();
  await earlyPageSync;
  if (pageControllerReady) {
    try { await applyCurrentSettings(); }
    catch (error) { octo.log('Не удалось применить сохранённые настройки при старте:', String(error)); }
  }

  if (!videoChangeOff && octo.page && typeof octo.page.onVideoChange === 'function') {
    videoChangeOff = octo.page.onVideoChange(() => {
      if (pageControllerReady) {
        octo.page.run(PAGE_REFRESH_CODE).catch((error) => octo.log('Ошибка обновления активного видео:', String(error)));
      }
    });
  }

}

octo.onActivate(() => initializePlugin());
octo.onPageReady((page) => { void queuePageSync(page && page.url); });
octo.onPageNavigate((page) => { void queuePageSync(page && page.url); });
octo.onSettingsChange((values) => {
  const nextEnabled = isSpeedFeatureEnabled(values);
  if (nextEnabled === speedEnabled) return;
  speedEnabled = nextEnabled;
  // The sync queue serializes an in-flight install before removing it, so a
  // quick off/on toggle cannot leave stale keyboard handlers on the page.
  void queuePageSync(activePageUrl);
});
octo.onDeactivate(async () => {
  ++syncRevision;
  try { await syncQueue.catch(() => {}); } catch (_) {}
  await removePageController();
  if (typeof videoChangeOff === 'function') { try { videoChangeOff(); } catch (_) {} }
  if (typeof windowMessageOff === 'function') { try { windowMessageOff(); } catch (_) {} }
  videoChangeOff = windowMessageOff = null;
  try { await octo.ui.removePanelRow(PANEL_ROW_ID); } catch (_) {}
  panelRowRegistered = false;
  try { await octo.ui.window.close(); } catch (_) {}
});

})();
