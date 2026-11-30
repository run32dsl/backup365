# ADR 0030 : plusieurs tenants Microsoft 365 dans une même console

Statut : **proposé** (issue #660)

## Contexte

Un prestataire ou un groupement de collectivités veut suivre plusieurs organisations Microsoft
365 depuis une seule console. Aujourd'hui, la console sert un seul tenant, configuré par les
variables `BACKUP365_TENANT_ID`, `BACKUP365_S3_*`, `BACKUP365_M365_*` et
`BACKUP365_ENCRYPTION_PASSPHRASE` (`apps/server/src/config.ts`). Le multi-tenant est hors MVP
(`docs/vision.md`). Décision du PM du 2026-12-01 : ce premier pas ne livre que cet ADR. Deux
issues suivront : le modèle de données côté serveur, avec les tests de cloisonnement, puis les
écrans de la maquette de l'issue #660.

Ce que fait le SDK d'Atlas 7.3.0 (`dist/index.d.mts`) :

- une instance (`createAtlasInstance`) appartient à **un** tenant. `AtlasInstanceConfig` porte un
  seul `tenantId`. Le bucket est dérivé (`atlas-<tenantId>`), ou bien donné par `s3Bucket`, qui
  est alors lié au tenant : l'instance refuse d'ouvrir un autre tenant ;
- `createTenant` ne permet **pas** de sauvegarder plusieurs tenants. Il renvoie une poignée
  (`AtlasTenant`) que l'on passe en `targetTenant` à une restauration, pour écrire **dans un
  autre tenant** des données lues avec le stockage et la clé de l'instance. C'est exactement la
  restauration croisée que la maquette interdit.

## Décision

### 1. Ce que possède un tenant

Un tenant de la console regroupe :

- un **identifiant interne**, aléatoire (`t_` suivi de 12 octets en base64url). Il ne sort que
  dans l'API et ne dit rien de l'organisation ;
- un **nom d'affichage**, de 1 à 80 caractères, unique sans tenir compte de la casse. Il figure
  dans la console et dans le journal ;
- sa **connexion** Microsoft 365 : l'identifiant du tenant Entra (GUID, unique dans la console),
  l'application et son secret ;
- son **stockage** : l'adresse S3, la région, le bucket et les identifiants d'accès ;
- sa **clé** : la phrase de chiffrement de ses sauvegardes ;
- ses **données de console** : catalogue des sources, plans et exécutions (`plans.sqlite`),
  index de recherche (`search.sqlite`), mesures du stockage (`storage.sqlite`). Pour un tenant
  déclaré, ces bases vivent dans `BACKUP365_DATA_DIR/tenants/<identifiant>/` (0700). Le premier
  tenant garde les fichiers actuels, à la racine du dossier de données ;
- ses **entrées du journal d'audit** : le journal reste une seule chaîne (ADR 0004), et chaque
  nouvelle entrée porte le tenant concerné (voir § 3).

Côté serveur, chaque tenant a **sa propre instance Atlas**, créée avec sa seule configuration.
Toute route résout le tenant de la requête, puis n'accède qu'à l'instance et aux bases de ce
tenant. Le serveur n'appelle jamais `createTenant` et ne passe jamais `targetTenant`.

Restent communs à la console : les comptes et les sessions (`accounts.sqlite`), la connexion
OIDC (ADR 0015), le journal d'audit et son ancrage. Les rapports par mail (ADR 0023), le webhook
(ADR 0028 « webhook de supervision ») et les jetons d'API (ADR 0029) ne couvrent encore que le
premier tenant. Leurs routes ne répondent que si le tenant de la requête est le premier : pour
un administrateur rattaché à un autre tenant, comme pour un administrateur de la console dont le
tenant courant est un autre, elles répondent 404. Les étendre à d'autres tenants demandera une
autre issue (la maquette exclut les rapports multi-tenants).

Le planificateur tient **une file par tenant** : la règle « une seule sauvegarde à la fois par
tenant » de l'ADR 0017 reste vraie tenant par tenant, et deux tenants sauvegardent en parallèle.

Une déclaration reste à l'état `pending` tant que « Vérifier » n'a pas réussi les trois
contrôles (connexion, stockage, clé). Elle n'apparaît pas dans le sélecteur, aucun compte ne
peut y être rattaché, et le planificateur ne lance aucun de ses plans. « Déclarer le tenant »
(`POST /api/tenants/:id/activate`) refait la vérification, puis passe le tenant à `active` et
crée son instance Atlas à chaud, sans redémarrage.

### 2. Comptes : administrateur de la console, ou rattaché à un seul tenant

- `accounts.sqlite` reçoit une migration : un nouveau rôle `console_admin` et une colonne
  `tenant_id`. Une contrainte `CHECK` impose `tenant_id IS NULL` pour `console_admin`, et
  `tenant_id IS NOT NULL` pour `admin` et `operator`.
- **Administrateur de la console** : il voit tous les tenants actifs, en déclare de nouveaux et
  rattache les comptes. Il travaille sur un tenant à la fois : le **tenant courant**, gardé dans
  sa session. Il le change par `POST /api/session/tenant` (`{ tenantId }`). À la connexion, c'est
  le premier tenant actif, dans l'ordre de déclaration. Un changement vide les états liés à la
  session (confirmations de restauration en attente, par exemple). Comme la session est partagée
  par ses onglets, l'interface envoie aussi le tenant qu'elle affiche dans l'en-tête `x-tenant`.
  S'il diffère du tenant courant, la requête répond 409 `tenant_changed`, sans rien lire ni
  lancer, et l'interface se recharge sur l'Accueil. L'en-tête ne choisit jamais le tenant : il
  ne sert qu'à refuser une requête partie d'un onglet en retard.
- **Compte rattaché** (`admin` ou `operator`) : son tenant est celui de sa colonne, relu en base
  à chaque requête, comme le rôle (ADR 0008). La session, l'adresse, les paramètres et le corps de
  la requête n'y changent rien. `POST /api/session/tenant` lui répond 404. Son administrateur a
  les droits d'aujourd'hui, mais seulement sur son tenant ; il ne voit ni ne crée de comptes
  `console_admin`, ni de comptes d'un autre tenant.
- La liste de boîtes d'un opérateur (ADR 0027 « opérateurs limités à une liste de boîtes
  mail ») reste valable ; ses identifiants s'entendent dans le tenant de l'opérateur.
