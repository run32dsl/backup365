# Supervision : webhook HTTPS

backup365 peut prévenir votre outil de supervision quand une sauvegarde échoue ou prend du
retard. Il envoie alors un message JSON signé à une adresse web (« webhook ») de votre choix.

## Régler l'envoi

Dans la console, ouvrez **Réglages › Supervision**. Cette page est réservée aux administrateurs.

- **Adresse du webhook** : une adresse en `https://` uniquement. Une adresse en `http://` est
  refusée. Videz le champ pour arrêter l'envoi : le secret est alors effacé.
- **Secret de signature** : 16 caractères au moins. Vous le saisissez une seule fois. Ni la page
  ni l'API ne le réaffichent. Pour changer l'adresse sans changer de secret, laissez le champ vide.
- **Envoyer un essai** : envoie un message `test` à l'adresse enregistrée et affiche le résultat.
  Un essai au plus toutes les 30 secondes.

Chaque modification est inscrite au journal d'audit (`settings.update`, ressource `webhook`). Le
journal garde le nom du serveur, mais ni le chemin de l'adresse (il peut contenir un jeton) ni le
secret.

## Événements envoyés

| `event`             | Quand                                                                                                                                                                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backup.failed`     | Une sauvegarde se termine en échec ou est interrompue. Un message par plan et par passage, avec le nombre d'éléments en échec.                                                                                                                                                  |
| `backup.late`       | Un plan passe « en retard » : aucune sauvegarde réussie depuis plus que son objectif (RPO). Un seul message, jusqu'à ce que le plan revienne à jour.                                                                                                                            |
| `storage.threshold` | Le stockage des sauvegardes atteint le seuil d'alerte réglé dans Sources › Stockage (capacité renseignée). Un seul message, jusqu'à ce qu'il redescende sous le seuil. Le texte donne le pourcentage, la place occupée, la capacité, le seuil et la date estimée de saturation. |
| `test`              | Bouton « Envoyer un essai ».                                                                                                                                                                                                                                                    |

Aucun autre événement n'est envoyé pour l'instant. Quand vous activez l'envoi, les échecs, les
retards et un stockage déjà au seuil ne sont pas envoyés. Sans capacité renseignée, il n'y a pas
de seuil : retirer puis remettre la capacité ne renvoie pas l'alerte si le stockage n'est pas
repassé sous le seuil.

## Format du message

`POST` vers l'adresse, avec le corps en JSON (`content-type: application/json`) :

```json
{
  "version": 1,
  "event": "backup.failed",
  "at": "2026-11-30T10:04:00.000Z",
  "tenant": "00000000-0000-0000-0000-000000000000",
  "plan": { "id": "3f0c…", "name": "Mails de la direction" },
  "workloads": ["mail", "onedrive"],
  "text": "Sauvegarde en échec pour le plan « Mails de la direction » : 2 éléments en échec. La cause est affichée dans la console, page Activités."
}
```

| Champ       | Contenu                                                                                      |
| ----------- | -------------------------------------------------------------------------------------------- |
| `version`   | Version du format : `1`.                                                                     |
| `event`     | Type d'événement (tableau ci-dessus).                                                        |
| `at`        | Date de l'événement, UTC, ISO 8601.                                                          |
| `tenant`    | Identifiant du tenant Microsoft 365 sauvegardé (`BACKUP365_TENANT_ID`), `null` s'il manque.  |
| `plan`      | Identifiant et nom du plan de protection ; `null` pour un essai ou le stockage.              |
| `workloads` | Charges du plan : `mail`, `contacts`, `calendar`, `onedrive`, `sharepoint` ; vide sans plan. |
| `text`      | Phrase simple, en français, à afficher telle quelle.                                         |

Le message ne contient jamais de contenu de mail, de nom de fichier, de boîte, de compte, de site
ni de code d'erreur. Le détail reste dans la console. Le nom du plan est envoyé tel que
l'administrateur l'a saisi : n'y mettez pas de donnée personnelle.

En-têtes :

- `x-backup365-event` : le type d'événement ;
- `x-backup365-signature` : `sha256=` suivi de la signature en hexadécimal.

## Vérifier la signature

La signature est un HMAC-SHA256 du **corps brut** reçu, calculé avec le secret de signature.
Calculez-la sur les octets reçus, avant tout décodage du JSON, puis comparez-la en temps constant.

Node.js :

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function signatureValide(corpsBrut, entete, secret) {
  const attendu = Buffer.from(
    'sha256=' + createHmac('sha256', secret).update(corpsBrut).digest('hex'),
  );
  const recu = Buffer.from(entete ?? '');
  return recu.length === attendu.length && timingSafeEqual(recu, attendu);
}
```

Python :

```python
import hashlib, hmac

def signature_valide(corps_brut: bytes, entete: str, secret: str) -> bool:
    attendu = "sha256=" + hmac.new(secret.encode(), corps_brut, hashlib.sha256).hexdigest()
    return hmac.compare_digest(attendu, entete or "")
```

Refusez un message dont la signature ne correspond pas.

## Réponse attendue et nouveaux essais

Votre serveur répond par un code `2xx` dans les 10 secondes. Les redirections ne sont pas
suivies. Sinon, backup365 fait 3 nouveaux essais, 1, 5 puis 15 minutes plus tard. Après le dernier
échec, il abandonne et écrit une ligne dans le journal du serveur (`webhook de supervision
abandonné après 3 nouveaux essais`), avec le type d'événement et le code (`http_500`, `timeout`,
`unreachable`), sans l'adresse.

L'envoi se fait à part, hors des sauvegardes : un webhook lent ou en panne ne bloque ni ne ralentit
aucune sauvegarde. Les nouveaux essais en attente sont perdus si le serveur redémarre : l'échec
ou le retard reste visible dans la console.

## Où est gardé le réglage

Dans `webhook.sqlite`, dans le dossier de données (fichier `0600`). Le secret doit être relu pour
signer : il est gardé dans ce fichier, comme les autres données du dossier. Protégez ce dossier
et ses sauvegardes.
