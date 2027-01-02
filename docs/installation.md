---
title: Installation
description: Déployer le hub avec docker compose et installer l'agent sur les hôtes
sidebar_position: 1
---

# Installation

## Le hub

Le hub tourne dans Docker avec sa base MongoDB. Dans un répertoire dédié, récupérer `compose.yml` depuis le dépôt, l'ajuster si besoin (port publié, niveau de logs, reverse proxy), puis :

```bash
docker compose up -d
```

```yaml title="compose.yml"
services:
  hub:
    image: mathmath350/homelab-manager:latest
    container_name: homelab-manager
    restart: unless-stopped
    ports:
      - "3000:3000"           # interface et API : <port publié>:3000
      - "3443:3443"           # agents, en TLS : <port publié>:3443 (à reporter dans Paramètres > Agent s'il diffère)
      # - "4443:4443"         # interface en HTTPS (HTTPS_PORT) : certificat émis par le hub, voir docs/configuration.md
      # proxy sur le même hôte : "127.0.0.1:3000:3000" ; sur une autre machine : "<IP de l'hôte>:3000:3000" + pare-feu
    environment:
      MONGO_URL: mongodb://mongo:27017/homelab
      MONGO_USERNAME: ${MONGO_USERNAME:-}
      MONGO_PASSWORD: ${MONGO_PASSWORD:-}
      HM_MASTER_KEY: ${HM_MASTER_KEY:-}
      LOG_LEVEL: info         # fatal | error | warn | info | debug
      TZ: Europe/Paris        # fuseau du hub : fuseau par défaut des sauvegardes de répertoires
      # SESSION_IDLE_HOURS: 12  # session fermée après 12 h sans utilisation
      # SESSION_MAX_DAYS: 7     # et 7 jours après la connexion dans tous les cas
      # WEBAUTHN_RP_ID: hub.example.org  # passkeys (double authentification) : domaine de l'interface, jamais une IP ; HTTPS avec un certificat valide
      # WEBAUTHN_ORIGIN: https://hub.example.org:8443  # adresse de l'interface, si ce n'est pas https://<WEBAUTHN_RP_ID>
      # MFA_REQUIRED: "true"  # passkey obligatoire pour les admins, enregistrée à leur prochaine connexion (nécessite WEBAUTHN_RP_ID)
      # TRUST_PROXY: "192.168.1.20"  # OBLIGATOIRE derrière un reverse proxy : son adresse (sinon 400 untrusted_proxy) ; "true" : tout client
      # COOKIE_SECURE: "true" # cookie Secure forcé (absente : automatique, Secure dès que la requête arrive en HTTPS)
      # HTTPS_PORT: 4443      # interface aussi en HTTPS ; le port 3000 redirige alors vers lui (HTTP_MODE)
      # HTTPS_SAN: hub.lan,192.168.1.10   # noms et IP ajoutés au certificat émis
    depends_on:
      - mongo
    networks: [default, backend]

  mongo:
    image: mongo:9.0
    container_name: homelab-manager-mongo
    restart: unless-stopped
    command: ["mongod", "--quiet"]    # sans les traces de connexions (très verbeuses)
    environment:
      MONGO_INITDB_ROOT_USERNAME: ${MONGO_USERNAME:-}
      MONGO_INITDB_ROOT_PASSWORD: ${MONGO_PASSWORD:-}
    volumes:
      - ./mongo-data:/data/db           # dossier local : survit à « docker compose down -v »
      - ./mongo-config:/data/configdb
    networks: [backend]

networks:
  backend:
    internal: true                      # MongoDB : joignable par le hub seulement
```

### Options de sécurité (recommandées)

Avant le **premier** démarrage, créer un fichier `.env` à côté du `compose.yml` (modèle : `.env.example` du dépôt) :

```bash
cat > .env <<EOF
MONGO_USERNAME=root
MONGO_PASSWORD=$(openssl rand -hex 24)
HM_MASTER_KEY=$(openssl rand -base64 32)
EOF
chmod 600 .env
```

