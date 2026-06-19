// src/initDb.js
// Initialise la base de données SQLite avec les chambres de l'Hôtel Palmier d'Or
// Répartition réaliste sur 120 chambres totales

const Database = require('better-sqlite3');
const path = require('path');

const DB_PATH = path.join(__dirname, '..', 'data', 'hotel.db');

function initDatabase() {
  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  // ============================================
  // TABLE: room_types (catégories de chambres)
  // ============================================
  db.exec(`
    CREATE TABLE IF NOT EXISTS room_types (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      surface_m2 INTEGER,
      capacity_min INTEGER,
      capacity_max INTEGER,
      bed_type TEXT,
      view_type TEXT,
      price_low_season INTEGER NOT NULL,
      price_high_season INTEGER NOT NULL,
      amenities TEXT
    );
  `);

  // ============================================
  // TABLE: rooms (chambres physiques individuelles)
  // ============================================
  db.exec(`
    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      room_number TEXT UNIQUE NOT NULL,
      room_type_id TEXT NOT NULL,
      floor INTEGER,
      is_pmr_adapted INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 1,
      FOREIGN KEY (room_type_id) REFERENCES room_types(id)
    );
  `);

  // ============================================
  // TABLE: seasons (définit les périodes haute/basse saison)
  // ============================================
  db.exec(`
    CREATE TABLE IF NOT EXISTS seasons (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      season_type TEXT NOT NULL CHECK(season_type IN ('low', 'high'))
    );
  `);

  // ============================================
  // TABLE: reservations
  // ============================================
  db.exec(`
    CREATE TABLE IF NOT EXISTS reservations (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      room_type_id TEXT NOT NULL,
      guest_name TEXT NOT NULL,
      guest_phone TEXT NOT NULL,
      guest_email TEXT,
      check_in_date TEXT NOT NULL,
      check_out_date TEXT NOT NULL,
      num_guests INTEGER DEFAULT 1,
      total_price INTEGER NOT NULL,
      deposit_amount INTEGER NOT NULL,
      deposit_paid INTEGER DEFAULT 0,
      deposit_payment_ref TEXT,
      status TEXT NOT NULL DEFAULT 'pending_payment'
        CHECK(status IN ('pending_payment', 'confirmed', 'cancelled', 'completed', 'no_show')),
      special_requests TEXT,
      source TEXT DEFAULT 'whatsapp',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      cancelled_at TEXT,
      FOREIGN KEY (room_id) REFERENCES rooms(id),
      FOREIGN KEY (room_type_id) REFERENCES room_types(id)
    );
  `);

  // ============================================
  // TABLE: payments (historique des paiements CinetPay)
  // ============================================
  db.exec(`
    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      reservation_id TEXT NOT NULL,
      amount INTEGER NOT NULL,
      currency TEXT DEFAULT 'XOF',
      payment_method TEXT,
      cinetpay_transaction_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending', 'accepted', 'refused', 'cancelled')),
      raw_response TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (reservation_id) REFERENCES reservations(id)
    );
  `);

  // Index utiles pour les requêtes de disponibilité (fréquentes)
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_reservations_dates
      ON reservations(check_in_date, check_out_date);
    CREATE INDEX IF NOT EXISTS idx_reservations_room
      ON reservations(room_id);
    CREATE INDEX IF NOT EXISTS idx_reservations_status
      ON reservations(status);
    CREATE INDEX IF NOT EXISTS idx_rooms_type
      ON rooms(room_type_id);
  `);

  console.log('✅ Tables créées.');

  // ============================================
  // SEED: Types de chambres (basé sur le PDF Hôtel Palmier d'Or)
  // ============================================
  const roomTypes = [
    {
      id: 'standard',
      name: 'Chambre Standard',
      description: 'Chambre confortable avec vue jardin ou parking intérieur.',
      surface_m2: 28,
      capacity_min: 1,
      capacity_max: 2,
      bed_type: 'Queen size (160x200 cm)',
      view_type: 'Jardin ou parking intérieur',
      price_low_season: 75000,
      price_high_season: 95000,
      amenities: 'Climatisation, TV 55", coffre-fort, minibar, WiFi gratuit, room service 24h/24'
    },
    {
      id: 'superieure',
      name: 'Chambre Supérieure',
      description: 'Chambre spacieuse avec vue piscine ou jardin tropical.',
      surface_m2: 35,
      capacity_min: 1,
      capacity_max: 2,
      bed_type: 'King size (180x200 cm)',
      view_type: 'Piscine ou jardin tropical',
      price_low_season: 110000,
      price_high_season: 140000,
      amenities: 'Climatisation, TV 55", coffre-fort, minibar, WiFi gratuit, room service 24h/24'
    },
    {
      id: 'deluxe_lagune',
      name: 'Chambre Deluxe Lagune',
      description: 'Vue panoramique sur la lagune Ébrié avec terrasse privée.',
      surface_m2: 45,
      capacity_min: 1,
      capacity_max: 2,
      bed_type: 'King size, tête de lit sculptée en bois',
      view_type: 'Lagune Ébrié (panoramique)',
      price_low_season: 175000,
      price_high_season: 220000,
      amenities: 'Terrasse privée, climatisation, TV 55", coffre-fort, minibar, WiFi gratuit'
    },
    {
      id: 'junior_suite',
      name: 'Junior Suite',
      description: 'Suite avec salon séparé, vue lagune ou ville.',
      surface_m2: 60,
      capacity_min: 2,
      capacity_max: 3,
      bed_type: 'King size + canapé-lit',
      view_type: 'Lagune ou ville',
      price_low_season: 250000,
      price_high_season: 320000,
      amenities: 'Salon séparé, climatisation, TV 55", coffre-fort, minibar, WiFi gratuit'
    },
    {
      id: 'suite_presidentielle',
      name: 'Suite Présidentielle',
      description: '2 chambres, grand salon, salle à manger privée, jacuzzi, butler dédié.',
      surface_m2: 120,
      capacity_min: 2,
      capacity_max: 4,
      bed_type: '2 chambres (King size)',
      view_type: 'Panoramique lagune et ville',
      price_low_season: 750000,
      price_high_season: 750000,
      amenities: 'Jacuzzi privatif, butler 24h/24, salle à manger privée, salon séparé'
    }
  ];

  const insertRoomType = db.prepare(`
    INSERT OR REPLACE INTO room_types
    (id, name, description, surface_m2, capacity_min, capacity_max, bed_type, view_type, price_low_season, price_high_season, amenities)
    VALUES (@id, @name, @description, @surface_m2, @capacity_min, @capacity_max, @bed_type, @view_type, @price_low_season, @price_high_season, @amenities)
  `);
  const insertManyRoomTypes = db.transaction((types) => {
    for (const t of types) insertRoomType.run(t);
  });
  insertManyRoomTypes(roomTypes);
  console.log(`✅ ${roomTypes.length} types de chambres insérés.`);

  // ============================================
  // SEED: Chambres individuelles (répartition réaliste sur 120)
  // Standard: 50 | Supérieure: 35 | Deluxe Lagune: 22 | Junior Suite: 10 | Présidentielle: 3
  // Total = 120
  // ============================================
  const distribution = [
    { typeId: 'standard', count: 50, floorStart: 1, prefix: '1' },
    { typeId: 'superieure', count: 35, floorStart: 3, prefix: '3' },
    { typeId: 'deluxe_lagune', count: 22, floorStart: 5, prefix: '5' },
    { typeId: 'junior_suite', count: 10, floorStart: 7, prefix: '7' },
    { typeId: 'suite_presidentielle', count: 3, floorStart: 9, prefix: '9' }
  ];

  const insertRoom = db.prepare(`
    INSERT OR REPLACE INTO rooms (id, room_number, room_type_id, floor, is_pmr_adapted, is_active)
    VALUES (@id, @room_number, @room_type_id, @floor, @is_pmr_adapted, 1)
  `);

  const insertManyRooms = db.transaction((roomsList) => {
    for (const r of roomsList) insertRoom.run(r);
  });

  let allRooms = [];
  let pmrAssigned = { standard: 0, superieure: 0, deluxe_lagune: 0 }; // 2+2+2 = 6 chambres PMR au total

  for (const group of distribution) {
    const roomsPerFloor = 20; // numérotation simple type "101", "102"...
    for (let i = 0; i < group.count; i++) {
      const floorOffset = Math.floor(i / roomsPerFloor);
      const floor = group.floorStart + floorOffset;
      const roomOnFloor = (i % roomsPerFloor) + 1;
      const roomNumber = `${floor}${String(roomOnFloor).padStart(2, '0')}`;

      // Assigner les chambres PMR (2 Standard, 2 Supérieure, 2 Deluxe comme dans le PDF)
      let isPmr = 0;
      if (['standard', 'superieure', 'deluxe_lagune'].includes(group.typeId) && pmrAssigned[group.typeId] < 2) {
        isPmr = 1;
        pmrAssigned[group.typeId]++;
      }

      allRooms.push({
        id: `room_${group.typeId}_${i + 1}`,
        room_number: roomNumber,
        room_type_id: group.typeId,
        floor: floor,
        is_pmr_adapted: isPmr
      });
    }
  }

  insertManyRooms(allRooms);
  console.log(`✅ ${allRooms.length} chambres physiques créées.`);

  // ============================================
  // SEED: Saisons (exemple — à ajuster selon la réalité de l'hôtel)
  // Haute saison typique Côte d'Ivoire : période touristique Nov-Mars + Juil-Août
  // ============================================
  const seasons = [
    { id: 'haute_2026_1', name: 'Haute saison Nov-Mars 2026', start_date: '2026-11-01', end_date: '2027-03-31', season_type: 'high' },
    { id: 'haute_2026_2', name: 'Haute saison Été 2026', start_date: '2026-07-01', end_date: '2026-08-31', season_type: 'high' }
  ];
  const insertSeason = db.prepare(`
    INSERT OR REPLACE INTO seasons (id, name, start_date, end_date, season_type)
    VALUES (@id, @name, @start_date, @end_date, @season_type)
  `);
  const insertManySeasons = db.transaction((list) => {
    for (const s of list) insertSeason.run(s);
  });
  insertManySeasons(seasons);
  console.log(`✅ ${seasons.length} périodes de saison définies.`);

  db.close();
  console.log('\n🏨 Base de données Hôtel Palmier d\'Or initialisée avec succès.');
  console.log(`   Total chambres : ${allRooms.length}`);
  console.log(`   Répartition : Standard=50, Supérieure=35, Deluxe Lagune=22, Junior Suite=10, Présidentielle=3`);
}

if (require.main === module) {
  // Créer le dossier data/ si besoin
  const fs = require('fs');
  const dataDir = path.join(__dirname, '..', 'data');
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  initDatabase();
}

module.exports = { initDatabase, DB_PATH };
