# ADR 0009 : plans de protection par objectifs

Statut : **proposé** (issue #60, première étape de #49)

L'issue demandait « ADR 0008 », mais ce numéro est déjà pris par les comptes locaux et sessions :
cet ADR prend le suivant, 0009.

## Contexte

L'utilisateur ne veut pas régler des planifications : il veut un objectif (« je peux perdre au
plus 4 h de mails ») et la console s'en occupe. Cet ADR fixe le modèle et les calculs purs ; le
planificateur, l'API et l'écran viennent dans les issues suivantes de #49. Une seule configuration
de tenant par console.

## Décision

### Modèle

- Base distincte `plans.sqlite` (migrations `PLAN_MIGRATIONS`) : les plans et leur historique ne se
  reconstruisent pas depuis le catalogue.
- `plans` : nom (unique, sans tenir compte de la casse), périmètre `all` ou `selection`, RPO en
  heures (4, 12 ou 24 ; 24 par défaut), RTO cible indicatif (heures, facultatif, jamais mesuré ni
  garanti), durée de conservation en jours, justification RGPD **obligatoire**. `plan_items` porte
  la sélection. Les contraintes sont aussi dans la base (`CHECK`), pas seulement dans le code.
- `plan_runs` : plan, élément, début, fin, statut (`running`, `success`, `failed`), durée, erreur.
  L'erreur est un code ou un message technique de 200 caractères au plus : jamais un contenu de
  mail, un objet, un expéditeur ni un secret.
- Validation côté serveur par `parseProtectionPlanInput` (`packages/core`) ; ses messages ne
  reprennent pas la valeur reçue.

### Fréquence

- Intervalle = RPO / 2 : 120, 360 ou 720 minutes. Ainsi, un échec isolé laisse encore une
  seconde tentative avant l'échéance du RPO. Depuis #298, les plans à RPO de 24 h font exception :
  leurs passages suivent la fenêtre de nuit de l'ADR 0017, et les deux alinéas suivants ne les
  concernent plus.
- Créneaux = `décalage + k × intervalle` depuis l'époque Unix (UTC), à la minute. Le décalage est
  `FNV-1a(identifiant du plan) mod intervalle` : déterministe, identique d'un appel et d'un
  redémarrage à l'autre, sans état, et il étale les plans au lieu de les lancer tous à minuit.
- `nextRunAt(plan, après)` renvoie le premier créneau strictement postérieur.

### Conformité

