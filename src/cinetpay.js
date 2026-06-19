// src/cinetpay.js
// Intégration CinetPay pour le paiement de l'acompte (30%) sur réservation
// Documentation officielle : https://docs.cinetpay.com

const fetch = require('node-fetch');

const CINETPAY_API_URL = 'https://api-checkout.cinetpay.com/v2/payment';
const CINETPAY_CHECK_URL = 'https://api-checkout.cinetpay.com/v2/payment/check';

const API_KEY = process.env.CINETPAY_API_KEY;
const SITE_ID = process.env.CINETPAY_SITE_ID;
const NOTIFY_URL = process.env.CINETPAY_NOTIFY_URL; // ex: https://votre-app.up.railway.app/api/payments/webhook
const RETURN_URL = process.env.CINETPAY_RETURN_URL; // ex: https://votre-app.up.railway.app/payment-success

/**
 * Initie un paiement CinetPay pour l'acompte d'une réservation.
 * Retourne un lien de paiement à envoyer au client (ex: via WhatsApp).
 */
async function initiatePayment({ reservationId, amount, customerName, customerPhone, description }) {
  if (!API_KEY || !SITE_ID) {
    throw new Error('CinetPay non configuré : définissez CINETPAY_API_KEY et CINETPAY_SITE_ID dans les variables d\'environnement.');
  }

  const transactionId = `HPDOR-${reservationId.slice(0, 8)}-${Date.now()}`;

  const payload = {
    apikey: API_KEY,
    site_id: SITE_ID,
    transaction_id: transactionId,
    amount: amount,
    currency: 'XOF',
    description: description || `Acompte réservation Hôtel Palmier d'Or`,
    notify_url: NOTIFY_URL,
    return_url: RETURN_URL,
    channels: 'ALL', // Orange Money, MTN Money, Wave, Cartes bancaires
    customer_name: customerName,
    customer_phone_number: customerPhone,
    customer_country: 'CI'
  };

  const response = await fetch(CINETPAY_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  const data = await response.json();

  if (data.code !== '201') {
    throw new Error(`Erreur CinetPay: ${data.message || 'Échec de l\'initiation du paiement'}`);
  }

  return {
    transaction_id: transactionId,
    payment_url: data.data.payment_url,
    payment_token: data.data.payment_token
  };
}

/**
 * Vérifie le statut réel d'un paiement auprès de CinetPay (appelé après notification webhook).
 */
async function checkPaymentStatus(transactionId) {
  if (!API_KEY || !SITE_ID) {
    throw new Error('CinetPay non configuré.');
  }

  const response = await fetch(CINETPAY_CHECK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      apikey: API_KEY,
      site_id: SITE_ID,
      transaction_id: transactionId
    })
  });

  const data = await response.json();
  return data;
}

module.exports = { initiatePayment, checkPaymentStatus };
