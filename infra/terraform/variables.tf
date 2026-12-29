variable "kubeconfig" {
  description = "Fichier de connexion au cluster."
  type        = string
  default     = "~/.kube/config"
}

variable "context" {
  description = "Cluster visé dans ce fichier."
  type        = string
}

variable "registry_host" {
  description = "Adresse du registre d'images."
  type        = string
  default     = "ghcr.io"
}

variable "registry_user" {
  type = string
}

variable "registry_password" {
  type      = string
  sensitive = true
}

variable "max_apps" {
  description = "Nombre maximal d'applications en marche."
  type        = number
  default     = 100
}

variable "max_memory" {
  description = "Mémoire totale des applications."
  type        = string
  default     = "16Gi"
}
