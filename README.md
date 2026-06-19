# 🏨 Système de réservation — Hôtel Palmier d'Or

Système complet de gestion hôtelière en temps réel : disponibilité des chambres, création de réservations, et paiement de l'acompte via **CinetPay** (Orange Money, MTN Money, Wave, cartes bancaires).

Conçu pour être appelé par votre agent WhatsApp via **n8n**.

---

## 1. Contenu du système

- **120 chambres réparties en 5 catégories** (Standard, Supérieure, Deluxe Lagune, Junior Suite, Suite Présidentielle) — fidèle au PDF de l'hôtel
- Base de données SQLite (légère, aucun service externe payant nécessaire)
- API REST sécurisée par clé API
- Calcul automatique du prix selon la saison (haute/basse) et le nombre de nuits
- Acompte de 30% calculé automatiquement
- Intégration CinetPay pour encaisser l'acompte
- Webhook qui confirme automatiquement la réservation dès que le paiement est reçu

---

## 2. Répartition des chambres (modifiable)

| Catégorie | Nombre | Tarif basse saison | Tarif haute saison |
|---|---|---|---|
| Standard | 50 | 75 000 FCFA | 95 000 FCFA |
| Supérieure | 35 | 110 000 FCFA | 140 000 FCFA |
| Deluxe Lagune | 22 | 175 000 FCFA | 220 000 FCFA |
| Junior Suite | 10 | 250 000 FCFA | 320 000 FCFA |
| Suite Présidentielle | 3 | 750 000 FCFA | 750 000 FCFA |
| **Total** | **120** | | |

⚠️ **Cette répartition est une estimation réaliste** que j'ai construite à partir de vos 120 chambres totales. Si la répartition réelle est différente, dites-le-moi et je corrige `src/initDb.js` (section `distribution`).

Les périodes de haute saison sont définies dans `src/initDb.js` (section `seasons`) — à ajuster selon votre calendrier réel.

---

## 3. Déploiement sur Railway

### Étape 1 — Créer un compte CinetPay
1. Allez sur [cinetpay.com](https://cinetpay.com) → "Devenir partenaire" / créer un compte marchand
2. Une fois validé, récupérez dans votre tableau de bord : **API Key** et **Site ID**

### Étape 2 — Déployer sur Railway
1. Créez un nouveau projet Railway
2. Connectez-le à ce code (upload du dossier ou via GitHub)
3. Railway détecte automatiquement Node.js et installera les dépendances (`npm install`)
4. Le `Procfile` se charge d'initialiser la base de données au déploiement, puis de lancer le serveur

### Étape 3 — Variables d'environnement (sur Railway)
Allez dans **Variables** de votre service Railway et ajoutez :

| Variable | Valeur |
|---|---|
| `SYSTEM_API_KEY` | Une clé secrète forte que vous inventez (ex: générée avec un mot de passe aléatoire de 32 caractères) |
| `CINETPAY_API_KEY` | Votre clé API CinetPay |
| `CINETPAY_SITE_ID` | Votre Site ID CinetPay |
| `CINETPAY_NOTIFY_URL` | `https://VOTRE-APP.up.railway.app/api/payments/webhook` |
| `CINETPAY_RETURN_URL` | `https://VOTRE-APP.up.railway.app/payment-success` |

> Remplacez `VOTRE-APP` par le nom réel généré par Railway une fois le service déployé une première fois.

### Étape 4 — Vérifier que ça fonctionne
Ouvrez `https://VOTRE-APP.up.railway.app/` dans un navigateur — vous devez voir :
```json
{"status":"ok","service":"Hôtel Palmier d'Or - Système de réservation", ...}
```

---

## 4. Connecter n8n à ce système

Dans n8n, utilisez un nœud **HTTP Request** pour chaque action. Toutes les requêtes (sauf le webhook) doivent inclure ce header :

```
x-api-key: VOTRE_SYSTEM_API_KEY
```

### a) Vérifier la disponibilité

```
GET https://VOTRE-APP.up.railway.app/api/availability?check_in=2026-07-10&check_out=2026-07-15&guests=2
```

Réponse :
```json
{
  "check_in": "2026-07-10",
  "check_out": "2026-07-15",
  "results": [
    {
      "room_type_id": "deluxe_lagune",
      "name": "Chambre Deluxe Lagune",
      "available_rooms": 14,
      "is_available": true,
      "nights": 5,
      "total_price": 875000,
      "deposit_required": 262500
    }
  ]
}
```

### b) Créer une réservation (avec lien de paiement immédiat)

```
POST https://VOTRE-APP.up.railway.app/api/reservations
Content-Type: application/json

{
  "room_type_id": "deluxe_lagune",
  "guest_name": "Jean Kouassi",
  "guest_phone": "+225 07 12 34 56 78",
  "check_in": "2026-07-10",
  "check_out": "2026-07-15",
  "num_guests": 2,
  "generate_payment_link": true
}
```

Réponse : un `payment_url` que votre agent WhatsApp envoie directement au client pour payer l'acompte.

### c) Consulter une réservation

```
GET https://VOTRE-APP.up.railway.app/api/reservations/{reservation_id}
```

### d) Retrouver les réservations d'un client par téléphone

```
GET https://VOTRE-APP.up.railway.app/api/reservations?phone=+225 07 12 34 56 78
```

### e) Annuler une réservation

```
POST https://VOTRE-APP.up.railway.app/api/reservations/{reservation_id}/cancel
Content-Type: application/json

{ "reason": "Demande du client" }
```

---

## 5. Logique de confirmation automatique

1. L'agent crée une réservation → statut `pending_payment`
2. Le client reçoit le lien CinetPay et paie l'acompte (30%)
3. CinetPay notifie automatiquement votre serveur (`webhook`)
4. Le serveur vérifie le paiement et passe la réservation en statut `confirmed`
5. La chambre devient "occupée" dans le calcul de disponibilité dès que le statut est `pending_payment` ou `confirmed` — donc personne d'autre ne peut la réserver entre-temps

---

## 6. Important — Ce que je n'ai pas pu tester moi-même

Je n'ai pas d'accès réseau dans mon environnement de travail, donc :
- Je n'ai pas pu exécuter `npm install` ni lancer le serveur ici
- Le code a été écrit avec soin et suit les conventions standard de CinetPay/Express, mais **testez-le en environnement réel après déploiement** avant de le brancher sur de vrais clients
- Faites un premier test avec un petit montant ou en mode sandbox CinetPay si disponible

---

## 7. Prochaine étape

Une fois déployé, donnez-moi l'URL Railway et confirmez que `GET /` répond correctement — je vous aiderai à configurer les nœuds n8n exacts pour que votre agent WhatsApp utilise ce système.