- Compte rattaché à un tenant absent ou inachevé : toute route hors `/api/auth/me` et
  `/api/auth/logout` répond 403 `no_tenant`. La console affiche alors l'écran bloquant « Votre
  compte n'est rattaché à aucun tenant. Prévenez un administrateur. »
- **Dernier administrateur** : la règle de l'ADR 0008 porte désormais sur le dernier
  administrateur **de la console** actif.
- **OIDC** (ADR 0015) : le groupe Entra des administrateurs donne `console_admin`, celui des
  opérateurs donne `operator` rattaché au premier tenant. Rattacher un compte OIDC à un autre
  tenant est hors de ce premier pas.
- **Audit** : `account.create` et `account.update` consignent le tenant de rattachement (son
  identifiant interne). La déclaration d'un tenant est consignée `settings.update` sur la
  ressource `tenant`, au nom de l'administrateur de la console.

### 3. Au passage de version, l'existant devient le premier tenant

- Au premier démarrage de la nouvelle version, une migration crée le premier tenant, à l'état
  `active`. Sa configuration reste celle des variables actuelles : rien ne change pour une
  installation à un seul tenant, et aucun fichier n'est déplacé. Son nom d'affichage vient de
  `BACKUP365_TENANT_NAME`, relue à chaque démarrage (« Tenant principal » par défaut). Ce n'est
  pas un renommage dans la console, qui reste hors périmètre.
- Les comptes `admin` existants deviennent `console_admin`. Les comptes `operator` sont rattachés
  au premier tenant. Les jetons d'API existants restent valables (ils ne couvrent que ce tenant).