- Conforme : la dernière exécution réussie a fini depuis **moins** que le RPO.
- Sinon « en échec » si l'exécution la plus récente a échoué, « en retard » dans les autres cas, y
  compris sans aucune exécution (rien n'est protégé tant qu'une première sauvegarde n'a pas réussi).
- Une exécution en cours ne rend pas conforme.

### Reprise après redémarrage

Rien n'est tenu en mémoire : le prochain créneau se déduit de l'horloge et de l'identifiant du
plan, l'état se déduit de `plan_runs`. Au démarrage, le planificateur (issue suivante) passe
en `failed` (erreur `interrupted`) les exécutions restées `running`, puis lance **une seule**
exécution par plan dont le dernier créneau n'a pas d'exécution, sans rattraper chaque créneau
manqué.

### API `/api/plans` (issue #61)

Réservée aux administrateurs : sans session 401, rôle autre qu'administrateur 403, base des plans
ou journal d'audit indisponible 503. Les écritures exigent le jeton CSRF comme le reste de l'API.

| Route                   | Effet                                                     | Réponses           |
| ----------------------- | --------------------------------------------------------- | ------------------ |
| `GET /api/plans`        | `{ items }` : les plans, triés par nom                    | 200                |
| `POST /api/plans`       | crée un plan (corps = `ProtectionPlanInput`)              | 201, 400, 409      |
| `PUT /api/plans/:id`    | remplace le plan en entier (mêmes règles que la création) | 200, 400, 404, 409 |
| `DELETE /api/plans/:id` | supprime le plan, sa sélection et son historique (motif)  | 204, 400, 404      |

- Un plan : `id` (UUID), `name`, `scope`, `selection`, `rpoHours`, `rtoHours`, `retentionDays`,
  `gdprJustification`, `createdAt`.
- 400 : `{ error: 'invalid_plan', message, errors }`, `errors` listant chaque règle violée (RPO hors
  de 4, 12, 24 ; justification absente ; périmètre ou sélection incohérents ; etc.), sans reprendre
  la valeur reçue. 409 : `plan_name_taken` (nom déjà pris, casse ignorée).
- Audit : `plan.create`, `plan.update`, `plan.delete` (ressource `plan`, cible = identifiant du
  plan). Le motif ne porte que des codes (`scope:all,rpo:4`, `changed:rpoHours,name`), jamais le nom
  ni la justification. Exception : `plan.delete` porte le motif saisi (obligatoire, 200 caractères
  au plus, sinon 400 `reason_required`), comme `plan.run`.
- La suppression d'un plan emporte son historique d'exécutions (cascade) ; la purge n'est donc pas
  rejouable : la boîte de suppression le dit (« Suppression définitive »), rappelle le plan,
  demande un motif et ne promet aucune conservation des sauvegardes déjà faites (issue #377).

### Planificateur, historique et lancement manuel (issue #62)

- `PlanScheduler` (`apps/server`) démarre avec le serveur (hook `onReady`) : une minuterie de 30 s,
  l'état en base. L'`Executeur` est injecté ; `executeurSimule` réussit aussitôt (mode démo seulement
  depuis l'issue #63, voir plus bas). Les éléments d'un plan sont sa sélection, ou toutes les boîtes du catalogue
  si le périmètre est `all`.
- À chaque passage, pour chaque plan et chaque élément : si aucune exécution (quel qu'en soit le
  statut) n'a débuté depuis le dernier créneau, une exécution est lancée. Un échec n'est donc pas
  relancé avant le créneau suivant. Les éléments passent l'un après l'autre, et les décalages des
  plans étalent le reste.
- Au démarrage, les exécutions restées `running` passent en `failed` (erreur `interrupted`) ; le
  dernier créneau compte alors comme déjà tenté pour cet élément, la suivante est au créneau suivant.
- Jamais deux exécutions à la fois sur un élément, tous plans confondus : index unique partiel
  `plan_runs (item_id) WHERE status = 'running'` (migration 2), valable aussi entre processus.
- `error` ne reçoit que le `code` ou le nom de l'erreur de l'exécuteur, jamais son message. Les
  journaux du planificateur ne portent que des identifiants de plan, d'élément et d'exécution, et des codes.

| Route                     | Effet                                                                             | Réponses                |
| ------------------------- | --------------------------------------------------------------------------------- | ----------------------- |
| `GET /api/plans/:id/runs` | `{ items }` : 200 exécutions au plus, de la plus récente à la plus ancienne       | 200, 404                |
| `POST /api/plans/:id/run` | lance tous les éléments du plan ; corps `{ reason }` obligatoire (200 caractères) | 202, 400, 404, 409, 503 |

- Mêmes règles d'accès que les autres routes des plans (administrateur ; 401, 403, 503).
- `202 { started, skipped }` : les exécutions sont ouvertes avant la réponse et se poursuivent en
  arrière-plan ; `skipped` compte les éléments déjà en cours. 409 `run_in_progress` si tous le
  sont, `no_items` si le plan ne couvre rien ; 400 `reason_required` sans motif. Si une autre
  sauvegarde est en cours, le lancement est mis en file : `202 { started: 0, skipped: 0, queued:
true }` (ADR 0017).
- Audit : `plan.run` (ressource `plan`, cible = identifiant du plan, motif = le motif saisi), consigné
  avant le lancement. Le motif est du texte libre : il ne doit pas contenir de contenu de mail.

### Exécution réelle via le SDK (issue #63)

- `AtlasExecuteur` (`apps/server/src/atlas-executeur.ts`) implémente `Executeur`. Il utilise une
  **seconde instance du SDK**, avec les identifiants Graph réels ; l'instance du catalogue reste
  en lecture seule, avec ses valeurs factices (ADR 0002). Elle est libérée à l'arrêt.
- Un élément du plan est un propriétaire (boîte) ou un site SharePoint déjà connu du catalogue :
  un site → `sharepoint.backup` ; sinon `outlook.backup` puis `onedrive.backup`, les deux tentées
  même si la première échoue (la première erreur est relancée).
- Première exécution complète, suivantes incrémentales : c'est le choix du SDK, `forceFull` n'est
  jamais passé. Une exécution interrompue (`interrupted`) ou dont le résumé signale des erreurs
  (`backup_errors`) est un échec ; sinon `error` reçoit le code d'erreur du SDK, jamais son message.
  `sharepoint.backup` rend un résultat par site, racine en tête : une liste vide est un échec
  (`no_result`), pas un succès. Un OneDrive ou un site sans contenu (`noSnapshotReason:
'no_content'` dans le résumé du SDK) n'est pas distingué : l'exécution est notée en succès alors
  qu'aucun point de restauration n'existe. C'est un choix du PO (2026-11-16) : un succès, car il n'y
  avait rien à protéger, et le noter en échec ferait échouer chaque utilisateur sans fichier
  OneDrive. Choix réversible. Le motif est désormais enregistré (issue #80) : `plan_runs` a une
  colonne `no_snapshot_reason` (`no_content` ou vide, migration 4), exposée par
  `GET /api/plans/:id/runs` et par `lastRun` de `GET /api/plans`. Le statut reste `success` ; un
  site est `no_content` si tous ses résultats le sont. Pour un propriétaire (boîte + OneDrive), la
  messagerie ne rend pas de motif et compte comme ayant un point de restauration : l'exécution
  n'est `no_content` que si chaque charge l'est. `compliance.lastRestorePointAt` de
  `GET /api/plans` est la fin de la dernière réussite qui a créé un point, lue par le magasin sur
  tout l'historique ; ce champ est propre à cette route, le type `Compliance` du core (partagé
  avec le tableau de bord) ne change pas. `lastSuccessAt` (qui fonde la conformité) compte
  toujours une réussite vide. L’écran des plans écrit « Rien copié, <date> » dans la colonne « Dernière
  exécution » (jamais « Réussie », issue #369) et, si aucune réussite n’a créé de point, la
  pastille neutre « En attente » avec une note qui dépend du périmètre et des services (issues #289, #532) : l’élément
  choisi est nommé (« Rien à sauvegarder dans <boîte> : vérifiez que cette boîte existe et
  contient des mails. »), « toute l’organisation » renvoie à la connexion Microsoft 365 et à ses
  autorisations. Rien n’a été copié, l’état ne doit pas
  être vert.
  Le tableau de bord, fondé sur `compliance.state`, n’est pas modifié par cette issue.
- Identifiants : `BACKUP365_M365_CLIENT_ID` et `BACKUP365_M365_CLIENT_SECRET` (variante
  `_FILE`). Un seul des deux : démarrage refusé, l'erreur nomme la variable. Aucun : « sauvegarde
  non configurée » ; hors démo, aucun planificateur n'est créé, donc aucune exécution ni ligne de
  `plan_runs`. `GET /api/plans/execution` (administrateur) répond `{ configured: true, retention: 'not_enforced' }`
  ou `{ configured: false, label: 'sauvegarde non configurée', retention: 'not_enforced' }` ; `POST /api/plans/:id/run` répond
  503 `backup_not_configured`. Le mode démo garde l'exécuteur simulé.
- Statut, début, fin et durée de chaque exécution sont ceux de `plan_runs` (issue #62).
- **Limite** : avec le périmètre `all`, les éléments viennent du catalogue (boîtes déjà
  sauvegardées) ; une première sauvegarde d'un propriétaire inconnu du catalogue passe par une
  sélection. La découverte des boîtes du tenant (`outlook.listAvailableMailboxes`) n'est pas faite.
  De même, un site SharePoint jamais sauvegardé (ou absent du cache du catalogue) est traité comme
  une boîte et l'exécution échoue avec un code du SDK.
- **Conservation non appliquée** : le SDK 6.2.0 n'a pas de purge par âge (seulement
  `deleteSnapshot` à l'unité, et `objectLockRequest` qui protège contre la suppression sans
  jamais supprimer). La durée du plan reste saisie, avec sa justification RGPD, car c'est un
  objectif fixé par l'utilisateur ; elle n'est jamais présentée comme appliquée (l'API d'exécution
  expose `retention: 'not_enforced'`). Rien n'est supprimé. Le choix entre purge via
  `deleteSnapshot`, Object Lock, les deux ou rien est reporté dans #79 (critère de #63 reporté par
  décision PO du 2026-11-16).

### Conservation : simulation, sans suppression (issue #79)

- **Décision.** Le PM a d'abord retenu l'option D (2026-11-16 : rien n'est appliqué, la console
  affiche « Conservation : non appliquée pour l'instant »). Le PM délégué l'a complétée le
  2026-11-25 : étape 1, une **simulation** de ce qui dépasse la durée de chaque plan, avec le
  volume, sans rien supprimer. Les deux décisions vont ensemble : rien n'est purgé ni verrouillé,
  `retention` reste `not_enforced` partout. L'étape 2 (purge réelle, désactivée par défaut,
  motif, respect du verrouillage d'objets, trace dans l'audit) fera l'objet d'une issue séparée.
- **Calcul** (`retentionExcess`, `packages/core`) : un instantané dépasse la durée s'il a été créé
  strictement avant `maintenant − durée`. Pour chaque plan : nombre d'instantanés, nombre
  d'éléments (boîtes, sites) concernés, somme de leurs tailles, plus ancienne date. Les éléments
  sont ceux du plan (sélection, ou catalogue pour `all`), pour les seules charges du plan. Un
  élément commun à plusieurs plans compte dans chacun, avec la durée de chacun. Un élément connu
  comme site du catalogue n'est lu que pour SharePoint, les autres que pour la messagerie et
  OneDrive : un site jamais sauvegardé, absent du catalogue, est traité comme une boîte (même
  limite que l'exécuteur). Les contacts et l'agenda (ADR 0020, 0021) ne sont pas comptés : le
  catalogue ne liste pas encore leurs instantanés.
- **Volume** : `totalSizeBytes` du manifeste de chaque instantané (SDK 7.2.0), remonté par le
  catalogue dans `Snapshot.sizeBytes`. C'est une taille logique, pas l'espace que libérerait une
  suppression (compression, déduplication). Le SDK décrit chaque manifeste comme le delta d'un
  passage : la somme ne compte donc pas deux fois les mêmes données, mais ce volume ne serait
  libéré qu'avec la chaîne entière (voir la limite ci-dessous). Une taille absente compte
  pour 0.
- **API** : `GET /api/plans/retention` (administrateur ; 401, 403 consigné, 503
  `plans_unavailable` ou `catalog_unavailable`) répond `{ retention: 'not_enforced',
simulation: true, computedAt, items }`, chaque élément portant `planId`, `retentionDays`,
  `cutoff`, `snapshots`, `items`, `bytes`, `oldestAt`. Avant toute sauvegarde (bucket absent),
  tout vaut zéro. Lecture de métadonnées (dates, tailles) : hors journal d'audit, comme les autres
  listes du catalogue (ADR 0002).
- **Écran** : sous la liste des plans, l'administrateur voit « Conservation (simulation) », qui
  dit que rien n'est supprimé, puis une ligne par plan (« Durée 90 jours : 1 point de restauration
  (1 élément) antérieur au 28/08/2026, 1,9 Go. »). L'aide du champ de durée et le récapitulatif
  de l'assistant ne promettent plus de suppression. Depuis l'issue #698, la section s'intitule
  « Conservation » et ne liste que les plans du tableau. Un plan sans point de restauration y
  affiche « Aucune sauvegarde à conserver. » (charte, « Section Conservation »).
- **Limite pour l'étape 2** : en 7.2.0, `deleteSnapshot` refuse un instantané qui n'est pas le
  plus récent de son propriétaire (`SnapshotNotNewestError`, `ATLAS_SNAPSHOT_NOT_NEWEST`) : un
  manifeste ne porte que les changements de son passage, les suivants s'appuient sur lui. Une
  purge par âge des instantanés anciens n'est donc pas possible avec le SDK actuel ; seules la
  suppression de toutes les données d'un propriétaire (`deleteMailboxData`, `deleteOwnerData`,
  `deleteSiteData`) ou celle du dernier instantané le sont. L'étape 2 devra partir de ce constat.

### Historique des exécutions, page « Activités » (issue #258)

- Migration 6 : `plan_runs` gagne `items_saved` et `source_bytes`, vides (`NULL`) si le moteur ne
  les fournit pas, pour un échec et pour les exécutions antérieures. L'exécuteur additionne les
  éléments copiés (`summary.stored` pour la messagerie, `summary.filesStored` pour OneDrive et
  SharePoint) et la taille des données protégées (`totalSizeBytes` du manifeste ou de
  l'instantané). Le SDK ne donne pas la taille stockée par exécution : elle n'est pas affichée.
  Une exécution en échec n'enregistre aucun volume, même si une charge a déjà été copiée.
- `GET /api/runs?planId=&result=` : les 20 dernières exécutions, tous plans ou un seul, de la plus
  récente à la plus ancienne. `result` vaut `success`, `failed`, `interrupted` (un échec dont le
  code est `interrupted`) ou `running`. Chaque ligne porte le nom du plan et, en cas d'échec,
  `failureCause` (liste fermée), jamais le code brut. Ouverte à l'opérateur, en lecture seule,
  comme `GET /api/plans` ; ce sont des métadonnées, hors journal d'audit (ADR 0002).
  `limit` (entier de 1 à 20, 20 par défaut) réduit la liste. Chaque ligne est le résultat d'une
  source : l'interface les regroupe en exécutions (issue #571), même plan, chaque source une
  fois, et même début (lancement manuel) ou début à moins de 60 s de la fin de la source
  précédente (passage du planificateur). Une exécution est « En échec » si une source a échoué ;
  sa ligne donne le nombre de sources (« 5 boîtes ») et d'éléments copiés. Une réussite sans
  élément copié dit « aucun nouveau » (carte mobile : « aucun nouvel élément »), une réussite
  sans taille « non mesurée » (omise sur mobile) ; un échec laisse ces deux cellules vides, sa
  cause suffit (issue #640). Le
  dernier groupe d'une liste pleine, peut-être coupé, n'est pas affiché. L'accueil lit 20 lignes
  et en montre les 5 dernières exécutions dans « Derniers événements », avec les colonnes et
  les cartes d'Activités › Sauvegardes (issues #475, #571, #636), sans toucher au journal.
- Écran `#/activites` (Activités › Sauvegardes) : une ligne par exécution, filtres par plan et
  par résultat, cause et marche à suivre en français dans la ligne. Le lien « Historique » de la liste des plans ouvre
  `#/activites?plan=<id>`.

### Sécurité des identifiants

Les identifiants Graph et les secrets viennent des variables d'environnement ou de fichiers montés
(ADR 0001, 0007). Ils ne sont ni dans `plans.sqlite`, ni dans les journaux, ni dans `error`.
Les journaux ne contiennent aucun contenu de mail.

## Conséquences

- Aucune dépendance nouvelle.
- Changer le RPO d'un plan recalcule son décalage (il dépend de l'intervalle) : ses créneaux changent.
- Un plan nouveau est « en retard » jusqu'à sa première réussite ; l'écran devra le formuler
  (« pas encore sauvegardé »).
- Les durées de conservation sont stockées ici et simulées (issue #79) ; leur application (purge)
  relève d'une autre issue.
