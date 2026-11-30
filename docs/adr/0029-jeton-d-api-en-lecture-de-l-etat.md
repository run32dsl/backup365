# ADR 0029 : jeton d'API en lecture seule de l'état des sauvegardes

Statut : **proposé** (issue #657)

## Contexte

Les solutions établies offrent une API. Celle de la console exige une session et un jeton CSRF :
un script ne peut pas s'en servir. Décision du PM du 2026-11-30 : un premier pas réduit, un jeton
qui ne lit que l'état des sauvegardes. Deux issues suivront : la portée « lancer un plan », puis
`docs/api/openapi.yaml`.

## Décision

- **Création** : par un administrateur connecté, dans **Réglages › Jetons d'API**. Nom (80
  caractères au plus) et durée obligatoires : 30, 90 ou 365 jours. La valeur, `b365_` suivi de 32
  octets aléatoires en base64url, n'est renvoyée qu'une fois.
- **Au repos** : `api-tokens.sqlite` (dossier de données, fichier 0600) ne garde que l'empreinte
  SHA-256 du jeton (`node:crypto`). Un sel ou une dérivation lente (`scrypt`) n'apporte rien à un
  secret aléatoire de 256 bits ; SHA-256 permet de retrouver le jeton par son empreinte.
- **Présentation** : en-tête `Authorization: Bearer <jeton>`. Dès que cet en-tête est présent, le
  cookie de session est ignoré. Le contrôle se fait dans le hook d'authentification, avant toute
  route.
- **Portée** : un jeton valide n'ouvre que `GET /api/overview`, la lecture de l'état de l'accueil.
  Toute autre route sous `/api`, même inconnue, répond 403 `token_scope`. Jeton inconnu, expiré
  ou révoqué : 401.
- **Révocation** : définitive, depuis le même écran. Le jeton reste listé, avec son état.
- **Traçabilité** : création et révocation : `settings.update` sur la ressource `api.token`, au
  nom de l'administrateur, avec l'identifiant du jeton. Usage accepté : `list.view` sur
  `overview`, motif `api_token`. Usage refusé d'un jeton connu : `access.denied` sur `api.token`,
  motif `token_expired`, `token_revoked` ou `token_scope`. L'auteur d'un usage est
  `jeton:<nom>`. Un jeton inconnu n'est pas consigné : il ne désigne personne, et le consigner
  laisserait un anonyme remplir le journal. Sans journal d'audit, aucun jeton n'est servi (503).
- **Démo** : deux jetons fictifs, l'un actif et déjà utilisé, l'autre révoqué. Leur valeur est
  aléatoire et n'est jamais affichée.

## Conséquences

- Un outil de supervision lit l'état sans compte ni session. L'état ne contient que des compteurs,
  des dates et des noms de plans, jamais un élément sauvegardé.
- Chaque lecture par un jeton ajoute une entrée au journal : un outil qui interroge chaque minute
  en ajoute 1 440 par jour. C'est voulu (règle « usage tracé ») ; un intervalle de 5 minutes ou
  plus suffit à une supervision.
- La portée est fixe dans le code (`API_TOKEN_ROUTE`). La portée « lancer un plan » demandera une
  colonne de portée et une migration de `api-tokens.sqlite`.
