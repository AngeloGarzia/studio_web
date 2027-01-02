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

# Synchronisation iCal (P3). Fermée aux propriétaires par défaut. À ouvrir seulement après un essai réel.
# ICAL_ENABLED=true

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

- **Activation** : fermée par défaut (seul `ICAL_ENABLED=true` exact ouvre). Sans elle, les propriétaires ne peuvent ni ajouter de flux, ni créer de lien d’export, ni synchroniser à la main ; l’admin garde l’accès pour l’essai réel. Ce n’est pas un coupe-circuit : la synchronisation périodique et l’export public continuent pour les flux déjà créés, et le propriétaire voit son existant en mode restreint — confirmer une libération, supprimer un flux, révoquer le lien restent possibles, y compris sur un logement archivé ou mensuel. L’admin voit en outre toutes les suspensions en cours et peut les résoudre, quel que soit le logement.
- **Export** : réservations confirmées et blocages manuels, sous le seul libellé « Indisponible ». Les blocages manuels sont exportés parce qu’une période fermée sur balaruc.fr (travaux, usage personnel) ne doit pas rester vendable ailleurs. Leur motif n’est jamais exporté. Les blocs importés ne sont pas réexportés, pour éviter les boucles entre plateformes : Airbnb et Booking doivent rester reliés directement entre eux.
- **Fraîcheur (P2)** : une synchronisation réussie vaut mise à jour du calendrier seulement si le flux contient des dates à venir et semble propre au logement. Un flux vide ne compte pas. Un flux est tenu pour celui d’un autre logement si la même annonce est importée ailleurs sur balaruc.fr ou s’il renvoie un identifiant exporté par un autre logement. Un flux étranger sans ces indices n’est pas détecté. La résolution d’une suspension — confirmation, même d’un instantané vide, ou suppression du flux suspendu — fait repartir le délai gelé, sauf si un autre flux du logement reste suspendu ; pour un flux d’un autre logement, seule la résolution par l’admin fait repartir P2.
- **Écho** : un événement générique qui couvre entièrement une plage locale est traité comme un écho ; seules les nuits en trop sont importées. Pour Booking, qui emploie le même libellé pour ses propres réservations, cette règle ne s’applique qu’avec un export actif. Une vraie double réservation Booking couvrant exactement un séjour local peut alors passer inaperçue. Après l’annulation d’une plage locale, son écho résiduel reste bloqué, mais sa disparition dans les 48 heures ne déclenche pas le garde-fou.
- **Garde-fou** : un flux illisible ou tronqué ne change rien. Dès la première synchronisation illisible, l’admin est alerté. La libération se mesure en nuits, sans tenir compte des UID, donc un raccourcissement compte aussi. Si toutes les nuits à venir disparaissent, ou au moins trois et plus de la moitié, la synchronisation est suspendue. La disparition est aussi mesurée en cumulé par rapport à une base de référence qui ne recule pas à chaque synchronisation acceptée : une érosion de quelques nuits à la fois finit donc par suspendre dès qu’elle dépasse la moitié de la base. La confirmation repart de l’instantané confirmé comme nouvelle base. L’alerte revient chaque semaine — y compris si le flux devient illisible entre-temps, sans le relire — et P2 est gelée pendant la suspension. La confirmation applique exactement l’instantané affiché, sans relire le flux ; l’affichage tronqué annonce le nombre total de périodes et de nuits.
- **Dates** : les instants UTC ou avec `TZID` sont ramenés au jour de Paris. Un événement couvre au plus 366 jours à venir. Les `RRULE` simples sont développées (400 occurrences au plus) ; pour les autres, seule la première occurrence est importée avec un avertissement.
- **URL d’import** : chiffrée en AES-256-GCM. Elle contient un jeton secret et le serveur doit pouvoir la relire, ce qui exclut un simple hachage. Le chiffrement protège contre une fuite de la base ou d’une sauvegarde. Les doublons sont détectés par empreinte HMAC. L’API ne renvoie jamais l’URL.

## Invitation client (D3)

- Un propriétaire ou gestionnaire qui saisit un client ne crée ni réservation ni compte : il envoie une invitation par e-mail (jeton hashé, 72 heures, usage unique, plafond de 3 envois par heure et par boîte canonique). La réponse est identique que le compte existe ou non, et aucune donnée du client n’est exposée avant son acceptation explicite.
- **Dates non bloquées pendant l’attente** : comme une demande PENDING (R7, seules les réservations confirmées bloquent). Si les dates sont prises entre-temps, l’acceptation est refusée sans rattachement et l’invitation reste en attente jusqu’à expiration.
- Refus ou expiration : aucun compte, aucune réservation, jeton inutilisable. L’admin, qui voit tout, garde la création directe.

## Garde-fous d’exploitation

- **Archivage** : une prolongation en attente n’empêche pas l’archivage, car seul le locataire peut y répondre. Son acceptation est refusée tant que le logement est archivé, tout comme un déplacement ou une prolongation vers le futur.
- **Rétablissement automatique** : sur un bien masqué pour impayé ou identité non vérifiée, la demande de publication et la validation de retrait sont refusées. Le paiement ou la vérification rend l’état d’origine exact. Le masquage de modération reste prioritaire.
- **Photos** : une ancienne photo qui ne peut pas être nettoyée (HEIC, AVIF, TIFF, fichier illisible) répond 404 et reste intacte dans le stockage. Le refus est mémorisé une heure par processus.
- **E-mails** : un compteur de relance n’avance qu’après confirmation pour tous les destinataires. Le chat envoie au plus un e-mail par conversation, destinataire et heure. Une quittance de réservation ou une contre-proposition identique n’est envoyée qu’une fois par heure. Au-delà de 2 000 e-mails en attente, les nouveaux sont refusés et une alerte apparaît dans les échecs.
- **Plafonds d’adresse** : calculés sur la boîte, sans `+tag` (et sans points pour Gmail). Ils ne sont consommés que si un e-mail est mis en file. Les comptes restent distincts.