- **Journal d'audit** : `audit.sqlite` reçoit deux colonnes, `format` (1 ou 2) et `tenant_id`.
  Les entrées déjà chaînées ne sont pas réécrites, car leurs empreintes changeraient : elles
  gardent `format = 1`, sans tenant, et sont lues comme appartenant au premier tenant. Les
  nouvelles entrées ont `format = 2` et incluent le tenant dans le texte canonique haché
  (`auditHashInput`). `verify()` vérifie chaque entrée selon son format.
- **Tenant d'une entrée** : celui de la requête, y compris pour un refus `access.denied`. C'est
  le tenant d'où vient la tentative, jamais celui de l'objet visé, que l'entrée ne doit pas
  révéler. Les entrées de portée console (connexion, comptes `console_admin`, déclaration d'un
  tenant) n'en portent aucun.
- **Qui lit quoi** : un administrateur de la console lit tout le journal. Un compte rattaché ne
  lit que les entrées de son tenant (les anciennes entrées comprises, pour le premier tenant) et
  ses propres entrées de portée console (ses connexions). Le dossier de conformité (ADR 0027
  « dossier de conformité ») suit la même règle, pour le tenant courant.
- La migration ne se défait pas : une version antérieure ne connaît pas `console_admin`. C'est à
  écrire dans les notes de version, avec le rappel de sauvegarder `accounts.sqlite` et
  `audit.sqlite` avant la mise à jour.
- La console reste à un seul tenant tant qu'aucun autre n'est déclaré : aucun sélecteur ne
  s'affiche.

### 4. Secrets et clés restent sur le serveur

- La console ne saisit, n'affiche et ne renvoie jamais un secret ni une clé. Le formulaire de
  déclaration ne demande que le nom d'affichage. L'API d'un tenant ne renvoie que son nom, son
  identifiant interne et des états (`connected`, `storage_checked`, `key_checked`, chacun vrai ou
  faux), jamais une adresse, un identifiant d'application ou un nom de bucket.
- L'exploitant prépare le serveur avec la commande locale existante `admin.js` (ADR 0008). Elle
  n'a pas d'équivalent HTTP. Les secrets se lisent sur l'entrée standard, jamais en argument :

  ```sh
  node apps/server/dist/admin.js tenant-connection --tenant <identifiant> \
    --entra-tenant-id <guid> --client-id <id> --client-secret-stdin
  node apps/server/dist/admin.js tenant-storage --tenant <identifiant> \
    --endpoint <url> [--region <région>] [--bucket <nom>] --access-key-id <id> --secret-stdin
  node apps/server/dist/admin.js tenant-key --tenant <identifiant>
  ```

  Ces commandes écrivent un fichier par valeur dans `BACKUP365_TENANT_SECRETS_DIR/<identifiant>/`
  (dossier 0700, fichiers 0600). Ce dossier est monté à part, hors du dossier de données : en
  compose, `./secrets/tenants`. `tenant-key` génère la phrase de chiffrement sur le serveur
  (32 octets aléatoires, `node:crypto`). Elle ne l'affiche pas, et rappelle de copier le fichier
  dans le coffre de l'organisation : sans lui, les sauvegardes du tenant sont illisibles.

- « Vérifier » (`POST /api/tenants/:id/check`, administrateur de la console) relit ces fichiers.
  Il contrôle l'unicité (voir les risques 5 à 7), puis vérifie la connexion, le stockage
  (`checkStorage` du SDK) et l'ouverture de la clé avec une instance Atlas de ce seul tenant. Les
  messages d'erreur nomment le contrôle en échec, jamais une valeur ni un chemin.
- Les contrôles d'unicité sont refaits **à chaque création d'instance** (démarrage, activation) :
  un tenant dont les fichiers entrent en conflit avec un autre n'est pas ouvert, et ses routes
  répondent comme pour un tenant non configuré. Sur un tenant `active`, les trois commandes
  refusent d'écraser un fichier existant sans l'option `--replace`. `tenant-key --replace` reste
  refusé tant que des sauvegardes existent : changer la clé passe par le re-chiffrement du SDK,
  hors de ce premier pas.
