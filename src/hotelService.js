// src/hotelService.js
// Logique métier du système hôtelier : disponibilité, tarification, réservations

const Database = require('better-sqlite3');
const { v4: uuidv4 } = require('uuid');
const { DB_PATH } = require('./initDb');

function getDb() {
  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  return db;
}

// ============================================
// Utilitaires de dates
// ============================================
function parseDate(str) {
  // Attendu : "YYYY-MM-DD"
  const d = new Date(str + 'T00:00:00Z');
  if (isNaN(d.getTime())) throw new Error(`Date invalide: ${str}`);
  return d;
}

function nightsBetween(checkIn, checkOut) {
  const a = parseDate(checkIn);
  const b = parseDate(checkOut);
  const diffMs = b.getTime() - a.getTime();
  const nights = Math.round(diffMs / (1000 * 60 * 60 * 24));
  if (nights <= 0) throw new Error('La date de départ doit être après la date d\'arrivée.');
  return nights;
}

// ============================================
// Déterminer si une nuit donnée est en haute saison
// ============================================
function isHighSeason(db, dateStr) {
  const season = db.prepare(`
    SELECT * FROM seasons
    WHERE date(?) >= date(start_date) AND date(?) <= date(end_date)
    AND season_type = 'high'
    LIMIT 1
  `).get(dateStr, dateStr);
  return !!season;
}

// Calcule le prix total d'un séjour en tenant compte du chevauchement haute/basse saison nuit par nuit
function calculateStayPrice(db, roomType, checkIn, checkOut) {
  const nights = nightsBetween(checkIn, checkOut);
  let total = 0;
  let current = parseDate(checkIn);

  for (let i = 0; i < nights; i++) {
    const dateStr = current.toISOString().slice(0, 10);
    const high = isHighSeason(db, dateStr);
    total += high ? roomType.price_high_season : roomType.price_low_season;
    current.setUTCDate(current.getUTCDate() + 1);
  }

  return { totalPrice: total, nights };
}

// ============================================
// DISPONIBILITÉ
// Une chambre est indisponible si elle a une réservation 'confirmed' ou 'pending_payment'
// qui chevauche les dates demandées.
// Chevauchement : (start1 < end2) AND (end1 > start2)
// ============================================
function getAvailability(checkIn, checkOut, roomTypeId = null, numGuests = null) {
  const db = getDb();
  try {
    nightsBetween(checkIn, checkOut); // valide les dates

    let roomTypesQuery = `SELECT * FROM room_types`;
    const params = [];
    if (roomTypeId) {
      roomTypesQuery += ` WHERE id = ?`;
      params.push(roomTypeId);
    }
    const roomTypes = db.prepare(roomTypesQuery).all(...params);

    const results = [];

    for (const rt of roomTypes) {
      if (numGuests && rt.capacity_max < numGuests) continue;

      // Total de chambres actives de ce type
      const totalRooms = db.prepare(`
        SELECT COUNT(*) as cnt FROM rooms WHERE room_type_id = ? AND is_active = 1
      `).get(rt.id).cnt;

      // Chambres occupées sur la période (réservations actives qui chevauchent)
      const occupiedRooms = db.prepare(`
        SELECT COUNT(DISTINCT room_id) as cnt
        FROM reservations
        WHERE room_type_id = ?
        AND status IN ('confirmed', 'pending_payment')
        AND date(check_in_date) < date(?)
        AND date(check_out_date) > date(?)
      `).get(rt.id, checkOut, checkIn).cnt;

      const availableCount = totalRooms - occupiedRooms;
      const { totalPrice, nights } = calculateStayPrice(db, rt, checkIn, checkOut);

      results.push({
        room_type_id: rt.id,
        name: rt.name,
        description: rt.description,
        surface_m2: rt.surface_m2,
        capacity_min: rt.capacity_min,
        capacity_max: rt.capacity_max,
        bed_type: rt.bed_type,
        view_type: rt.view_type,
        amenities: rt.amenities,
        total_rooms: totalRooms,
        available_rooms: Math.max(0, availableCount),
        is_available: availableCount > 0,
        nights: nights,
        price_per_night_low_season: rt.price_low_season,
        price_per_night_high_season: rt.price_high_season,
        total_price: totalPrice,
        deposit_required: Math.round(totalPrice * 0.30)
      });
    }

    return { check_in: checkIn, check_out: checkOut, results };
  } finally {
    db.close();
  }
}