- `MONGO_USERNAME` / `MONGO_PASSWORD` : la base refuse toute connexion sans mot de passe. Le compte est créé au premier démarrage d'un `mongo-data` vide.
- `HM_MASTER_KEY` : les secrets de la base (clé de l'autorité des agents, jetons PBS, PVE et Omada, mot de passe MQTT) sont chiffrés avec cette clé. **La sauvegarder à part de la base** : sans elle, le hub ne démarre plus et tous les agents sont à réinstaller.

Toutes deux sont facultatives : sans `.env`, le hub fonctionne comme avant. Pour les ajouter à une installation existante, suivre [Migrer une installation existante](securite.md#migrer-une-installation-existante).

### Premier démarrage

Sur une base vide, le hub écrit dans ses logs le mot de passe **temporaire** (24 h, invalidé quand le premier compte a choisi le sien) du compte `superadmin` :

```bash
docker compose logs hub
```

Le mot de passe n'est écrit qu'une fois : les redémarrages suivants ne le changent pas (tant qu'il n'a pas expiré). S'il est perdu, `docker exec homelab-manager hm-admin superadmin` en émet un nouveau.

```text
  Homelab Manager : premier démarrage, aucun compte
  Connexion :      superadmin
  Mot de passe :   ZWFQ8CSOh3hAn28V
```

1. Ouvrir `http://IP_DU_HUB:3000` et se connecter en `superadmin` avec ce mot de passe.
2. Page **Comptes** : créer son compte `admin` (et les autres). Un mot de passe temporaire s'affiche une seule fois.
3. Se déconnecter, se connecter avec son compte et le mot de passe temporaire : l'interface demande d'en choisir un (8 caractères minimum).

Le mot de passe `superadmin` est valable 24 h. Perdu ou expiré : redémarrer le hub (`docker compose restart hub`) en génère un nouveau, tant qu'aucun compte n'existe. Voir [Comptes et profils](comptes.md).

:::warning MongoDB et CPU anciens
MongoDB 5 et plus demande un processeur avec les instructions AVX. Sur du matériel ancien (ou une VM sans AVX exposé), utiliser `image: mongo:4.4`.
:::

:::tip Adresse utilisée par les agents
Les agents joignent le hub en TLS sur le port `3443`, avec le nom d'hôte de l'adresse utilisée dans le navigateur. Si tu ouvres l'interface via un nom ou un reverse proxy que les hôtes ne savent pas joindre, renseigne **URL du hub** dans **Paramètres > Agent**, en `http://` ou `https://` (peu importe : seul son nom d'hôte sert aux agents). Si tu publies le port des agents sur un autre numéro, reporte-le dans **Port TLS des agents**. Détails et exemples : [Adresse des agents](configuration.md#adresse-des-agents).
:::

### Mise à jour du hub

```bash
docker compose pull && docker compose up -d
```

Les données (hôtes, historique, comptes) sont dans le dossier `mongo-data/`, à côté du `compose.yml` (montage local plutôt qu'un volume Docker : un `docker compose down -v` ou un `docker volume prune` ne les supprime pas). Sauvegarde : voir [Données](configuration.md#données).

### Mise à jour de MongoDB

Un `mongod` ne démarre que sur une base dont la `featureCompatibilityVersion` (FCV) est la sienne ou celle d'une version précédente qu'il accepte : `mongo:9.0` accepte `8.0` et `8.3`, pas `7.0`. On monte donc **une étape à la fois** : `mongo:7` → `mongo:8.0` → `mongo:9.0` (depuis `mongo:8`, directement `mongo:9.0`).

MongoDB 9.0 refuse de démarrer sur un hôte dont le noyau Linux est entre `6.19` et `7.0.13` (`uname -r` ; dans un LXC, c'est le noyau de l'hôte).

À chaque démarrage, le hub aligne la FCV sur la version du serveur (ligne `MongoDB 8.0.x: featureCompatibilityVersion 7.0 -> 8.0` dans ses logs), si son compte en a le droit : c'est le cas du compte root de `MONGO_USERNAME`. Sans ce droit, il le signale dans ses logs et démarre quand même ; la FCV est alors à monter à la main (`setFeatureCompatibilityVersion`).

1. Mettre le hub à jour **avant** de changer d'image : sur une base créée en MongoDB 6, il monte la FCV de `6.0` à `7.0`.
2. Faire un dump de la base :
   ```bash
   docker exec homelab-manager-mongo sh -c 'mongodump -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --archive' > mongo-$(date +%F).archive
   ```
3. Passer à l'image suivante (`image: mongo:9.0` dans `compose.yml`, ou `mongo:8.0` d'abord depuis `mongo:7`), puis `docker compose pull && docker compose up -d`.
4. Vérifier la FCV après le redémarrage du hub :
   ```bash
   docker exec homelab-manager-mongo sh -c 'mongosh -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --quiet --eval "db.adminCommand({getParameter: 1, featureCompatibilityVersion: 1})"'
   ```
   Attendu : `version: '9.0'` (`'8.0'` à l'étape intermédiaire).

Sans `MONGO_USERNAME`, retirer `-u … -p …` des deux commandes. Une fois la FCV montée, revenir à l'image précédente ne marche plus : le retour arrière se fait en restaurant le dump sur l'ancienne image (`mongorestore --archive --drop`), avec la même [clé maître](securite.md#base-de-données-et-secrets) si elle est utilisée.

## Les agents

### Prérequis

- Debian ou Ubuntu (APT) avec systemd, y compris sous **WSL2**, **Unraid** ou **Home Assistant OS** (voir plus bas) ; postes **Windows 10 / 11** : voir [Postes Windows](#postes-windows) ;
- `curl` (`apt install curl`) : il vérifie la clé du hub pendant l'installation, ce que wget ne sait pas faire ;
- accès root ;
- accès réseau de l'hôte vers le hub sur le port des agents (`3443` par défaut). Rien n'est à ouvrir sur l'hôte.

### Ajouter un hôte

1. Dans l'interface : **Ajouter un hôte**, saisir un nom et choisir son **site** (décrit dans Paramètres › Sites et tags) et éventuellement des **tags** (un tag nouveau se crée sur place, avec sa couleur).
2. Copier la commande affichée et la lancer **en root** sur l'hôte :

```bash
curl -fsSLk --pinnedpubkey sha256//CLÉ_DU_HUB https://IP_DU_HUB:3443/install.sh | HLM_ENROLL_CODE=CODE sh -s --
```

L'agent génère sa clé privée sur l'hôte, reçoit un certificat du hub, puis passe « En ligne » quelques secondes plus tard et remonte son état.

:::info Commande d'installation
- `--pinnedpubkey` épingle la clé du hub : la commande échoue si un autre serveur répond à sa place.
- `CODE` est **à usage unique et valable 1 h** (`ENROLL_CODE_HOURS`). Il passe par l'environnement de `sh` et non par ses arguments : il n'apparaît pas dans la liste des processus. La commande n'est affichée qu'une fois ; au besoin, **Nouvelle commande d'installation** (engrenage **Options** › **Agent**, sur la fiche ou la liste des hôtes) en génère une autre et annule la précédente.

Détails dans [Sécurité](securite.md).
:::

Sur un cluster Proxmox VE, l'agent peut aussi s'installer sur un CT ou un nœud depuis l'inventaire, sans commande à copier : [Proxmox VE](proxmox-ve.md#installer-lagent-depuis-linventaire).

### Réseau d'accès (LAN ou Tailscale)

Par défaut, l'agent joint le hub à l'adresse de **Paramètres → Agent → URL du hub** (le LAN). Pour un hôte hors du réseau local, qui n'est joignable que par [Tailscale](https://tailscale.com/) :

1. Renseigner à la main **Paramètres → Agent → Adresse du hub sur Tailscale** (nom d'hôte ou IP du hub sur le tailnet, sans `http://` ni port : le port TLS des agents est repris). Tant qu'elle est vide, seul le LAN est proposé.
2. Optionnel, pour les sauvegardes : **Paramètres → Sauvegardes → Adresse du PBS sur Tailscale** (voir [Sauvegardes](sauvegardes.md)).
3. À l'**ajout de l'hôte**, choisir le réseau d'accès **Tailscale** : la commande d'installation (et le jeton Home Assistant OS) portent l'adresse Tailscale du hub.

Le réseau est choisi **par agent, à la création**, et ne se change pas ensuite : pour passer un hôte d'un réseau à l'autre, le supprimer et le réinstaller. La nouvelle commande d'installation d'un hôte existant (**Options** › **Agent**) garde son réseau ; la fiche et la liste affichent un badge **Tailscale**. Le certificat du hub ne change pas : l'agent épingle sa clé, pas son nom.

Un hôte du réseau Tailscale est créé **non géré** (aucune option de [standardisation](standardisation.md) appliquée ni vérifiée), modifiable sur la fiche de l'hôte. Comme tout hôte, il est publié par les [rôles Home Assistant](home-assistant.md#rôles-home-assistant) dont il est dans le périmètre.

#### Hub dans Docker : sidecar Tailscale

Le hub n'a pas besoin d'entrer dans le tailnet : le `compose.yml` du dépôt contient (commenté) un service `tailscale` en **mode userspace** (`TS_USERSPACE`), sans `/dev/net/tun` ni interface ajoutée à l'hôte, donc utilisable dans un conteneur LXC. Il relaie uniquement le port agents `3443` vers le hub ; l'interface (`3000`) n'est pas exposée sur le tailnet, et le TLS mutuel reste de bout en bout (le TCP est relayé sans être terminé).

1. Récupérer `tailscale-serve.json` (relais `tcp:3443` → `hub:3443`, fourni dans le dépôt) à côté du compose :

   ```json
   {"TCP": {"3443": {"TCPForward": "hub:3443"}}}
   ```

2. Console Tailscale (**Settings → Keys**) : générer une clé d'authentification, puis `cp tailscale.env.example tailscale.env` et y mettre `TS_AUTHKEY` (`chmod 600`, déjà gitignoré).
3. Décommenter le service `tailscale` du compose, puis `docker compose --profile tailscale up -d`. Le hub n'est pas recréé, les agents du LAN ne sont pas coupés.
4. Le nœud apparaît dans la console. Reporter son nom (`TS_HOSTNAME`) ou son IP tailnet dans **Paramètres → Agent → Adresse du hub sur Tailscale**.

La clé d'authentification ne sert qu'au premier démarrage (l'identité du nœud est dans `./tailscale`) : `tailscale.env` peut être supprimé ensuite. Retour arrière : `docker compose --profile tailscale down`, puis retirer le nœud dans la console.

Vérifier le relais : `docker exec homelab-manager-tailscale tailscale serve status` doit n'afficher que `tcp:3443 -> hub:3443`.

### Ce que l'installation met en place

| Élément | Emplacement |
|---|---|
| Binaire de l'agent (amd64, arm64 ou arm 32 bits ARMv6/v7) | `/usr/local/bin/homelab-agent` |
| Configuration (adresse du hub), droits 600 | `/etc/homelab-agent/agent.env` |
| Certificat de l'autorité du hub | `/etc/homelab-agent/ca.pem` |
| Clé privée de l'agent (droits 600) et son certificat | `/etc/homelab-agent/agent.key`, `/etc/homelab-agent/agent.crt` |
| État (stacks Docker connues) | `/var/lib/homelab-agent/` |
| Service systemd | `homelab-agent.service` |

```bash
systemctl status homelab-agent
journalctl -u homelab-agent -f
```

### Installer dans un autre répertoire

Pour tout regrouper ailleurs, renseigne **Répertoire d'installation** dans la fenêtre d'installation, ou ajoute `--dir` à la commande :

```bash
curl -fsSLk --pinnedpubkey sha256//CLÉ_DU_HUB https://IP_DU_HUB:3443/install.sh | HLM_ENROLL_CODE=CODE sh -s -- --dir /opt/homelab-agent
```

Binaire, configuration, certificat, clé et état (`state/`) vont alors dans ce répertoire, et le service systemd pointe dessus. Le chemin doit être absolu, sans espace : lettres, chiffres, `.`, `_`, `-`, `/`.

- La mise à jour manuelle et la désinstallation retrouvent seules le répertoire, grâce au service systemd : les commandes de **Paramètres > Agent** ne changent pas.
- Relancer la commande avec un autre `--dir` **déplace** l'installation : l'identité de l'agent suit (pas besoin de nouveau code) et l'ancien emplacement est nettoyé.

### Unraid

Unraid n'a ni systemd ni APT, et son système tourne en mémoire : tout ce qui n'est pas sur la clé USB (`/boot`) ou les disques disparaît au redémarrage. La même commande d'installation fonctionne ; le script détecte Unraid et :

- garde les fichiers de l'agent (binaire, configuration, certificat, clé, stacks connues) dans `/boot/config/plugins/homelab-agent`, ou dans le répertoire donné par `--dir` (un partage sur les disques par exemple) ;
- ajoute une ligne au script de démarrage `/boot/config/go` ;
- au démarrage d'Unraid, cette ligne copie le binaire dans `/usr/local/bin` et lance l'agent, qui est relancé automatiquement s'il s'arrête (après une mise à jour, par exemple). Logs dans `/var/log/homelab-agent.log`.

Sur Unraid, l'hôte remonte son état système et ses **stacks Docker** (voir [Docker](docker.md)). Il n'a pas de mises à jour APT (colonne des mises à jour « non pris en charge », en gris, dans la liste des hôtes) ni de bouton Redémarrer : un redémarrage d'Unraid passe par son interface, qui arrête proprement l'array. La mise à jour automatique de l'agent met aussi à jour la copie gardée sur la clé USB.

### Home Assistant OS

HAOS est une appliance : on n'y lance pas de script. L'agent s'installe comme **application** (add-on) Home Assistant, publiée dans le repo [homelab-manager-haos](https://github.com/Mamath2000/homelab-manager-haos). Elle embarque le binaire de l'agent livré par le hub et tourne sur le réseau de l'hôte : l'agent voit l'interface réelle de la VM, donc sa MAC, et les sauvegardes Proxmox VE de la VM se rattachent à l'hôte (voir [Sauvegardes](sauvegardes.md#lien-hôte--guest-proxmox)).

1. Dans Homelab Manager : **Ajouter un hôte**, puis l'onglet **Home Assistant OS** de la fenêtre d'installation, qui affiche un **jeton d'installation** (adresse du hub, clé épinglée et code à usage unique, valable 1 h).
2. Dans Home Assistant : **Paramètres › Applications › Boutique › ⋮ › Dépôts**, ajouter `https://github.com/Mamath2000/homelab-manager-haos`.
3. Installer **Homelab Manager Agent**, coller le jeton dans l'option `install_token` de l'onglet Configuration, puis démarrer l'application.
4. Activer **Mise à jour automatique** sur l'application.

Au premier démarrage, l'application récupère l'autorité du hub (clé vérifiée par le jeton) et enrôle l'agent ; certificat et clé restent dans les données de l'application. Coller un nouveau jeton réenrôle l'agent. Les erreurs (jeton illisible, hub injoignable, code expiré) sont dans le **Journal** de l'application.

Ce que remonte un hôte HAOS :

- **système** : version de Home Assistant OS, nom d'hôte et virtualisation lus par l'API Supervisor, adresses et MAC de la VM (les interfaces internes de HA et Docker sont ignorées) ;
- **mises à jour de Home Assistant OS et Core** : versions installée et disponible (`/os/info`, `/core/info`), relues à chaque `hello` (toutes les 30 min et à l'actualisation). Une version disponible est un avertissement du domaine **Mises à jour**. L'agent ne lance pas la mise à jour : elle se fait depuis Home Assistant. Le Supervisor, qui se met à jour seul, n'est pas suivi. Agent 1.2.1 ou plus ;
- **rien d'autre** : ni mises à jour APT (« non pris en charge » dans la liste des hôtes), ni stacks Docker, ni standardisation, ni bouton Redémarrer, ni sauvegardes de répertoires (HA sauvegarde déjà ses fichiers).

**Mises à jour.** L'agent ne se met pas à jour lui-même : un binaire remplacé dans le conteneur serait perdu à sa recréation. La version de l'application suit celle de l'agent : à chaque release publiée du hub, une tâche GitHub Actions du repo (lancée à la publication, et chaque jour) publie une nouvelle version de l'application si l'agent a changé, que Home Assistant installe seul avec la mise à jour automatique. Un agent HAOS en retard est signalé sans bouton de mise à jour.

**Désinstallation.** Désinstaller l'application dans Home Assistant, puis supprimer l'hôte dans Homelab Manager.

### WSL2 (Windows)

Une distribution Debian ou Ubuntu sous WSL2 s'installe comme un hôte Debian, avec systemd activé. L'image Debian de WSL ne l'active pas et n'a pas `curl` ; le script s'occupe de systemd :

1. Dans la distribution, en root : `apt update && apt install -y curl` ;
2. Lancer la commande d'installation. Si systemd ne tourne pas, le script ajoute `systemd=true` à la section `[boot]` de `/etc/wsl.conf` (le reste du fichier est conservé) et s'arrête ;
3. Depuis Windows : `wsl --shutdown`, puis rouvrir la distribution ;
4. Relancer **la même commande** : l'agent s'installe en service systemd et passe « En ligne ».

Particularités :

- **Pas de bouton Redémarrer** : un `reboot` arrête la distribution, qui ne redémarre que depuis Windows (`wsl --shutdown` / `wsl -t <distribution>` puis réouverture) ;
- **Pas de Docker** : l'agent ignore Docker sous WSL (même si Docker Desktop y expose son socket). L'hôte remonte son état système, ses mises à jour APT et la standardisation ;
- le système affiché porte la mention « (WSL) », et l'hôte remonte l'IP interne de WSL (le réseau NAT n'empêche rien : c'est l'agent qui se connecte au hub sur le port des agents) ;
- **l'hôte n'est en ligne que quand WSL tourne.** WSL ne démarre pas avec Windows et peut s'arrêter quand plus aucun terminal n'est ouvert. Pour le garder actif pendant la session Windows, créer une tâche planifiée « À l'ouverture de session » qui lance `wsl.exe -d Debian -u root --exec sleep infinity` (nom exact de la distribution : `wsl -l -v`).

### Postes Windows

Un poste Windows 10 / 11 (64 bits) remonte sa **présence**, son **système** (nom, version de Windows, IP, MAC, uptime) et ses **sessions** (utilisateurs connectés, session active, verrouillée ou déconnectée). Il accepte aussi les **commandes à distance** : redémarrer, éteindre et verrouiller une session (voir ci-dessous). Rien d'autre : ni mises à jour, ni Docker, ni standardisation.

1. **Ajouter un hôte**, puis onglet **Windows** de la fenêtre d'installation : télécharger `homelab-agent.exe`.
2. Dans le dossier du fichier, ouvrir **PowerShell en administrateur** et coller la commande affichée :

```powershell
.\homelab-agent.exe install JETON
```

Le jeton est celui de l'add-on Home Assistant OS : adresse du hub, clé épinglée et code à usage unique (1 h). L'agent vérifie la clé du hub, s'enrôle, puis :

| Élément | Emplacement |
|---|---|
| Binaire | `C:\Program Files\homelab-agent\homelab-agent.exe` |
| CA du hub, clé privée et certificat (accès SYSTEM et administrateurs seulement) | `C:\ProgramData\homelab-agent\` |
| Journal (repart de zéro au-delà de 1 Mo) | `C:\ProgramData\homelab-agent\agent.log` |
| Service Windows (démarrage automatique, relancé en cas d'échec) | `homelab-agent` |

Commandes à distance (fiche de l'hôte) :

| Commande | Où | Profil requis |
|---|---|---|
| Verrouiller | bouton sur chaque session non verrouillée du panneau **Sessions** (un helper verrouille la session de l'utilisateur) | `operator` |
| Redémarrer | **Options** › **Danger** | `operator` |
| Éteindre | **Options** › **Danger** : l'hôte ne repart pas seul (sur place ou Wake-on-LAN) | `admin` |

Le redémarrage et l'extinction forcent la fermeture des applications (`shutdown /f`, délai de 3 s). Sur un hôte Linux, **Éteindre** (`systemctl poweroff`) est disponible dans les mêmes conditions que **Redémarrer** : ni Unraid ni WSL.

Particularités :

- **itinérant par défaut** (à la première connexion) : un poste éteint ne lève pas d'alerte ;
- les **sessions** remontent dès qu'elles changent (ouverture, verrouillage, déverrouillage, fermeture), avec un relevé de secours chaque minute ; elles s'affichent dans le panneau **Sessions** de la fiche et dans [Home Assistant](home-assistant.md#postes-windows) ;
- **mise à jour automatique** : comme pour les autres hôtes (voir [Mise à jour des agents](#mise-à-jour-des-agents)), le hub envoie le nouveau binaire, vérifié par sa signature. L'agent range l'ancien `.exe` en `.exe.old` (supprimé au démarrage suivant), le service redémarre sur le nouveau. Si cela échoue, relancer `install` avec le nouveau `.exe` et une nouvelle commande d'installation (**Options** › **Agent**) : l'hôte garde sa fiche et son historique ;
- **désinstallation**, en administrateur : `& "C:\Program Files\homelab-agent\homelab-agent.exe" uninstall`, puis supprimer l'hôte dans Homelab Manager (ce qui révoque son certificat).

### Mise à jour des agents

Le hub distribue les binaires de l'agent livrés avec son image : mettre à jour le hub suffit.

- Chaque agent envoie au hub l'empreinte SHA-256 de son binaire ; s'il diffère de celui du hub pour son architecture, l'agent est signalé **« Agent à mettre à jour »** (cartes et liste des hôtes, fiche de l'hôte, action **Agents** du tableau de bord, Home Assistant).
- Avec **Paramètres → Agent → Mettre à jour les agents automatiquement** (activé par défaut), le hub lance la mise à jour dès qu'un agent obsolète se connecte. Sinon, un bouton « Mettre à jour » est proposé.
- L'agent télécharge le nouveau binaire depuis le hub, vérifie son empreinte et sa signature (agents de release, voir [Sécurité](securite.md)), remplace `/usr/local/bin/homelab-agent` puis s'arrête : systemd le relance aussitôt avec la nouvelle version. En cas d'échec, un nouvel essai automatique a lieu au plus une fois par heure.
- L'en-tête de l'interface affiche la version du hub et celle de l'agent qu'il distribue. L'agent a sa propre version (X.Y.Z), indépendante de celle du hub.
- Après un redémarrage du hub, les agents se reconnectent seuls en quelques secondes : délai de 1 s augmenté de 20 % à chaque échec, plafonné à 30 s, avec un aléa de ±20 %.

### Agents installés avant la connexion TLS

Les premiers agents se connectaient en clair avec un jeton, sur le port 3000. Le hub les refuse désormais : ils apparaissent hors ligne avec le badge **« Réinstallation requise »** (liste « Autres points à traiter » du tableau de bord, filtre « À réinstaller » de la page Hôtes).

Pour chacun, une seule fois : sur la fiche de l'hôte, **Commande d'installation**, puis lancer la commande en root sur l'hôte. L'hôte garde son historique ; l'installation remplace l'ancienne configuration (`/etc/homelab-agent.env` est supprimé). L'ancienne commande de mise à jour (`http://…:3000/install.sh`) échoue avec un message qui renvoie vers l'interface.

### Mettre à jour manuellement ou désinstaller l'agent

Les deux commandes, avec la clé du hub, sont dans **Paramètres > Agent** :

```bash
# mise à jour manuelle (le certificat de l'agent est conservé)
curl -fsSLk --pinnedpubkey sha256//CLÉ_DU_HUB https://IP_DU_HUB:3443/install.sh | sh

# désinstallation
curl -fsSLk --pinnedpubkey sha256//CLÉ_DU_HUB https://IP_DU_HUB:3443/install.sh | sh -s -- --uninstall
```

**Révoquer l'agent** (**Options** › **Danger**, sur la fiche de l'hôte) le déconnecte et refuse son certificat ; supprimer l'hôte fait de même. Aucun des deux ne désinstalle l'agent : lancer la commande de désinstallation sur l'hôte.

## Options d'un hôte

L'engrenage **Options** (administrateurs), dans l'en-tête de la fiche et à droite de chaque ligne de la liste, ouvre une fenêtre à menu de sections :

- **Identité et comportement** : nom, site, tags et itinérance. Un seul bouton **Enregistrer** ; ces réglages restent modifiables hôte hors ligne.
- **Éléments de l'hôte** : capacités et services signalés par l'agent (APT, Docker, redémarrage, mise à jour de l'agent, standardisation…).
- **Agent** : version, authentification et **Nouvelle commande d'installation** (appliquée immédiatement).
- **Danger** (fiche uniquement) : redémarrer, révoquer l'agent, supprimer l'hôte, chacun avec sa confirmation.