- Le premier tenant garde ses variables actuelles et leurs variantes `_FILE`. Les clés de console
  dérivées de `BACKUP365_ENCRYPTION_PASSPHRASE` (double authentification, ancrage du journal)
  restent dérivées de la clé du premier tenant.

### Risques de cloisonnement et tests serveur prévus

Ces tests sont à écrire dans l'issue « modèle de données ». Ce sont des tests Vitest sans réseau :
deux tenants fictifs, une fabrique d'instances Atlas factice qui note la configuration reçue, et
un objet de même identifiant dans chaque tenant quand c'est possible. Chaque risque donne le
comportement attendu, puis le test serveur prévu. A et B sont deux tenants actifs.

1. **Accès à l'objet d'un autre tenant** (plan, exécution, source, mail, fichier, site,
   instantané). Attendu : 404, identique à celui d'un objet inexistant ; la console affiche
   « Page introuvable ». Le refus est consigné `access.denied` sur le tenant de la requête.
   Test : pour chaque route qui prend un identifiant, un compte rattaché à B demande l'objet de
   A. Réponse 404, corps identique à celui d'un identifiant tiré au hasard. Même test pour un
   administrateur de la console dont le tenant courant est B.
2. **Tenant pris dans la requête.** Attendu : ignoré. Seuls la session (administrateur de la
   console) ou le compte (rattaché) fixent le tenant. Test : un compte de B envoie l'identifiant
   de A en paramètre et dans le corps : la fabrique factice ne reçoit que la configuration de B.
   Dans `x-tenant`, il obtient 409 `tenant_changed`, sans appel à la fabrique.
3. **Onglet en retard.** Attendu : 409 `tenant_changed`, rien de lu ni de lancé. Test : un
   administrateur de la console passe de A à B ; un lancement de plan et une restauration
   portant `x-tenant` égal à A répondent 409, et la fabrique factice n'est pas appelée.
4. **Changement de tenant.** Attendu : 404 pour un compte rattaché, et vers un tenant inconnu ou
   `pending`. Le changement vide les états de session. Test : ces trois appels à
   `POST /api/session/tenant` répondent 404 ; une confirmation de restauration ouverte sur A
   n'est plus acceptée après le passage à B.
5. **Stockage déjà utilisé par un autre tenant.** Attendu : refus 409 `storage_taken` (« Ce
   stockage sert déjà à un autre tenant. Choisissez-en un autre. »). Test : vérification d'un
   tenant dont l'adresse S3 et le bucket valent ceux du premier tenant, à la casse, au port par
   défaut et à la barre finale près. Réponse 409, état « stockage » non vérifié. Le même conflit,
   introduit après coup dans les fichiers d'un tenant actif, empêche de créer son instance au
   démarrage.
6. **Tenant Microsoft 365 déjà déclaré.** Attendu : refus 409 `tenant_taken` (« Ce tenant
   Microsoft 365 est déjà déclaré. »). Ce contrôle couvre aussi le bucket dérivé
   `atlas-<tenantId>`. Test : vérification d'un tenant dont le GUID Entra est celui de A, écrit
   en majuscules : 409.
