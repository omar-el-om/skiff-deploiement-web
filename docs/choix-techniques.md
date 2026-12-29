# Choix techniques

## Un proxy maison plutôt que Traefik ou Nginx

Publier ou revenir en arrière revient à changer une ligne en base, dans la même transaction
que l'état du déploiement. Avec Traefik, l'adresse est inscrite sur le conteneur : il
faudrait le recréer. Le proxy tient en 120 lignes et gère aussi les WebSockets. Le
chiffrement TLS reste confié à un vrai serveur frontal.

## BullMQ plutôt qu'une file maison

Verrous, tâches perdues, nouveaux essais : ces points sont faciles à rater. BullMQ les
traite, et la valeur du projet est ailleurs.

## Un flux Redis pour le journal

Redis Pub/Sub oublie les messages envoyés pendant une coupure. Un flux garde chaque ligne
avec un numéro. Le navigateur envoie le dernier numéro reçu et reprend au bon endroit.

## Server-Sent Events plutôt que WebSocket

Le journal va dans un seul sens. SSE passe par du HTTP ordinaire, et le navigateur se
reconnecte tout seul.

## Docker par sa ligne de commande

L'API HTTP de Docker demande de gérer soi-même BuildKit et ses formats. La commande `docker`
le fait déjà. Les arguments sont passés en tableau, sans shell.

## Kubernetes sans bibliothèque

Trois types d'objets et quatre appels suffisent. Le « server-side apply » crée ou met à jour
sans lire l'état d'abord, donc une tâche relancée ne pose pas de problème.

## Go pour l'outil en ligne de commande

Un seul fichier exécutable, sans rien installer. Il n'utilise que la bibliothèque standard.
