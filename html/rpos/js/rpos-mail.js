/* ═══════════════════════════════════════════════════════════════
   RPOS Mail Application
   Views : inbox / sent / detail / compose
   ═══════════════════════════════════════════════════════════════ */

(function() {
  'use strict';

  let root = null;
  let currentView = 'inbox';
  let currentMail = null;
  let inboxCache = [];
  let sentCache = [];
  let unsubMail = null;
  let npcRecipientsCache = []; // [{id, name, email, portrait}] — PNJ découverts + contactables

  function boot(rootEl) {
    root = rootEl;
    render();
    // Polling : à chaque nouvel événement mail, on rafraîchit
    unsubMail = RPOS.subscribe('mail', (events) => {
      // Rafraîchir les caches puis re-render la vue courante
      refreshCaches().then(render);
    });
    refreshCaches().then(render);
    loadNpcRecipients().then(render);
  }

  // Croise l'annuaire PNJ (email, via personas RPOS) avec le flag "découvert"
  // géré côté MJ dans pnj.html (campagne_pnj_v1). Défensif : si farhold-mission.js
  // n'est pas chargé sur cette page, ou si l'appel échoue, la liste reste
  // simplement vide — le mail PJ↔PJ continue de fonctionner normalement.
  async function loadNpcRecipients() {
    try {
      const dirResp = await RPOS.api('/rpos/npc-directory');
      const directory = (dirResp && dirResp.npcs) || [];
      if (!directory.length || typeof FarholdMission === 'undefined') { npcRecipientsCache = []; return; }

      if (!FarholdMission.isInitialized()) await FarholdMission.init();
      const fileData = FarholdMission.getMissionData();
      const pnjList = (fileData && fileData.MISSION_DATA && fileData.MISSION_DATA.pnj) || [];

      const pnjState = await new Promise((resolve) => {
        FarholdSync.load(FarholdMission.getCampagneKey('pnj_v1'), (s) => resolve(s || {}));
      });
      const decouvert = pnjState.decouvert || {};

      npcRecipientsCache = pnjList
        .filter(p => decouvert[p.id] === true)
        .map(p => directory.find(d => d.name === p.nom))
        .filter(Boolean);
    } catch (e) {
      console.warn('loadNpcRecipients failed', e);
      npcRecipientsCache = [];
    }
  }

  async function refreshCaches() {
    try {
      const [inbox, sent] = await Promise.all([
        RPOS.api('/rpos/mail/inbox'),
        RPOS.api('/rpos/mail/sent'),
      ]);
      inboxCache = inbox.messages || [];
      sentCache = sent.messages || [];
    } catch (e) {
      console.warn('mail cache refresh failed', e);
    }
  }

  function unreadCount() {
    const me = RPOS.session.pj_id;
    return inboxCache.filter(m => !(m.read_by || []).includes(me)).length;
  }

  // ─────────────────────────────────────────────────────
  // RENDER ROUTER
  // ─────────────────────────────────────────────────────
  function render() {
    if (!root) return;
    if (currentView === 'detail' && currentMail) {
      renderDetail();
    } else if (currentView === 'compose') {
      renderCompose();
    } else {
      renderList();
    }
  }

  // ─────────────────────────────────────────────────────
  // LIST VIEW (inbox / sent)
  // ─────────────────────────────────────────────────────
  function renderList() {
    const me = RPOS.session.pj_id;
    const msgs = currentView === 'sent' ? sentCache : inboxCache;
    const unread = unreadCount();

    let listHTML;
    if (msgs.length === 0) {
      listHTML = `<div class="mail-empty">
        ${currentView === 'sent' ? 'Aucun message envoyé.' : 'Aucun message reçu.'}
      </div>`;
    } else {
      listHTML = msgs.map(m => {
        const isUnread = currentView === 'inbox' && !(m.read_by || []).includes(me);
        const preview = (m.body || '').substring(0, 100).replace(/\n/g, ' ');
        const mjTag = m.sent_by_mj && currentView === 'inbox' ? '<span class="mail-item-mj-tag">SYS</span>' : '';
        return `
          <div class="mail-item ${isUnread ? 'unread' : ''}" data-id="${RPOS.escapeHtml(m.id)}">
            <div class="mail-item-row1">
              <div class="mail-item-from">${mjTag}${RPOS.escapeHtml(m.from_display || m.from)}</div>
              <div class="mail-item-time">${RPOS.fmtTime(m.timestamp)}</div>
            </div>
            <div class="mail-item-subject">${RPOS.escapeHtml(m.subject || '(sans objet)')}${(m.attachments || []).length ? '<span class="mail-item-attach">📎</span>' : ''}</div>
            <div class="mail-item-preview">${RPOS.escapeHtml(preview)}</div>
          </div>
        `;
      }).join('');
    }

    root.innerHTML = `
      <div class="rpos-appbar">
        <a href="desktop.html" class="rpos-appbar-back" title="Retour">←</a>
        <div class="rpos-appbar-title">✉ MAIL</div>
        <div class="rpos-appbar-actions">
          <button class="rpos-btn rpos-btn-amber" id="btn-compose">✎ NOUVEAU</button>
        </div>
      </div>

      <div class="mail-tabs">
        <div class="mail-tab ${currentView === 'inbox' ? 'active' : ''}" data-view="inbox">
          Réception ${unread > 0 ? `<span class="count">${unread}</span>` : ''}
        </div>
        <div class="mail-tab ${currentView === 'sent' ? 'active' : ''}" data-view="sent">
          Envoyés
        </div>
      </div>

      <div class="mail-list" id="mail-list">
        ${listHTML}
      </div>
    `;

    // Event handlers
    RPOS.$$('.mail-tab').forEach(el => {
      el.addEventListener('click', () => {
        currentView = el.dataset.view;
        render();
      });
    });
    RPOS.$$('.mail-item').forEach(el => {
      el.addEventListener('click', () => openMail(el.dataset.id));
    });
    RPOS.$('#btn-compose').addEventListener('click', () => {
      currentView = 'compose';
      render();
    });
  }

  // ─────────────────────────────────────────────────────
  // DETAIL VIEW
  // ─────────────────────────────────────────────────────
  async function openMail(id) {
    try {
      const data = await RPOS.api('/rpos/mail/' + encodeURIComponent(id));
      currentMail = data.message;
      currentView = 'detail';
      render();
      // Marquer comme lu (silencieusement)
      const me = RPOS.session.pj_id;
      if (!(currentMail.read_by || []).includes(me) && !RPOS.session.is_mj) {
        try {
          await RPOS.api('/rpos/mail/' + encodeURIComponent(id) + '/read', { method: 'POST' });
          // Met à jour le cache local
          const inMail = inboxCache.find(m => m.id === id);
          if (inMail) {
            if (!inMail.read_by) inMail.read_by = [];
            if (!inMail.read_by.includes(me)) inMail.read_by.push(me);
          }
        } catch (e) { /* silent */ }
      }
    } catch (e) {
      RPOS.toast('Impossible d\'ouvrir le message', 'error');
    }
  }

  // ── Phase 6a : pièces jointes (additif) ──
  function safeAttachUrl(url) {
    if (typeof url !== 'string') return null;
    const u = url.trim();
    // Autorisé : chemin local absolu (/handouts/x.pdf) ou http(s)
    if (u.startsWith('/') && !u.startsWith('//')) return u;
    if (/^https?:\/\//i.test(u)) return u;
    return null;
  }

  function attachmentsHTML(m) {
    const atts = (m.attachments || []).filter(a => a && safeAttachUrl(a.url));
    if (atts.length === 0) return '';
    const chips = atts.map(a => {
      const url = safeAttachUrl(a.url);
      const label = a.label || url.split('/').pop() || 'document';
      const ext = (url.split('.').pop() || '').toUpperCase().substring(0, 5);
      return `<a class="mail-attach-chip" href="${RPOS.escapeHtml(url)}" target="_blank" rel="noopener">
        📎 ${RPOS.escapeHtml(label)}${ext ? ` <span class="ext">${RPOS.escapeHtml(ext)}</span>` : ''}
      </a>`;
    }).join('');
    return `<div class="mail-attachments">
      <div class="mail-attachments-title">Pièces jointes (${atts.length})</div>
      ${chips}
    </div>`;
  }

  function renderDetail() {
    const m = currentMail;
    if (!m) { currentView = 'inbox'; render(); return; }

    const toLabels = (m.to || []).map(t => {
      const info = RPOS.pjInfo(t);
      return info.name || t;
    }).join(', ');
    const ccLabels = (m.cc || []).map(t => RPOS.pjInfo(t).name || t).join(', ');

    const mjTag = m.sent_by_mj ? '<span class="rpos-badge rpos-badge-amber">SYSTÈME</span>' : '';

    root.innerHTML = `
      <div class="rpos-appbar">
        <button class="rpos-appbar-back" id="btn-back" title="Retour">←</button>
        <div class="rpos-appbar-title">DÉTAIL MESSAGE</div>
      </div>

      <div class="mail-detail">
        <div class="mail-detail-subject">${RPOS.escapeHtml(m.subject || '(sans objet)')}</div>

        <div class="mail-detail-headers">
          <div class="row">
            <div class="label">De</div>
            <div class="val">${mjTag} ${RPOS.escapeHtml(m.from_display || m.from)}
              <span class="rpos-tiny rpos-text-dim">&lt;${RPOS.escapeHtml(m.from)}&gt;</span>
            </div>
          </div>
          <div class="row">
            <div class="label">À</div>
            <div class="val">${RPOS.escapeHtml(toLabels)}</div>
          </div>
          ${ccLabels ? `<div class="row"><div class="label">Cc</div><div class="val">${RPOS.escapeHtml(ccLabels)}</div></div>` : ''}
          <div class="row">
            <div class="label">Date</div>
            <div class="val rpos-mono rpos-small">${formatFullDate(m.timestamp)}</div>
          </div>
        </div>

        <div class="mail-detail-body">${RPOS.escapeHtml(m.body || '')}</div>

        ${attachmentsHTML(m)}

        <div class="mail-detail-actions">
          <button class="rpos-btn" id="btn-reply">↩ RÉPONDRE</button>
          <button class="rpos-btn rpos-btn-amber" id="btn-reply-all">↩↩ RÉPONDRE À TOUS</button>
          ${RPOS.session.is_mj ? '<button class="rpos-btn rpos-btn-red" id="btn-delete">🗑 SUPPRIMER</button>' : ''}
        </div>
      </div>
    `;

    RPOS.$('#btn-back').addEventListener('click', () => {
      currentView = 'inbox';
      render();
    });
    RPOS.$('#btn-reply').addEventListener('click', () => startReply(false));
    RPOS.$('#btn-reply-all').addEventListener('click', () => startReply(true));
    const delBtn = RPOS.$('#btn-delete');
    if (delBtn) {
      delBtn.addEventListener('click', deleteMail);
    }
  }

  async function deleteMail() {
    if (!currentMail) return;
    if (!confirm('Supprimer définitivement ce message ?')) return;
    try {
      await RPOS.api('/rpos/mail/' + encodeURIComponent(currentMail.id), { method: 'DELETE' });
      RPOS.toast('Message supprimé', 'success');
      currentMail = null;
      currentView = 'inbox';
      await refreshCaches();
      render();
    } catch (e) {
      RPOS.toast('Suppression échouée', 'error');
    }
  }

  // ─────────────────────────────────────────────────────
  // COMPOSE VIEW
  // ─────────────────────────────────────────────────────
  let composeDraft = { to: [], cc: [], subject: '', body: '' };

  function startReply(replyAll) {
    const m = currentMail;
    const me = RPOS.session.pj_id;
    const toList = [];
    // L'expéditeur original (si PJ) devient destinataire principal
    if (m.from_id && m.from_id !== me) {
      toList.push(m.from_id);
    }
    if (replyAll) {
      (m.to || []).forEach(pj => {
        if (pj !== me && !toList.includes(pj)) toList.push(pj);
      });
    }
    composeDraft = {
      to: toList,
      cc: replyAll ? (m.cc || []).filter(p => p !== me) : [],
      subject: m.subject ? (m.subject.startsWith('Re:') ? m.subject : 'Re: ' + m.subject) : '',
      body: '\n\n────────────\n' +
            'Le ' + formatFullDate(m.timestamp) + ', ' +
            (m.from_display || m.from) + ' a écrit :\n\n' +
            (m.body || '').split('\n').map(l => '> ' + l).join('\n'),
    };
    currentView = 'compose';
    render();
  }

  function renderCompose() {
    const me = RPOS.session.pj_id;
    const isMJ = RPOS.session.is_mj;

    // Recipients possibles
    // Some campaigns keep a PC hidden from other players' recipient lists
    // until a narrative reveal — their token stays fully functional, only
    // this visibility changes. Configure via window.FarholdConfig.hiddenPjIds.
    // Always visible to the GM (isMJ).
    const hiddenPjIds = (window.FarholdConfig && window.FarholdConfig.hiddenPjIds) || [];
    const recipients = RPOS.allPjs().filter(p => p !== me || isMJ).filter(p => isMJ || !hiddenPjIds.includes(p));
    const recipientHTML = recipients.map(pj => {
      const info = RPOS.pjInfo(pj);
      const isSelected = composeDraft.to.includes(pj);
      return `
        <label class="recipient-chip ${isSelected ? 'selected' : ''}" data-pj="${pj}">
          <input type="checkbox" ${isSelected ? 'checked' : ''}>
          <span style="color:${info.color};">●</span>
          <span>${RPOS.escapeHtml(info.name)}</span>
        </label>
      `;
    }).join('');

    // Destinataires PNJ (découverts par le MJ, contactables via personas RPOS)
    const npcRecipientHTML = npcRecipientsCache.map(npc => {
      const isSelected = composeDraft.to.includes(npc.email);
      return `
        <label class="recipient-chip ${isSelected ? 'selected' : ''}" data-npc-email="${RPOS.escapeHtml(npc.email)}">
          <input type="checkbox" ${isSelected ? 'checked' : ''}>
          <span style="color:var(--rpos-amber);">◆</span>
          <span>${RPOS.escapeHtml(npc.name)}</span>
        </label>
      `;
    }).join('');

    // Champs MJ supplémentaires : "envoyer en tant que..."
    const mjSpoofHTML = isMJ ? `
      <div class="rpos-panel" style="border-color:var(--rpos-amber);">
        <div class="rpos-panel-title">⚠ MODE MJ — Identité de l'expéditeur</div>
        <div class="rpos-field">
          <label class="rpos-label">Nom affiché (laisser vide = MJ)</label>
          <input type="text" class="rpos-input" id="mj-from-display"
                 placeholder="e.g. Contact Name" value="${RPOS.escapeHtml(composeDraft.from_display || '')}">
        </div>
        <div class="rpos-field">
          <label class="rpos-label">Adresse email affichée</label>
          <input type="text" class="rpos-input" id="mj-from-email"
                 placeholder="e.g. contact@faction.imp" value="${RPOS.escapeHtml(composeDraft.from || '')}">
        </div>
        <div class="rpos-tiny rpos-text-dim">
          Si renseignés, le message apparaîtra comme venant de ce PNJ.
          Sinon, expéditeur = ton compte MJ.
        </div>
      </div>
    ` : '';

    root.innerHTML = `
      <div class="rpos-appbar">
        <button class="rpos-appbar-back" id="btn-cancel" title="Annuler">←</button>
        <div class="rpos-appbar-title">✎ NOUVEAU MESSAGE</div>
        <div class="rpos-appbar-actions">
          <button class="rpos-btn rpos-btn-primary" id="btn-send">▶ ENVOYER</button>
        </div>
      </div>

      <div class="mail-compose rpos-page-content">

        ${mjSpoofHTML}

        <div class="rpos-panel">
          <div class="rpos-panel-title">Destinataires</div>
          <div class="recipients-grid" id="recipients-grid">
            ${recipientHTML}
          </div>
          ${npcRecipientHTML ? `
          <div class="rpos-tiny rpos-text-dim" style="margin:10px 0 4px;">PNJ découverts</div>
          <div class="recipients-grid" id="recipients-grid-npc">
            ${npcRecipientHTML}
          </div>` : ''}
        </div>

        <div class="rpos-field">
          <label class="rpos-label">Sujet</label>
          <input type="text" class="rpos-input" id="compose-subject"
                 value="${RPOS.escapeHtml(composeDraft.subject || '')}" maxlength="200">
        </div>

        <div class="rpos-field">
          <label class="rpos-label">Message</label>
          <textarea class="rpos-textarea" id="compose-body" rows="14"
                    placeholder="Tapez votre message ici...">${RPOS.escapeHtml(composeDraft.body || '')}</textarea>
        </div>

        <div class="rpos-row" style="margin-top:14px;">
          <button class="rpos-btn rpos-btn-primary" id="btn-send2">▶ ENVOYER</button>
          <button class="rpos-btn rpos-btn-red" id="btn-cancel2">ANNULER</button>
        </div>

      </div>
    `;

    // Wire up recipients (PJ)
    RPOS.$$('.recipient-chip[data-pj]').forEach(el => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        const pj = el.dataset.pj;
        const idx = composeDraft.to.indexOf(pj);
        if (idx >= 0) {
          composeDraft.to.splice(idx, 1);
          el.classList.remove('selected');
          el.querySelector('input').checked = false;
        } else {
          composeDraft.to.push(pj);
          el.classList.add('selected');
          el.querySelector('input').checked = true;
        }
      });
    });

    // Wire up recipients (PNJ découverts — valeur = email)
    RPOS.$$('.recipient-chip[data-npc-email]').forEach(el => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        const email = el.dataset.npcEmail;
        const idx = composeDraft.to.indexOf(email);
        if (idx >= 0) {
          composeDraft.to.splice(idx, 1);
          el.classList.remove('selected');
          el.querySelector('input').checked = false;
        } else {
          composeDraft.to.push(email);
          el.classList.add('selected');
          el.querySelector('input').checked = true;
        }
      });
    });

    // Send buttons
    const doSend = () => sendMail();
    RPOS.$('#btn-send').addEventListener('click', doSend);
    RPOS.$('#btn-send2').addEventListener('click', doSend);

    // Cancel
    const doCancel = () => {
      currentView = 'inbox';
      composeDraft = { to: [], cc: [], subject: '', body: '' };
      render();
    };
    RPOS.$('#btn-cancel').addEventListener('click', doCancel);
    RPOS.$('#btn-cancel2').addEventListener('click', doCancel);

    // Auto-save drafts en mémoire au fil de la frappe
    RPOS.$('#compose-subject').addEventListener('input', e => composeDraft.subject = e.target.value);
    RPOS.$('#compose-body').addEventListener('input', e => composeDraft.body = e.target.value);
    if (isMJ) {
      RPOS.$('#mj-from-display').addEventListener('input', e => composeDraft.from_display = e.target.value);
      RPOS.$('#mj-from-email').addEventListener('input', e => composeDraft.from = e.target.value);
    }
  }

  async function sendMail() {
    // Snapshot final depuis les inputs
    composeDraft.subject = (RPOS.$('#compose-subject') || {}).value || composeDraft.subject;
    composeDraft.body = (RPOS.$('#compose-body') || {}).value || composeDraft.body;

    if (composeDraft.to.length === 0) {
      RPOS.toast('Sélectionnez au moins un destinataire', 'error');
      return;
    }
    if (!composeDraft.subject.trim()) {
      if (!confirm('Envoyer sans objet ?')) return;
    }

    const payload = {
      to: composeDraft.to,
      cc: composeDraft.cc || [],
      subject: composeDraft.subject || '(sans objet)',
      body: composeDraft.body || '',
    };

    // MJ : ajouter from / from_display si renseignés
    if (RPOS.session.is_mj) {
      const fromDisp = (RPOS.$('#mj-from-display') || {}).value;
      const fromEmail = (RPOS.$('#mj-from-email') || {}).value;
      if (fromDisp || fromEmail) {
        payload.from = fromEmail || 'pnj@campaign.local';
        payload.from_display = fromDisp || fromEmail || 'PNJ';
      }
    }

    const sendBtns = RPOS.$$('#btn-send, #btn-send2');
    sendBtns.forEach(b => { b.disabled = true; b.textContent = 'ENVOI...'; });

    try {
      await RPOS.api('/rpos/mail/send', { method: 'POST', body: payload });
      RPOS.toast('Message envoyé ✓', 'success');
      composeDraft = { to: [], cc: [], subject: '', body: '' };
      currentView = 'sent';
      await refreshCaches();
      render();
    } catch (e) {
      RPOS.toast('Envoi échoué : ' + (e.message || 'erreur'), 'error');
      sendBtns.forEach(b => { b.disabled = false; b.textContent = '▶ ENVOYER'; });
    }
  }

  // ─────────────────────────────────────────────────────
  // Utilities
  // ─────────────────────────────────────────────────────
  function formatFullDate(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, '0');
    const mn = String(d.getMinutes()).padStart(2, '0');
    return `${dd}/${mm}/${yyyy} ${hh}:${mn}`;
  }

  // ─────────────────────────────────────────────────────
  // EXPORT
  // ─────────────────────────────────────────────────────
  window.RPOSMail = { boot: boot };
})();