// ============================================
// Trouver une chambre physique disponible pour un type donné sur la période
// ============================================
function findAvailableRoom(db, roomTypeId, checkIn, checkOut) {
  const room = db.prepare(`
    SELECT r.* FROM rooms r
    WHERE r.room_type_id = ?
    AND r.is_active = 1
    AND r.id NOT IN (
      SELECT room_id FROM reservations
      WHERE status IN ('confirmed', 'pending_payment')
      AND date(check_in_date) < date(?)
      AND date(check_out_date) > date(?)
    )
    LIMIT 1
  `).get(roomTypeId, checkOut, checkIn);
  return room;
}

// ============================================
// CRÉER UNE RÉSERVATION (statut initial: pending_payment)
// ============================================
function createReservation({ roomTypeId, guestName, guestPhone, guestEmail, checkIn, checkOut, numGuests, specialRequests, source }) {
  const db = getDb();
  try {
    const roomType = db.prepare(`SELECT * FROM room_types WHERE id = ?`).get(roomTypeId);
    if (!roomType) {
      throw new Error(`Type de chambre inconnu: ${roomTypeId}`);
    }
    if (numGuests && roomType.capacity_max < numGuests) {
      throw new Error(`Cette chambre accueille au maximum ${roomType.capacity_max} personnes.`);
    }

    const room = findAvailableRoom(db, roomTypeId, checkIn, checkOut);
    if (!room) {
      throw new Error('AUCUNE_CHAMBRE_DISPONIBLE');
    }

    const { totalPrice, nights } = calculateStayPrice(db, roomType, checkIn, checkOut);
    const depositAmount = Math.round(totalPrice * 0.30);

    const reservationId = uuidv4();
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO reservations
      (id, room_id, room_type_id, guest_name, guest_phone, guest_email,
       check_in_date, check_out_date, num_guests, total_price, deposit_amount,
       deposit_paid, status, special_requests, source, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'pending_payment', ?, ?, ?, ?)
    `).run(
      reservationId, room.id, roomTypeId, guestName, guestPhone, guestEmail || null,
      checkIn, checkOut, numGuests || 1, totalPrice, depositAmount,
      specialRequests || null, source || 'whatsapp', now, now
    );

    return {
      reservation_id: reservationId,
      room_number: room.room_number,
      room_type: roomType.name,
      check_in: checkIn,
      check_out: checkOut,
      nights: nights,
      num_guests: numGuests || 1,
      total_price: totalPrice,
      deposit_amount: depositAmount,
      status: 'pending_payment',
      message: `Réservation créée. Un acompte de ${depositAmount.toLocaleString('fr-FR')} FCFA (30%) est requis pour confirmer.`
    };
  } finally {
    db.close();
  }
}

// ============================================
// CONFIRMER LE PAIEMENT D'UNE RÉSERVATION (appelé après webhook CinetPay)
// ============================================
function confirmDeposit(reservationId, paymentRef, amountPaid) {
  const db = getDb();
  try {
    const reservation = db.prepare(`SELECT * FROM reservations WHERE id = ?`).get(reservationId);
    if (!reservation) throw new Error('Réservation introuvable.');

    if (amountPaid < reservation.deposit_amount) {
      throw new Error(`Montant insuffisant. Acompte requis: ${reservation.deposit_amount} FCFA, reçu: ${amountPaid} FCFA.`);
    }

    const now = new Date().toISOString();
    db.prepare(`
      UPDATE reservations
      SET deposit_paid = 1, deposit_payment_ref = ?, status = 'confirmed', updated_at = ?
      WHERE id = ?
    `).run(paymentRef, now, reservationId);

    return { reservation_id: reservationId, status: 'confirmed' };
  } finally {
    db.close();
  }
}

// ============================================
// ANNULER UNE RÉSERVATION
// ============================================
function cancelReservation(reservationId, reason) {
  const db = getDb();
  try {
    const reservation = db.prepare(`SELECT * FROM reservations WHERE id = ?`).get(reservationId);
    if (!reservation) throw new Error('Réservation introuvable.');
    if (reservation.status === 'cancelled') throw new Error('Cette réservation est déjà annulée.');

    const now = new Date().toISOString();
    db.prepare(`
      UPDATE reservations
      SET status = 'cancelled', cancelled_at = ?, updated_at = ?, special_requests = COALESCE(special_requests, '') || ?
      WHERE id = ?
    `).run(now, now, reason ? ` [Annulation: ${reason}]` : '', reservationId);

    return { reservation_id: reservationId, status: 'cancelled' };
  } finally {
    db.close();
  }
}

// ============================================
// RÉCUPÉRER UNE RÉSERVATION (par ID ou par téléphone)
// ============================================
function getReservation(reservationId) {
  const db = getDb();
  try {
    const r = db.prepare(`
      SELECT res.*, rt.name as room_type_name, rm.room_number
      FROM reservations res
      JOIN room_types rt ON res.room_type_id = rt.id
      JOIN rooms rm ON res.room_id = rm.id
      WHERE res.id = ?
    `).get(reservationId);
    return r || null;
  } finally {
    db.close();
  }
}

function findReservationsByPhone(phone) {
  const db = getDb();
  try {
    return db.prepare(`
      SELECT res.*, rt.name as room_type_name, rm.room_number
      FROM reservations res
      JOIN room_types rt ON res.room_type_id = rt.id
      JOIN rooms rm ON res.room_id = rm.id
      WHERE res.guest_phone = ?
      ORDER BY res.created_at DESC
    `).all(phone);
  } finally {
    db.close();
  }
}

// ============================================
// LISTER TOUS LES TYPES DE CHAMBRES (catalogue, sans dates)
// ============================================
function listRoomTypes() {
  const db = getDb();
  try {
    return db.prepare(`SELECT * FROM room_types`).all();
  } finally {
    db.close();
  }
}

// ============================================
// DASHBOARD : état de toutes les chambres "aujourd'hui"
// Pour chaque chambre physique : libre / occupée / arrivée aujourd'hui / départ aujourd'hui
// ============================================
function getRoomsBoard(referenceDate) {
  const db = getDb();
  try {
    const today = referenceDate || new Date().toISOString().slice(0, 10);

    const rooms = db.prepare(`
      SELECT r.id, r.room_number, r.floor, r.is_pmr_adapted, rt.id as room_type_id, rt.name as room_type_name
      FROM rooms r
      JOIN room_types rt ON r.room_type_id = rt.id
      WHERE r.is_active = 1
      ORDER BY rt.id, r.room_number
    `).all();

    // Réservations actives qui concernent "aujourd'hui" ou le futur proche
    const activeReservations = db.prepare(`
      SELECT res.*, rt.name as room_type_name
      FROM reservations res
      JOIN room_types rt ON res.room_type_id = rt.id
      WHERE res.status IN ('confirmed', 'pending_payment')
      AND date(res.check_out_date) >= date(?)
    `).all(today);

    const resByRoom = {};
    for (const r of activeReservations) {
      if (!resByRoom[r.room_id]) resByRoom[r.room_id] = [];
      resByRoom[r.room_id].push(r);
    }

    const board = rooms.map(room => {
      const reservations = resByRoom[room.id] || [];
      const current = reservations.find(r => r.check_in_date <= today && r.check_out_date > today);
      const arrivingToday = reservations.find(r => r.check_in_date === today);
      const departingToday = reservations.find(r => r.check_out_date === today);

      let status = 'available';
      let activeReservation = null;

      if (current) {
        status = current.status === 'confirmed' ? 'occupied' : 'reserved_unpaid';
        activeReservation = current;
      } else if (arrivingToday) {
        status = arrivingToday.status === 'confirmed' ? 'arriving_today' : 'reserved_unpaid';
        activeReservation = arrivingToday;
      }

      return {
        room_id: room.id,
        room_number: room.room_number,
        floor: room.floor,
        is_pmr_adapted: !!room.is_pmr_adapted,
        room_type_id: room.room_type_id,
        room_type_name: room.room_type_name,
        status,
        departing_today: !!departingToday,
        reservation: activeReservation ? {
          id: activeReservation.id,
          guest_name: activeReservation.guest_name,
          guest_phone: activeReservation.guest_phone,
          check_in_date: activeReservation.check_in_date,
          check_out_date: activeReservation.check_out_date,
          status: activeReservation.status,
          total_price: activeReservation.total_price,
          deposit_amount: activeReservation.deposit_amount,
          deposit_paid: !!activeReservation.deposit_paid
        } : null
      };
    });

    const summary = {
      total: board.length,
      available: board.filter(r => r.status === 'available').length,
      occupied: board.filter(r => r.status === 'occupied').length,
      reserved_unpaid: board.filter(r => r.status === 'reserved_unpaid').length,
      arriving_today: board.filter(r => r.status === 'arriving_today').length,
      departing_today: board.filter(r => r.departing_today).length
    };

    return { date: today, summary, rooms: board };
  } finally {
    db.close();
  }
}

// ============================================
// STATISTIQUES BUSINESS pour le tableau de bord patron
// ============================================
function getBusinessStats(periodDays = 30) {
  const db = getDb();
  try {
    const sinceDate = new Date();
    sinceDate.setDate(sinceDate.getDate() - periodDays);
    const sinceStr = sinceDate.toISOString().slice(0, 10);
    const today = new Date().toISOString().slice(0, 10);

    const totalRooms = db.prepare(`SELECT COUNT(*) as cnt FROM rooms WHERE is_active = 1`).get().cnt;
    const occupiedToday = db.prepare(`
      SELECT COUNT(DISTINCT room_id) as cnt FROM reservations
      WHERE status = 'confirmed'
      AND date(check_in_date) <= date(?)
      AND date(check_out_date) > date(?)
    `).get(today, today).cnt;

    const revenueRow = db.prepare(`
      SELECT COALESCE(SUM(deposit_amount), 0) as deposits_collected,
             COALESCE(SUM(total_price), 0) as total_booked_value,
             COUNT(*) as nb_reservations
      FROM reservations
      WHERE status = 'confirmed'
      AND date(created_at) >= date(?)
    `).get(sinceStr);

    const pendingPayments = db.prepare(`
      SELECT COUNT(*) as cnt, COALESCE(SUM(deposit_amount), 0) as total_pending
      FROM reservations
      WHERE status = 'pending_payment'
    `).get();

    const byRoomType = db.prepare(`
      SELECT rt.name, COUNT(*) as nb_reservations, COALESCE(SUM(res.total_price), 0) as revenue
      FROM reservations res
      JOIN room_types rt ON res.room_type_id = rt.id
      WHERE res.status = 'confirmed'
      AND date(res.created_at) >= date(?)
      GROUP BY rt.id
      ORDER BY revenue DESC
    `).all(sinceStr);

    const upcoming = db.prepare(`
      SELECT res.check_in_date, res.check_out_date, res.guest_name, res.guest_phone, rt.name as room_type_name, rm.room_number
      FROM reservations res
      JOIN room_types rt ON res.room_type_id = rt.id
      JOIN rooms rm ON res.room_id = rm.id
      WHERE res.status = 'confirmed'
      AND (date(res.check_in_date) BETWEEN date(?) AND date(?, '+7 days')
        OR date(res.check_out_date) BETWEEN date(?) AND date(?, '+7 days'))
      ORDER BY res.check_in_date ASC
    `).all(today, today, today, today);

    const cancellations = db.prepare(`
      SELECT COUNT(*) as cnt, COALESCE(SUM(total_price), 0) as lost_value
      FROM reservations
      WHERE status = 'cancelled'
      AND date(cancelled_at) >= date(?)
    `).get(sinceStr);

    return {
      period_days: periodDays,
      occupancy: {
        total_rooms: totalRooms,
        occupied_today: occupiedToday,
        occupancy_rate: totalRooms > 0 ? Math.round((occupiedToday / totalRooms) * 1000) / 10 : 0
      },
      revenue: {
        deposits_collected: revenueRow.deposits_collected,
        total_booked_value: revenueRow.total_booked_value,
        nb_confirmed_reservations: revenueRow.nb_reservations
      },
      pending_payments: {
        count: pendingPayments.cnt,
        total_amount_pending: pendingPayments.total_pending
      },
      by_room_type: byRoomType,
      upcoming_arrivals_departures: upcoming,
      cancellations: {
        count: cancellations.cnt,
        lost_value: cancellations.lost_value
      }
    };
  } finally {
    db.close();
  }
}

module.exports = {
  getAvailability,
  createReservation,
  confirmDeposit,
  cancelReservation,
  getReservation,
  findReservationsByPhone,
  listRoomTypes,
  calculateStayPrice,
  getRoomsBoard,
  getBusinessStats,
  getDb
};
