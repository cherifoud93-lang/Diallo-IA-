// src/hotelService.js
// Logique métier du système hôtelier : disponibilité, tarification, réservations

const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');

const DB_PATH = path.join(__dirname, '..', 'data', 'hotel.db');

function ensureDataDir() {
  const dataDir = path.join(__dirname, '..', 'data');
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
    console.log('📁 Dossier data/ créé automatiquement.');
  }
}

function autoInitDb() {
  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS room_types (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT,
      surface_m2 INTEGER, capacity_min INTEGER, capacity_max INTEGER,
      bed_type TEXT, view_type TEXT,
      price_low_season INTEGER NOT NULL, price_high_season INTEGER NOT NULL, amenities TEXT
    );
    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY, room_number TEXT UNIQUE NOT NULL, room_type_id TEXT NOT NULL,
      floor INTEGER, is_pmr_adapted INTEGER DEFAULT 0, is_active INTEGER DEFAULT 1,
      FOREIGN KEY (room_type_id) REFERENCES room_types(id)
    );
    CREATE TABLE IF NOT EXISTS seasons (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, start_date TEXT NOT NULL,
      end_date TEXT NOT NULL, season_type TEXT NOT NULL CHECK(season_type IN ('low','high'))
    );
    CREATE TABLE IF NOT EXISTS reservations (
      id TEXT PRIMARY KEY, room_id TEXT NOT NULL, room_type_id TEXT NOT NULL,
      guest_name TEXT NOT NULL, guest_phone TEXT NOT NULL, guest_email TEXT,
      check_in_date TEXT NOT NULL, check_out_date TEXT NOT NULL,
      num_guests INTEGER DEFAULT 1, total_price INTEGER NOT NULL, deposit_amount INTEGER NOT NULL,
      deposit_paid INTEGER DEFAULT 0, deposit_payment_ref TEXT,
      status TEXT NOT NULL DEFAULT 'pending_payment'
        CHECK(status IN ('pending_payment','confirmed','cancelled','completed','no_show')),
      special_requests TEXT, source TEXT DEFAULT 'whatsapp',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      cancelled_at TEXT,
      FOREIGN KEY (room_id) REFERENCES rooms(id),
      FOREIGN KEY (room_type_id) REFERENCES room_types(id)
    );
    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY, reservation_id TEXT NOT NULL, amount INTEGER NOT NULL,
      currency TEXT DEFAULT 'XOF', payment_method TEXT, cinetpay_transaction_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','accepted','refused','cancelled')),
      raw_response TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (reservation_id) REFERENCES reservations(id)
    );
    CREATE INDEX IF NOT EXISTS idx_reservations_dates ON reservations(check_in_date, check_out_date);
    CREATE INDEX IF NOT EXISTS idx_reservations_room ON reservations(room_id);
    CREATE INDEX IF NOT EXISTS idx_reservations_status ON reservations(status);
    CREATE INDEX IF NOT EXISTS idx_rooms_type ON rooms(room_type_id);
  `);

  const insertRoomType = db.prepare(`INSERT OR REPLACE INTO room_types
    (id,name,description,surface_m2,capacity_min,capacity_max,bed_type,view_type,price_low_season,price_high_season,amenities)
    VALUES (@id,@name,@description,@surface_m2,@capacity_min,@capacity_max,@bed_type,@view_type,@price_low_season,@price_high_season,@amenities)`);
  const roomTypes = [
    { id:'standard', name:'Chambre Standard', description:'Vue jardin ou parking interieur.', surface_m2:28, capacity_min:1, capacity_max:2, bed_type:'Queen size (160x200 cm)', view_type:'Jardin ou parking interieur', price_low_season:75000, price_high_season:95000, amenities:'Climatisation, TV 55p, coffre-fort, minibar, WiFi gratuit' },
    { id:'superieure', name:'Chambre Superieure', description:'Vue piscine ou jardin tropical.', surface_m2:35, capacity_min:1, capacity_max:2, bed_type:'King size (180x200 cm)', view_type:'Piscine ou jardin tropical', price_low_season:110000, price_high_season:140000, amenities:'Climatisation, TV 55p, coffre-fort, minibar, WiFi gratuit' },
    { id:'deluxe_lagune', name:'Chambre Deluxe Lagune', description:'Vue panoramique lagune Ebrie, terrasse privee.', surface_m2:45, capacity_min:1, capacity_max:2, bed_type:'King size, tete de lit sculptee', view_type:'Lagune Ebrie panoramique', price_low_season:175000, price_high_season:220000, amenities:'Terrasse privee, climatisation, TV 55p, coffre-fort, minibar, WiFi' },
    { id:'junior_suite', name:'Junior Suite', description:'Salon separe, vue lagune ou ville.', surface_m2:60, capacity_min:2, capacity_max:3, bed_type:'King size + canape-lit', view_type:'Lagune ou ville', price_low_season:250000, price_high_season:320000, amenities:'Salon separe, climatisation, TV 55p, coffre-fort, minibar, WiFi' },
    { id:'suite_presidentielle', name:'Suite Presidentielle', description:'2 chambres, salon, jacuzzi, butler 24h/24.', surface_m2:120, capacity_min:2, capacity_max:4, bed_type:'2 chambres King size', view_type:'Panoramique lagune et ville', price_low_season:750000, price_high_season:750000, amenities:'Jacuzzi privatif, butler 24h/24, salle a manger privee' }
  ];
  db.transaction(list => { for (const t of list) insertRoomType.run(t); })(roomTypes);

  const distribution = [
    { typeId:'standard', count:50, floorStart:1 },
    { typeId:'superieure', count:35, floorStart:3 },
    { typeId:'deluxe_lagune', count:22, floorStart:5 },
    { typeId:'junior_suite', count:10, floorStart:7 },
    { typeId:'suite_presidentielle', count:3, floorStart:9 }
  ];
  const insertRoom = db.prepare(`INSERT OR REPLACE INTO rooms (id,room_number,room_type_id,floor,is_pmr_adapted,is_active) VALUES (@id,@room_number,@room_type_id,@floor,@is_pmr_adapted,1)`);
  const pmrCount = {};
  const allRooms = [];
  for (const g of distribution) {
    pmrCount[g.typeId] = 0;
    for (let i = 0; i < g.count; i++) {
      const floor = g.floorStart + Math.floor(i / 20);
      const num = (i % 20) + 1;
      const rn = `${floor}${String(num).padStart(2,'0')}`;
      const isPmr = ['standard','superieure','deluxe_lagune'].includes(g.typeId) && pmrCount[g.typeId] < 2 ? 1 : 0;
      if (isPmr) pmrCount[g.typeId]++;
      allRooms.push({ id:`room_${g.typeId}_${i+1}`, room_number:rn, room_type_id:g.typeId, floor, is_pmr_adapted:isPmr });
    }
  }
  db.transaction(list => { for (const r of list) insertRoom.run(r); })(allRooms);

  db.transaction(list => {
    const s = db.prepare(`INSERT OR REPLACE INTO seasons (id,name,start_date,end_date,season_type) VALUES (@id,@name,@start_date,@end_date,@season_type)`);
    for (const x of list) s.run(x);
  })([
    { id:'haute_2026_1', name:'Haute saison Nov-Mars', start_date:'2026-11-01', end_date:'2027-03-31', season_type:'high' },
    { id:'haute_2026_2', name:'Haute saison Ete 2026', start_date:'2026-07-01', end_date:'2026-08-31', season_type:'high' }
  ]);

  db.close();
  console.log(`✅ Base initialisee : ${allRooms.length} chambres creees.`);
}

function getDb() {
  ensureDataDir();
  const tableCheck = (() => {
    try {
      const tmp = new Database(DB_PATH);
      const exists = tmp.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='rooms'`).get();
      tmp.close();
      return !!exists;
    } catch(e) { return false; }
  })();

  if (!tableCheck) {
    console.log('🏗️  Initialisation automatique de la base de donnees...');
    autoInitDb();
  }

  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  return db;
}

