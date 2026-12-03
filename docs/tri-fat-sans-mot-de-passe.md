# Tri FAT sans demande de mot de passe

SubsonicSync peut trier l’ordre des entrées d’une carte SD ou d’un support USB FAT/exFAT avec FATSort. Par défaut, le tri nécessite une autorisation administrateur. Le helper fourni par le projet permet à PolicyKit d’autoriser cette opération sans demander le mot de passe à chaque lancement.

## Installation (à faire une fois)

Il faut un compte administrateur pour installer le helper. Le paquet `fatsort` doit déjà être installé.

Depuis un terminal, dans le dossier du projet :

```bash
sudo ./scripts/install-fatsort-helper.sh
```

L’installation place un helper appartenant à `root` dans `/usr/local/libexec` et une action PolicyKit dans `/usr/share/polkit-1/actions`. Le tri sans mot de passe est autorisé uniquement depuis une session graphique active. Aucun droit `sudo` sans mot de passe n’est ajouté.

Pour retirer cette configuration :

```bash
sudo ./scripts/install-fatsort-helper.sh --uninstall
```

## Utilisation

1. Choisissez la carte ou le dossier du support dans **Support local**.
2. Cliquez sur **Trier l’ordre de lecture du support** et confirmez.
3. Le support est démonté, trié, puis remonté par l’application.
4. Les sorties de commande et erreurs apparaissent dans le panneau **Sortie console**.

Le helper accepte uniquement une partition non montée, de type FAT ou exFAT, identifiée comme support USB amovible ou carte SD. Le bouton de tri de l’application reste désactivé tant qu’aucun dossier de destination n’est sélectionné.

## Dépannage

- **« Helper introuvable » / autorisation PolicyKit** : vérifiez que l’installation a réussi et redémarrez SubsonicSync. Vérifiez aussi que la session possède un agent PolicyKit graphique.
- **`fatsort est introuvable`** : installez le paquet `fatsort`, puis relancez l’installation du helper si besoin.
- **Partition encore montée** : fermez les applications qui utilisent le support. SubsonicSync la démonte avant d’appeler le helper ; le helper refuse de trier une partition montée.
- **FATSort signale une incohérence** : n’insistez pas avec le tri. Sauvegardez la carte et vérifiez/réparez le système de fichiers avec l’outil adapté (`fsck.fat` pour FAT, `fsck.exfat` pour exFAT).
- **Remontage impossible** : remontez la carte depuis le gestionnaire de fichiers avant de la retirer.

Cette autorisation retire le mot de passe pour cette commande limitée. Le helper est installé avec des permissions root et n’accepte pas les disques fixes ni les systèmes de fichiers autres que FAT/exFAT.
