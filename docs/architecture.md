# Architecture

```mermaid
flowchart LR
    G[GitHub, GitLab] -->|webhook signé| A[api]
    T[Tableau de bord<br>Next.js] --> A
    L[skiff<br>outil Go] --> A
    A --> P[(PostgreSQL)]
    A -->|tâche| R[(Redis)]
    R --> W[worker]
    W -->|git, docker build| D[Docker<br>ou Kubernetes]
    W -->|journal| R
    V[Visiteur] --> X[proxy]
    X -->|quelle adresse ?| P
    X --> D
```

Quatre processus, un seul rôle chacun :

| Processus | Rôle | Accès à Docker |
|---|---|---|
| `api` | Webhooks, administration, journal en direct | non |
| `worker` | Récupère le code, construit et démarre | **oui** |
| `proxy` | Envoie chaque visiteur vers la bonne version | non |
| `web` | Tableau de bord | non |

Le worker est le seul à contrôler Docker, et il n'expose aucun port.

## Du push à la mise en ligne

1. Le webhook arrive. Sa signature est vérifiée sur les octets exacts reçus.
2. L'API crée un déploiement et marque comme « remplacés » ceux qui sont encore en cours.
3. Le worker récupère ce seul commit, reconnaît le type de projet et construit l'image.
4. Il démarre l'application avec une mémoire et des droits limités.
5. Il attend une vraie réponse HTTP. **Sans réponse, rien n'est publié** et l'ancienne
   version reste en ligne.
6. Une ligne change dans la table `route`. Le proxy envoie alors les visiteurs vers la
   nouvelle version, en une seconde au plus.

## Le retour en arrière

Les cinq dernières versions continuent de tourner. Revenir en arrière change la ligne de
`route` : rien n'est reconstruit.

## Les cas délicats

| Situation | Réponse |
|---|---|
| Deux push rapprochés | Le premier build est interrompu |
| Un vieux build finit après un récent | Il est prêt, mais ne prend pas l'adresse principale |
| L'application plante au démarrage | Échec avec les dernières lignes de son journal |
| Le worker s'arrête brutalement | BullMQ redonne la tâche, qui repart de zéro |
| Le navigateur perd la connexion | Le journal reprend à la dernière ligne reçue |

## Sécurité

- **Forks** : une pull request venant d'un fork n'est jamais exécutée. Son auteur est un
  inconnu et son code aurait accès aux variables secrètes.
- **Variables** : chiffrées en AES-256-GCM, jamais renvoyées par l'API, masquées dans le journal.
- **Dépôts** : seulement `https` vers les hébergeurs autorisés, pour empêcher de viser le
  réseau interne.
- **Commandes** : lancées sans shell, les arguments ne peuvent pas devenir des commandes.
- **Applications** : sans privilèges, avec mémoire, processeur et nombre de processus limités.
- **Tableau de bord** : le jeton reste dans un cookie `HttpOnly`, et l'origine de chaque
  modification est vérifiée. Une page publiée par Skiff partage le même site que le tableau
  de bord en local, `SameSite` seul ne suffirait donc pas.

## Limites connues

- **Ne construis que du code auquel tu fais confiance.** Un conteneur Docker n'est pas une
  machine virtuelle, et un build a accès au réseau.
- Avec Docker, les applications partagent un réseau et peuvent se joindre entre elles. Avec
  Kubernetes, une règle réseau l'interdit.
- Un seul administrateur : pas de comptes ni d'équipes.
- Dépôts publics uniquement.
- La version en ligne redémarre trois fois en cas d'erreur, puis s'arrête sans alerte.
