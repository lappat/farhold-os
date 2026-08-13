/* ============================================================
   RPOS — rpos-desktop-chat.js (Phase 3.C)
   ------------------------------------------------------------
   Additif au desktop.html existant. Ne modifie pas la structure
   HTML existante du bureau ; opère par overlay JS au runtime :
   
   1. Trouve l'icône "Chat" (actuellement disabled depuis Phase 1)
   2. La réactive (retire .disabled, restaure le clic)
   3. Ajoute un badge "unread" sur l'icône
   4. Démarre un long-polling badge pour le tenir à jour
   
   Pour activer : ajouter UNE ligne dans desktop.html :
     <script src="js/rpos-desktop-chat.js?v=20260601"></script>
   (placée APRÈS rpos-core.js)
   ============================================================ */

(function () {
  'use strict';

  if (!window.RPOS) {
    console.warn('[rpos-desktop-chat] core absent');
    return;
  }
  const Core = window.RPOS;

  let lastVersion = 0;
  let unreadEl = null;
  let pollAbort = null;

  // ---------- Détection de l'icône chat ----------
  // On cherche dans cet ordre :
  //   1. [data-app="chat"]
  //   2. élément avec href*="chat.html"
  //   3. élément contenant le texte "Chat" dans une zone d'apps
  function _findChatIcon() {
    let el = document.querySelector('[data-app="chat"]');
    if (el) return el;
    el = document.querySelector('a[href*="chat.html"], [data-href*="chat.html"]');
    if (el) return el;
    // Fallback : recherche par texte
    const candidates = document.querySelectorAll('.rpos-app-icon, .app-icon, .rpos-app, [class*="app-tile"]');
    for (let i = 0; i < candidates.length; i++) {
      const txt = (candidates[i].textContent || '').trim().toLowerCase();
      if (txt === 'chat' || txt.indexOf('chat') >= 0) {
        return candidates[i];
      }
    }
    return null;
  }

  function _ensureBadgeContainer(iconEl) {
    // Si une zone d'icône a déjà un wrapper, on l'utilise ;
    // sinon on enveloppe le 1er enfant qui ressemble à une "icône".
    let wrap = iconEl.querySelector('.rpos-app-icon-wrap');
    if (wrap) return wrap;

    // Créer un wrapper autour du contenu actuel
    wrap = document.createElement('span');
    wrap.className = 'rpos-app-icon-wrap';
    wrap.style.position = 'relative';
    wrap.style.display = 'inline-block';

    // Si l'icône a un span/svg/i comme premier enfant visuel, on l'enveloppe.
    // Sinon on enveloppe l'icône entière.
    const inner = iconEl.querySelector(':scope > span, :scope > svg, :scope > i, :scope > img');
    if (inner) {
      iconEl.insertBefore(wrap, inner);
      wrap.appendChild(inner);
    } else {
      // Wrap tout le contenu
      while (iconEl.firstChild) wrap.appendChild(iconEl.firstChild);
      iconEl.appendChild(wrap);
    }
    return wrap;
  }

  function _enableChatIcon() {
    const icon = _findChatIcon();
    if (!icon) {
      console.warn('[rpos-desktop-chat] icône chat introuvable — Phase 3.C inactive');
      return null;
    }

    // Retirer les états "disabled"
    icon.classList.remove('disabled', 'is-disabled', 'rpos-disabled');
    icon.removeAttribute('aria-disabled');
    icon.removeAttribute('disabled');
    if (icon.style.pointerEvents === 'none') icon.style.pointerEvents = '';
    if (icon.style.opacity && parseFloat(icon.style.opacity) < 1) icon.style.opacity = '';

    // S'assurer qu'on a un href ou un handler
    if (icon.tagName === 'A') {
      icon.setAttribute('href', 'chat.html?v=20260601');
    } else if (!icon.hasAttribute('data-rpos-chat-bound')) {
      icon.setAttribute('data-rpos-chat-bound', '1');
      icon.style.cursor = 'pointer';
      icon.addEventListener('click', function (e) {
        e.preventDefault();
        window.location.href = 'chat.html?v=20260601';
      });
    }

    return icon;
  }

  function _setBadge(icon, count) {
    if (!icon) return;
    const wrap = _ensureBadgeContainer(icon);
    if (!unreadEl) {
      unreadEl = document.createElement('span');
      unreadEl.className = 'rpos-app-badge';
      unreadEl.setAttribute('data-rpos-badge', 'chat');
      wrap.appendChild(unreadEl);
    }
    if (count > 0) {
      unreadEl.textContent = count > 99 ? '99+' : String(count);
      unreadEl.style.display = '';
    } else {
      unreadEl.style.display = 'none';
    }
  }

  // Hook public — utilisable depuis rpos-chat.js si app chat ouverte dans
  // le même onglet (cas rare ; on garde par hygiène)
  window.RPOSDesktopBadge = function (kind, count) {
    if (kind !== 'chat') return;
    const icon = _findChatIcon();
    _setBadge(icon, count);
  };

  // ---------- Long-polling badge ----------
  function _startBadgePoll(icon) {
    if (pollAbort) { try { pollAbort.abort(); } catch (e) {} }
    const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    pollAbort = ctrl;
    const url = '/rpos/poll/chat?long=1&since=' + encodeURIComponent(lastVersion);
    Core.fetchJSON(url, { signal: ctrl ? ctrl.signal : undefined, timeoutMs: 35000 })
      .then(res => {
        if (!res || !res.ok) return;
        lastVersion = res.version || lastVersion;
        _setBadge(icon, res.unread_total || 0);
      })
      .catch(() => { /* timeout/abort silencieux */ })
      .finally(() => {
        setTimeout(() => _startBadgePoll(icon), 500);
      });
  }

  // ---------- Bootstrap ----------
  function _boot() {
    // Attendre que rpos-core ait validé la session
    if (typeof Core.requireSession !== 'function') return;
    Core.requireSession().then(function () {
      const icon = _enableChatIcon();
      if (!icon) return;
      // Premier pull (immédiat)
      Core.fetchJSON('/rpos/poll/chat')
        .then(res => {
          if (res && res.ok) {
            lastVersion = res.version || 0;
            _setBadge(icon, res.unread_total || 0);
          }
        })
        .finally(() => _startBadgePoll(icon));
    }).catch(() => {});
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _boot);
  } else {
    _boot();
  }
})();
