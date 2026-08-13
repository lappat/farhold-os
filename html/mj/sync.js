/**
 * FARHOLD OS - Module de synchronisation
 * - Sync etat partage entre navigateurs (polling 5s)
 */

(function(global) {
  'use strict'

  // API_BASE : URL relative pour utiliser le même host/port que la page actuelle,
  // pour que tout passe par le même reverse proxy peu importe d'où on accède.
  var API_BASE      = ''
  var POLL_INTERVAL = 5000
  var _pollers      = {}
  var _lastTs       = {}

  function injectStatusBadge() {
    if (document.getElementById('farhold-sync-status')) return
    var wrap = document.createElement('div')
    wrap.style.cssText = 'position:fixed;bottom:8px;left:12px;z-index:9997;display:flex;gap:8px;align-items:center;'

    var badge = document.createElement('span')
    badge.id = 'farhold-sync-status'
    badge.style.cssText = [
      'font-family:Orbitron,monospace',
      'font-size:9px','letter-spacing:2px',
      'color:#ffaa00','opacity:.8',
      'cursor:default','user-select:none'
    ].join(';')
    badge.textContent = 'o LOCAL'
    badge.title = 'Initialisation...'

    wrap.appendChild(badge)
    document.body.appendChild(wrap)
  }

  function setOnlineStatus(online) {
    var el = document.getElementById('farhold-sync-status')
    if (!el) return
    el.textContent = online ? '* SYNC' : 'o LOCAL'
    el.style.color  = online ? '#00ff88' : '#ffaa00'
    el.title = online ? 'Synchronisation serveur active' : 'Mode local - serveur non disponible'
  }

  function apiGet(key, callback) {
    fetch(API_BASE + '/state/' + encodeURIComponent(key))
      .then(function(r) { return r.json() })
      .then(function(json) { setOnlineStatus(true); callback(null, json) })
      .catch(function(err) { setOnlineStatus(false); callback(err, null) })
  }

  function apiPost(key, data, callback) {
    fetch(API_BASE + '/state/' + encodeURIComponent(key), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: data })
    })
    .then(function(r) { return r.json() })
    .then(function(json) { setOnlineStatus(true); if (callback) callback(null, json) })
    .catch(function(err) { setOnlineStatus(false); if (callback) callback(err, null) })
  }

  function save(key, data) {
    try { localStorage.setItem(key, JSON.stringify(data)) } catch(e) {}
    apiPost(key, data, null)
  }

  function load(key, callback) {
    apiGet(key, function(err, json) {
      if (err || !json || json.data === null) {
        try {
          var raw = localStorage.getItem(key)
          callback(raw ? JSON.parse(raw) : null)
        } catch(e) { callback(null) }
      } else {
        try { localStorage.setItem(key, JSON.stringify(json.data)) } catch(e) {}
        callback(json.data)
      }
    })
  }

  function startPolling(key, onChange) {
    if (_pollers[key]) clearInterval(_pollers[key])
    _lastTs[key] = -1  // Fix #28 : -1 = "premier tick, juste record le ts sans onChange"
    _pollers[key] = setInterval(function() {
      apiGet(key, function(err, json) {
        if (err || !json || json.data === null) return
        var ts = json.ts || 0
        if (_lastTs[key] === -1) {
          // Premier tick : juste enregistrer le ts pour la suite, sans déclencher onChange
          // (le caller a normalement déjà appelé load() avant startPolling)
          _lastTs[key] = ts
          return
        }
        if (ts > _lastTs[key]) {
          _lastTs[key] = ts
          try { localStorage.setItem(key, JSON.stringify(json.data)) } catch(e) {}
          onChange(json.data)
        }
      })
    }, POLL_INTERVAL)
  }

  function stopPolling(key) {
    if (_pollers[key]) { clearInterval(_pollers[key]); delete _pollers[key] }
  }

  function checkServer(callback) {
    fetch(API_BASE + '/health')
      .then(function(r) { return r.json() })
      .then(function(json) { callback(true, json) })
      .catch(function() { callback(false, null) })
  }

  // ══════════════════════════════════════════════════
  // AUTH PAR TOKEN (auto-login PJ)
  // ══════════════════════════════════════════════════
  function authByToken(token, callback) {
    fetch(API_BASE + '/auth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: token })
    })
      .then(function(r) { return r.json() })
      .then(function(json) { callback(json && json.ok ? json.pjId : null) })
      .catch(function() { callback(null) })
  }

  // Extrait ?token=xxx OU ?t=xxx de l'URL (compat v6/v7)
  function getUrlToken() {
    try {
      var u = new URL(window.location.href)
      return u.searchParams.get('token') || u.searchParams.get('t')
    } catch(e) { return null }
  }

  // ══════════════════════════════════════════════════
  // PRÉSENCE (ping auto toutes les 15s)
  // ══════════════════════════════════════════════════
  var _presenceTimer = null
  var _presenceId = null
  var _presencePage = null
  var _presenceUnloadAttached = false  // Fix #29 - garde-fou

  function startPresence(pjId, page) {
    _presenceId = pjId
    _presencePage = page || (window.location.pathname.split('/').pop() || 'unknown')
    pingPresence()
    if (_presenceTimer) clearInterval(_presenceTimer)
    _presenceTimer = setInterval(pingPresence, 15000)
    // Quand l'onglet se ferme, signaler — UNE SEULE FOIS (Fix #29)
    if (!_presenceUnloadAttached) {
      _presenceUnloadAttached = true
      window.addEventListener('beforeunload', function() {
        if (_presenceId) {
          try {
            navigator.sendBeacon && navigator.sendBeacon(
              API_BASE + '/presence/' + encodeURIComponent(_presenceId),
              new Blob([], {type: 'application/json'})
            )
          } catch(e) {}
        }
      })
    }
  }

  function pingPresence() {
    if (!_presenceId) return
    fetch(API_BASE + '/presence', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pjId: _presenceId, page: _presencePage })
    }).catch(function() {})
  }

  function loadPresence(callback) {
    fetch(API_BASE + '/presence')
      .then(function(r) { return r.json() })
      .then(function(json) { callback(json && json.ok ? json.presence : {}) })
      .catch(function() { callback({}) })
  }

  document.addEventListener('DOMContentLoaded', function() {
    injectStatusBadge()
    checkServer(function(ok) { setOnlineStatus(ok) })
  })

  // ══════════════════════════════════════════════════
  // HELPERS GENERIQUES POUR FEATURES 13-PACK
  // (renommés en apiPostPath/apiGetPath/apiDeletePath pour éviter conflit avec apiPost original
  //  qui sert /state/:key et a une signature différente)
  // ══════════════════════════════════════════════════
  function apiPostPath(path, body, cb) {
    fetch(API_BASE + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }).then(function(r){ return r.json() })
      .then(function(j){ cb && cb(null, j) })
      .catch(function(e){ cb && cb(e) })
  }
  function apiGetRaw(path, cb) {
    fetch(API_BASE + path)
      .then(function(r){ return r.json() })
      .then(function(j){ cb && cb(null, j) })
      .catch(function(e){ cb && cb(e) })
  }
  function apiDelete(path, cb) {
    fetch(API_BASE + path, { method: 'DELETE' })
      .then(function(r){ return r.json() })
      .then(function(j){ cb && cb(null, j) })
      .catch(function(e){ cb && cb(e) })
  }

  global.FarholdSync = {
    save: save,
    load: load,
    startPolling: startPolling,
    stopPolling: stopPolling,
    checkServer: checkServer,
    apiBase: API_BASE,
    // Auth par token
    authByToken: authByToken,
    getUrlToken: getUrlToken,
    // Présence
    startPresence: startPresence,
    pingPresence: pingPresence,
    loadPresence: loadPresence,
    // Helpers API génériques (features 13-pack)
    apiPost: apiPostPath,
    apiGet: apiGetRaw,
    apiDelete: apiDelete
  }

})(window)
