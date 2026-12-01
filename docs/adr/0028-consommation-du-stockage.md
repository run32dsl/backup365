# ADR 0028 : consommation du stockage et date estimée de saturation

Statut : **proposé** (issue #659)

## Contexte

Sur un NAS, la première panne est le disque plein. L'administrateur doit voir la place occupée par
les sauvegardes, son évolution et le jour où le disque sera plein, et être prévenu avant. La
console ne connaît pas la taille du disque : l'administrateur la renseigne.

## Décision

- **Source de la mesure** : `getStorageUsage({ breakdown: 'owner' })` du SDK 7.3.0 (déjà figé),
  qui liste le bucket (S3 seulement, jamais Graph). On retient `storedBytes` (versions courantes,
  anciennes et envois inachevés : ce que le disque porte réellement), par charge et par
  propriétaire. Un recensement interrompu est repris (`continuationToken`, 20 appels au plus) ;
  s'il reste incomplet, rien n'est enregistré et la mesure est retentée une heure plus tard.
- **Une mesure par jour (UTC)**, dans `storage.sqlite` (dossier de données) : total, octets par
  service (Messagerie, OneDrive, SharePoint, Autres données) et par identifiant de plan.
  Conservée 91 jours. Aucun nom de boîte, de site ni de personne. Le service de mesure vérifie
  toutes les heures si le jour a sa mesure ; il ne tourne pas en démo, dont les mesures découlent
  des exécutions semées : une par jour depuis la première, la taille source de chaque copie (#724).
- **Par plan** : une source (boîte, site) couverte par plusieurs plans compte pour le premier ;
  ce qu'aucun plan ne couvre, et un plan supprimé, vont à « Autres données ». Le total des plans
  égale donc celui des services. Chaque plan a sa ligne, dans l'ordre de Plans de protection ; un
  plan absent de la dernière mesure (créé depuis) est « non mesuré », hors du total (#700).
  Tant que les mesures ne remontent pas à 30 jours, la variation part de la première mesure et
  la colonne s'intitule « Depuis le 27/11 » (`changeSince` de `GET /api/storage`) ; un plan
  absent de la mesure de départ part de 0. « — » reste réservé à un plan non mesuré (#726).
- **Calcul** (`packages/core/src/storage-usage.ts`, partagé par la page, l'accueil et le
  rapport) : croissance = pente des moindres carrés sur les mesures datées, 7 mesures au moins ;
  dates estimées toujours sur les 30 derniers jours : reste à remplir ÷ croissance par jour,
  arrondi au jour supérieur. Stable ou en baisse : aucune date ; au-delà de 2 ans : « Dans plus
  de 2 ans ». Mesure de plus de 2 jours : avertissement.
- **Capacité et seuil** (`PUT /api/storage/settings`, administrateurs) : capacité en octets ou
  `null`, seuil entier de 50 à 95 % (80 par défaut). Chaque changement est inscrit au journal
  (`settings.update`, ressource `storage`, cible `before=<octets|none>/<seuil>;after=…`) avant
  d'être appliqué.
- **Routes** : `GET /api/storage` (administrateurs ; 403 et `access.denied` sinon) ;
  `GET /api/storage/alert` (tout rôle connecté) : le niveau (`warning` au seuil, `full` à 100 %)
  et, pour un administrateur seulement, le pourcentage et la date estimée. Aucune lecture de
  contenu : pas de motif demandé, pas d'entrée au journal pour une consultation.
- **Alertes** : sur l'accueil (sous le titre ; un stockage bloqué la remplace), une ligne
  « Stockage » dans le rapport par mail (`⚠` au seuil) et l'événement `storage.threshold` du
  webhook de supervision (`0028-webhook-de-supervision.md`), envoyé une fois quand le stockage
  passe le seuil. La destination est celle de Réglages › Supervision : la page Stockage n'a aucun
  réglage de destination. Aucune dépendance ajoutée ; graphique en SVG écrit à la main.

## Conséquences

- La première mesure arrive dans l'heure qui suit le démarrage, puis une par jour ; la date
  estimée n'apparaît qu'après 7 mesures.
- La mesure liste tout le bucket une fois par jour : quelques requêtes S3 de plus, comme le
  recensement des sites (ADR 0006).
- Le webhook ne repart qu'après un retour sous le seuil. Un stockage déjà au seuil quand le
  webhook est activé n'envoie rien, comme les autres événements (« rien d'antérieur »).
- L'aperçu du rapport dans Réglages ne montre pas encore la ligne « Stockage » ; le mail l'a.
