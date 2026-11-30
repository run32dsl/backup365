# ADR 0026 : recherche de mails dans toutes les boîtes, avec motif et audit

Statut : **proposé** (issue #649)

## Contexte

Un DPO doit pouvoir répondre à une demande d'accès : retrouver tout ce qui concerne une
personne. Le PM a découpé cette recherche en plusieurs pas (2026-11-30). Le premier est une
route serveur, pour les mails seulement. L'écran, les fichiers OneDrive et SharePoint et
l'export zip viendront dans d'autres issues.

La recherche livrée (`GET /api/search`, ADR 0003 et 0005) cherche l'expéditeur **et** le
destinataire. Elle ne filtre pas l'objet seul. Elle ne consigne jamais les termes cherchés.

## Décision

- Le port `SearchIndex` reçoit deux filtres :
  - `party` : une adresse ou un nom, cherché comme expéditeur **ou** destinataire. Ses mots se
    suivent dans le même champ ; le dernier peut être un début de mot. FTS5 :
    `{sender recipients} : "mot1 mot2"*`.
  - `subject` : des mots cherchés dans l'objet seul.
- Les tests de contrat du port couvrent ces deux filtres.
- `POST /api/search/all-mailboxes` cherche dans toutes les boîtes indexées. Elle est
  **réservée aux administrateurs** : pour un autre rôle, elle répond 403 et consigne
  `access.denied`. Le corps contient `reason`, `address`, `subject`, `after`, `before`, `limit`
  et `offset`. Le motif et les critères sont dans le corps, jamais dans l'adresse.
- Le **motif est exigé à chaque page**, avec les mêmes règles que pour l'export EML : de 3 à
  120 caractères, sans caractère de contrôle. Sans motif valide, la route répond 400, sans
  chercher ni consigner.
- **Une entrée d'audit par page servie**, même à zéro résultat. Elle contient :
  - l'action `list.view` et la ressource `mail.search.all` ;
  - le motif (`reason`) ;
  - les critères (`target`), au format `address=…;subject=…;after=…;before=…` avec des valeurs
    encodées (`*` sans critère) ;
  - le nombre **total** de résultats (`count`).
- L'entrée est inscrite avant la réponse. Si l'inscription échoue, rien n'est renvoyé.
- **Écart voulu avec l'ADR 0003** : ici, les critères sont consignés. Le PM l'a demandé, pour
  qu'on puisse savoir qui a cherché quoi, et pourquoi. L'objet et le contenu des mails trouvés
  ne sont jamais consignés.

## Conséquences

- Les critères sont des données personnelles, gardées dans un journal qu'on ne peut pas purger.
  Leur durée de conservation suit celle du journal, **à fixer dans le registre RGPD** (ADR 0005).
- Le journal à l'écran n'a pas encore de libellé pour `mail.search.all` : l'écran viendra au
  pas suivant.
- Les destinataires ne sont pas dans le manifeste des sauvegardes réelles (ADR 0003). Pour ces
  mails, une adresse n'est donc trouvée que comme expéditeur.
- `GET /api/audit` est ouvert à tous les rôles : un opérateur lit donc les critères d'une
  recherche du DPO. Faut-il les masquer pour lui ? La question est posée au PM.
- Les destinataires d'un mail sont indexés bout à bout : une adresse saisie peut, rarement,
  correspondre à la fin d'une adresse suivie du début de la suivante.
- Une recherche sans aucun critère renvoie tous les mails, comme `GET /api/search`.
- Pas de dédoublonnage entre sauvegardes au-delà de celui de l'index (un message par boîte).
