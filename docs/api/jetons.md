# Lire l'état des sauvegardes avec un jeton d'API

Un jeton d'API permet à un outil (supervision, script, tableau de bord) de lire l'état des
sauvegardes, le même que sur l'accueil de la console. C'est le premier pas de l'API (issue #657,
ADR 0029) : le jeton ne lance aucun plan et ne lit aucun contenu (mail, fichier, site).

## Créer un jeton

1. Connectez-vous avec un compte administrateur.
2. Ouvrez **Réglages › Jetons d'API**.
3. Donnez un nom au jeton (celui de l'outil qui l'utilisera) et choisissez sa durée : 30, 90 ou
   365 jours. Il n'existe pas de jeton sans fin.
4. Cliquez sur **Créer le jeton** et copiez sa valeur : elle commence par `b365_` et ne sera plus
   jamais affichée. La console n'en garde que l'empreinte.

Un jeton perdu ou qui n'a plus d'usage se révoque depuis le même écran. La révocation est
définitive.

## Lire l'état

Le jeton se passe dans l'en-tête `Authorization`. Rangez-le dans une variable d'environnement,
jamais dans un script enregistré ni dans un historique partagé :

```sh
export BACKUP365_TOKEN='b365_…'   # valeur copiée à la création
curl -sS -H "Authorization: Bearer $BACKUP365_TOKEN" \
  https://backup365.exemple.invalid/api/overview
```

Réponse (extrait) :

```json
{
  "state": "operational",
  "plans": {
    "total": 3,
    "operational": 2,
    "running": 0,
    "queued": 0,
    "failed": 0,
    "late": 1,
    "waiting": 0
  },
  "lastBackupAt": "2026-11-30T02:14:09.000Z",
  "lastBackupPlan": "Messagerie",
  "lastFailure": null,
  "lateBackups": []
}
```

`state` vaut `operational`, `failed`, `pending` (aucun résultat encore) ou `unconfigured` (aucun
plan).

## Réponses d'erreur

| Code | `error`                  | Cause                                                        |
| ---- | ------------------------ | ------------------------------------------------------------ |
| 401  | `token_invalid`          | Jeton inconnu ou mal recopié.                                |
| 401  | `token_expired`          | Jeton arrivé à sa date d'expiration : créez-en un autre.     |
| 401  | `token_revoked`          | Jeton révoqué depuis la console.                             |
| 403  | `token_scope`            | Toute route autre que `GET /api/overview`.                   |
| 503  | `api_tokens_unavailable` | Base des jetons ou journal d'audit illisible sur le serveur. |

## Traçabilité

Chaque création et chaque révocation sont inscrites au journal d'audit (**Activités › Journal**),
au nom de l'administrateur. Chaque usage d'un jeton l'est aussi, au nom `jeton:<nom du jeton>` :
lecture de l'état acceptée, ou refus (jeton expiré, révoqué, route non autorisée). La valeur du
jeton n'apparaît jamais dans le journal.