// ============================================
// Utilitaires de dates
// ============================================
function parseDate(str) {
  const d = new Date(str + 'T00:00:00Z');
  if (isNaN(d.getTime())) throw new Error(`Date invalide: ${str}`);
  return d;
}

function nightsBetween(checkIn, checkOut) {
  const a = parseDate(checkIn);
  const b = parseDate(checkOut);
  const nights = Math.round((b.getTime() - a.getTime()) / (1000 * 60 * 60 * 24));
  if (nights <= 0) throw new Error("La date de depart doit etre apres la date d'arrivee.");
  return nights;
}

function isHighSeason(db, dateStr) {
  const season = db.prepare(`SELECT * FROM seasons WHERE date(?) >= date(start_date) AND date(?) <= date(end_date) AND season_type = 'high' LIMIT 1`).get(dateStr, dateStr);
  return !!season;
}

function calculateStayPrice(db, roomType, checkIn, checkOut) {
  const nights = nightsBetween(checkIn, checkOut);
  let total = 0;
  let current = parseDate(checkIn);
  for (let i = 0; i < nights; i++) {
    const dateStr = current.toISOString().slice(0, 10);
    total += isHighSeason(db, dateStr) ? roomType.price_high_season : roomType.price_low_season;
    current.setUTCDate(current.getUTCDate() + 1);
  }
  return { totalPrice: total, nights };
}

