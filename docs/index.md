---
id: index
title: Homelab Manager
description: Administration du homelab — état des hôtes et mises à jour système (APT) depuis une seule interface
sidebar_position: 0
---

# Homelab Manager

Interface unique pour administrer les serveurs, VM et LXC du homelab. Un **hub** (conteneur Docker) centralise l'état des hôtes ; un **agent** léger installé sur chaque hôte le tient à jour et exécute les actions demandées depuis l'interface.

![Tableau de bord](./img/guide/dashboard.png)

## Ce que fait la version actuelle

- **Tableau de bord par site** : une colonne par hôte, regroupée par site, avec un carré par domaine suivi (connexion, mises à jour, Docker, sauvegardes, copie externe, onduleur : voir [Alertes et statuts](alertes.md)) ; chiffres clés (correctifs de sécurité, sauvegardes en échec ou en retard), jauges par site, hôtes des sites principal et VPN regroupés par type (PVE, PBS, VM, LXC, Physique, Windows, WSL), arrivée des alertes sur 30 jours (une ligne par site, pire situation de ses hôtes), actions sur tous les hôtes concernés (correctifs de sécurité seuls, tout APT, images Docker, agents, standardisation, avec confirmation listant les cibles) et listes « à traiter ». Les sites se décrivent dans **Paramètres › Sites et tags** (nom, type Principal / VPN / Externe, ordre d'affichage ; les sites externes d'un seul hôte sont réunis dans une carte) et chaque hôte choisit le sien dans sa fiche.
- **Tags** : plusieurs par hôte, avec une couleur choisie à leur création (depuis la fiche de l'hôte) ; renommés, recolorés ou supprimés dans **Paramètres › Sites et tags**. Filtres par site et par tag sur la page Hôtes. Les groupes des versions précédentes sont devenus des tags.
- **Affichage mobile** (homelab#192 à #204) : sous le point de rupture `md`, les tableaux (Docker, Sauvegardes, Mises à jour, Activité, Comptes) passent en cartes, le détail d'une sauvegarde s'ouvre en fenêtre, la recherche d'hôte est dans l'en-tête, les cibles tactiles font au moins 44 px et les champs 16 px (pas de zoom automatique sur iOS) ; les fenêtres et la frise d'alertes tiennent dans la largeur de l'écran.
- **Inventaire** : OS, noyau, architecture, virtualisation (LXC, KVM…), IP, uptime, état de connexion en temps réel.
- **Mises à jour APT** : paquets à mettre à jour, mises à jour de sécurité, paquets bloqués (`hold`), redémarrage requis, ancienneté des listes de paquets.
- **Actions** : `apt-get update`, mise à jour de tout ou de paquets choisis (`apt-get upgrade`), sur un hôte ou plusieurs à la fois, avec les logs en direct.
- **Mise à jour complète** (`apt-get full-upgrade`) : quand des paquets sont retenus par la mise à jour normale, la carte Paquets de l'hôte les liste et la propose, après une confirmation qui montre aussi les paquets qui seraient supprimés. Un hôte à la fois.
- **Vue par paquet** : voir sur quels hôtes un paquet est en retard et le mettre à jour partout en un clic.
- **Vérification planifiée** : `apt-get update` automatique toutes les 12 h, ou **publication par vagues** (1 à 3 par jour) : les nouveautés attendent la vague suivante, sauf les correctifs de sécurité et le résultat d'une recherche manuelle (voir [Publication par vagues](configuration.md#publication-par-vagues)).
- **Nettoyage** : paquets inutiles (anciens noyaux, dépendances orphelines) supprimables via `apt autoremove`.
- **Mises à jour de sécurité automatiques** (par hôte) : une case des options de l'hôte fait installer et configurer `unattended-upgrades` par l'agent, limité aux dépôts de sécurité et sans redémarrage automatique ; voir [Créer des éléments](creer-des-elements.md#mises-à-jour-de-sécurité-automatiques).
- **Historique** des tâches et de leurs sorties (90 jours).
- **Fiche hôte** : bandeau système et frise des alertes des 30 derniers jours (une ligne par domaine que l'hôte fournit : pire situation de chaque jour, détail au clic) en tête de page ; sur grand écran, l'historique et la console en direct restent visibles à droite, et toute tâche lancée depuis la fiche s'y affiche. Les cartes de la fiche sont réduites par défaut à une ligne (niveau, texte court, micro-visuel) ; un clic ouvre la carte complète, **Focus** n'ouvre que celles en problème, et les cartes ouvertes sont mémorisées par navigateur et par hôte. **Actualiser** demande aussi à l'agent de relire son état local (système, APT, stacks Docker, sauvegardes Home Assistant, onduleur) ; l'agent annonce la capacité `refresh` (requête `refresh` avec des portées facultatives).
- **Docker** : stacks compose des hôtes, état des conteneurs, images à mettre à jour, démarrer / arrêter / redémarrer / mettre à jour, logs et fichiers compose.
- **Onduleur** : état, batterie, autonomie, charge et tensions de l'onduleur d'un hôte (via NUT), indicateur de batterie à remplacer et alertes.
- **Sondes de service** : vérifier depuis le hub qu'un service répond (MQTT, ping, TCP, HTTP), par hôte ou par stack, avec un domaine **Services** dans les alertes et des entités dans Home Assistant.
- **Équipements** : ce qui n'a pas d'agent (switch, point d'accès, passerelle, coordinateur, module domotique) suivi par ses sondes, avec sa fiche, sa frise d'alertes et un bloc dans le tableau de bord.
- **Clés d'API** : comptes sans mot de passe et clés nommées (une par service) pour interroger le hub, par exemple depuis Homepage.
- **Home Assistant** (option) : appareils, alertes et mises à jour publiés via MQTT, avec découverte automatique.

## Page Mises à jour

La page présente les paquets à mettre à jour de tous les hôtes dans une **matrice paquets × hôtes**, correctifs de sécurité (en rouge) d'abord. Le champ de filtre cherche un paquet ou un hôte ; **Sécurité uniquement** et **Masquer les hôtes hors ligne** réduisent la matrice.

- **Sélection** : une case (un paquet sur un hôte), le nom d'une ligne ou d'une colonne par sa case, ou un raccourci : **Sécurité partout**, **Tout**, **Aucun**. Quand les hôtes sont répartis sur plusieurs sites, un bouton par **site** sélectionne toutes les mises à jour de ses hôtes en ligne. Un raccourci remplace la sélection en cours.
- **Synthèse** : paquets, hôtes concernés, correctifs de sécurité et hôtes à redémarrer ; la liste des hôtes permet aussi de les cocher.
- **Barre d'action**, en bas de l'écran : **Mettre à jour la sélection** ou **Sécurité seulement**. Dès que plusieurs hôtes sont visés, une confirmation liste les cibles. Un hôte hors ligne n'est pas sélectionnable.

Sur petit écran, la matrice devient une carte par paquet, avec une pastille par hôte.

## Principes

- **Réseau local uniquement** : rien n'est exposé sur Internet, aucun port à ouvrir sur les hôtes (l'agent se connecte au hub, pas l'inverse).
- **Déploiement simple** : un `docker compose` pour le hub, une commande à copier pour chaque agent.
- **Pas de commande arbitraire** : l'agent n'exécute qu'une liste fixe d'actions.
- **Échanges protégés** : connexion des agents en TLS avec un certificat par agent, commande d'installation à usage unique, agents signés (voir [Sécurité](securite.md)).

## Pages

- [Démarrage rapide](demarrage-rapide.md) : un cas complet, du `docker compose` à la première alerte.
- [Les notions clés](concepts.md) : hub, agent, hôte, équipement, rôle, profil, sonde, états.
- [Créer des éléments](creer-des-elements.md) : où et comment créer chaque élément.
- [Suivi des sauvegardes](suivi-des-sauvegardes.md) : comment sont suivies celles de Proxmox, du PBS et de Home Assistant OS.
- [Installation](installation.md) : hub et agents.
- [Configuration](configuration.md) : variables d'environnement, reverse proxy, données.
- [Docker](docker.md) : stacks compose, mises à jour des images, actions, logs.
- [Onduleur](onduleur.md) : suivi d'un onduleur via NUT, fin de vie de la batterie, alertes.
- [Rôles du hub](roles.md) : brokers MQTT et clusters Proxmox VE, hôte porteur, test, réaffectation.
- [Logs](logs.md) : journaux des hôtes centralisés sur un serveur de logs, page Logs, suivi en direct.
- [Disques](disques.md) : disques, volumes, RAID, Ceph, stockages Proxmox VE et disques des VM / CT de tous les hôtes, sur une page.
- [Sondes de service](sondes.md) : MQTT, ping, TCP et HTTP depuis le hub, brokers MQTT, états et alertes.
- [Équipements](equipements.md) : matériel suivi sans agent, sources automatiques, sondes, tableau de bord.
- [Alertes et statuts](alertes.md) : domaines, éléments suivis, agrégation hôte → site, hôte hors ligne ou itinérant.
- [Home Assistant](home-assistant.md) : intégration MQTT avec découverte automatique.
- [Comptes et profils](comptes.md) : premier démarrage, profils, mots de passe, comptes sans mot de passe, clés d'API.
- [API](api.md) : accès par clé d'API et endpoint `/api/summary` pour les tableaux de bord.
- [Sécurité](securite.md) : connexion des agents, enrôlement, révocation, signature des binaires.
- [Audit de sécurité](audit-securite.md) : bilan de l'audit, précautions à prendre, corrections prévues.
- [Développement et architecture](developpement.md) : architecture, API, lancement local, release.
