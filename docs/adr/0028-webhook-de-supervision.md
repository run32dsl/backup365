# ADR 0028 : webhook de supervision signé en HMAC-SHA256

Statut : **proposé** (issue #655)

## Contexte

Les équipes informatiques supervisent déjà leur parc. Décision du PM du 2026-11-30 : un premier
pas réduit, avec un webhook HTTPS seul et deux événements, « sauvegarde en échec » et « sauvegarde
en retard ». Le message JSON est court et signé en HMAC-SHA256 par le module `crypto` de Node. Il
n'ajoute aucune dépendance et ne bloque jamais une sauvegarde. Les autres événements et syslog
feront l'objet d'issues de suite.

## Décision

- **Réglage** : `webhook.sqlite` (dossier de données, fichier 0600), une ligne avec l'adresse, le
  secret et les curseurs d'envoi. Le secret doit être relu pour signer : il est gardé en clair
  dans ce fichier, et l'API ne renvoie que sa présence (`secretSet`). Adresse `https:` seulement,
  sans identifiant dans l'adresse, 2048 caractères au plus ; secret de 16 à 256 caractères.
- **Détection** : `WebhookService` fait un passage par minute, indépendant du planificateur des
  plans. Il relève les exécutions en échec ou interrompues terminées depuis la dernière signalée,
  comme les alertes par mail (ADR 0023), et envoie un message par plan. Il relève aussi les plans
  passés « en retard » (même jugement que Plans de protection), avec un message à l'entrée dans
  cet état. Un plan créé depuis moins que son RPO n'est pas encore en retard. À l'activation, rien
  d'antérieur n'est envoyé.
- **Envoi** : `WebhookSender` utilise le `fetch` de Node, sans suivre les redirections, avec un
  délai de 10 s. `deliver` rend la main tout de suite. En échec, 3 nouveaux essais (1, 5, 15 min),
  puis une ligne `warn` dans le journal du serveur, avec l'événement et le code, sans l'adresse.
  Les nouveaux essais sont gardés en mémoire : un redémarrage les abandonne.
- **Signature** : `x-backup365-signature: sha256=<hex>`, HMAC-SHA256 du corps brut. Le format est
  décrit dans `docs/supervision.md`.
- **Démo** : une adresse fictive est préréglée et l'envoi est simulé, sans aucune connexion réseau.
- **Traçabilité** : `settings.update` sur la ressource `webhook`, avec le nom du serveur et
  l'indication « secret changé ou gardé », jamais le chemin ni le secret. L'essai n'est pas une
  modification : il n'est pas consigné.

## Conséquences

- Le message sort vers une adresse choisie par un administrateur. Il ne contient que le plan, ses
  charges, le tenant et une phrase, jamais un élément sauvegardé.
- Le secret est lisible par qui lit le dossier de données, comme les autres secrets de l'hôte.
- Un administrateur peut viser un serveur interne : l'adresse n'est pas filtrée au-delà du
  `https:`. La page est réservée aux administrateurs.
