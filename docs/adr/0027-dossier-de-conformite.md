# ADR 0027 : dossier de conformité RGPD exportable

Statut : **proposé** (issue #658)

## Contexte

Un DPO doit pouvoir montrer, sans ouvrir la console, ce que l'organisation sauvegarde, combien de
temps et pourquoi, et qui a consulté, exporté ou restauré des données. Le journal d'audit chaîné
(ADR 0004) et les plans de protection (ADR 0009) contiennent déjà ces informations.

## Décision

- `GET /api/compliance/summary?from=&to=` et `POST /api/compliance/export` (corps `from`, `to`,
  `reason`), **réservés aux administrateurs** : pour un autre rôle, 403 et `access.denied`
  (ressource `compliance`). Période en jours UTC inclus (`AAAA-MM-JJ`), dix ans au plus. Motif :
  mêmes règles que l'export EML (3 à 120 caractères, sans caractère de contrôle).
- **Une trace, avant toute génération** : `item.export`, ressource `compliance`, cible
  `from=…;to=…`, motif saisi. Si elle échoue, la réponse est une erreur et aucun fichier n'est
  produit. Le récapitulatif (comptes seulement) n'est pas tracé. Les accès sont lus avant cette
  trace (#684) : le dossier liste exactement ceux du récapitulatif, jamais lui-même ; un dossier
  généré auparavant y figure comme un export. Son en-tête donne le numéro de sa trace, que le
  contrôle d'intégrité couvre.
- Le serveur rend trois fichiers dans la réponse JSON ; la console les propose au téléchargement
  (adresses `blob:` du navigateur) et **ne les conserve pas** :
  - `dossier-conformite-AAAA-MM-JJ.html` : document autonome, sans script ni ressource externe,
    valeurs échappées, politique de contenu `default-src 'none'` ; imprimable (A4, noir sur blanc) ;
  - `conformite-plans-AAAA-MM-JJ.csv` et `conformite-acces-AAAA-MM-JJ.csv` : UTF-8 avec BOM,
    séparateur `;`, cellules commençant par `=`, `+`, `-`, `@` précédées d'une apostrophe. Le
    fichier des accès donne le numéro et l'empreinte de chaque entrée.
- **Liste autorisée** (`compliance-dossier.ts`) : seules les actions `item.open`, `list.view`,
  `item.export` et `restore.request` sur des ressources nommées une à une deviennent une ligne.
  « Quoi » donne le type, le nombre et la source (boîte, OneDrive, site) ; jamais l'objet d'un
  mail, un chemin ou nom de fichier, ni les critères d'une recherche. Les champs techniques placés
  devant le motif (`from=…;to=…;`, `scope=…;`) sont retirés. Une information absente vaut « Non
  renseigné ». Pour une action où la console ne demande pas de motif (ouverture d'un mail,
  recherche dans une boîte, liste de fichiers), le motif vaut « Non demandé pour cette action »,
  en gris (issue #720). L'étape « Vérifier » ne promet « leur motif » que si chaque ligne en a un ;
  sinon elle donne le nombre de motifs non demandés et absents. Une recherche filtrée sur une
  boîte non identifiée par l'index écrit « boîte non identifiée ». Exiger un motif à l'ouverture
  d'un mail ou à la recherche dans une boîte reste une question ouverte, laissée au PO.
- **Intégrité** : la dernière empreinte est lue, puis `verify()` relit toute la chaîne. Le dossier
  donne le nombre d'entrées contrôlées, l'empreinte de la dernière lue, ou la première anomalie.
  Un journal altéré n'empêche pas la génération : les fichiers portent l'alerte.
- **Stockage et chiffrement** : l'hôte de `BACKUP365_S3_ENDPOINT` et la région ; chiffrement
  « Activé » quand le stockage est configuré (Atlas chiffre toujours avec la phrase de
  chiffrement). Sans stockage : « Non renseigné ». Aucun nouveau réglage.
- Aucune dépendance ajoutée.

## Conséquences

- Les plans sont décrits tels qu'ils sont au moment de la génération ; les plans supprimés et les
  anciennes versions n'y figurent pas (hors périmètre de #658).
- La base des plans refuse déjà un plan sans justification : l'avertissement « plan sans
  justification » de l'étape « Vérifier » ne s'affiche pas avec les plans actuels.
- Les motifs sont repris tels que saisis : le serveur ne peut pas empêcher qu'un motif cite un
  nom de fichier. L'aide du champ demande de n'y mettre ni donnée personnelle ni nom de fichier.
- Le journal de la période est lu en entier en mémoire ; pas de plafond pour l'instant.
- Le dossier n'a pas de nom d'organisation : la console n'en connaît pas.
- Les consultations de liste (recherche, liste de fichiers) sont comptées, une ligne par page
  servie, comme dans le journal.
- Les fichiers transitent en entier dans une réponse JSON : un journal très volumineux sur la
  période donne une réponse lourde. À revoir si cela gêne.
