# Règles métier — balaruc.fr (studio_web)

Document établi avec Alouer, domaine par domaine, à partir du 1er janvier 2027.
**Principe fondateur : mise en relation uniquement.** Même si le site annonce les prix, balaruc.fr ne perçoit jamais d’argent. Une fois locataire et propriétaire mis en relation, l’app se contente de rédiger le contrat de location ; tous les paiements se font directement entre locataire et propriétaire.

Cap général (31 décembre 2026) : la vitrine publique se concentre sur la location saisonnière meublée ; la location au mois est un outil de gestion en backoffice, jamais la vitrine.


## 1. Logements
- **L1. Publication contrôlée** : chaque logement est validé par Alouer (admin) avant publication publique. Aucun logement ne paraît dans le catalogue sans cette validation.
- **L2. Périmètre géographique** : Balaruc-les-Bains et les communes autour de l’étang de Thau, liste validée le 1er janvier 2027 : Balaruc-les-Bains, Balaruc-le-Vieux, Sète, Frontignan, Vic-la-Gardiole, Mireval, Gigean, Poussan, Loupian, Bouzigues, Mèze, Marseillan. Pas de logement hors de ce périmètre.
- **L3. Mensuel en rubrique séparée** : le catalogue principal ne contient que du meublé saisonnier. Un logement loué au mois peut paraître publiquement, mais uniquement dans une rubrique séparée et clairement distincte, jamais mélangé aux résultats saisonniers ni à la recherche par dates.
- **L4. Fiche minimale** : pour être validée, une fiche doit contenir au minimum des photos, un prix et une description. Le reste (capacité, équipements, calendrier) peut être complété après publication.
- **L5. Modifications libres** : après publication, le propriétaire modifie sa fiche librement, sans nouvelle validation. L’admin est prévenu de chaque modification.
- **L6. Numéro d’enregistrement** : le numéro d’enregistrement du meublé de tourisme en mairie est demandé au propriétaire, sans être bloquant pour la publication.
- **L7. Photos** : les photos sont celles du propriétaire, récentes, sans filigrane d’une autre plateforme.
- **L8. Capacité** : la capacité d’accueil est affichée sur la fiche. Un dépassement est possible avec l’accord du propriétaire.
- **L9. Règles du logement** : animaux, fumeur et fêtes sont réglés par chaque propriétaire sur sa fiche.
- **L10. Accessibilité** : l’accessibilité PMR est une donnée structurée de la fiche, filtrable dans la recherche.


## 2. Réservation saisonnière
- **R1. Demande sans compte** : un visiteur fait une demande de réservation sans créer de compte. Le compte client est créé à la confirmation de la réservation.
- **R2. Délai de réponse** : le propriétaire a 24 heures pour répondre à une demande. Relance avant l’échéance, puis la demande expire.
- **R3. Confirmation et contrat** : la réservation se conclut entre locataire et propriétaire. L’app rédige le contrat de location ; acompte, solde et caution sont payés directement au propriétaire, jamais via la plateforme.
- **R4. Contrat PDF** : l’app génère le contrat de location en PDF à la demande, sans jamais le stocker. Il est signé hors app, directement entre locataire et propriétaire ; une fois signé par les deux parties, chacun peut le télécharger, et l’app ne conserve pas ce document.
- **R5. Annulation** : chaque propriétaire fixe ses propres conditions d’annulation, affichées sur sa fiche logement.
- **R6. Durée minimale** : chaque propriétaire fixe la durée minimale de séjour de son logement.
- **R7. Pas de double réservation** : l’app bloque toute double réservation sur les mêmes dates pour un même logement.
- **R8. Non-présentation** : réglée entre les parties ; l’app ne prévoit pas de clause.
- **R9. Prolongation** : simple accord entre les parties ; le calendrier est mis à jour en conséquence.
- **R10. Arrivée et départ** : horaires fixés par le propriétaire et affichés sur la fiche. État des lieux et remise des clés entre les parties.

