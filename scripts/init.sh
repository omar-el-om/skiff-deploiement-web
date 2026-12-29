#!/usr/bin/env bash
# Crée le fichier .env avec des secrets au hasard. Ne remplace jamais un fichier existant.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -e .env ]; then
  echo ".env existe déjà, rien n'a changé."
  exit 0
fi
umask 077
cat > .env <<ENV
POSTGRES_PASSWORD=$(openssl rand -hex 16)
ADMIN_TOKEN=$(openssl rand -hex 24)
ENCRYPTION_KEY=$(openssl rand -hex 32)
PUBLIC_API_URL=http://localhost:4000
ENV
echo ".env créé. Ton jeton de connexion :"
grep ADMIN_TOKEN .env | cut -d= -f2
