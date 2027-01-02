/**
 * Requêtes findMany volontairement sans `take`, par fichier, avec leur justification.
 * Un test échoue si une nouvelle requête non bornée apparaît.
 */
export const UNBOUNDED_QUERIES: Record<string, { count: number; why: string }> = {
  "infra/socket.ts": { count: 1, why: "Droits d’un seul utilisateur : tronquer couperait l’accès à ses logements." },
  "middleware/establishment.ts": { count: 1, why: "Recherche du premier logement public conforme à L2, dont la normalisation est en JavaScript." },
  "modules/ancillaryFee/ancillaryFee.repository.ts": { count: 2, why: "Frais d’un seul logement : tronquer fausserait le prix." },
  "modules/booking/booking.repository.ts": { count: 3, why: "Clients, messages et propriétaires d’un seul logement ou d’une seule réservation, utilisés pour le contrôle de périmètre et la suppression." },
  "modules/booking/booking.service.ts": { count: 2, why: "Propriétaires à notifier et locataires à masquer d’un seul logement : tronquer exposerait des données." },
  "modules/calendar/calendar.repository.ts": { count: 4, why: "Disponibilités d’un logement sur une fenêtre de dates : tronquer masquerait une occupation." },
  "modules/chat/chat.repository.ts": { count: 1, why: "Conversations d’un seul logement (une par client)." },
  "modules/chat/chat.service.ts": { count: 1, why: "Locataires à masquer d’un seul logement : tronquer exposerait des données." },
  "modules/compliance/compliance.service.ts": { count: 8, why: "Purge C4 : toutes les lignes concernées doivent être traitées." },
  "modules/compliance/complianceJobs.ts": { count: 3, why: "Jobs de conformité : chaque demande en attente, logement publié et abonnement dû de l’année doit être traité." },
  "modules/establishment/establishment.repository.ts": { count: 14, why: "Catalogue et sitemap limités aux 12 communes L2, triés en JavaScript ; sélecteurs de logements et de propriétaires ; disponibilités, liens de propriété et contrôles P1 qui doivent être complets." },
  "modules/establishment/establishment.service.ts": { count: 2, why: "Abonnements d’une page de propriétaires et fichiers à supprimer avec un logement." },
  "modules/ical/ical.service.ts": { count: 4, why: "Réservations et blocages à venir, blocs et conflits d’un seul logement ou flux : tronquer manquerait un conflit." },
  "modules/portfolio/portfolio.repository.ts": { count: 5, why: "Médias d’un seul logement et maintenance de stockage réservée à l’admin." },
  "modules/pricing/pricing.repository.ts": { count: 2, why: "Tarifs et promotions d’un logement sur le séjour demandé : tronquer fausserait le prix." },
  "modules/stayPromo/stayPromo.repository.ts": { count: 3, why: "Promotions d’un seul logement, nécessaires au calcul et au contrôle des chevauchements." },
  "shared/catalogPricing.ts": { count: 3, why: "Disponibilités du catalogue sur le séjour cherché : tronquer annoncerait un prix faux." }
};