function getAvailability(checkIn, checkOut, roomTypeId = null, numGuests = null) {
  const db = getDb();
  try {
    nightsBetween(checkIn, checkOut);
    let q = `SELECT * FROM room_types`;
    const params = [];
    if (roomTypeId) { q += ` WHERE id = ?`; params.push(roomTypeId); }
    const roomTypes = db.prepare(q).all(...params);
    const results = [];
    for (const rt of roomTypes) {
      if (numGuests && rt.capacity_max < numGuests) continue;
      const totalRooms = db.prepare(`SELECT COUNT(*) as cnt FROM rooms WHERE room_type_id = ? AND is_active = 1`).get(rt.id).cnt;
      const occupiedRooms = db.prepare(`SELECT COUNT(DISTINCT room_id) as cnt FROM reservations WHERE room_type_id = ? AND status IN ('confirmed','pending_payment') AND date(check_in_date) < date(?) AND date(check_out_date) > date(?)`).get(rt.id, checkOut, checkIn).cnt;
      const { totalPrice, nights } = calculateStayPrice(db, rt, checkIn, checkOut);
      results.push({
        room_type_id: rt.id, name: rt.name, description: rt.description,
        surface_m2: rt.surface_m2, capacity_min: rt.capacity_min, capacity_max: rt.capacity_max,
        bed_type: rt.bed_type, view_type: rt.view_type, amenities: rt.amenities,
        total_rooms: totalRooms, available_rooms: Math.max(0, totalRooms - occupiedRooms),
        is_available: (totalRooms - occupiedRooms) > 0, nights,
        price_per_night_low_season: rt.price_low_season, price_per_night_high_season: rt.price_high_season,
        total_price: totalPrice, deposit_required: Math.round(totalPrice * 0.30)
      });
    }
    return { check_in: checkIn, check_out: checkOut, results };
  } finally { db.close(); }
}

function findAvailableRoom(db, roomTypeId, checkIn, checkOut) {
  return db.prepare(`SELECT r.* FROM rooms r WHERE r.room_type_id = ? AND r.is_active = 1 AND r.id NOT IN (SELECT room_id FROM reservations WHERE status IN ('confirmed','pending_payment') AND date(check_in_date) < date(?) AND date(check_out_date) > date(?)) LIMIT 1`).get(roomTypeId, checkOut, checkIn);
}

