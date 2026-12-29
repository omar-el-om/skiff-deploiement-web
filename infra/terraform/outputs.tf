output "admin_token" {
  description = "Jeton de connexion : terraform output -raw admin_token"
  value       = random_password.admin.result
  sensitive   = true
}
