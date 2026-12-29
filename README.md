# Skiff

[![CI](https://github.com/omar-el-om/skiff-deploiement-web/actions/workflows/ci.yml/badge.svg)](https://github.com/omar-el-om/skiff-deploiement-web/actions/workflows/ci.yml)

Met une application web en ligne à chaque `git push`, crée un aperçu pour chaque pull
request et revient à la version précédente en un clic. Projet personnel.

![Liste des déploiements d'un projet](docs/images/projet.png)

## Ce que fait le projet

- **Mise en ligne automatique** depuis un dépôt GitHub ou GitLab.
- **Aperçu par pull request**, avec sa propre adresse, retiré à la fermeture.
- **Retour en arrière immédiat**, sans reconstruire.
- **Aucune version cassée publiée** : l'application doit répondre avant de remplacer l'ancienne.
- **Journal en direct**, qui reprend au bon endroit après une coupure.
- **Variables secrètes** chiffrées et masquées dans le journal.
- **Docker** sur une machine, ou **Kubernetes** sur un cluster.

Skiff reconnaît un `Dockerfile`, une application Node.js, un site à construire (Vite, Astro)
ou de simples pages HTML.

![Journal d'un déploiement](docs/images/deploiement.png)

## Démarrage

Il faut [Docker Desktop](https://www.docker.com/products/docker-desktop/). Sous Windows,
lance ces commandes dans Git Bash ou WSL.

```bash
bash scripts/init.sh            # crée .env et affiche ton jeton de connexion
docker compose up --build -d
```

Ouvre <http://localhost:3000>, colle le jeton, puis crée un projet avec l'adresse d'un dépôt
public. Le bouton « Déployer le dernier commit » le met en ligne sur
`http://<nom>.localhost:8080`.

Pour essayer avec les exemples de ce dépôt, indique son adresse et le dossier
`examples/static-site` ou `examples/node-app`.

L'application doit écouter sur `0.0.0.0` et sur le port donné par la variable `PORT`.

### Webhooks

À la création, Skiff affiche une adresse et un secret à copier dans les réglages du dépôt.
GitHub et GitLab doivent pouvoir joindre ton ordinateur : en local, utilise un tunnel
(Cloudflare Tunnel, ngrok) vers le port 4000 et mets son adresse dans `PUBLIC_API_URL`.

### Depuis le terminal

```bash
cd cli && go build -o skiff .
export SKIFF_TOKEN=...          # le même jeton
./skiff deploy mon-site
./skiff rollback mon-site
echo "valeur" | ./skiff env set mon-site MA_CLE
```

## Technologies

| Partie | Outils |
|---|---|
| Serveur | TypeScript, Node.js 22, Fastify, PostgreSQL 16, Redis 7, BullMQ |
| Interface | Next.js 16, React 19 |
| Ligne de commande | Go |
| Exécution | Docker, Kubernetes |
| Infrastructure | Terraform, GitHub Actions |

## Organisation

```text
server/src/
  webhooks.ts     signatures et lecture GitHub, GitLab
  pipeline.ts     du commit à la mise en ligne
  proxy.ts        nom de domaine -> bonne version
  api.ts          administration et journal en direct
  drivers/        Git, Docker, Kubernetes
  db/store.ts     toutes les requêtes SQL
web/              tableau de bord
cli/              outil en ligne de commande
k8s/, infra/      installation sur un cluster
examples/         deux applications à déployer
```

## Tests

```bash
cd server && npm install && npm test      # tests unitaires
cd cli && go test ./...
```

Les tests complets utilisent un vrai dépôt Git, de vrais conteneurs, PostgreSQL et Redis :

```bash
docker run -d --name skiff-test-pg -p 5433:5432 -e POSTGRES_USER=skiff \
  -e POSTGRES_PASSWORD=skiff -e POSTGRES_DB=skiff_test postgres:16-alpine
docker run -d --name skiff-test-redis -p 6380:6379 redis:7-alpine
TEST_DATABASE_URL=postgres://skiff:skiff@localhost:5433/skiff_test \
TEST_REDIS_URL=redis://localhost:6380/13 npm test
```

## Documentation

- [Architecture et sécurité](docs/architecture.md)
- [Choix techniques](docs/choix-techniques.md)
- [Installer sur Kubernetes](docs/kubernetes.md)

## Licence

[MIT](LICENSE)
