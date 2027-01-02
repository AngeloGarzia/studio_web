# Studio des Grenadiers (refonte)

Monorepo:

- `frontend/web`: React (Vite) — site public + espace client + admin
- `backend/api`: Node.js (Express) — API + auth + calendrier + messagerie + portfolio

## Démarrer en local

### 1) Pré-requis

- Node.js 20+
- Postgres 15+

### 2) Variables d’environnement

Créer `backend/api/.env` (exemple):

```env
NODE_ENV=development
PORT=4000
APP_ORIGIN=http://localhost:5173
TRUST_PROXY=0

DATABASE_URL=postgresql://postgres:postgres@localhost:5432/studio_grenadiers?schema=public
JWT_SECRET=change_me
# Clé des e-mails en file et des URL iCal (32 caractères minimum). À défaut, dérivée de JWT_SECRET.
# À fixer avant le premier déploiement : la changer rend ces données illisibles.
# DATA_ENCRYPTION_KEY=

# Abonnement annuel (T7). Sans ces deux valeurs, les relances d’impayé restent suspendues.
# SUBSCRIPTION_AMOUNT_CENTS=
# SUBSCRIPTION_PAYMENT_METHOD=

ADMIN_EMAIL=admin@local.dev
ADMIN_PASSWORD=ChangeMe123!

# SMTP Brevo (optionnel — sans host/user/password, les mails sont désactivés)
MAIL_HOST=smtp-relay.brevo.com
# En local : 587. Sur Render (souvent bloqué en 587) : préférer 2525.
MAIL_PORT=587
MAIL_USERNAME=
MAIL_PASSWORD=
MAIL_SENDER=noreply@ton-domaine.fr
MAIL_FROM_NAME=Studio des Grenadiers
# MAIL_ADMIN_TO=admin@ton-domaine.fr

# S3 (optionnel pour commencer)
S3_REGION=eu-west-3
S3_BUCKET=your-bucket
S3_ACCESS_KEY_ID=
S3_SECRET_ACCESS_KEY=
S3_PUBLIC_BASE_URL=
```

### 3) Installer + lancer

```bash
npm install
npm run dev:api
npm run dev:web
```

API: `http://localhost:4000`
Web: `http://localhost:5173`

## Production (Render — front / back séparés)

### API (Web Service)

- Root Directory : racine du monorepo
- Build : `npm install --include=dev && npm run build:api`
- Start : `npm run start:api` (applique `prisma migrate deploy` puis démarre Node)
- Variables : `DATABASE_URL`, `JWT_SECRET`, `APP_ORIGIN` (= URL(s) du front, séparées par des virgules ; ex. `https://balaruc.fr,https://www.balaruc.fr`), `TRUST_PROXY` (nombre de proxys devant l’API ; sur Render, vérifier la valeur comme ci-dessous), `ADMIN_*`, `MAIL_*` (sur Render : `MAIL_PORT=2525` + mêmes identifiants Brevo qu’en local), `S3_*`, `NODE_ENV=production`
- `TRUST_PROXY` sur Render : commencer par `3` (Cloudflare + load balancer + saut interne). Journaliser `req.ip`, rejouer la requête avec `X-Forwarded-For: 1.2.3.4`. Si l’IP journalisée devient `1.2.3.4`, baisser la valeur. Si elle reste ton IP publique, c’est bon. Trop bas : tous les visiteurs partagent le quota. Un proxy ajouté (Cloudflare orange, nginx) change le nombre de sauts.

### Front (Static Site)

- Root Directory : racine du monorepo
- Build : `npm install --include=dev && npm run build:web`
- Publish directory : `frontend/web/dist`
- Variable de **build** : `VITE_API_URL=https://<ton-api>.onrender.com` (origine de l’API, sans slash final, sans `/api`)
- Rewrite SPA (obligatoire) : dans le dashboard Render du Static Site → **Redirects/Rewrites** → Source `/*`, Destination `/index.html`, Action **Rewrite**. Sans ça, `/connexion` et `/choisir-mot-de-passe` renvoient 404.

Le build injecte une Content-Security-Policy. `VITE_STORAGE_ORIGIN` (optionnel, ex. `https://<compte>.r2.cloudflarestorage.com`) restreint les dépôts directs à ce stockage. Ajouter aussi dans Render → Headers : `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`.

En local, ne pas définir `VITE_API_URL` : le proxy Vite vers le port 4000 reste utilisé.

## Synchronisation iCal (P3)

- **Export** : réservations confirmées et blocages manuels, sous le seul libellé « Indisponible ». Les blocages manuels sont exportés parce qu’une période fermée sur balaruc.fr (travaux, usage personnel) ne doit pas rester vendable ailleurs. Leur motif n’est jamais exporté. Les blocs importés ne sont pas réexportés, pour éviter les boucles entre plateformes : Airbnb et Booking doivent rester reliés directement entre eux.
- **Fraîcheur (P2)** : chaque synchronisation réussie vaut mise à jour du calendrier.
- **Écho** : un événement générique qui couvre entièrement une plage locale est traité comme un écho ; seules les nuits en trop sont importées. Pour Booking, qui emploie le même libellé pour ses propres réservations, cette règle ne s’applique qu’avec un export actif. Une vraie double réservation Booking couvrant exactement un séjour local peut alors passer inaperçue.
- **Garde-fou** : un flux illisible ou tronqué ne change rien. Si tous les blocs à venir disparaissent, ou au moins trois et plus de la moitié, la synchronisation est suspendue jusqu’à confirmation. Dans les deux cas, propriétaires et admin reçoivent une alerte.
- **Dates** : les instants UTC ou avec `TZID` sont ramenés au jour de Paris. Un événement couvre au plus 366 jours à venir. Les `RRULE` simples sont développées (400 occurrences au plus) ; pour les autres, seule la première occurrence est importée avec un avertissement.
- **URL d’import** : chiffrée en AES-256-GCM. Elle contient un jeton secret et le serveur doit pouvoir la relire, ce qui exclut un simple hachage. Le chiffrement protège contre une fuite de la base ou d’une sauvegarde. Les doublons sont détectés par empreinte HMAC. L’API ne renvoie jamais l’URL.