function createReservation({ roomTypeId, guestName, guestPhone, guestEmail, checkIn, checkOut, numGuests, specialRequests, source }) {
  const db = getDb();
  try {
    const roomType = db.prepare(`SELECT * FROM room_types WHERE id = ?`).get(roomTypeId);
    if (!roomType) throw new Error(`Type de chambre inconnu: ${roomTypeId}`);
    if (numGuests && roomType.capacity_max < numGuests) throw new Error(`Cette chambre accueille au maximum ${roomType.capacity_max} personnes.`);
    const room = findAvailableRoom(db, roomTypeId, checkIn, checkOut);
    if (!room) throw new Error('AUCUNE_CHAMBRE_DISPONIBLE');
    const { totalPrice, nights } = calculateStayPrice(db, roomType, checkIn, checkOut);
    const depositAmount = Math.round(totalPrice * 0.30);
    const reservationId = uuidv4();
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO reservations (id,room_id,room_type_id,guest_name,guest_phone,guest_email,check_in_date,check_out_date,num_guests,total_price,deposit_amount,deposit_paid,status,special_requests,source,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,0,'pending_payment',?,?,?,?)`).run(reservationId, room.id, roomTypeId, guestName, guestPhone, guestEmail||null, checkIn, checkOut, numGuests||1, totalPrice, depositAmount, specialRequests||null, source||'whatsapp', now, now);
    return { reservation_id: reservationId, room_number: room.room_number, room_type: roomType.name, check_in: checkIn, check_out: checkOut, nights, num_guests: numGuests||1, total_price: totalPrice, deposit_amount: depositAmount, status: 'pending_payment', message: `Reservation creee. Acompte de ${depositAmount.toLocaleString('fr-FR')} FCFA (30%) requis pour confirmer.` };
  } finally { db.close(); }
}

function confirmDeposit(reservationId, paymentRef, amountPaid) {
  const db = getDb();
  try {
    const reservation = db.prepare(`SELECT * FROM reservations WHERE id = ?`).get(reservationId);
    if (!reservation) throw new Error('Reservation introuvable.');
    if (amountPaid < reservation.deposit_amount) throw new Error(`Montant insuffisant. Requis: ${reservation.deposit_amount} FCFA.`);
    const now = new Date().toISOString();
    db.prepare(`UPDATE reservations SET deposit_paid=1, deposit_payment_ref=?, status='confirmed', updated_at=? WHERE id=?`).run(paymentRef, now, reservationId);
    return { reservation_id: reservationId, status: 'confirmed' };
  } finally { db.close(); }
}

function cancelReservation(reservationId, reason) {
  const db = getDb();
  try {
    const reservation = db.prepare(`SELECT * FROM reservations WHERE id = ?`).get(reservationId);
    if (!reservation) throw new Error('Reservation introuvable.');
    if (reservation.status === 'cancelled') throw new Error('Deja annulee.');
    const now = new Date().toISOString();
    db.prepare(`UPDATE reservations SET status='cancelled', cancelled_at=?, updated_at=?, special_requests=COALESCE(special_requests,'')||? WHERE id=?`).run(now, now, reason ? ` [Annulation: ${reason}]` : '', reservationId);
    return { reservation_id: reservationId, status: 'cancelled' };
  } finally { db.close(); }
}

function getReservation(reservationId) {
  const db = getDb();
  try {
    return db.prepare(`SELECT res.*, rt.name as room_type_name, rm.room_number FROM reservations res JOIN room_types rt ON res.room_type_id=rt.id JOIN rooms rm ON res.room_id=rm.id WHERE res.id=?`).get(reservationId) || null;
  } finally { db.close(); }
}

function findReservationsByPhone(phone) {
  const db = getDb();
  try {
    return db.prepare(`SELECT res.*, rt.name as room_type_name, rm.room_number FROM reservations res JOIN room_types rt ON res.room_type_id=rt.id JOIN rooms rm ON res.room_id=rm.id WHERE res.guest_phone=? ORDER BY res.created_at DESC`).all(phone);
  } finally { db.close(); }
}

function listRoomTypes() {
  const db = getDb();
  try { return db.prepare(`SELECT * FROM room_types`).all(); }
  finally { db.close(); }
}

function getRoomsBoard(referenceDate) {
  const db = getDb();
  try {
    const today = referenceDate || new Date().toISOString().slice(0, 10);
    const rooms = db.prepare(`SELECT r.id, r.room_number, r.floor, r.is_pmr_adapted, rt.id as room_type_id, rt.name as room_type_name FROM rooms r JOIN room_types rt ON r.room_type_id=rt.id WHERE r.is_active=1 ORDER BY rt.id, r.room_number`).all();
    const activeReservations = db.prepare(`SELECT res.*, rt.name as room_type_name FROM reservations res JOIN room_types rt ON res.room_type_id=rt.id WHERE res.status IN ('confirmed','pending_payment') AND date(res.check_out_date) >= date(?)`).all(today);
    const resByRoom = {};
    for (const r of activeReservations) { if (!resByRoom[r.room_id]) resByRoom[r.room_id] = []; resByRoom[r.room_id].push(r); }
    const board = rooms.map(room => {
      const reservations = resByRoom[room.id] || [];
      const current = reservations.find(r => r.check_in_date <= today && r.check_out_date > today);
      const arrivingToday = reservations.find(r => r.check_in_date === today);
      const departingToday = reservations.find(r => r.check_out_date === today);
      let status = 'available';
      let activeReservation = null;
      if (current) { status = current.status === 'confirmed' ? 'occupied' : 'reserved_unpaid'; activeReservation = current; }
      else if (arrivingToday) { status = arrivingToday.status === 'confirmed' ? 'arriving_today' : 'reserved_unpaid'; activeReservation = arrivingToday; }
      return {
        room_id: room.id, room_number: room.room_number, floor: room.floor,
        is_pmr_adapted: !!room.is_pmr_adapted, room_type_id: room.room_type_id, room_type_name: room.room_type_name,
        status, departing_today: !!departingToday,
        reservation: activeReservation ? { id: activeReservation.id, guest_name: activeReservation.guest_name, guest_phone: activeReservation.guest_phone, check_in_date: activeReservation.check_in_date, check_out_date: activeReservation.check_out_date, status: activeReservation.status, total_price: activeReservation.total_price, deposit_amount: activeReservation.deposit_amount, deposit_paid: !!activeReservation.deposit_paid } : null
      };
    });
    const summary = { total: board.length, available: board.filter(r=>r.status==='available').length, occupied: board.filter(r=>r.status==='occupied').length, reserved_unpaid: board.filter(r=>r.status==='reserved_unpaid').length, arriving_today: board.filter(r=>r.status==='arriving_today').length, departing_today: board.filter(r=>r.departing_today).length };
    return { date: today, summary, rooms: board };
  } finally { db.close(); }
}

function getBusinessStats(periodDays = 30) {
  const db = getDb();
  try {
    const sinceDate = new Date(); sinceDate.setDate(sinceDate.getDate() - periodDays);
    const sinceStr = sinceDate.toISOString().slice(0, 10);
    const today = new Date().toISOString().slice(0, 10);
    const totalRooms = db.prepare(`SELECT COUNT(*) as cnt FROM rooms WHERE is_active=1`).get().cnt;
    const occupiedToday = db.prepare(`SELECT COUNT(DISTINCT room_id) as cnt FROM reservations WHERE status='confirmed' AND date(check_in_date)<=date(?) AND date(check_out_date)>date(?)`).get(today, today).cnt;
    const revenueRow = db.prepare(`SELECT COALESCE(SUM(deposit_amount),0) as deposits_collected, COALESCE(SUM(total_price),0) as total_booked_value, COUNT(*) as nb_reservations FROM reservations WHERE status='confirmed' AND date(created_at)>=date(?)`).get(sinceStr);
    const pendingPayments = db.prepare(`SELECT COUNT(*) as cnt, COALESCE(SUM(deposit_amount),0) as total_pending FROM reservations WHERE status='pending_payment'`).get();
    const byRoomType = db.prepare(`SELECT rt.name, COUNT(*) as nb_reservations, COALESCE(SUM(res.total_price),0) as revenue FROM reservations res JOIN room_types rt ON res.room_type_id=rt.id WHERE res.status='confirmed' AND date(res.created_at)>=date(?) GROUP BY rt.id ORDER BY revenue DESC`).all(sinceStr);
    const upcoming = db.prepare(`SELECT res.check_in_date, res.check_out_date, res.guest_name, res.guest_phone, rt.name as room_type_name, rm.room_number FROM reservations res JOIN room_types rt ON res.room_type_id=rt.id JOIN rooms rm ON res.room_id=rm.id WHERE res.status='confirmed' AND (date(res.check_in_date) BETWEEN date(?) AND date(?,'+'||7||' days') OR date(res.check_out_date) BETWEEN date(?) AND date(?,'+'||7||' days')) ORDER BY res.check_in_date ASC`).all(today, today, today, today);
    const cancellations = db.prepare(`SELECT COUNT(*) as cnt, COALESCE(SUM(total_price),0) as lost_value FROM reservations WHERE status='cancelled' AND date(cancelled_at)>=date(?)`).get(sinceStr);
    return { period_days: periodDays, occupancy: { total_rooms: totalRooms, occupied_today: occupiedToday, occupancy_rate: totalRooms > 0 ? Math.round((occupiedToday/totalRooms)*1000)/10 : 0 }, revenue: { deposits_collected: revenueRow.deposits_collected, total_booked_value: revenueRow.total_booked_value, nb_confirmed_reservations: revenueRow.nb_reservations }, pending_payments: { count: pendingPayments.cnt, total_amount_pending: pendingPayments.total_pending }, by_room_type: byRoomType, upcoming_arrivals_departures: upcoming, cancellations: { count: cancellations.cnt, lost_value: cancellations.lost_value } };
  } finally { db.close(); }
}

module.exports = { getAvailability, createReservation, confirmDeposit, cancelReservation, getReservation, findReservationsByPhone, listRoomTypes, calculateStayPrice, getRoomsBoard, getBusinessStats, getDb };
