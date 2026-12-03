#!/bin/sh
set -eu

helper_path=/usr/local/libexec/subsonicsync-fatsort-helper
policy_path=/usr/share/polkit-1/actions/org.subsonicsync.fatsort.policy
script_directory=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

if [ "$(id -u)" -ne 0 ]; then
  printf 'L’installation nécessite les droits administrateur. Lancez : sudo %s\n' "$0" >&2
  exit 1
fi

case "${1:-}" in
  "")
    if ! command -v fatsort >/dev/null 2>&1; then
      printf 'fatsort est introuvable. Installez d’abord le paquet fatsort.\n' >&2
      exit 1
    fi
    install -d -o root -g root -m 0755 /usr/local/libexec
    install -d -o root -g root -m 0755 /usr/share/polkit-1/actions
    install -o root -g root -m 0755 "$script_directory/subsonicsync-fatsort-helper" "$helper_path"
    install -o root -g root -m 0644 "$script_directory/org.subsonicsync.fatsort.policy" "$policy_path"
    printf 'Helper installé : %s\nRègle PolicyKit installée : %s\n' "$helper_path" "$policy_path"
    printf 'Le tri est autorisé sans mot de passe pour une session graphique active.\n'
    ;;
  --uninstall)
    rm -f -- "$helper_path" "$policy_path"
    printf 'Helper et règle PolicyKit supprimés.\n'
    ;;
  *)
    printf 'Usage : sudo %s [--uninstall]\n' "$0" >&2
    exit 2
    ;;
esac
