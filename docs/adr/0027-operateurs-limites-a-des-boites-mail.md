# ADR 0027 : opérateurs limités à une liste de boîtes mail

Statut : **proposé** (issue #648)

## Contexte

Jusqu'ici, un opérateur voit toutes les boîtes sauvegardées. Le PM veut qu'un administrateur
puisse limiter un opérateur à certaines boîtes mail. Il a découpé le sujet (2026-11-30). Ce
premier pas couvre seulement les mails : recherche, lecture d'un mail et export EML. La
restauration, OneDrive et SharePoint viendront dans d'autres issues. Il n'y a pas de notion de
service ni de groupe.

## Décision

- **Stockage** : une colonne `mailbox_scope` dans `accounts.sqlite` (migration 4). Elle contient
  un tableau JSON d'identifiants de boîtes. `NULL` veut dire « aucune limite » : c'est le
  comportement d'avant, et la valeur de tous les comptes existants. Une valeur illisible donne
  une liste vide : un compte abîmé ne voit rien, il ne voit jamais tout.
- **Rôle** : la liste ne s'applique qu'au rôle `operator`. Un administrateur voit tout ; poser
  une liste sur son compte répond 409 `operator_only`.
- **Réglage** : `PUT /api/accounts/:id/mailboxes`, réservé aux administrateurs, avec
  `{ mailboxes: string[] | null, reason }`. `null` retire la limite. Le motif est obligatoire
  (400 `reason_required` sinon, sans rien changer ni consigner). Chaque modification est
  consignée : `account.update`, avec le motif `mailbox_scope:<id1>|<id2>;reason=<motif>`, ou
  `mailbox_scope:*` quand la limite est retirée. Les identifiants ne peuvent contenir ni espace,
  ni `;`, `|` ou `*`, qui séparent les champs de ce texte. 500 boîtes au plus. Il s'agit d'un
  contrôle d'accès : la modification est consignée **avant** d'être appliquée. Si le journal
  échoue, rien ne change (contrairement aux autres routes de comptes, ADR 0008).
- **Contrôle côté serveur** : la session relit la liste en base à chaque requête, comme le rôle.
  Une modification agit donc dès la requête suivante, sans déconnexion.
  - `GET /api/search` : une boîte hors de la liste ne renvoie rien (200, zéro résultat) et
    consigne `access.denied` (`mail.search`, motif `out_of_scope`). Sans filtre de boîte, la
    recherche se limite aux boîtes de la liste (filtre `mailboxes` du port `SearchIndex`, couvert
    par ses tests de contrat). Elle est alors consignée avec la cible `*scope` (« ses boîtes
    autorisées ») au lieu de `*` (« toutes les boîtes »).
  - `GET /api/mails/:boîte/:id` et `POST …/export` : une boîte hors de la liste répond 403
    `out_of_scope` et consigne `access.denied` (`mail` ou `mail.export`). Le contrôle passe
    avant la lecture de l'index et avant le motif : le refus ne dit pas si le mail existe, et une
    tentative sans motif est aussi consignée.
  - Comme pour la recherche (ADR 0005), la cible n'entre au journal que si elle désigne une boîte
    ou un mail indexé : un texte libre tapé dans l'adresse n'y entre pas.
  - Les refus sont fail-closed : si le journal échoue, la réponse est 500 et rien n'est envoyé.
  - `GET /api/audit` n'ajoute plus l'objet du mail (`targetName`) aux entrées qui visent une
    boîte hors de la liste du lecteur. Sinon, le journal laisserait lire l'objet de ces mails.
- **Interface** : sur `#/comptes`, la ligne d'un opérateur indique « Toutes les boîtes » ou
  « N boîtes autorisées » sous le rôle. Le bouton « Boîtes autorisées » ouvre un formulaire :
  « Toutes les boîtes » ou « Seulement les boîtes cochées », la liste des boîtes du catalogue à
  cocher, et le motif. Il n'y a pas de page séparée pour la fiche d'un compte : ce formulaire en
  tient lieu.
- **Démo** : le compte `operateur-limite` (mot de passe `demonstration-limite`) est limité aux
  boîtes de Claire Durand et de Marc Lefèvre.

## Conséquences

- Un opérateur sans liste garde exactement le comportement d'avant (test de non-régression).
- Pas encore limités pour un opérateur restreint : la restauration d'un mail, la liste des
  boîtes et des instantanés du catalogue (`/api/mailboxes`, utilisée aussi par OneDrive),
  OneDrive et SharePoint. Le journal d'audit reste lisible par un opérateur (ADR 0008) : il y
  voit les identifiants des mails consultés par d'autres, mais plus leur objet. Ce sont les pas
  suivants, à ouvrir par le PO.
- La liste porte sur des identifiants. Le serveur ne les compare pas au catalogue :
  l'interface ne propose que les boîtes du catalogue, et un identifiant inconnu n'ouvre aucun
  accès. Une boîte qui disparaît du catalogue reste dans la liste. Le formulaire l'affiche
  encore, pour qu'on la retire en connaissance de cause.
- La liste reste enregistrée si l'opérateur devient administrateur, mais elle est alors ignorée.
  Si le compte redevient opérateur, elle s'applique de nouveau. Ce choix restreint l'accès, il ne
  l'élargit jamais. La ligne du compte affiche la liste, qu'on peut revoir.
