// src/server.js
// API REST du système hôtelier - Hôtel Palmier d'Or
// Conçue pour être appelée par n8n (agent WhatsApp)

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const hotelService = require('./hotelService');
const cinetpay = require('./cinetpay');

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.SYSTEM_API_KEY; // clé que n8n devra envoyer dans le header
const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'change-moi'; // mot de passe d'accès au tableau de bord patron

// ============================================
// MIDDLEWARE : authentification simple par clé API
// (n8n doit envoyer le header: x-api-key: VOTRE_CLE)
// ============================================
function requireApiKey(req, res, next) {
  if (!API_KEY) {
    // Si aucune clé n'est configurée côté serveur, on bloque par sécurité
    return res.status(500).json({ error: 'SYSTEM_API_KEY non configurée côté serveur.' });
  }
  const provided = req.header('x-api-key');
  if (provided !== API_KEY) {
    return res.status(401).json({ error: 'Clé API invalide ou manquante.' });
  }
  next();
}

// Le webhook CinetPay ne doit PAS être protégé par notre clé API (CinetPay ne la connaît pas)
// Toutes les autres routes /api/* le sont.

// ============================================
// ROUTE DE SANTÉ (pour vérifier que le service tourne)
// ============================================
app.get('/', (req, res) => {
  res.json({ status: 'ok', service: 'Hôtel Palmier d\'Or - Système de réservation', time: new Date().toISOString() });
});

