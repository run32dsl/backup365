# ADR 0025 : verrouillage des sauvegardes contre l'effacement

Statut : **proposé** (issue #652)

## Contexte

L'immuabilité est l'argument principal face aux rançongiciels. Le SDK 7.3.0 (ADR 0019) donne,
dans `checkStorage()`, `objectLockEnabled` et `defaultRetention` (mode et durée) du bucket. Il
accepte aussi une rétention par exécution (`objectLockRequest`), que la console ne demande pas :
rien n'est purgé ni verrouillé par la console (ADR 0009, issue #79). Atlas crée le bucket avec
Object Lock, mais sans rétention par défaut depuis 6.1.0 : dans ce cas, rien n'est verrouillé.

## Décision

- **Ce qui verrouille, c'est la rétention par défaut du bucket.** La console lit l'état sans
  rien changer au stockage : `active` (Object Lock et rétention par défaut, durée en jours, une
  année valant 365 jours, mode `governance` ou `compliance`), `no_retention` (Object Lock sans
  durée), `off` (pas d'Object Lock), `null` (inconnu : vérification impossible, ou bucket pas
  encore créé, que le SDK ne distingue d'un bucket sans Object Lock que par la sonde
  `not_probed`).
- **Même vérification que les écritures conditionnelles** (`StorageCheck`, une sonde par heure,
  ADR 0019) ; `GET /api/status` ajoute `storage.objectLock`, pour les administrateurs seulement,
  comme le reste de la section « Stockage ».
- **Un plan peut exiger le verrouillage** (`requireLock`, faux par défaut, colonne
  `plans.require_lock`, migration 8). Il ne change rien à l'exécution : la sauvegarde part, et
  l'accueil des administrateurs avertit en nommant les plans concernés quand l'état est `off`
  ou `no_retention`. Rien n'est dit tant que l'état est inconnu. Le changement est consigné
  (`plan.update`, `changed:requireLock`).
- **Renvoi à la documentation, en clair** : « guide d'installation, section « Sauvegardes
  inaltérables » (docs/installation.md) ». Pas de lien cliquable : les sources de la console
  n'écrivent aucune adresse distante (`delivery.test.ts`, règle de la CSP), et la console ne sert
  pas sa documentation. Servir `docs/` depuis la console permettrait un vrai lien, plus tard.
  Depuis #663, le renvoi n'apparaît que dans l'avertissement (sauvegardes non verrouillées), sans
  le chemin du fichier : « Prévenez l'exploitant du serveur : la marche à suivre est dans son
  guide d'installation, section « Sauvegardes inaltérables ». ».

## Conséquences

- Pas de rétention par exécution : elle ferait échouer toute sauvegarde sur un stockage sans
  Object Lock, ce que l'issue exclut (« la sauvegarde part avec un avertissement »). À revoir avec
  l'étape 2 de la conservation (ADR 0009).
- Une rétention par défaut garde aussi chaque version des petits objets techniques d'Atlas
  (bail, sonde) pendant la durée : le volume grossit d'autant (documenté).
- Le mode `governance` est affiché comme actif, avec l'avertissement qu'un compte du stockage
  muni d'un droit spécial peut encore lever le verrou.
