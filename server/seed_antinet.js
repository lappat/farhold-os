#!/usr/bin/env node
// ============================================================
// Seed Antinet — script CLI (usage identique à avant)
//
// Usage : docker exec farhold-api node /app/server/seed_antinet.js
// (ajuste le chemin /app/server/ selon l'emplacement réel dans le container)
//
// Depuis août 2026, les données de seed vivent dans antinet_seed_data.js
// (source unique, partagée avec le bouton "🌱 Fiches de base" de l'UI —
// voir POST /api/antinet/seed-basics dans antinet_routes.js). Modifier
// le contenu du seed dans antinet_seed_data.js, pas ici.
//
// IDEMPOTENT : si une fiche du même titre existe déjà, elle est ignorée
// (jamais écrasée). Peut donc être relancé sans risque.
// ============================================================

const fs = require('fs');
const path = require('path');
const { applySeed } = require('./antinet_seed_data');

const DATA_DIR = process.env.ANTINET_DATA_DIR || '/data';
const FILE = path.join(DATA_DIR, 'antinet_notes.json');

function load() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); }
  catch { return []; }
}
function save(notes) {
  fs.writeFileSync(FILE, JSON.stringify(notes, null, 2));
}

const notes = load();
const result = applySeed(notes);
save(notes);
console.log(`Seed Antinet terminé : ${result.added} fiche(s) ajoutée(s) sur ${result.total} proposées, ${result.notesCount} fiche(s) au total dans ${FILE}.`);