## 3. Tarification
- **T1. Affichage des prix** : prix par nuit ou par semaine sur le catalogue et la fiche. Le détail complet du séjour est présenté au moment de la demande.
- **T2. Frais annexes** : caution affichée sur la fiche en transparence totale (décision du 2 janvier 2027) ; ménage, draps et taxe de séjour détaillés au moment de la demande.
- **T3. Modèle économique** : gratuit pour les locataires. Abonnement pour les propriétaires, mais gratuit en 2027 uniquement. Montant et moyen de règlement 2028 décidés en décembre 2027, relances dormantes d'ici là (décision du 2 janvier 2027).
- **T4. Prix libres** : chaque propriétaire fixe ses prix et ses promos. La plateforme suggère des prix de marché à titre indicatif.
- **T5. Ajustement du prix** : à la demande, le propriétaire peut ajuster son prix. Le locataire accepte ou refuse la proposition.
- **T6. Caution** : montant libre par propriétaire ; le délai de restitution est écrit dans le contrat.
- **T7. Abonnement impayé** : relances par e-mail, puis logement masqué, sur le même principe que le calendrier (P2). Aucune relance sans montant ni moyen de règlement définis.

## 4. Propriétaires
- **P1. Identité vérifiée** : l’identité du propriétaire est vérifiée par l’admin avant la publication de son premier logement.
- **P2. Calendrier à jour obligatoire** : le propriétaire doit tenir son calendrier de disponibilité à jour ; un calendrier non modifié depuis 30 jours est considéré comme pas à jour et déclenche les relances (seuil validé le 1er janvier 2027). En cas de manquement : avertissement par e-mail, puis logement masqué après 3 relances espacées de 48 heures restées sans effet.
- **P3. Non-exclusivité** : le propriétaire est libre d’être aussi sur Airbnb, Booking ou ailleurs, à condition de synchroniser son calendrier. Synchronisation iCal ouverte aux propriétaires sans essai réel préalable, surveillance des premiers flux en production (décision du 2 janvier 2027).
- **P4. Plusieurs biens et SCI** : un propriétaire peut proposer plusieurs logements ; les SCI sont acceptées comme propriétaires.
- **P5. Co-propriétaires** : chaque co-propriétaire d’un bien peut répondre aux demandes et le gérer. La signature personnelle de chacun reste protégée : nul ne voit ni n’utilise celle d’un autre.
- **P6. Retrait d’un logement** : le retrait d’un logement publié est validé par l’admin.

## 5. Locataires et curistes
- **C1. Avis modérés** : les avis sont libres, mais modérés par l’admin avant publication. Le propriétaire peut répondre publiquement à un avis.
- **C2. Messagerie et coordonnées** : les échanges passent par la messagerie de l’app. Propriétaire et locataire ont ensuite le choix d’échanger leurs coordonnées directes.
- **C3. Signalement** : un locataire peut être signalé à l’admin, qui peut bloquer son compte.
- **C4. Données personnelles** : suppression du compte et des données sur demande ; aucun contrat n’est conservé par l’app (voir R4).

## 6. Gestion mensuelle (backoffice)
- **M1. Accès backoffice** : la gestion mensuelle (locataires, quittances) est réservée aux propriétaires, en backoffice. Elle n’apparaît pas dans la vitrine, hormis la rubrique séparée de la règle L3.
- **M2. Quittances** : la quittance est générée et envoyée par le propriétaire depuis l’app, jamais automatiquement.
- **M3. Bascule saisonnier / mensuel** : un bien peut basculer librement entre location saisonnière et location mensuelle.
- **M4. Régularisation des charges** : la régularisation annuelle des charges locatives est gérée dans l’app.

## 7. Rôles et droits
- **D1. Quatre rôles** : admin, gestionnaire, propriétaire, client.
- **D2. Périmètre du gestionnaire** : un gestionnaire ne voit et ne gère que les biens qu’on lui confie.
- **D3. Visibilité** : l’admin voit tout. Chaque autre rôle ne voit que ses propres biens et ses propres données. Un client n'est rattaché à une réservation créée par un propriétaire ou gestionnaire qu'après son acceptation explicite, sans révéler l'existence de son compte (décision du 2 janvier 2027).

## 8. Communication
- **E1. Vouvoiement partout** : site, e-mails et messages vouvoient l’utilisateur, clientèle curiste. (À corriger : le badge « Inscris ton logement » tutoie.)
- **E2. Notifications e-mail** : un e-mail à chaque événement important — demande, message, réponse, expiration.
- **E3. Langues** : les pages publiques du site sont en français et en anglais ; l’administration reste en français.

## 9. Plateforme et confiance
- **F1. Litiges** : balaruc.fr est une simple mise en relation. En cas de litige, locataire et propriétaire règlent leur différend entre eux ; la plateforme n’arbitre pas.
- **F2. Annonce suspecte** : en cas de fausse annonce ou de propriétaire suspect, l’admin contacte d’abord le propriétaire avant toute mesure.
- **F3. Assurance** : l’assurance du logement est l’affaire du propriétaire ; la plateforme ne la demande pas.
