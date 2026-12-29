# Prépare un cluster existant : secrets de la plateforme, accès au registre et
# plafond de ressources pour les applications publiées.

terraform {
  required_version = ">= 1.6"
  required_providers {
    kubernetes = {
      source  = "hashicorp/kubernetes"
      version = "~> 2.35"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }
}

provider "kubernetes" {
  config_path    = var.kubeconfig
  config_context = var.context
}

resource "kubernetes_namespace" "platform" {
  metadata {
    name = "skiff"
  }
}

resource "kubernetes_namespace" "apps" {
  metadata {
    name = "skiff-apps"
    labels = {
      "pod-security.kubernetes.io/enforce" = "baseline"
    }
  }
}

resource "random_password" "postgres" {
  length  = 32
  special = false
}

resource "random_password" "admin" {
  length  = 48
  special = false
}

resource "random_id" "encryption" {
  byte_length = 32
}

resource "kubernetes_secret" "platform" {
  metadata {
    name      = "skiff"
    namespace = kubernetes_namespace.platform.metadata[0].name
  }
  data = {
    "postgres-password" = random_password.postgres.result
    "admin-token"       = random_password.admin.result
    "encryption-key"    = random_id.encryption.hex
  }
}

# Le worker envoie les images, puis le cluster les télécharge dans les deux espaces.
resource "kubernetes_secret" "registry" {
  for_each = {
    platform = kubernetes_namespace.platform.metadata[0].name
    apps     = kubernetes_namespace.apps.metadata[0].name
  }
  metadata {
    name      = "registry"
    namespace = each.value
  }
  type = "kubernetes.io/dockerconfigjson"
  data = {
    ".dockerconfigjson" = jsonencode({
      auths = {
        (var.registry_host) = {
          auth = base64encode("${var.registry_user}:${var.registry_password}")
        }
      }
    })
  }
}

resource "kubernetes_resource_quota" "apps" {
  metadata {
    name      = "apps"
    namespace = kubernetes_namespace.apps.metadata[0].name
  }
  spec {
    hard = {
      pods            = var.max_apps
      "limits.memory" = var.max_memory
    }
  }
}
