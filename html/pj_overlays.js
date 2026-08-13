/**
 * FARHOLD OS — Module overlays PJ (features 13-pack)
 *
 * Inclut :
 * - Récap session précédente au login (1 fois par session navigateur)
 * - Overlay pause narrative (plein écran)
 * - Toast de dé public partagé reçu
 * - Modal de vote rapide
 * - Inbox de confidences privées (confident narratif configurable)
 * - Bandeau timer narratif
 *
 * Inclus automatiquement via <script src="../pj_overlays.js"></script> sur toutes les pages PJ.
 * Requiert : FarholdSync (sync.js) + window.FARHOLD_PJ_ID, FARHOLD_PJ_NAME, FARHOLD_PJ_COLOR définis avant chargement.
 */
(function() {
  'use strict'

  if (window.FarholdOverlays) return  // déjà chargé

  // ══════════════════════════════════════════════════
  // CAPTURE IMMÉDIATE DU TOKEN
  // (avant que la fiche PJ nettoie l'URL via history.replaceState)
  // ══════════════════════════════════════════════════
  ;(function captureTokenEarly() {
    try {
      var params = new URLSearchParams(window.location.search)
      var t = params.get('token') || params.get('t')
      if (t) sessionStorage.setItem('campaign_token', t)
    } catch(e) { /* noop */ }
  })()

  var pjId = window.FARHOLD_PJ_ID || null
  var pjName = window.FARHOLD_PJ_NAME || pjId
  var pjColor = window.FARHOLD_PJ_COLOR || '#a8c0d0'

  // Map des couleurs et noms par id (fallback) — dérivée du roster partagé
  // window.FarholdConfig.pjRoster plutôt que codée en dur.
  var PJ_INFO = {}
  var _roster = (window.FarholdConfig && window.FarholdConfig.pjRoster) || {}
  Object.keys(_roster).forEach(function(id) {
    PJ_INFO[id] = { name: _roster[id].name, color: _roster[id].color }
  })

  // Si pas défini, on tente d'auto-détecter via le token URL après chargement
  function autoDetectPj(cb) {
    if (pjId && PJ_INFO[pjId]) {
      pjName = PJ_INFO[pjId].name
      pjColor = PJ_INFO[pjId].color
      cb && cb(pjId)
      return
    }
    // Priorité sessionStorage (capté au load, survit aux history.replaceState)
    var token = sessionStorage.getItem('campaign_token')
    if (!token) {
      var p = new URLSearchParams(window.location.search)
      token = p.get('token') || p.get('t')
    }
    if (!token || !window.FarholdSync || !FarholdSync.authByToken) {
      cb && cb(null)
      return
    }
    FarholdSync.authByToken(token, function(authPjId) {
      if (authPjId && PJ_INFO[authPjId]) {
        pjId = authPjId
        pjName = PJ_INFO[authPjId].name
        pjColor = PJ_INFO[authPjId].color
        sessionStorage.setItem('campaign_token', token)
      }
      cb && cb(pjId)
    })
  }

  // ══════════════════════════════════════════════════
  // INJECTION CSS GLOBAL
  // ══════════════════════════════════════════════════
  var css = `
  /* Overlay pause */
  #farhold-pause-ov { position:fixed; inset:0; z-index:99998;
    background:rgba(2,8,16,.92); backdrop-filter:blur(4px);
    display:none; align-items:center; justify-content:center;
    flex-direction:column; gap:30px; padding:40px; text-align:center; }
  #farhold-pause-ov.show { display:flex; }
  #farhold-pause-ov .icon { font-size:80px; animation:farholdPulse 2s infinite; }
  #farhold-pause-ov .label { font-family:Orbitron,monospace; font-size:32px;
    letter-spacing:8px; color:#ffaa00; }
  #farhold-pause-ov .msg { font-family:Consolas,monospace; font-size:14px;
    color:#a8c0d0; max-width:600px; line-height:1.6; }
  @keyframes farholdPulse { 0%,100%{opacity:.7} 50%{opacity:1} }

  /* Récap session login */
  #farhold-recap-ov { position:fixed; inset:0; z-index:99997;
    background:rgba(2,8,16,.92); backdrop-filter:blur(4px);
    display:none; align-items:center; justify-content:center; padding:30px; }
  #farhold-recap-ov.show { display:flex; }
  #farhold-recap-ov .box { background:#020810; border:2px solid #00c8ff;
    border-radius:4px; padding:24px; max-width:680px; max-height:80vh; overflow-y:auto; }
  #farhold-recap-ov h3 { margin:0 0 14px; font-family:Orbitron,monospace; font-size:14px;
    letter-spacing:3px; color:#00c8ff; border-bottom:1px solid #0a3a5a; padding-bottom:8px; }
  #farhold-recap-ov .text { font-size:13px; line-height:1.7; color:#a8c0d0;
    white-space:pre-wrap; padding:12px; background:rgba(0,200,255,.05);
    border-left:3px solid #00c8ff; border-radius:2px; }
  #farhold-recap-ov .row { display:flex; justify-content:flex-end; margin-top:14px; gap:8px; }
  #farhold-recap-ov button { background:#00c8ff; color:#000; border:none;
    padding:8px 16px; font-family:Orbitron,monospace; font-size:10px; letter-spacing:2px;
    border-radius:2px; cursor:pointer; }

  /* Toast dé public */
  #farhold-dice-toasts { position:fixed; right:14px; bottom:80px; z-index:99996;
    display:flex; flex-direction:column; gap:6px; pointer-events:none;
    max-width:300px; }
  .farhold-dice-toast { background:rgba(2,8,16,.95); border-left:3px solid;
    padding:8px 12px; border-radius:3px; box-shadow:0 2px 8px rgba(0,0,0,.5);
    pointer-events:auto; animation:farholdDiceIn .3s; }
  @keyframes farholdDiceIn { from{transform:translateX(100%); opacity:0} to{transform:translateX(0); opacity:1} }
  .farhold-dice-toast .name { font-family:Orbitron,monospace; font-size:10px;
    letter-spacing:1.5px; margin-bottom:2px; }
  .farhold-dice-toast .lbl { font-size:11px; color:#a8c0d0; }
  .farhold-dice-toast .val { font-size:18px; font-weight:bold; margin-top:2px; }
  .farhold-dice-toast .val.success { color:#00ff88; }
  .farhold-dice-toast .val.fail { color:#ff8040; }
  .farhold-dice-toast .val.fumble { color:#ff4040; animation:farholdShake .4s; }
  .farhold-dice-toast .val.exceptional { color:#00c8ff; text-shadow:0 0 8px #00c8ff; }
  @keyframes farholdShake { 0%,100%{transform:translateX(0)} 25%{transform:translateX(-3px)} 75%{transform:translateX(3px)} }

  /* Vote modal */
  #farhold-vote-ov { position:fixed; inset:0; z-index:99996;
    background:rgba(2,8,16,.85); backdrop-filter:blur(3px);
    display:none; align-items:center; justify-content:center; padding:20px; }
  #farhold-vote-ov.show { display:flex; }
  #farhold-vote-ov .box { background:#020810; border:2px solid #ff8040;
    border-radius:4px; padding:24px; max-width:480px; width:100%; }
  #farhold-vote-ov h3 { margin:0 0 14px; font-family:Orbitron,monospace; font-size:14px;
    letter-spacing:3px; color:#ff8040; }
  #farhold-vote-ov .question { font-size:14px; color:#fff; margin-bottom:18px;
    padding:10px 14px; background:rgba(255,128,64,.1); border-left:3px solid #ff8040; border-radius:2px; }
  #farhold-vote-ov .opts { display:flex; flex-direction:column; gap:8px; }
  #farhold-vote-ov .opt { background:rgba(10,30,50,.6); border:1px solid #0d4a6f;
    color:#a8c0d0; padding:12px 16px; cursor:pointer; border-radius:3px;
    font-family:Consolas,monospace; font-size:12px; text-align:left; transition:all .15s; }
  #farhold-vote-ov .opt:hover { background:#ff8040; color:#000; border-color:#ff8040; }
  #farhold-vote-ov .opt.voted { background:#ff8040; color:#000; border-color:#ff8040; font-weight:bold; }
  #farhold-vote-ov .voted-msg { text-align:center; color:#00ff88; margin-top:12px; font-size:11px; }

  /* Confidence inbox (confident narratif configurable) */
  #farhold-conf-bell { position:fixed; left:14px; bottom:14px; z-index:9988;
    width:48px; height:48px; border-radius:50%; cursor:pointer;
    background:rgba(2,8,16,.95); border:2px solid #00c8ff; color:#00c8ff;
    display:flex; align-items:center; justify-content:center; font-size:22px;
    box-shadow:0 2px 8px rgba(0,0,0,.5); display:none; }
  #farhold-conf-bell.show { display:flex; }
  #farhold-conf-bell.has-new { animation:farholdBellPulse 1.2s infinite; }
  @keyframes farholdBellPulse { 0%,100%{box-shadow:0 0 0 0 rgba(0,200,255,.6)} 50%{box-shadow:0 0 0 10px rgba(0,200,255,0)} }
  #farhold-conf-bell .badge { position:absolute; top:-6px; right:-6px;
    background:#ff4040; color:#fff; border-radius:10px; padding:1px 6px;
    font-size:10px; font-weight:bold; font-family:Consolas,monospace; }

  #farhold-conf-ov { position:fixed; inset:0; z-index:99996;
    background:rgba(2,8,16,.85); backdrop-filter:blur(3px);
    display:none; align-items:center; justify-content:center; padding:20px; }
  #farhold-conf-ov.show { display:flex; }
  #farhold-conf-ov .box { background:#020810; border:2px solid #00c8ff;
    border-radius:4px; padding:24px; max-width:500px; max-height:80vh; overflow-y:auto; }
  #farhold-conf-ov h3 { margin:0 0 14px; font-family:Orbitron,monospace; font-size:14px;
    letter-spacing:3px; color:#00c8ff; }
  #farhold-conf-ov .conf { background:rgba(0,200,255,.05); border-left:3px solid #00c8ff;
    padding:14px; margin-bottom:10px; border-radius:2px; }
  #farhold-conf-ov .conf .meta { font-size:9px; color:#5a7a8a; letter-spacing:1px; margin-bottom:6px; }
  #farhold-conf-ov .conf .text { font-size:13px; line-height:1.7; color:#a8c0d0; font-style:italic; }
  #farhold-conf-ov .conf.unread { border-left-color:#ffaa00; background:rgba(255,170,0,.05); }

  /* Timer narratif bandeau */
  #farhold-timer-bar { position:fixed; top:0; left:0; right:0; z-index:99990;
    background:linear-gradient(90deg, rgba(0,0,0,.85), rgba(0,0,0,.6), rgba(0,0,0,.85));
    border-bottom:2px solid; padding:6px 14px; display:none;
    align-items:center; gap:12px; font-family:Orbitron,monospace; font-size:11px;
    letter-spacing:2px; backdrop-filter:blur(2px); }
  #farhold-timer-bar.show { display:flex; }
  #farhold-timer-bar.warn { animation:farholdTimerWarn 1s infinite; }
  #farhold-timer-bar.crit { animation:farholdTimerCrit .5s infinite; }
  @keyframes farholdTimerWarn { 0%,100%{filter:brightness(1)} 50%{filter:brightness(1.3)} }
  @keyframes farholdTimerCrit { 0%,100%{filter:brightness(1)} 50%{filter:brightness(1.6) saturate(1.5)} }
  #farhold-timer-bar .icon { font-size:16px; }
  #farhold-timer-bar .label { flex:1; }
  #farhold-timer-bar .countdown { font-weight:bold; font-size:14px; }

  /* Bouton notebook flottant */
  #farhold-notebook-btn { position:fixed; left:14px; bottom:74px; z-index:9988;
    width:42px; height:42px; border-radius:50%; cursor:pointer;
    background:rgba(2,8,16,.95); border:2px solid #00ff88; color:#00ff88;
    display:flex; align-items:center; justify-content:center; font-size:18px;
    box-shadow:0 2px 8px rgba(0,0,0,.5); text-decoration:none; }
  #farhold-notebook-btn:hover { background:#00ff88; color:#000; }
  `
  var styleEl = document.createElement('style')
  styleEl.textContent = css
  document.head.appendChild(styleEl)

  // ══════════════════════════════════════════════════
  // 1. RÉCAP SESSION AU LOGIN
  // ══════════════════════════════════════════════════
  function showRecapOnce() {
    var key = 'campaign_recap_seen_' + sessionStorage.getItem('campaign_session_token') || ''
    if (sessionStorage.getItem('campaign_recap_shown')) return
    if (!window.FarholdSync || !FarholdSync.apiGet) return

    FarholdSync.apiGet('/recap/current', function(err, j) {
      if (err || !j || !j.recap || !j.recap.text) return
      sessionStorage.setItem('campaign_recap_shown', '1')
      var ov = document.createElement('div')
      ov.id = 'farhold-recap-ov'
      ov.innerHTML =
        '<div class="box">' +
        '<h3>🎬 RÉCAP SESSION PRÉCÉDENTE</h3>' +
        '<div class="text">' + j.recap.text.replace(/</g, '&lt;') + '</div>' +
        '<div class="row"><button onclick="document.getElementById(\'farhold-recap-ov\').remove()">CONTINUER →</button></div>' +
        '</div>'
      document.body.appendChild(ov)
      setTimeout(function(){ ov.classList.add('show') }, 100)
    })
  }

  // ══════════════════════════════════════════════════
  // 2. PAUSE NARRATIVE
  // ══════════════════════════════════════════════════
  var pauseOv = null
  function ensurePauseOv() {
    if (pauseOv) return pauseOv
    pauseOv = document.createElement('div')
    pauseOv.id = 'farhold-pause-ov'
    pauseOv.innerHTML = '<div class="icon">⏸</div><div class="label">PAUSE</div><div class="msg" id="farhold-pause-msg"></div>'
    document.body.appendChild(pauseOv)
    return pauseOv
  }
  function pollPause() {
    if (!window.FarholdSync || !FarholdSync.apiGet) return
    FarholdSync.apiGet('/pause', function(err, j) {
      if (err || !j) return
      var ov = ensurePauseOv()
      if (j.pause && j.pause.active) {
        document.getElementById('farhold-pause-msg').textContent = j.pause.message || 'Le MJ pose le décor.'
        ov.classList.add('show')
      } else {
        ov.classList.remove('show')
      }
    })
  }

  // ══════════════════════════════════════════════════
  // 3. DÉ PUBLIC PARTAGÉ — toasts
  // ══════════════════════════════════════════════════
  var lastDiceTs = 0
  function ensureDiceContainer() {
    var c = document.getElementById('farhold-dice-toasts')
    if (c) return c
    c = document.createElement('div')
    c.id = 'farhold-dice-toasts'
    document.body.appendChild(c)
    return c
  }
  function pollDice() {
    if (!window.FarholdSync || !FarholdSync.apiGet) return
    FarholdSync.apiGet('/public-dice/recent?since=' + lastDiceTs, function(err, j) {
      if (err || !j || !j.rolls) return
      j.rolls.forEach(function(r) {
        if (r.pjId === pjId) return  // c'est moi-même, on skip
        showDiceToast(r)
        if (r.ts > lastDiceTs) lastDiceTs = r.ts
      })
      if (j.serverTs) lastDiceTs = Math.max(lastDiceTs, j.serverTs)
    })
  }
  function showDiceToast(r) {
    var c = ensureDiceContainer()
    var el = document.createElement('div')
    el.className = 'farhold-dice-toast'
    el.style.borderLeftColor = r.color || '#a8c0d0'
    var valCls = r.fumble ? 'fumble' : r.exceptional ? 'exceptional' : r.success ? 'success' : 'fail'
    var valSuffix = r.fumble ? ' FUMBLE' : r.exceptional ? ' EXCEPT' : r.success ? ' ✓' : ' ✗'
    el.innerHTML = '<div class="name" style="color:' + (r.color || '#a8c0d0') + ';">🎲 ' + r.pjName + '</div>'
      + '<div class="lbl">' + r.label + (r.target ? ' (' + r.target + '+)' : '') + '</div>'
      + '<div class="val ' + valCls + '">' + r.total + valSuffix + '</div>'
    c.appendChild(el)
    setTimeout(function(){ el.style.opacity = '0'; el.style.transition = 'opacity .4s' }, 6000)
    setTimeout(function(){ el.remove() }, 6500)
  }

  // ══════════════════════════════════════════════════
  // 4. VOTE
  // ══════════════════════════════════════════════════
  var lastVoteId = null
  var voteOv = null
  function ensureVoteOv() {
    if (voteOv) return voteOv
    voteOv = document.createElement('div')
    voteOv.id = 'farhold-vote-ov'
    voteOv.innerHTML = '<div class="box"><h3>🗳 VOTE</h3><div class="question" id="farhold-vote-q"></div><div class="opts" id="farhold-vote-opts"></div><div class="voted-msg" id="farhold-vote-msg" style="display:none;">✓ Vote enregistré — en attente des autres…</div></div>'
    document.body.appendChild(voteOv)
    return voteOv
  }
  function pollVote() {
    if (!window.FarholdSync || !FarholdSync.apiGet) return
    FarholdSync.apiGet('/vote/current', function(err, j) {
      if (err || !j) return
      if (!j.vote || !j.vote.active) {
        if (voteOv) voteOv.classList.remove('show')
        return
      }
      var v = j.vote
      var ov = ensureVoteOv()
      if (v.id !== lastVoteId) {
        lastVoteId = v.id
        document.getElementById('farhold-vote-q').textContent = v.question
        var optsHtml = v.options.map(function(o, i){
          return '<button class="opt" data-idx="' + i + '">' + o + '</button>'
        }).join('')
        document.getElementById('farhold-vote-opts').innerHTML = optsHtml
        document.querySelectorAll('#farhold-vote-opts .opt').forEach(function(b){
          b.onclick = function() { castVote(parseInt(b.dataset.idx)) }
        })
        document.getElementById('farhold-vote-msg').style.display = 'none'
      }
      // Marquer son vote
      var myCast = v.casts && v.casts[pjId]
      if (myCast !== undefined) {
        document.querySelectorAll('#farhold-vote-opts .opt').forEach(function(b){
          b.classList.toggle('voted', parseInt(b.dataset.idx) === myCast)
        })
        document.getElementById('farhold-vote-msg').style.display = 'block'
      }
      ov.classList.add('show')
    })
  }
  function castVote(idx) {
    FarholdSync.apiPost('/vote/cast', { pjId: pjId, optionIdx: idx }, function(){
      pollVote()
    })
  }

  // ══════════════════════════════════════════════════
  // 5. CONFIDENCES (confident narratif)
  // ══════════════════════════════════════════════════
  var confBell = null
  var confOv = null
  function ensureConfBell() {
    if (confBell) return confBell
    confBell = document.createElement('div')
    confBell.id = 'farhold-conf-bell'
    confBell.innerHTML = '🤫<span class="badge" style="display:none;">0</span>'
    confBell.onclick = openConfModal
    document.body.appendChild(confBell)
    return confBell
  }
  function pollConfidences() {
    if (!pjId || !window.FarholdSync || !FarholdSync.apiGet) return
    FarholdSync.apiGet('/confidence/' + pjId, function(err, j) {
      if (err || !j || !j.confidences) return
      var bell = ensureConfBell()
      if (!j.confidences.length) {
        bell.classList.remove('show')
        return
      }
      bell.classList.add('show')
      var unread = j.confidences.filter(function(c){ return !c.seen }).length
      var badge = bell.querySelector('.badge')
      if (unread > 0) {
        badge.style.display = 'block'
        badge.textContent = unread
        bell.classList.add('has-new')
      } else {
        badge.style.display = 'none'
        bell.classList.remove('has-new')
      }
      bell._confs = j.confidences
    })
  }
  function openConfModal() {
    var bell = ensureConfBell()
    var confs = bell._confs || []
    if (!confOv) {
      confOv = document.createElement('div')
      confOv.id = 'farhold-conf-ov'
      confOv.onclick = function(e) { if (e.target === confOv) confOv.classList.remove('show') }
      document.body.appendChild(confOv)
    }
    var confidantName = (window.FarholdConfig && window.FarholdConfig.confidantName) || 'CONFIDENT'
    var html = '<div class="box"><h3>🤫 ' + confidantName + ' — Messages privés</h3>'
    if (!confs.length) {
      html += '<p style="color:#5a7a8a; font-style:italic;">Aucun message.</p>'
    } else {
      confs.forEach(function(c){
        var t = new Date(c.ts).toLocaleString('fr-FR', {hour:'2-digit', minute:'2-digit', day:'numeric', month:'numeric'})
        html += '<div class="conf' + (c.seen ? '' : ' unread') + '">'
          + '<div class="meta">' + t + (c.seen ? '' : ' • NOUVEAU') + '</div>'
          + '<div class="text">' + c.text.replace(/</g, '&lt;') + '</div>'
          + '</div>'
        if (!c.seen) {
          FarholdSync.apiPost('/confidence/' + pjId + '/seen/' + c.id, {}, function(){})
        }
      })
    }
    html += '<div style="text-align:right; margin-top:12px;"><button style="background:#00c8ff; color:#000; border:none; padding:6px 14px; cursor:pointer; font-family:Orbitron,monospace; font-size:10px; letter-spacing:2px; border-radius:2px;" onclick="document.getElementById(\'farhold-conf-ov\').classList.remove(\'show\')">Fermer</button></div>'
    html += '</div>'
    confOv.innerHTML = html
    confOv.classList.add('show')
    bell.classList.remove('has-new')
    bell.querySelector('.badge').style.display = 'none'
  }

  // ══════════════════════════════════════════════════
  // 6. TIMER NARRATIF — bandeau haut
  // ══════════════════════════════════════════════════
  var timerBar = null
  var timerData = null
  function ensureTimerBar() {
    if (timerBar) return timerBar
    timerBar = document.createElement('div')
    timerBar.id = 'farhold-timer-bar'
    timerBar.innerHTML = '<span class="icon">⏱</span><span class="label" id="farhold-tnar-label"></span><span class="countdown" id="farhold-tnar-count"></span>'
    document.body.appendChild(timerBar)
    return timerBar
  }
  function pollTimer() {
    if (!window.FarholdSync || !FarholdSync.apiGet) return
    FarholdSync.apiGet('/timer-narratif', function(err, j) {
      if (err || !j) return
      var bar = ensureTimerBar()
      if (!j.timer || !j.timer.active) {
        bar.classList.remove('show')
        timerData = null
        return
      }
      timerData = j.timer
      bar.classList.add('show')
      bar.style.borderBottomColor = timerData.color
      bar.style.color = timerData.color
      document.getElementById('farhold-tnar-label').textContent = timerData.label
      updateTimerDisplay()
    })
  }
  function updateTimerDisplay() {
    if (!timerData || !timerBar || !timerBar.classList.contains('show')) return
    var now = Date.now()
    var remaining = Math.max(0, timerData.endTs - now)
    var pct = (remaining / (timerData.totalSec * 1000)) * 100
    var s = Math.ceil(remaining / 1000)
    var m = Math.floor(s / 60), r = s % 60
    document.getElementById('farhold-tnar-count').textContent =
      (m > 0 ? m + 'm ' : '') + (r < 10 ? '0' : '') + r + 's'
    timerBar.classList.toggle('warn', pct < 50 && pct > 25)
    timerBar.classList.toggle('crit', pct <= 25)
    if (remaining === 0) {
      timerBar.style.background = '#400'
      document.getElementById('farhold-tnar-count').textContent = 'TEMPS ÉCOULÉ'
    }
  }
  setInterval(updateTimerDisplay, 500)

  // ══════════════════════════════════════════════════
  // 7. BOUTON NOTEBOOK
  // ══════════════════════════════════════════════════
  function injectNotebookBtn() {
    if (document.getElementById('farhold-notebook-btn')) return
    if (!pjId) return
    // Récupérer le token : priorité sessionStorage (capté au load) puis URL
    var token = sessionStorage.getItem('campaign_token')
    if (!token) {
      var params = new URLSearchParams(window.location.search)
      token = params.get('token') || params.get('t') || ''
    }
    if (!token) return
    var a = document.createElement('a')
    a.id = 'farhold-notebook-btn'
    a.title = 'Carnet de session'
    a.href = 'notebook.html?token=' + encodeURIComponent(token)
    a.textContent = '📓'
    document.body.appendChild(a)
  }

  // ══════════════════════════════════════════════════
  // BOOT
  // ══════════════════════════════════════════════════
  function boot() {
    // Stocker le token pour le bouton notebook
    var t = (new URLSearchParams(window.location.search)).get('t')
         || (new URLSearchParams(window.location.search)).get('token')
    if (t) sessionStorage.setItem('campaign_token', t)

    var retries = 0
    function attempt() {
      autoDetectPj(function(detectedId){
        if (!detectedId) {
          // Pas de PJ détecté — on n'active que les overlays partagés (pause, dé public, vote)
          // mais pas la confidence (qui est par PJ)
          showRecapOnce()
          pollPause()
          pollTimer()
          pollDice()
          if (retries === 0) {
            setInterval(pollPause, 4000)
            setInterval(pollTimer, 4000)
            setInterval(pollDice, 4000)
          }
          // Retry : peut-être que le user va se logger par mot de passe sous peu
          // (qui déposera campaign_token dans sessionStorage via le hook doLogin de la fiche)
          if (retries < 30) {
            retries++
            setTimeout(attempt, 2000)
          }
          return
        }
        showRecapOnce()
        injectNotebookBtn()
        pollVote()
        pollConfidences()
        if (retries === 0) {
          // Premiers démarrages des intervals (si pas déjà fait via la branche null)
          pollPause()
          pollTimer()
          pollDice()
          setInterval(pollPause, 4000)
          setInterval(pollTimer, 4000)
          setInterval(pollDice, 4000)
        }
        setInterval(pollVote, 3000)
        setInterval(pollConfidences, 8000)
      })
    }
    attempt()
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function(){ setTimeout(boot, 500) })
  } else {
    setTimeout(boot, 500)
  }

  // ══════════════════════════════════════════════════
  // API PUBLIQUE
  // ══════════════════════════════════════════════════
  window.FarholdOverlays = {
    pollAll: function() { pollPause(); pollVote(); pollConfidences(); pollTimer(); pollDice() },
    showDiceToast: showDiceToast,
    // Pousser un jet en mode public (à appeler depuis le moteur de dés des fiches PJ)
    publishRoll: function(roll) {
      if (!window.FarholdSync || !FarholdSync.apiPost) return
      var body = Object.assign({ pjId: pjId, pjName: pjName, color: pjColor }, roll || {})
      FarholdSync.apiPost('/public-dice', body, function(){})
    }
  }
})()
