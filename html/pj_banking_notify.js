/**
 * VK-07 BANKING NOTIFY — Notifications banking ciblées
 *
 * Detecte les changements de statut sur les pendingLoans appartenant
 * au PJ courant (approuve/refuse), les transferts livres, et les pannes
 * reseau qui touchent une de ses banques. Affiche un toast cible.
 *
 * Charge sur les fiches PJ. Tourne en arriere-plan, independant
 * de l'onglet BANQUE ouvert.
 *
 * IMPORTANT : ce module est COMPLEMENTAIRE de FarholdNotifs (qui broadcast
 * achats/ventes/caisse). Ici on cible UNIQUEMENT le proprietaire :
 *  - FarholdNotifs   → toasts bas-gauche, broadcast crew
 *  - FarholdBankNotif→ toasts bas-droite, cible PJ uniquement
 *
 * Style aligne sur FarholdNotifs (meme fond, meme animation, meme border-left).
 *
 * Persistance : localStorage 'campaign_banking_notify_seen'
 */
(function(global){
  'use strict'

  if (typeof global.FarholdBanking === 'undefined') return

  var SEEN_KEY = 'campaign_banking_notify_seen'
  var MAX_SEEN = 80
  var DISPLAY_MS = 7000

  var pjId = null
  var watching = false
  var initialBoot = true

  function getSeen(){
    try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '[]') }
    catch(e){ return [] }
  }
  function markSeen(id){
    var s = getSeen()
    if (s.indexOf(id) >= 0) return false
    s.push(id)
    if (s.length > MAX_SEEN) s = s.slice(-MAX_SEEN)
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(s)) } catch(e){}
    return true
  }

  // ─── CSS injecte (1 fois) ──────────────────────────────
  function injectCSS(){
    if (document.getElementById('farholdBankNotifCSS')) return
    var s = document.createElement('style')
    s.id = 'farholdBankNotifCSS'
    s.textContent =
      '#farholdBankNotifContainer{position:fixed;bottom:20px;right:20px;z-index:9100;display:flex;flex-direction:column;gap:8px;pointer-events:none;max-width:340px;}' +
      '.farhold-bn-toast{background:rgba(5,15,28,.95);border-radius:3px;padding:10px 14px;font-family:Consolas,monospace;font-size:11px;color:#e0ecf6;pointer-events:auto;animation:farholdbnSlide .3s ease-out;cursor:pointer;}' +
      '.farhold-bn-toast .label{font-family:Orbitron,sans-serif;font-size:8px;letter-spacing:2px;margin-bottom:3px;}' +
      '.farhold-bn-toast .body{line-height:1.4;}' +
      '.farhold-bn-toast .hint{font-size:8px;color:#506070;margin-top:3px;letter-spacing:.5px;}' +
      '.farhold-bn-ok{border-left:3px solid #00ff88;box-shadow:0 4px 18px rgba(0,255,136,.18);}' +
      '.farhold-bn-ok .label{color:#00ff88;}' +
      '.farhold-bn-err{border-left:3px solid #ff4040;box-shadow:0 4px 18px rgba(255,64,64,.18);}' +
      '.farhold-bn-err .label{color:#ff4040;}' +
      '.farhold-bn-warn{border-left:3px solid #ffaa00;box-shadow:0 4px 18px rgba(255,170,0,.18);}' +
      '.farhold-bn-warn .label{color:#ffaa00;}' +
      '.farhold-bn-info{border-left:3px solid #00c8ff;box-shadow:0 4px 18px rgba(0,200,255,.18);}' +
      '.farhold-bn-info .label{color:#00c8ff;}' +
      '@keyframes farholdbnSlide{from{opacity:0;transform:translateX(30px)}to{opacity:1;transform:translateX(0)}}'
    document.head.appendChild(s)
  }

  function ensureContainer(){
    var c = document.getElementById('farholdBankNotifContainer')
    if (!c) {
      c = document.createElement('div')
      c.id = 'farholdBankNotifContainer'
      document.body.appendChild(c)
    }
    return c
  }

  function showToast(text, kind){
    kind = kind || 'info'
    injectCSS()
    var container = ensureContainer()
    var toast = document.createElement('div')
    toast.className = 'farhold-bn-toast farhold-bn-' + kind
    toast.innerHTML =
      '<div class="label">🏦 BANKING</div>' +
      '<div class="body">' + text + '</div>' +
      '<div class="hint">cliquer pour fermer</div>'
    toast.addEventListener('click', remove)
    container.appendChild(toast)
    var to = setTimeout(remove, DISPLAY_MS)
    function remove(){
      clearTimeout(to)
      toast.style.transition = 'opacity .35s, transform .35s'
      toast.style.opacity = '0'
      toast.style.transform = 'translateX(20px)'
      setTimeout(function(){ if (toast.parentNode) toast.remove() }, 380)
    }
    playBeep(kind)
  }

  function playBeep(kind){
    try {
      var ctx = new (global.AudioContext || global.webkitAudioContext)()
      var osc = ctx.createOscillator()
      var gain = ctx.createGain()
      osc.connect(gain); gain.connect(ctx.destination)
      osc.type = 'triangle'
      var f1 = kind === 'ok' ? 600 : kind === 'err' ? 220 : kind === 'warn' ? 420 : 480
      var f2 = kind === 'ok' ? 880 : kind === 'err' ? 160 : kind === 'warn' ? 350 : 460
      osc.frequency.setValueAtTime(f1, ctx.currentTime)
      osc.frequency.exponentialRampToValueAtTime(f2, ctx.currentTime + 0.15)
      gain.gain.setValueAtTime(0.05, ctx.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22)
      osc.start(ctx.currentTime)
      osc.stop(ctx.currentTime + 0.25)
    } catch(e){}
  }

  // ─── Detection des changements ────────────────────────
  function checkChanges(data){
    if (!data || !pjId) return

    // Au premier boot, on marque tout comme deja vu (eviter spam au reload)
    if (initialBoot) {
      ;(data.pendingLoans || []).forEach(function(p){
        if (p.pjId === pjId && p.status !== 'pending' && p.status !== 'rejected_auto') {
          markSeen('loan_' + p.id + '_' + p.status)
        }
      })
      ;(data.transferQueue || []).forEach(function(tx){
        if (tx.status === 'delivered') markSeen('tx_delivered_' + tx.id)
      })
      ;(data.networkOutages || []).forEach(function(o){
        markSeen('outage_' + o.id)
      })
      initialBoot = false
      return
    }

    var fmt = global.FarholdBanking.fmt
    var BANKS = global.FarholdBanking.BANKS

    // 1. Prets pending : approuve / refuse
    ;(data.pendingLoans || []).forEach(function(p){
      if (p.pjId !== pjId) return
      if (p.status === 'pending' || p.status === 'rejected_auto') return
      var sig = 'loan_' + p.id + '_' + p.status
      if (!markSeen(sig)) return

      var bankName = (BANKS[p.bank] && BANKS[p.bank].shortName) || p.bank
      if (p.status === 'approved') {
        showToast(
          '✓ Prêt <strong>' + bankName + '</strong> APPROUVÉ<br>' +
          fmt(p.amount) + ' crédités sur ton compte',
          'ok')
      } else if (p.status === 'rejected') {
        showToast(
          '✗ Prêt <strong>' + bankName + '</strong> refusé<br>' +
          '<span style="font-size:10px;opacity:.85;">' + (p.rejectReason || 'Motif non précisé') + '</span>',
          'err')
      }
    })

    // 2. Transferts livres recents
    var now = Date.now()
    ;(data.transferQueue || []).forEach(function(tx){
      if (tx.status !== 'delivered') return
      var dst = data.accounts && data.accounts[tx.toAccount]
      if (!dst || dst.pjId !== pjId) return
      // Seulement livres il y a moins de 2 min (eviter notifs apres long absence)
      if (!tx.deliveredTs || (now - tx.deliveredTs) > 2 * 60 * 1000) {
        markSeen('tx_delivered_' + tx.id)
        return
      }
      var sig = 'tx_delivered_' + tx.id
      if (!markSeen(sig)) return

      var src = data.accounts[tx.fromAccount] || {}
      showToast(
        '📨 Transfert reçu : ' + fmt(tx.amount) + '<br>' +
        '<span style="font-size:10px;opacity:.85;">' + (src.label || tx.fromAccount) + ' → ' + (dst.label || tx.toAccount) + '</span>',
        'ok')
    })

    // 3. Pannes reseau touchant une banque ou ce PJ a un compte
    ;(data.networkOutages || []).forEach(function(o){
      if (o.endTs <= now) return  // expiree
      var sig = 'outage_' + o.id
      if (!markSeen(sig)) return

      var concerned = false
      Object.keys(data.accounts || {}).forEach(function(k){
        var a = data.accounts[k]
        if (a.pjId === pjId && o.banks.indexOf(a.bank) >= 0) concerned = true
      })
      if (!concerned) return

      var dur = Math.ceil((o.endTs - now) / 60000)
      showToast(
        '⚠ Panne réseau <strong>' + o.banks.map(function(b){ return (BANKS[b]&&BANKS[b].shortName)||b }).join(', ') + '</strong><br>' +
        '<span style="font-size:10px;opacity:.85;">~' + dur + ' min · accès indisponible</span>',
        'warn')
    })
  }

  // ─── Init ─────────────────────────────────────────────
  function init(){
    pjId = global.pjId || null
    if (!pjId) {
      try {
        var p = window.location.pathname.split('/').pop().replace('.html', '').toLowerCase()
        // Campaign-specific PC ids come from window.FarholdConfig.pjIds,
        // set by the campaign's own config script before this file loads.
        // Falls back to an empty list (no auto-detection) if not configured.
        var knownIds = (global.FarholdConfig && global.FarholdConfig.pjIds) || []
        if (knownIds.indexOf(p) >= 0) pjId = p
      } catch(e){}
    }
    if (!pjId) return

    // Premier check : marque les events deja en cours comme vus
    global.FarholdBanking.load(function(d){ checkChanges(d) })

    // Watcher en continu
    if (!watching && global.FarholdBanking.startWatching) {
      global.FarholdBanking.startWatching(function(d){ checkChanges(d) })
      watching = true
    }
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function(){ setTimeout(init, 800) })
    } else {
      setTimeout(init, 800)
    }
  }

  global.FarholdBankingNotify = { init: init, _checkChanges: checkChanges, _showToast: showToast }

})(window)