7. **Clé déjà utilisée par un autre tenant.** Attendu : refus 409 `key_taken` (« Cette clé sert
   déjà à un autre tenant. Créez-en une nouvelle. »). Les empreintes SHA-256 des phrases sont
   comparées en mémoire, en temps constant ; aucune empreinte n'est enregistrée. Test : phrase
   identique à celle du premier tenant (variable d'environnement), puis à celle d'un tenant
   déclaré : 409. Ni la réponse, ni le journal d'audit, ni les journaux capturés ne contiennent
   la phrase ou son empreinte. `tenant-key` sur un tenant actif, sans `--replace` : refus,
   fichier inchangé.
8. **Nom déjà utilisé.** Attendu : refus 409 `name_taken` (« Ce nom est déjà utilisé. »). Test :
   déclaration d'un nom qui ne diffère d'un autre que par la casse : 409.
9. **Restauration d'un tenant vers un autre.** Attendu : impossible. La restauration lit et
   écrit avec la seule instance du tenant de la requête. Test : un compte de B restaure un mail,
   un fichier et un site de A : 404 avant tout appel au SDK. Une restauration dans B ne reçoit
   que l'instance de B, sans option `targetTenant`. Une règle ESLint `no-restricted-syntax`
   interdit `createTenant` et `targetTenant` dans `apps/server/src`.
10. **Données mêlées dans une liste ou une recherche.** Attendu : listes, recherche, accueil et
    mesures du stockage ne portent que sur le tenant de la requête. Test : la même boîte fictive
    est indexée dans A et dans B ; la recherche faite depuis B ne renvoie que le mail de B.
    `/api/overview`, `/api/plans` et `/api/storage` de B ne contiennent aucun identifiant de A.
11. **Plan exécuté sur le mauvais tenant.** Attendu : chaque plan part avec l'instance de son
    tenant, dans la file de son tenant ; un tenant `pending` n'exécute rien. Test : deux plans
    échus, l'un dans A, l'autre dans B. La fabrique factice reçoit une fois la configuration de
    A et une fois celle de B, et les deux exécutions ne s'attendent pas. Un plan d'un tenant
    `pending` n'est pas lancé.
12. **Journal d'audit lu depuis un autre tenant.** Attendu : la règle « Qui lit quoi » du § 3.
    Test : avec des entrées dans A, dans B et de portée console, `GET /api/audit` d'un compte de
    B ne rend ni les entrées de A, ni les entrées de portée console des autres comptes. Le
    dossier de conformité de B non plus. `verify()` reste valide sur une chaîne qui mêle les
    formats 1 et 2.
13. **Compte sans tenant valide.** Attendu : 403 `no_tenant` partout, sauf `/api/auth/me` et
    `/api/auth/logout`. Test : un compte rattaché à un tenant `pending` reçoit 403 sur
    `/api/overview` et 200 sur `/api/auth/me`.
14. **Réglages du premier tenant vus d'un autre.** Attendu : rapports par mail, webhook et jetons
    d'API répondent 404 quand le tenant de la requête n'est pas le premier. Test : un
    administrateur de B, puis un administrateur de la console dont le tenant courant est B,
    appellent les routes de ces trois réglages : 404.
15. **Déclaration par un compte rattaché.** Attendu : 403 `console_admin_only` (« Cette page est
    réservée aux administrateurs de la console. »). Test : `POST /api/tenants`,
    `POST /api/tenants/:id/check` et `POST /api/tenants/:id/activate` par un administrateur
    rattaché : 403, rien d'enregistré ni de vérifié.
16. **Secret renvoyé ou journalisé.** Attendu : jamais. Test : après une vérification avec des
    secrets fictifs reconnaissables, ni les réponses de `/api/tenants`, ni le journal d'audit,
    ni les journaux capturés ne contiennent ces secrets, l'adresse S3, le bucket ou
    l'identifiant d'application.

## Conséquences

- Une installation à un seul tenant ne change pas de configuration. Ses administrateurs
  deviennent administrateurs de la console, sans autre effet visible.
- Le cloisonnement repose sur un point unique : la résolution du tenant de la requête. Toute
  nouvelle route doit passer par elle. Le test « objet d'un autre tenant » est à étendre à
  chaque nouvelle route qui prend un identifiant.
- Un processus tient une instance Atlas par tenant actif. La console reste mono-processus
  (ADR 0007). La limite de bande passante (ADR 0017) reste globale et se partage entre les
  tenants.
- Le dossier `BACKUP365_TENANT_SECRETS_DIR` s'ajoute à la liste de ce qu'il faut sauvegarder
  hors de la console (`docs/installation.md`, issue « modèle de données »).
- Hors périmètre, comme le prévoit la maquette : restauration ou copie d'un tenant vers un
  autre, vue consolidée, compte rattaché à plusieurs tenants, renommage et suppression d'un
  tenant, effacement de ses données (à cadrer pour le RGPD), rapports par mail multi-tenants.