// ============================================
// GET /api/room-types
// Liste tous les types de chambres (catalogue statique, sans dates)
// ============================================
app.get('/api/room-types', requireApiKey, (req, res) => {
  try {
    const types = hotelService.listRoomTypes();
    res.json({ room_types: types });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// GET /api/availability?check_in=2026-07-10&check_out=2026-07-15&room_type=standard&guests=2
// Vérifie la disponibilité en temps réel pour une période donnée
// ============================================
app.get('/api/availability', requireApiKey, (req, res) => {
  try {
    const { check_in, check_out, room_type, guests } = req.query;
    if (!check_in || !check_out) {
      return res.status(400).json({ error: 'Les paramètres check_in et check_out sont requis (format YYYY-MM-DD).' });
    }
    const result = hotelService.getAvailability(
      check_in,
      check_out,
      room_type || null,
      guests ? parseInt(guests, 10) : null
    );
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ============================================
// POST /api/reservations
// Crée une réservation (statut initial: pending_payment)
// Body: { room_type_id, guest_name, guest_phone, guest_email, check_in, check_out, num_guests, special_requests }
// ============================================
app.post('/api/reservations', requireApiKey, async (req, res) => {
  try {
    const { room_type_id, guest_name, guest_phone, guest_email, check_in, check_out, num_guests, special_requests, generate_payment_link } = req.body;

    if (!room_type_id || !guest_name || !guest_phone || !check_in || !check_out) {
      return res.status(400).json({
        error: 'Champs requis manquants : room_type_id, guest_name, guest_phone, check_in, check_out.'
      });
    }

    const reservation = hotelService.createReservation({
      roomTypeId: room_type_id,
      guestName: guest_name,
      guestPhone: guest_phone,
      guestEmail: guest_email,
      checkIn: check_in,
      checkOut: check_out,
      numGuests: num_guests,
      specialRequests: special_requests,
      source: 'whatsapp'
    });

    // Optionnel : générer directement le lien de paiement CinetPay
    if (generate_payment_link) {
      try {
        const payment = await cinetpay.initiatePayment({
          reservationId: reservation.reservation_id,
          amount: reservation.deposit_amount,
          customerName: guest_name,
          customerPhone: guest_phone,
          description: `Acompte 30% - ${reservation.room_type} - ${check_in} au ${check_out}`
        });
        reservation.payment_url = payment.payment_url;
        reservation.payment_transaction_id = payment.transaction_id;
      } catch (payErr) {
        reservation.payment_link_error = payErr.message;
      }
    }

    res.status(201).json(reservation);
  } catch (err) {
    if (err.message === 'AUCUNE_CHAMBRE_DISPONIBLE') {
      return res.status(409).json({ error: 'Aucune chambre de ce type n\'est disponible sur ces dates.' });
    }
    res.status(400).json({ error: err.message });
  }
});

// ============================================
// POST /api/reservations/:id/payment-link
// Génère (ou régénère) un lien de paiement CinetPay pour l'acompte
// ============================================
app.post('/api/reservations/:id/payment-link', requireApiKey, async (req, res) => {
  try {
    const reservation = hotelService.getReservation(req.params.id);
    if (!reservation) return res.status(404).json({ error: 'Réservation introuvable.' });
    if (reservation.status !== 'pending_payment') {
      return res.status(400).json({ error: `Cette réservation est déjà au statut: ${reservation.status}` });
    }

    const payment = await cinetpay.initiatePayment({
      reservationId: reservation.id,
      amount: reservation.deposit_amount,
      customerName: reservation.guest_name,
      customerPhone: reservation.guest_phone,
      description: `Acompte 30% - ${reservation.room_type_name} - ${reservation.check_in_date} au ${reservation.check_out_date}`
    });

    res.json({
      reservation_id: reservation.id,
      payment_url: payment.payment_url,
      transaction_id: payment.transaction_id,
      deposit_amount: reservation.deposit_amount
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// POST /api/payments/webhook
// Webhook appelé par CinetPay après un paiement (PAS protégé par x-api-key)
// ============================================
app.post('/api/payments/webhook', express.urlencoded({ extended: true }), async (req, res) => {
  try {
    const transactionId = req.body.cpm_trans_id || req.body.transaction_id;
    if (!transactionId) {
      console.error('Webhook CinetPay reçu sans transaction_id', req.body);
      return res.status(400).send('Missing transaction_id');
    }

    const statusCheck = await cinetpay.checkPaymentStatus(transactionId);

    if (statusCheck.code === '00' && statusCheck.data && statusCheck.data.status === 'ACCEPTED') {
      // Retrouver la réservation à partir du transaction_id (format: HPDOR-<8 premiers chars id>-timestamp)
      const reservationIdPrefix = transactionId.split('-')[1];
      const db = hotelService.getDb();
      const reservation = db.prepare(`SELECT * FROM reservations WHERE id LIKE ?`).get(`${reservationIdPrefix}%`);
      db.close();

      if (reservation) {
        hotelService.confirmDeposit(reservation.id, transactionId, statusCheck.data.amount);
        console.log(`✅ Paiement confirmé pour réservation ${reservation.id}`);
      } else {
        console.error(`Réservation introuvable pour transaction ${transactionId}`);
      }
    }

    res.status(200).send('OK');
  } catch (err) {
    console.error('Erreur traitement webhook CinetPay:', err.message);
    res.status(500).send('Erreur serveur');
  }
});

// ============================================
// GET /api/reservations/:id
// Consulter une réservation précise
// ============================================
app.get('/api/reservations/:id', requireApiKey, (req, res) => {
  try {
    const reservation = hotelService.getReservation(req.params.id);
    if (!reservation) return res.status(404).json({ error: 'Réservation introuvable.' });
    res.json(reservation);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// GET /api/reservations?phone=+225xxxxxxxxxx
// Retrouver les réservations d'un client par téléphone
// ============================================
app.get('/api/reservations', requireApiKey, (req, res) => {
  try {
    const { phone } = req.query;
    if (!phone) return res.status(400).json({ error: 'Le paramètre phone est requis.' });
    const reservations = hotelService.findReservationsByPhone(phone);
    res.json({ reservations });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// POST /api/reservations/:id/cancel
// Annuler une réservation
// Body: { reason }
// ============================================
app.post('/api/reservations/:id/cancel', requireApiKey, (req, res) => {
  try {
    const result = hotelService.cancelReservation(req.params.id, req.body.reason);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ============================================
// MIDDLEWARE dashboard : authentification par mot de passe simple
// (utilisé par l'interface web, pas par n8n)
// Le mot de passe est envoyé soit en query ?password=xxx soit en header x-dashboard-password
// ============================================
function requireDashboardPassword(req, res, next) {
  const provided = req.query.password || req.header('x-dashboard-password');
  if (provided !== DASHBOARD_PASSWORD) {
    return res.status(401).json({ error: 'Mot de passe du tableau de bord invalide.' });
  }
  next();
}

// Servir les fichiers statiques (logo, etc.)
app.use('/public', express.static(path.join(__dirname, '..', 'public')));

// ============================================
// Page du tableau de bord (HTML servi directement)
// ============================================
app.get('/dashboard', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'dashboard.html'));
});

// ============================================
// GET /api/dashboard/board?date=2026-06-19&password=xxx
// État en temps réel de toutes les chambres (pour le tableau de bord visuel)
// ============================================
app.get('/api/dashboard/board', requireDashboardPassword, (req, res) => {
  try {
    const board = hotelService.getRoomsBoard(req.query.date || null);
    res.json(board);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// GET /api/dashboard/stats?days=30&password=xxx
// Statistiques business pour le patron (occupation, revenus, à venir...)
// ============================================
app.get('/api/dashboard/stats', requireDashboardPassword, (req, res) => {
  try {
    const days = req.query.days ? parseInt(req.query.days, 10) : 30;
    const stats = hotelService.getBusinessStats(days);
    res.json(stats);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// GET /api/dashboard/room-types?password=xxx
// Liste des types de chambres (pour le formulaire de création de réservation du dashboard)
// ============================================
app.get('/api/dashboard/room-types', requireDashboardPassword, (req, res) => {
  try {
    res.json({ room_types: hotelService.listRoomTypes() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// POST /api/dashboard/reservations?password=xxx
// Créer une réservation directement depuis le tableau de bord (avec lien de paiement)
// ============================================
app.post('/api/dashboard/reservations', requireDashboardPassword, async (req, res) => {
  try {
    const { room_type_id, guest_name, guest_phone, guest_email, check_in, check_out, num_guests, special_requests, generate_payment_link } = req.body;

    if (!room_type_id || !guest_name || !guest_phone || !check_in || !check_out) {
      return res.status(400).json({
        error: 'Champs requis manquants : room_type_id, guest_name, guest_phone, check_in, check_out.'
      });
    }

    const reservation = hotelService.createReservation({
      roomTypeId: room_type_id,
      guestName: guest_name,
      guestPhone: guest_phone,
      guestEmail: guest_email,
      checkIn: check_in,
      checkOut: check_out,
      numGuests: num_guests,
      specialRequests: special_requests,
      source: 'dashboard'
    });

    if (generate_payment_link) {
      try {
        const payment = await cinetpay.initiatePayment({
          reservationId: reservation.reservation_id,
          amount: reservation.deposit_amount,
          customerName: guest_name,
          customerPhone: guest_phone,
          description: `Acompte 30% - ${reservation.room_type} - ${check_in} au ${check_out}`
        });
        reservation.payment_url = payment.payment_url;
        reservation.payment_transaction_id = payment.transaction_id;
      } catch (payErr) {
        reservation.payment_link_error = payErr.message;
      }
    }

    res.status(201).json(reservation);
  } catch (err) {
    if (err.message === 'AUCUNE_CHAMBRE_DISPONIBLE') {
      return res.status(409).json({ error: 'Aucune chambre de ce type n\'est disponible sur ces dates.' });
    }
    res.status(400).json({ error: err.message });
  }
});

// ============================================
// POST /api/dashboard/reservations/:id/cancel?password=xxx
// Annuler une réservation depuis le tableau de bord
// ============================================
app.post('/api/dashboard/reservations/:id/cancel', requireDashboardPassword, (req, res) => {
  try {
    const result = hotelService.cancelReservation(req.params.id, req.body.reason || 'Annulé depuis le tableau de bord');
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ============================================
// POST /api/dashboard/reservations/:id/confirm-manual?password=xxx
// Confirmer manuellement une réservation (ex: paiement reçu en espèces à la réception)
// ============================================
app.post('/api/dashboard/reservations/:id/confirm-manual', requireDashboardPassword, (req, res) => {
  try {
    const reservation = hotelService.getReservation(req.params.id);
    if (!reservation) return res.status(404).json({ error: 'Réservation introuvable.' });
    const result = hotelService.confirmDeposit(reservation.id, 'MANUEL-RECEPTION', reservation.deposit_amount);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ============================================
// Démarrage du serveur
// ============================================
app.listen(PORT, () => {
  console.log(`🏨 Système hôtelier Hôtel Palmier d'Or démarré sur le port ${PORT}`);
  if (!API_KEY) {
    console.warn('⚠️  ATTENTION: SYSTEM_API_KEY n\'est pas définie. Toutes les routes /api/* renverront une erreur 500.');
  }
});

module.exports = app;
