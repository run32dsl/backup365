# Installation avec compose

Une machine, une commande. Pour le dossier de validation avant des données réelles, voir
[mise-en-production.md](mise-en-production.md).

## Prérequis

- Docker avec le plugin Compose, ou Podman avec `podman compose`.
- Un stockage S3 (celui de l'organisation) **ou** le profil `minio` de ce dépôt, pour les essais.
- Un tenant Microsoft 365 et la phrase de chiffrement Atlas (14 octets au moins, conservée hors
  ligne : sa perte rend les sauvegardes illisibles). Elle chiffre aussi les clés de double
  authentification des comptes : la changer empêche ces comptes de se connecter. Sans elle,
  la double authentification ne peut pas être activée. Chaque compte local l'active, s'il le
  souhaite, avec le lien « Vérification en deux étapes » en bas de la barre latérale. Pour l'instant,
  un compte dont le téléphone est perdu n'a aucun recours dans la console.

## Lancement

```sh
cp .env.example .env            # renseigner BACKUP365_TENANT_ID et BACKUP365_S3_ENDPOINT
mkdir -m 700 secrets            # un fichier par secret, sans fin de ligne utile
for s in s3_access_key_id s3_secret_access_key encryption_passphrase; do
  read -rsp "$s : " v && printf '%s' "$v" > "secrets/$s" && echo   # hors historique du shell
done
: > secrets/m365_client_secret  # vide : sauvegarde non configurée (voir « Exécution des plans »)
```

Droits des secrets. Phrase de chiffrement : console seule (uid 1000, utilisateur `node` du
conteneur). Secrets du stockage : lus aussi par MinIO (uid 65532), donc lisibles par tous ; le
dossier en 700 les protège sur l'hôte. Régler les droits (`chmod`) **avant** de changer le
propriétaire (`chown`).

**Docker** (démon en root) :

```sh
chmod 400 secrets/encryption_passphrase
chmod 444 secrets/s3_access_key_id secrets/s3_secret_access_key secrets/m365_client_secret
sudo chown 1000:1000 secrets/encryption_passphrase
```

**Podman sans root** : l'uid 1000 du conteneur n'est pas l'uid 1000 de l'hôte, et `sudo chown`
donnerait le fichier à un autre utilisateur. `podman unshare` entre dans l'espace de noms
utilisateur de Podman :

```sh
chmod 400 secrets/encryption_passphrase
chmod 444 secrets/s3_access_key_id secrets/s3_secret_access_key secrets/m365_client_secret
podman unshare chown 1000:1000 secrets/encryption_passphrase
```

**SELinux** (Fedora, RHEL) : s'il est en mode `Enforcing` (`getenforce`), il refuse aux
conteneurs la lecture des fichiers secrets, et la console comme MinIO redémarrent en boucle
(`…_FILE illisible`, `Invalid credentials`). Étiqueter le dossier :
`chcon -R -t container_file_t secrets` (à refaire si le dossier est recréé ou restauré). Après
`podman unshare chown`, le fichier appartient à un autre uid côté hôte : le relire demande
`podman unshare cat`.

Puis :

```sh
docker compose up -d --build    # console seule
docker compose --profile minio up -d --build   # console + MinIO local
```

Avec Podman, remplacer `docker compose` par `podman compose`.

Avec MinIO : l'image est épinglée par digest dans `compose.yaml` (MinIO de Chainguard, la même
que celle des tests de bout en bout d'Atlas). Mettre `BACKUP365_S3_ENDPOINT=http://minio:9000`.
**Ne pas créer le bucket à la main** : Atlas crée `atlas-<tenant>` à la première sauvegarde,
avec Object Lock et versioning (un bucket créé par `mc mb` sans `--with-lock` ne peut plus être
rendu immuable). La durée de verrouillage reste à régler : voir « Sauvegardes inaltérables ».
MinIO exige 3 caractères au moins pour l'identifiant et 8 pour le mot de passe ; les deux premiers secrets sont alors l'identifiant et le mot de passe racine de MinIO.

## Variables d'environnement

| Variable                                                                                          | Rôle                                                                                                     |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `BACKUP365_TENANT_ID`, `BACKUP365_S3_ENDPOINT`                                                    | tenant et URL du stockage S3 (obligatoires)                                                              |
| `BACKUP365_S3_REGION`                                                                             | région S3 (`eu-west-3`)                                                                                  |
| `BACKUP365_S3_ACCESS_KEY_ID`, `BACKUP365_S3_SECRET_ACCESS_KEY`, `BACKUP365_ENCRYPTION_PASSPHRASE` | secrets, **fournis par fichier** : variante `…_FILE`                                                     |
| `BACKUP365_M365_CLIENT_ID`, `BACKUP365_M365_CLIENT_SECRET`                                        | application Entra de la sauvegarde (secret : variante `…_FILE`) ; sans elles, aucun plan ne s'exécute    |
| `BACKUP365_REPORT_SENDER`                                                                         | boîte d'envoi des rapports par mail (`Mail.Send`) ; vide, les rapports sont désactivés (voir ci-dessous) |
| `BACKUP365_STATUS_MAX_AGE_HOURS`, `BACKUP365_STATUS_WORKLOADS`                                    | tableau de bord : seuil d'alerte (26 h), charges                                                         |
| `BACKUP365_CATALOG_CACHE_MINUTES`                                                                 | cache du recensement des sites SharePoint (60 min)                                                       |
| `BACKUP365_INDEX_INTERVAL_MINUTES`                                                                | intervalle d'indexation de la recherche (60 min)                                                         |
| `BACKUP365_AUDIT_ANCHOR_DIR`, `BACKUP365_AUDIT_ANCHOR_INTERVAL_MIN`                               | ancres du journal d'audit : dossier (`/anchors` dans `compose.yaml`), intervalle (60 min)                |
| `BACKUP365_TRUST_PROXY`                                                                           | adresse(s) du proxy inverse HTTPS devant la console (`false` par défaut, voir ci-dessous)                |
| `BACKUP365_OIDC_TENANT_ID`, `_CLIENT_ID`, `_CLIENT_SECRET`, `_REDIRECT_URI`                       | connexion avec un compte Microsoft (secret : variante `…_FILE`) ; voir ci-dessous                        |
| `BACKUP365_OIDC_ADMIN_GROUPS`, `BACKUP365_OIDC_OPERATOR_GROUPS`                                   | identifiants d'objet des groupes Entra (séparés par des virgules) qui donnent chaque rôle                |
| `BACKUP365_PORT`, `LOG_LEVEL`                                                                     | port publié sur 127.0.0.1 (3000), journal (`info`)                                                       |
| `BACKUP365_DATA_DIR`, `BACKUP365_WEB_DIR`                                                         | fixés par l'image (`/data`, `/app/web`)                                                                  |
| `BACKUP365_DEMO`                                                                                  | `1` : mode démo, données fictives, développement seulement (ADR 0010) ; jamais en production             |

Un secret se donne soit en variable, soit par `<NOM>_FILE` (chemin d'un fichier monté), jamais les
deux. `compose.yaml` utilise les fichiers de `./secrets/` montés dans `/run/secrets/`.

### Exécution des plans de protection (identifiants Microsoft 365)

Les plans de protection n'ont besoin d'aucun identifiant pour exister, mais **rien ne s'exécute**
sans `BACKUP365_M365_CLIENT_ID` et `BACKUP365_M365_CLIENT_SECRET` (application Entra autorisée à
lire le mail, OneDrive et SharePoint du tenant) : la console répond alors « sauvegarde non
configurée » (`GET /api/plans/execution`), le lancement manuel d'un plan répond 503
`backup_not_configured` et le serveur le signale au démarrage. Donner une seule des deux
variables refuse le démarrage. Les identifiants ne sont jamais stockés, journalisés ni renvoyés.
Avec `compose.yaml`, `BACKUP365_M365_CLIENT_ID` se renseigne dans `.env` et le secret dans le
fichier `secrets/m365_client_secret` (monté par `BACKUP365_M365_CLIENT_SECRET_FILE`). Ce fichier
doit exister, car Compose refuse de démarrer sans lui : la commande `: >` de la section
« Lancement » le crée vide, et un secret vide vaut « non défini ». Pour activer la sauvegarde,
mettre l'identifiant dans `.env`, écrire le secret dans ce fichier (comme les autres secrets),
puis `docker compose up -d`. Donner l'identifiant sans le secret (ou l'inverse) arrête le démarrage, avec le nom de la variable manquante. Avec un identifiant et un fichier vides, la console démarre et
répond `backup_not_configured`. Les administrateurs voient l'état de cette connexion, en lecture seule, sur la page d'accueil : une ligne dans la carte « Sauvegarde » quand elle est établie, un bandeau « Connexion Microsoft 365 à configurer » avec les étapes sinon (aucun secret ni identifiant n'y figure) ; les messages « Sauvegarde indisponible » y renvoient. Si la connexion manque alors que l'historique compte au moins une exécution, elle a été perdue : l'accueil et la page Plans de protection affichent une erreur « Connexion Microsoft 365 interrompue » avec la date de la dernière exécution et les vérifications à faire sur le serveur, et « Lancer maintenant » n'est plus proposé ; sur la page Plans, le bandeau ajoute que le lancement manuel est suspendu, les lignes n'en répètent rien.

### Permissions Microsoft Graph par charge

Permissions d'application Microsoft Graph à accorder à l'application de la sauvegarde, avec le
consentement administrateur. Ce sont celles que le SDK d'Atlas 7.2.0 nomme dans son code ;
n'accorder que celles des charges protégées par un plan.

| Charge         | Sauvegarde                                                                                                                                                              | Restauration depuis la console                                     |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Mails          | `Mail.Read`, `Mail.ReadWrite`, `User.Read.All`, `MailboxSettings.Read`                                                                                                  | `Mail.ReadWrite`                                                   |
| Contacts       | `Contacts.Read` (ADR 0020)                                                                                                                                              | aucune (pas de restauration dans la console)                       |
| Agenda         | `Calendars.Read` (ADR 0021)                                                                                                                                             | aucune (pas de restauration dans la console)                       |
| OneDrive       | `Files.Read.All`, `Sites.Read.All`                                                                                                                                      | écriture sur les fichiers (non nommée par le SDK, voir ci-dessous) |
| SharePoint     | `Sites.Read.All` (ou `Sites.Selected` accordé site par site)                                                                                                            | écriture sur les fichiers (non nommée par le SDK, voir ci-dessous) |
| Teams (canaux) | `Team.ReadBasic.All`, `TeamSettings.Read.All`, `TeamMember.Read.All`, `Channel.ReadBasic.All`, `ChannelMember.Read.All`, `ChannelMessage.Read.All`, `TeamsTab.Read.All` | aucune (Teams n'est pas encore dans les plans)                     |

Une permission manquante fait échouer l'exécution avec la cause « Microsoft 365 a refusé
l'accès » (page Activités), et une restauration avec « Microsoft 365 a refusé l'accès : vérifiez
les autorisations accordées à l'application ».

Restaurer un fichier OneDrive ou un site SharePoint écrit dans le tenant : le SDK ne nomme pas la
permission d'écriture qu'il lui faut. D'après la documentation de Microsoft Graph, c'est
`Files.ReadWrite.All` pour OneDrive et `Sites.ReadWrite.All` pour SharePoint ; à confirmer sur un
tenant de test. Les sites SharePoint Embedded (adresse en `/contentstorage/`) ne sont pas
sauvegardés par Atlas.

### Après la mise à niveau vers le SDK 7.2.0

- **Première sauvegarde OneDrive et SharePoint : plus longue, une seule fois.** Le SDK 7.2.0
  demande à Microsoft Graph des champs que les versions précédentes ne demandaient pas (paquets,
  partage). Un lecteur dont le dernier lien de suivi (delta) a été enregistré sans eux est relu
  en entier à la première sauvegarde qui suit la mise à niveau, au lieu de ne lire que les
  changements ; les suivantes reprennent en incrémental. La même sauvegarde complète aussi l'index
  des instantanés de chaque source (ce qui demande de déchiffrer une fois les manifestes plus
  anciens). Prévoir cette première exécution hors des heures chargées.
- **Une opération à la fois par source.** Une sauvegarde, une restauration ou une suppression
  réserve la boîte, le OneDrive ou le site pour 10 minutes renouvelables (ADR 0019). Une autre
  opération sur la même source est refusée sans rien écrire : « Une autre opération était en
  cours sur cette source » pour une sauvegarde, qui reprend au passage suivant ; « une autre
  opération est en cours sur cette boîte » pour une restauration, à relancer quelques minutes
  plus tard.
- **Écritures conditionnelles du stockage.** Cette réservation repose sur des écritures S3
  conditionnelles. État des sources (administrateurs) indique, dans la section « Protection du
  stockage », si le stockage les refuse comme il faut, en mots du produit pour l'administrateur.
  La console le vérifie au plus une fois par heure, en écrivant puis supprimant un objet jetable
  dans le bucket. « ✔ À jour » : le stockage les prend en charge. « Sauvegardes et restaurations
  bloquées sur ce stockage », en bandeau d'erreur sur la page Sources, l'Accueil, Plans de
  protection et les écrans de restauration, signale un stockage qui ignore les écritures
  conditionnelles : depuis le SDK 7.3.0, Atlas refuse d'y écrire, donc toute sauvegarde y
  échoue, et toute restauration aussi tant que les identifiants S3 peuvent écrire (code
  `ATLAS_CONFIG_INVALID`). Les écrans de restauration ne proposent alors plus de lancer une
  restauration ; un opérateur y lit seulement « Restauration impossible pour l’instant.
  Prévenez un administrateur. »
  L'administrateur est invité à vous prévenir ; passer alors à un stockage S3 qui les prend en
  charge. La sonde du SDK 7.3.0 vérifie aussi qu'une écriture avec l'ETag courant est acceptée
  (Ceph RGW 18 la refuse). « Stockage pas encore vérifié » : aucune sauvegarde n'a encore créé
  le bucket, ou les identifiants S3 n'ont que la lecture.

### Rapports par mail (permission `Mail.Send`)

La console peut envoyer un rapport quotidien ou hebdomadaire (lundi, vers 07:00 UTC) et une
alerte à chaque échec de sauvegarde (Réglages, « Rapports par mail », ADR 0023). L'envoi passe par
Microsoft Graph `sendMail`, avec l'application de la sauvegarde ci-dessus. Il reste désactivé
tant que l'une de ces étapes manque ; l'écran les rappelle avec « Vérifier à nouveau » et
n'affiche les réglages (destinataires, fréquence, alerte) qu'une fois l'envoi prêt :

1. Dans Entra ID, ajouter à l'application la permission d'application **`Mail.Send`** (Microsoft
   Graph), puis accorder le consentement administrateur.
2. Limiter cette permission à la seule boîte d'envoi par une stratégie d'accès d'application
   (Exchange Online : `New-ApplicationAccessPolicy -AccessRight RestrictAccess` sur un groupe
   de sécurité à extension messagerie qui contient la boîte). Sans elle, l'application pourrait
   envoyer au nom de n'importe quelle boîte du tenant.
3. Renseigner la boîte d'envoi dans `.env` : `BACKUP365_REPORT_SENDER=<adresse de la boîte>`,
   puis `docker compose up -d`, et « Vérifier à nouveau » dans la console.

La console vérifie la permission en lisant les rôles du jeton de l'application. Le rapport ne
contient que des compteurs, des durées, les noms et l'état des plans : aucun nom de fichier ni
objet de mail, aucune adresse de boîte sauvegardée. Un envoi refusé est affiché dans Réglages et,
en avertissement sous les cartes de l'accueil, « Le rapport du jj/mm/aaaa n'a pas pu être
envoyé » ; il est journalisé avec son code seul.

## Premier accès

Ouvrir <http://127.0.0.1:3000>. `GET /api/health` doit répondre `ok`. Tant qu'aucune
sauvegarde n'a créé le bucket, le catalogue répond 503 avec le code `no_backup_found`, et
l'interface affiche « Aucune sauvegarde pour l’instant » ;
`/api/health` reste 200.

### Premier démarrage : créer l'administrateur

Au premier accès, tant qu'aucun compte n'existe, la console affiche l'écran **« Créer le compte
administrateur »** : choisir un identifiant (3 à 64 caractères : lettres, chiffres,
`. _ @ -`) et un mot de passe de 12 caractères au minimum. Il n'y a ni mot de passe par défaut,
ni variable d'environnement pour en donner un. Le compte créé est administrateur et connecté
aussitôt ; l'écran n'est plus jamais proposé (la route répond 409 dès qu'un compte existe).

Faire cette étape **avant** d'ouvrir la console à d'autres personnes : tant qu'elle n'est pas
faite, la première personne qui atteint le port crée l'administrateur. Le port n'est publié que
sur 127.0.0.1 par défaut.

Ensuite, toute l'API sauf `/api/health` exige une session. Deux rôles : **administrateur**
(comptes et plans de protection) et **opérateur** (consultation, export, restauration avec
motif ; il lit la liste des plans sans la modifier). Les deux peuvent restaurer un mail dans sa
boîte d'origine (« Restaurer » depuis la recherche ou la fiche, motif obligatoire, demande et
résultat inscrits au journal d'audit). Seul un administrateur peut restaurer un mail vers la boîte
d'un **autre compte** (départ d'un salarié, par exemple) : copie dans un nouveau dossier
`Restauré par backup365 jj/mm/aaaa` (le même que dans la boîte d'origine), sans écrasement,
avec la destination inscrite au journal (ADR 0024). Cette restauration passe par Graph : tant qu'aucun accès
en écriture n'est configuré (ADR 0012), la fiche d'un mail affiche un avertissement à la place du bouton. L'écran
« OneDrive » (`#/onedrive/<compte>/<chemin>`) fait de même pour un fichier, un dossier ou une
version antérieure : on parcourt la sauvegarde (lecture seule, journalisée), puis la
restauration se fait par défaut en copie `nom (restauré le jj-mm-aaaa).ext`, le remplacement d'un
fichier exigeant une confirmation (ADR 0013, même réserve sur le tenant). L'écran « SharePoint »
(`#/sharepoint`) restaure un élément, un dossier, une bibliothèque (chaque ligne se coche, son nom
ouvre le niveau) ou le site entier, toujours à son emplacement d'origine et sans rien écraser ; le
site entier est réservé à l'administrateur, qui coche une case puis retape le nom du site (ADR 0014, même réserve sur le tenant). Les
plans se créent en trois étapes dans « Plans de protection » (`#/plans`) : quoi protéger,
objectifs (perte de données acceptable, remise en service, conservation et justification RGPD), récapitulatif ; « Lancer maintenant »
demande un motif, inscrit au journal d'audit. L'administrateur crée, désactive et change le rôle des comptes dans l'écran « Comptes »
(`#/comptes`) ; « Modifier le rôle » et « Désactiver » ouvrent une boîte qui nomme le compte et
demande un motif obligatoire, inscrit au journal d'audit. Il ne peut pas désactiver ni rétrograder
le dernier administrateur actif (boutons grisés). Un mot
de passe temporaire (création ou réinitialisation) est à changer à la connexion suivante.
L'entrée « Sources » (`#/sources`, administrateurs ; l'ancienne adresse `#/etat` y redirige) affiche une ligne par service (Messagerie,
OneDrive, SharePoint : dernière sauvegarde, état, conservation, périmètre), la conformité des plans
et l'état de chaque sauvegarde. L'état d'un service est le pire de ses sources ; un service en
retard dit sa cause ; un service en échec propose « Voir les sauvegardes en échec » (Activités ›
Sauvegardes filtrée sur « En échec », `#/activites?resultat=echec`, où se lisent la cause et ce
qu'il faut faire), ou « Historique du plan » quand seul le plan en échec est connu ; un service
sans plan est grisé, « Non protégé », et propose « Créer un plan ». Un service qui a un plan mais aucune sauvegarde reste « En attente » jusqu'à l'échéance de la
première exécution prévue par le plan, puis passe « En échec ».

« Créer un compte » ne demande pas de mot de passe : la console en génère un temporaire, affiché
une seule fois dans la même boîte qu'après une réinitialisation, que le nouveau compte doit changer
à sa première connexion.

Pour réinitialiser un mot de passe, l'administrateur choisit le compte, saisit un motif
obligatoire, puis lit le mot de passe temporaire que la console a généré : il s'affiche une seule
fois (bouton « Copier »), et la boîte ne se ferme qu'une fois la case « J'ai transmis le mot de
passe » cochée. Le journal d'audit garde le motif, jamais le mot de passe. Après trop d'échecs de
connexion, l'écran de connexion affiche le temps restant avant un nouvel essai ; le message est le
même que l'identifiant existe ou non.

La session tient dans un cookie `b365_session` (`HttpOnly`, `SameSite=Strict`, et `Secure` quand
la requête arrive en HTTPS) et expire après 8 heures sans activité ; un redémarrage de la console
déconnecte tout le monde. Après 5 échecs de connexion, une temporisation croissante (30 s, puis le
double à chaque échec, 15 min au plus) s'applique par compte et par adresse IP.

**Accès distant.** La console ne parle qu'en HTTP : le mot de passe circule en clair sans HTTPS.
Pour un accès autre que local, placer devant elle un proxy inverse HTTPS que vous maîtrisez, et
fixer `BACKUP365_TRUST_PROXY` à l'adresse IP (ou plage CIDR, séparées par des virgules) **de ce
proxy tel que la console le voit** (par exemple la passerelle du réseau Docker, `172.18.0.1`) pour
que `X-Forwarded-Proto` (cookie `Secure`) et `X-Forwarded-For` (anti-force brute par adresse) soient
crus. Ces en-têtes ne le sont que s'ils viennent de cette adresse, et l'adresse cliente retenue est
la première non fiable de la chaîne : un client ne peut pas choisir la sienne. `true` et un nombre
de sauts sont refusés. **Sans cette variable derrière un proxy**, tous les clients partagent
l'adresse du proxy : cinq échecs de n'importe qui temporisent alors tout le monde (le verrou par
compte reste exact).

**Requêtes d'une autre origine.** En plus du cookie `SameSite=Strict` et du jeton CSRF, la console
refuse (403, `cross_origin`) toute requête POST, PUT, PATCH ou DELETE sur `/api/` dont
`Sec-Fetch-Site` vaut `cross-site`, ou dont l'en-tête `Origin` ne correspond pas à l'hôte de la
requête. Le refus est journalisé et inscrit au journal d'audit (accès refusé, motif `cross_origin`).
Derrière un proxy, l'hôte comparé est `X-Forwarded-Host`, cru seulement si `BACKUP365_TRUST_PROXY`
désigne ce proxy : **le proxy doit donc transmettre l'hôte demandé par le navigateur**
(`X-Forwarded-Host`), sinon les connexions depuis le navigateur sont refusées. Les clients sans ces
en-têtes (`curl`, scripts) ne sont pas concernés ; le rappel de connexion Microsoft (GET) non plus.

Limite connue : le verrou par compte permet à qui atteint le port de bloquer un compte
(15 minutes au plus) en multipliant les échecs. C'est le prix d'une protection sans liste d'adresses ;
la parade est de ne pas exposer le port.

**Perte du mot de passe administrateur.** Créer un autre administrateur en ligne de commande
(ci-dessous), puis réinitialiser l'ancien depuis l'écran « Administration ».

### Connexion avec un compte Microsoft (optionnelle)

Décisions : [ADR 0015](adr/0015-connexion-microsoft-oidc.md). **Désactivée tant qu'aucune variable
`BACKUP365_OIDC_*` n'est donnée** ; les comptes locaux restent toujours disponibles, y compris pour
le secours si Microsoft est injoignable. Cette application Entra est **distincte** de celle de la
sauvegarde (`BACKUP365_M365_*`) : elle ne lit aucune donnée du tenant, elle ne sert qu'à
authentifier.

**Inscrire l'application dans Entra ID** (à faire par le PM sur le tenant de test, avec un rôle
d'administrateur d'applications) :

1. Centre d'administration Entra → _Identité_ → _Applications_ → _Inscriptions d'applications_ →
   _Nouvelle inscription_. Nom libre (par exemple « backup365 console »), types de comptes pris en
   charge : **comptes de cet annuaire uniquement** (un seul tenant).
2. _URI de redirection_, plateforme **Web** : `https://<hôte de la console>/api/auth/oidc/callback`
   (pour un essai local : `http://localhost:3000/api/auth/oidc/callback`). Cette adresse doit être
   identique, au caractère près, à `BACKUP365_OIDC_REDIRECT_URI`.
3. Sur la page de l'application, noter _ID de l'application (client)_ (`BACKUP365_OIDC_CLIENT_ID`)
   et _ID de l'annuaire (tenant)_ (`BACKUP365_OIDC_TENANT_ID`).
4. _Certificats et secrets_ → _Nouveau secret client_ : copier la **valeur** (affichée une fois)
   dans un fichier monté (`BACKUP365_OIDC_CLIENT_SECRET_FILE`), jamais dans le dépôt ni dans une
   variable visible. Noter son échéance : à renouveler avant.
5. _Autorisations d'API_ : `openid` et `profile` (Microsoft Graph, déléguées) suffisent ; aucun
   consentement administrateur n'est nécessaire pour elles.
6. _Configuration des jetons_ → _Ajouter une revendication de groupes_ : choisir **Groupes affectés
   à l'application** (sinon, _Groupes de sécurité_), format **ID de groupe**, pour le jeton
   d'**identité**. « Affectés à l'application » évite le dépassement de 200 groupes, que la console
   refuse.
7. Créer deux groupes de sécurité (par exemple « backup365-admins » et « backup365-operateurs »),
   y mettre les personnes, puis _Applications d'entreprise_ → l'application → _Utilisateurs et
   groupes_ → y affecter ces deux groupes. Copier l'_ID d'objet_ de chacun.
8. Dans l'application d'entreprise, _Propriétés_ → _Affectation requise_ : **Oui** (seuls les
   groupes affectés peuvent s'y connecter).

**Configurer la console** : `BACKUP365_OIDC_TENANT_ID`, `BACKUP365_OIDC_CLIENT_ID`,
`BACKUP365_OIDC_CLIENT_SECRET_FILE`, `BACKUP365_OIDC_REDIRECT_URI`, et au moins l'une de
`BACKUP365_OIDC_ADMIN_GROUPS` / `BACKUP365_OIDC_OPERATOR_GROUPS` (identifiants d'objet des
groupes, séparés par des virgules). Une valeur manquante ou mal formée arrête le démarrage, avec le
nom de la variable. Un membre des deux listes est administrateur ; **quelqu'un qui n'est dans
aucun groupe reconnu est refusé** et le refus est inscrit au journal d'audit. Le rôle est relu à
chaque connexion ; le retrait d'un groupe ne ferme pas une session déjà ouverte avant sa prochaine
connexion (8 h d'inactivité au plus) : pour couper tout de suite, désactiver le compte dans
« Administration ». L'adresse de retour doit être en HTTPS (sauf `localhost`) : voir
`BACKUP365_TRUST_PROXY` ci-dessus.

Avec `compose.yaml`, renseigner les variables `BACKUP365_OIDC_*` (sauf le secret) dans `.env`
(modèle : `.env.example`). Le secret reste à ajouter, comme celui de la sauvegarde : un secret
`oidc_client_secret` (fichier `./secrets/oidc_client_secret`) listé dans les `secrets` du service
`console` et déclaré en bas du fichier, plus
`BACKUP365_OIDC_CLIENT_SECRET_FILE: /run/secrets/oidc_client_secret` dans son environnement. Sans
ces valeurs, la connexion reste désactivée.

**Vérifier** : sur l'écran de connexion, le bouton « Se connecter avec un compte Microsoft »
apparaît sous le formulaire local ; un membre d'un groupe arrive sur le tableau de bord avec le
rôle attendu ; un compte hors groupe revient à l'écran de connexion avec un message, et une ligne
`auth.login_failed` (`oidc_no_group`) apparaît dans le journal d'audit.

### Créer un compte en ligne de commande (tests de bout en bout, dépannage)

Commande locale, sans route HTTP, qui lit `BACKUP365_DATA_DIR` et le mot de passe **sur
l'entrée standard** (jamais en argument) :

```sh
printf '%s' "$MOT_DE_PASSE" | docker compose exec -T console \
  node dist/admin.js create-admin --username e2e-admin --password-stdin
```

Hors conteneur : `node apps/server/dist/admin.js create-admin --username <nom> --password-stdin`
(après `pnpm run build`). Code de sortie 0 : compte créé (administrateur, sans changement de mot
de passe imposé) ; 1 : nom déjà pris (casse ignorée), nom ou mot de passe refusé ; 2 : usage ou
base illisible ; 3 : compte créé mais événement d'audit non écrit. La création est consignée
(acteur `cli`). Le test de bout en bout de l'hôte (`e2e-produit`) l'appelle avec un nom propre au
test, puis se connecte par `POST /api/auth/login` (`{"username","password"}` → cookie
`b365_session` et `{"csrfToken","user"}`) et joint `x-csrf-token` à ses requêtes `POST`, `PUT`
et `DELETE`. Il n'existe aucune variable d'environnement ni route HTTP ouverte pour créer un
compte de test.

## Sauvegardes inaltérables

Un rançongiciel, ou une personne qui obtient les identifiants du stockage, peut effacer toutes
les sauvegardes. Le verrouillage des objets du stockage S3 (Object Lock) l'en empêche : chaque
objet écrit reste ni effaçable ni modifiable pendant une durée fixée. La page « État des sources »
(administrateurs, section « Protection du stockage », « Protection contre l'effacement ») dit si
le stockage verrouille les sauvegardes et pour combien de temps. Elle revérifie au plus tard une
heure après un changement ; redémarrer la console force la vérification.

**Deux réglages sont nécessaires** : le bucket doit avoir le verrouillage (à activer à sa création
chez la plupart des fournisseurs) et porter une **durée par défaut**. Atlas crée `atlas-<tenant>` avec le
verrouillage, mais sans durée : la console affiche alors « aucune durée n'est réglée » et rien
n'est verrouillé. Elle ne demande aucune durée par sauvegarde (ADR 0025).

- **Mode** : `COMPLIANCE`, personne ne peut lever le verrou avant la fin, pas même le compte
  racine du stockage ; `GOVERNANCE`, un compte qui a le droit `s3:BypassGovernanceRetention`
  peut encore effacer. Contre un rançongiciel, préférer `COMPLIANCE`.
- **Durée** : au moins l'écart entre deux contrôles des sauvegardes (30 jours est un point de
  départ courant). Chaque version d'objet, y compris les petits fichiers techniques d'Atlas, est
  gardée toute la durée : le volume facturé grossit d'autant. Une durée en `COMPLIANCE` ne se
  raccourcit pas.

MinIO (profil `minio` de `compose.yaml`) : après la première sauvegarde, régler la durée du bucket
créé par Atlas ; pour un bucket créé à l'avance, utiliser `mc mb --with-lock`. MinIO ne publie
aucun port : lancer le client `mc` dans un conteneur temporaire sur le réseau de Compose (nom
donné par `docker network ls`, `<dossier>_default` par défaut). Les identifiants passent par la
variable `MC_HOST_local`, visible des autres utilisateurs de la machine le temps de la commande.

```sh
mc() { docker run --rm --network backup365_default \
  -e MC_HOST_local="http://$(cat secrets/s3_access_key_id):$(cat secrets/s3_secret_access_key)@minio:9000" \
  minio/mc "$@"; }
mc mb --with-lock local/atlas-<tenant>            # seulement si le bucket n'existe pas encore
mc retention set --default COMPLIANCE 30d local/atlas-<tenant>
mc retention info --default local/atlas-<tenant>  # vérification
```

Amazon S3 et fournisseurs compatibles qui proposent le verrouillage (Scaleway, OVHcloud, Wasabi,
Backblaze B2, etc.) : activer « Object Lock » à la création du bucket dans leur console, ou par
l'API S3 (ajouter `--endpoint-url https://<point d'accès>` hors d'Amazon ; mettre la région du
bucket dans `LocationConstraint`, et retirer cette option pour `us-east-1`) :

```sh
aws s3api create-bucket --bucket atlas-<tenant> --object-lock-enabled-for-bucket \
  --create-bucket-configuration LocationConstraint=eu-west-3
aws s3api put-object-lock-configuration --bucket atlas-<tenant> --object-lock-configuration \
  '{"ObjectLockEnabled":"Enabled","Rule":{"DefaultRetention":{"Mode":"COMPLIANCE","Days":30}}}'
```

Amazon S3 accepte d'activer le verrouillage sur un bucket existant versionné
(`put-object-lock-configuration` seule) ; MinIO et la plupart des autres fournisseurs le refusent :
il faut alors un nouveau bucket, avec verrouillage, et une nouvelle première sauvegarde. Un plan peut **exiger** le verrouillage
(case « Exiger des sauvegardes verrouillées » de l'étape Objectifs) : si le stockage ne verrouille
pas, la sauvegarde part quand même et l'accueil des administrateurs affiche « Sauvegardes sans
protection contre l'effacement » avec le nom du plan.

## Sauvegarde de la base SQLite

Le volume `console-data` (`/data`) contient `audit.sqlite` (journal d'audit, **à sauvegarder**),
`accounts.sqlite` (comptes locaux et empreintes de mots de passe, **à sauvegarder** : sans elle,
l'écran de premier démarrage réapparaît) et `search.sqlite` (index de recherche, reconstructible).
Copie à chaud, cohérente, du journal (même commande pour `accounts.sqlite`) :

```sh
docker compose exec console rm -f /data/audit.backup.sqlite
docker compose exec console node -e "new (require('node:sqlite').DatabaseSync)('/data/audit.sqlite').exec('VACUUM INTO \'/data/audit.backup.sqlite\'')"
docker compose cp console:/data/audit.backup.sqlite ./audit.backup.sqlite
docker compose exec console rm /data/audit.backup.sqlite
```

Conserver la copie ailleurs que sur la machine, avec les mêmes droits d'accès que les
sauvegardes (elle contient des données personnelles). Intégrité du journal :
`docker compose exec console node dist/audit-verify.js`.

## Ancrage du journal d'audit

Sans copie de sa tête hors de la base, la chaîne du journal ne détecte ni la troncature de fin ni
une réécriture complète (ADR 0004). La console écrit donc une ancre signée (`{seq, headHash, at}`)
dans `audit-anchors.jsonl`, en ajout seul, toutes les `BACKUP365_AUDIT_ANCHOR_INTERVAL_MIN`
minutes si la tête a changé, et à l'arrêt propre. Le volume `console-anchors` (`/anchors`) doit
être **distinct** de `console-data` et, en production, résider sur un autre stockage : remplacer
le volume nommé par un montage vers un partage à instantanés immuables. Sinon l'ancre protège
moins qu'elle ne le laisse croire. Sans `BACKUP365_AUDIT_ANCHOR_DIR`, ou s'il est égal à
`BACKUP365_DATA_DIR` ou contenu dedans, le démarrage journalise un avertissement et
`GET /api/status` indique « ancrage du journal : non configuré ». `audit-verify` contrôle alors
aussi les ancres (code 1 en cas d'écart).

## Dossier de conformité RGPD

Réglages › « Conformité » (administrateurs) produit, pour une période et avec un motif, un dossier
HTML imprimable et deux CSV : les plans de protection (contenu, durée et justification de
conservation, stockage, chiffrement), puis les consultations, exports et restaurations du journal
d'audit, avec le contrôle d'intégrité de la chaîne (ADR 0027). Aucun contenu de mail ni de fichier
n'y figure. Le lieu de stockage indiqué est l'hôte de `BACKUP365_S3_ENDPOINT` et sa région. La
console ne garde pas les fichiers : chaque génération est inscrite au journal d'audit.

## Consommation du stockage

Sources › « Stockage » (administrateurs) montre la place occupée par les sauvegardes, son
évolution sur 30 et 90 jours, la croissance moyenne et la date estimée de saturation (ADR 0028).
La console mesure le bucket une fois par jour et garde 91 mesures dans `storage.sqlite`
(dossier de données, reconstructible : seul l'historique est perdu). Elle ne connaît pas la taille
du disque : renseignez-la avec « Renseigner la capacité » pour obtenir la date estimée et
l'alerte (seuil réglable, 80 % par défaut), affichée sur l'accueil et dans le rapport par mail,
et envoyée au webhook de supervision s'il est réglé (événement `storage.threshold`, voir
`docs/supervision.md`).

## Dépannage : erreurs de l'API

Toute réponse d'erreur de l'API (4xx, 5xx) est journalisée en JSON (`warn` ou `error`) avec la
route, le code d'erreur métier, l'identifiant de requête et le compte, jamais le contenu d'un
mail ni un secret. L'identifiant est aussi dans l'en-tête `x-request-id` et affiché en petit
dans l'interface pour le support. C'est un UUID, différent à chaque requête et d'un démarrage du
serveur à l'autre : il désigne une requête précise (champ `reqId` du journal). Une action de plan ou de restauration refusée
ou en échec (y compris le 403 d'un opérateur) est inscrite au journal d'audit (« Échec
d'accès », le code en motif). Le 503 `audit_unavailable` fait exception : sans journal, rien ne
peut être inscrit, seul le journal du serveur en garde la trace.
