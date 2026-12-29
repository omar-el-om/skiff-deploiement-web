# Installer sur Kubernetes

Il faut un cluster avec un contrôleur d'entrée Nginx, un greffon réseau qui applique les
`NetworkPolicy` (Calico ou Cilium) et un registre d'images.

1. **Préparer le cluster**

   ```bash
   cd infra/terraform
   terraform init
   terraform apply -var context=mon-cluster -var registry_user=... -var registry_password=...
   terraform output -raw admin_token
   ```

2. **Adapter** `k8s/platform.yaml` (noms de domaine, registre) et `k8s/kustomization.yaml`
   (adresse des deux images, à construire depuis `server/` et `web/`).

3. **Certificats** : `skiff-tls` pour le tableau de bord et l'API, `apps-tls` pour
   `*.apps.example.com`. Un certificat « * » demande une validation par DNS.

4. **DNS** : `skiff`, `api.skiff` et `*.apps` vers l'adresse du contrôleur d'entrée.

5. **Déployer**

   ```bash
   kubectl apply -k k8s
   kubectl -n skiff rollout status deployment/api
   ```

Le worker contient un Docker privilégié pour construire les images. Place-le sur un nœud
réservé, séparé des autres charges.

Mets le tableau de bord et les applications sur deux domaines différents, comme GitHub le
fait avec `github.io` : une application publiée ne partage alors rien avec le tableau de bord.

## Ce qui est vérifié

La CI installe la plateforme sur un cluster jetable, puis appelle son API et son tableau de bord.
La publication d'une application sur Kubernetes n'est testée qu'avec une fausse API Kubernetes :
elle demande un registre d'images, absent de la CI. Avec Docker, le parcours complet est testé.
