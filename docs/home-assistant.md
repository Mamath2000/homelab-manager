---
title: Home Assistant
description: Publier le homelab dans Home Assistant via MQTT (découverte automatique device-based)
sidebar_position: 4
---

# Home Assistant

Le hub peut publier l'état du homelab — en entier, ou un site — sur le broker MQTT d'un ou plusieurs Home Assistant, avec la **découverte automatique** au format *device-based* : un seul message `homeassistant/device/homelab/OBJET/config` par appareil, qui décrit tous ses composants. Les mises à jour et les vérifications se déclenchent aussi depuis Home Assistant.

## Rôles Home Assistant

Chaque Home Assistant alimenté par le hub est un [rôle](roles.md) **Home Assistant** (`home-assistant`), **porté par le hub** et déclaré dans **Paramètres › Rôles › Déclarer un rôle** dès qu'un rôle `Broker MQTT` existe. Le rôle ne passe **que par l'intégration MQTT** de Home Assistant : ni API, ni jeton ; le hub publie sur le broker auquel ce Home Assistant est relié, avec l'adresse et le compte du rôle broker.

- **Un broker par rôle**, et un broker ne sert qu'à **un seul** rôle Home Assistant : deux Home Assistant reliés à deux brokers différents reçoivent chacun leurs appareils, sans se marcher dessus.
- **Deux modes** :
  - **Tout le homelab** (`full`) : tous les hôtes et équipements, quel que soit leur site ; la publication peut les **répartir par site** (voir plus bas) ;
  - **Un site** (`site`) : seulement les hôtes et équipements de ce site. Les alertes, synthèses et top 5 de l'appareil racine ne portent que sur eux, et l'appareil racine s'appelle **Homelab Manager — &lt;site&gt;**. Les **commandes** reçues ne visent que les hôtes du site.

Exemple : un rôle « Home Assistant » (tout le homelab) sur le broker de vouille, et un rôle « Home Assistant — Jarsay » (site jarsay) sur le broker de jarsay.

L'assistant de déclaration (le même pour modifier, crayon de la carte du rôle) a cinq étapes :

| Étape | Rôle |
|---|---|
| Nom | nom du rôle ; vide : « Home Assistant » ou « Home Assistant — &lt;site&gt; » |
| Broker | le rôle `Broker MQTT` auquel ce Home Assistant est relié (un broker déjà utilisé par un autre rôle Home Assistant est grisé) |
| Périmètre | **Tout le homelab**, ou un site |
| Topics | préfixe de découverte (`homeassistant` par défaut, celui de l'intégration MQTT), préfixe des états et commandes du hub (`homelab-manager` par défaut), URL de l'interface facultative (lien « Visiter » des appareils ; vide : URL du hub des paramètres Agent) |
| Test | vérifie que le broker accepte le compte du rôle broker, sans rien publier |

**Enregistrer** demande un test réussi (une modification qui garde son broker n'est pas retestée) et démarre la publication. Le bouton **Publication** de la carte ouvre l'écran du rôle (`/roles/homeassistant?role=<id>`) : en haut, l'état de la connexion, le broker, le compte, le périmètre, les préfixes, le nombre d'appareils publiés et la dernière publication, avec **Modifier** (l'assistant) et **Supprimer** ; en dessous, la [publication](#publication).

**Appliquer** enregistre la publication sans quitter l'écran ; **Enregistrer** enregistre puis le quitte. **Republier la découverte** (en-tête de l'écran, selon la publication enregistrée) renvoie toutes les configurations de découverte et tous les états, par exemple après la suppression d'un appareil dans Home Assistant ou si des entités restent à « inconnu ». Les configurations et états obsolètes trouvés sur le broker (appareil disparu ou déplacé, ancien format de topic) sont supprimés au passage ; c'est aussi fait à chaque connexion au broker.

:::info Retrait
Supprimer le rôle, le passer sur un autre rôle broker ou changer de préfixe **retire les appareils** du Home Assistant concerné (configurations de découverte et états vidés), puis les publie au nouvel endroit. Un changement d'adresse du même rôle broker (son hôte a changé d'IP) ne retire rien. Changer de périmètre retire de Home Assistant ce qui n'est plus publié.
:::

:::note Migration
À la mise à jour (homelab#361), le pont unique d'avant (Paramètres › Home Assistant) devient un rôle **Home Assistant**, mode tout le homelab, sur le même broker, avec **les mêmes préfixes**, la même publication et le même regroupement : les appareils restent tels quels dans Home Assistant. Un pont encore sur un broker saisi avant les rôles est rattaché au rôle broker de même adresse et de même compte ; s'il n'y en a pas, il n'est pas migré (journal du hub) tant qu'un tel rôle n'est pas déclaré. Les niveaux propres aux hôtes et la case « exclu de Home Assistant » disparaissent : tous les hôtes du périmètre d'un rôle sont publiés.
:::

## Publication

Chaque rôle Home Assistant a **son propre réglage de publication** : ce qui est créé dans son Home Assistant, sur un seul écran. À droite, l'aperçu donne le nombre d'appareils, d'entités et d'actions qui en résultent. **Les alertes couvrent toujours tout le périmètre du rôle**, y compris ce qui n'est pas publié : elles remontent sur Homelab Manager (et l'appareil de site).

### Général

- **Alertes et problème** : toujours publiés (Homelab Manager, et chaque appareil publié).
- **Top 5 CPU / mémoire / disque** : oui / non.
- **Répartition par site** (rôle tout le homelab seulement) : un appareil par site, voir [Appareils créés](#appareils-créés).

### Hôtes

Un choix par ligne : **APT**, **Docker**, **Sauvegardes**.

| Choix | Publié |
|---|---|
| Rien | aucune entité (les alertes du domaine restent dans Alertes et Problème) |
| Synthèse | une entité sur Homelab Manager et sur chaque appareil de site (limitée à ses hôtes), détail en attributs : voir [Synthèses](#synthèses) |
| Par hôte | un appareil par hôte concerné et ses sous-composants : APT pour les hôtes qui ont APT (ou HAOS), une stack pour les hôtes qui ont des stacks gérées, Sauvegardes pour les hôtes sauvegardés |

**Un hôte n'a un appareil que si quelque chose l'apporte** : une ligne en « Par hôte » pour laquelle il a quelque chose, ou l'option Onduleur ou Sessions Windows. Un hôte apporté par Docker seul n'a rien sur APT, et inversement.

**Actions** (APT, Docker) : seulement en « Par hôte », une case par ligne, indépendantes l'une de l'autre :

- APT : **Rechercher les mises à jour** et **Paquets système** (entité `update`) sur le sous-composant APT, **Tout vérifier** sur Homelab Manager (hôtes publiés en ligne) ;
- Docker : **Vérifier les images Docker** sur l'hôte, **Images** (entité `update`) sur chaque stack.

En [publication par vagues](configuration.md#publication-par-vagues), les entités ne montrent que les mises à jour publiées ; une recherche lancée depuis Home Assistant publie aussitôt le résultat des hôtes visés.

Voir [Sécurité des commandes](#sécurité-des-commandes).

### Options

| Option | Effet |
|---|---|
| Onduleur | apporte les hôtes qui ont un onduleur : un sous-composant Onduleur (état, alertes, entités de l'onduleur ; rien sur APT ni Docker) |
| Sessions Windows | apporte les postes Windows : entités de session sur leur appareil |
| Diagnostics | sur les hôtes publiés : système, noyau, IP, dernière vue, alertes des sous-composants ; n'apporte aucun hôte |
| Mettre à jour l'agent | sur les hôtes publiés : entité `update` de l'agent (action) ; n'apporte aucun hôte |

### Rôles du hub

Aucun au départ : **Ajouter** prend un à un les rôles **Omada**, **ESPHome**, **PBS**, **PVE**, **Broker MQTT** et **Logs** (un rôle Home Assistant de site ne propose que ceux de son site ; pour les quatre derniers, c'est le site de l'hôte qui porte le rôle). Chaque rôle ajouté a une entité **Connexion &lt;rôle&gt;** (connectivité), sur Homelab Manager ou sur l'appareil du site du rôle : le dernier relevé du contrôleur Omada, ou la connexion du hub au broker d'ESPHome (inconnue tant qu'elle n'est pas établie). Un rôle Omada ou ESPHome se règle ensuite sur :

| Choix | Publié |
|---|---|
| Alertes | deux entités, **Alertes &lt;rôle&gt;** et **Problème &lt;rôle&gt;**, au même endroit ; aucun appareil |
| Appareils | un appareil par appareil que voit le rôle (appareils du dernier relevé du contrôleur Omada, ESP détectés sur le broker), enregistré comme équipement ou non, sans appareil intermédiaire pour le rôle |

Un appareil porte **État** (connectivité), et avec Diagnostics l'adresse IP et le firmware. **Capteurs CPU / mémoire** (Omada) ajoute les deux mesures. Un appareil enregistré comme équipement porte aussi **Alertes** et **Problème**, et garde l'identifiant qu'il avait comme équipement (mêmes `unique_id`) ; les autres ne sont pas surveillés par le hub et n'ont pas d'alerte. Enregistrer ensuite un appareil comme équipement change donc son identifiant : il est retiré puis annoncé de nouveau. Les sous-équipements d'un ESP n'ont pas d'appareil, leurs alertes comptent avec celles de l'ESP.

Les rôles PBS, PVE, Broker MQTT et Logs ne voient pas d'appareils : rien à régler, aucune alerte. À côté de leur connexion, au même endroit :

| Rôle | Connexion | Entités |
|---|---|---|
| PBS principal | dernier relevé | un capteur par datastore : remplissage en % (attributs `used`, `total`, en octets) |
| PBS hors site | dernier relevé et dernier rapport de l'agent | le remplissage du datastore de destination |
| PVE | dernier relevé | **VM** et **CT** : leur nombre, arrêtés compris |
| Broker MQTT | connexion du hub (sondes, Home Assistant) | **Accès anonyme**, **Comptes gérés** (capteurs binaires) |
| Logs | dernier relevé | **Émetteurs 24 h** |

Un nouveau rôle publie les trois synthèses et le top 5, sans appareil par hôte. Changer un réglage retire de Home Assistant ce qui n'est plus publié : un appareil entier, ou les entités retirées d'un appareil qui reste (actions, diagnostics…).

:::info Migration
À la mise à jour (homelab#448), le niveau de détail de chaque rôle devient sa publication. Les sous-composants publiés restent tels quels (mêmes appareils, mêmes `unique_id`) :

| Avant | Après |
|---|---|
| Minimal | top 5, tout sur Rien |
| Standard | top 5, les trois lignes en Par hôte sans actions, Onduleur |
| Complet | top 5, les trois lignes en Par hôte avec actions, toutes les options |
| Personnalisé | APT, Docker et Sauvegardes cochés passent en Par hôte ; avec les compteurs, les autres lignes passent en Synthèse ; les actions vont aux lignes en Par hôte et à la mise à jour de l'agent |

**Disparaissent de Home Assistant** : les compteurs de Homelab Manager (hôtes, mises à jour, stacks, sauvegardes en retard, datastores, équipements ; leurs valeurs sont dans les attributs des synthèses), les entités de sonde, les appareils d'équipement (ceux d'Omada et d'ESPHome reviennent en ajoutant leur rôle), et les appareils des hôtes que plus rien n'apporte. Les sondes et équipements en panne comptent toujours dans les alertes.
:::

## Appareils créés

Les appareils sont organisés en hiérarchie (`via_device`) : les **alertes remontent** de chaque composant vers son hôte, puis vers Homelab Manager ; le **détail** reste dans les sous-composants.

```text
Homelab Manager
├── pve1                      (un appareil par hôte publié)
│   ├── pve1 · APT            (sous-composant : paquets système)
│   └── pve1 · Onduleur       (sous-composant : onduleur NUT)
├── docker-01
│   ├── docker-01 · APT
│   ├── docker-01 · media     (sous-composant : une stack docker compose)
│   └── docker-01 · traefik
└── …
```

Pour un rôle **tout le homelab**, **Répartition par site** (désactivée par défaut ; absente pour un rôle de site) intercale un appareil par site entre Homelab Manager et ses hôtes :

```text
Homelab Manager
├── Vouillé                   (appareil de site : alertes, problème et synthèses de ses hôtes)
│   └── pve1
└── nas-sans-site             (hôte sans site : sous Homelab Manager)
```

Un site sans hôte ni équipement dans le périmètre n'a pas d'appareil. Les appareils gardent leurs identifiants : activer ou désactiver la case ne fait que changer leur appareil parent.

### Homelab Manager

| Entité | Type |
|---|---|
| Alertes | capteur (nombre) ; attributs `critical` et `alerts` (niveau, hôte, composant, message) |
| Problème | capteur binaire, allumé dès qu'une alerte existe |
| Mises à jour APT, Mises à jour Docker, Sauvegardes | [synthèses](#synthèses), selon la publication |
| Tout vérifier | bouton (actions APT) : `apt-get update` sur les hôtes publiés en ligne |
| Top CPU, Top mémoire, Top disque | capteurs : nom de l'hôte le plus chargé ; attributs `top1_name` … `top5_name` et `top1_cpu` / `top1_mem` / `top1_disk` (%) ; pour le disque, le pire volume de chaque hôte et `topN_volume` |

Les top 5 classent les hôtes en ligne du périmètre, publiés ou non, hors hôtes itinérants (leurs dernières valeurs seraient périmées).

### Synthèses

Une entité par ligne en Synthèse, sur Homelab Manager (tous les hôtes du périmètre) et sur chaque appareil de site (ses hôtes). `unique_id` `homelab_manager_apt_summary`, `…_docker_summary`, `…_backup_summary` (`hm_site_SITE_…` sur un site).

| Entité | Type | Allumée quand | Attributs |
|---|---|---|---|
| Mises à jour APT | capteur binaire `update` | un hôte a des paquets à mettre à jour ou une mise à jour HAOS | `hosts_to_update`, `updates`, `security`, `hosts_to_reboot`, `hosts_to_clean`, `hosts` (20 premiers : `host`, `updates`, `security`, `reboot`, `haos`) |
| Mises à jour Docker | capteur binaire `update` | une stack gérée a des images à mettre à jour | `stacks`, `stacks_to_update`, `to_update` (20 premières : `host`, `stack`, `images`) |
| Sauvegardes | capteur binaire `problem` | un groupe suivi est en retard ou en échec | `groups`, `late`, `failed`, `problems` (20 premiers : `host`, `id`, `state`, `last`) |

Le reste (redémarrage requis, listes périmées, stack en panne) est dans Alertes et Problème.

### Un appareil par hôte

| Entité | Type |
|---|---|
| État | capteur binaire de connectivité (agent connecté au hub : en ligne / hors ligne) ; `unique_id` `hm_ID_etat`, entité `binary_sensor.HOTE_etat` à la création |
| Redémarrage requis | capteur binaire (problème), APT en Par hôte |
| Agent | entité `update` (configuration, option *Mettre à jour l'agent*) : version installée / distribuée par le hub, installable depuis HA ; indisponible quand l’agent est hors ligne |
| Home Assistant OS, Home Assistant Core | entités `update` en lecture seule (hôtes HAOS, APT en Par hôte) : version installée / disponible, sans installation depuis cette entité |
| Vérifier les images Docker | bouton (actions Docker) : compare les images des stacks à leur registre |
| Alertes, Problème | alertes de l'agent et de tous les sous-composants de l'hôte |
| Système, Noyau, Adresse IP, Vu | diagnostic (option *Diagnostics*) |

### Postes Windows

Avec l'option *Sessions Windows*, un [poste Windows](installation.md#postes-windows) a un appareil avec les entités de ses sessions. Elles sont **indisponibles quand l'agent est hors ligne** (poste éteint).

| Entité | Type |
|---|---|
| Utilisateur connecté | capteur binaire (`occupancy`) : au moins une session ouverte |
| Session verrouillée | capteur binaire : toutes les sessions ouvertes sont verrouillées |
| Utilisateurs | capteur : nombre d'utilisateurs connectés ; attributs `users` (noms) et `sessions` (détail : poste, état, ouverture) |

Ni APT, ni Docker, ni entité de mise à jour de l'agent.

### Sous-composant APT

| Entité | Type |
|---|---|
| Paquets système | entité `update` (actions APT) : version installée / disponible, résumé des paquets, **installable depuis Home Assistant** (mise à jour complète) |
| Mises à jour, Mises à jour de sécurité | capteurs |
| Paquets à nettoyer | capteur : paquets supprimables par `apt autoremove` (liste en attribut `packages`) |
| Paquets bloqués, Dernière vérification | diagnostic |
| Alertes, Problème | diagnostic : alertes propres aux paquets |
| Rechercher les mises à jour | bouton (actions APT) : `apt-get update` |

Toutes les entités APT sont **indisponibles quand l'agent est hors ligne** : la disponibilité combine la LWT du hub et l'état de l'agent (`PREFIXE/HOTE/etat/state`, `availability_mode: all`). Le résumé de l'entité `update` signale toujours les paquets qui demanderont un redémarrage.

### Sous-composant Docker (un par stack)

| Entité | Type |
|---|---|
| État | capteur : En marche, Partielle, Arrêtée, Down ; services, images et conteneurs en attribut |
| Conteneurs | capteur : conteneurs en marche / total (`2/3`) |
| Images | entité `update` (actions Docker) : « N mise(s) à jour » quand une image plus récente est publiée ou téléchargée sans être redéployée, **installable depuis Home Assistant** (`docker compose pull` + `up -d`) |
| Alertes, Problème | diagnostic : alertes propres à la stack |

Comme APT, une stack est indisponible quand l'agent est hors ligne. Voir [Docker](docker.md). Une stack non managée n'est pas publiée (son appareil est retiré).

### Sous-composant Onduleur

Un par hôte dont l'agent remonte un onduleur NUT. Détail et seuils : [Onduleur](onduleur.md).

| Entité | Type |
|---|---|
| État | capteur : drapeaux `ups.status` (`OL`, `OB`, `RB`…) |
| Charge batterie, Autonomie, Charge | capteurs (%, s, %) |
| Tension d'entrée | capteur (V) |
| Sur batterie | capteur binaire |
| Batterie à remplacer | capteur binaire (problème) |
| Tension batterie, Alertes, Problème | diagnostic |

Indisponible quand l'agent est hors ligne, comme APT et Docker.

### Sous-composant Sauvegardes

Un par hôte qui a des groupes de sauvegarde suivis (Proxmox Backup Server, Proxmox VE, Home Assistant), avec Sauvegardes en Par hôte.

| Entité | Type |
|---|---|
| Dernière sauvegarde | capteur (horodatage) ; attribut `groups` (identifiant, état, dernière sauvegarde de chaque groupe) |
| Sauvegardes en retard | capteur |
| Alertes, Problème | diagnostic |

### Appareils de site

Avec *Répartition par site* : **Alertes** (nombre ; attributs `critical` et `alerts`) et **Problème**, agrégés sur les hôtes et équipements du site, et les [synthèses](#synthèses) de ses hôtes.

### Sondes et équipements

Ni les [sondes](sondes.md) ni les [équipements](equipements.md) n'ont d'entité dans Home Assistant : une sonde hors service ou un équipement en alerte remonte dans Alertes et Problème de son hôte, de son site et de Homelab Manager.

### Alertes

| Composant | Niveau | Alerte |
|---|---|---|
| Agent | critique | Agent hors ligne (sauf hôte itinérant) |
| Agent | avertissement | Agent jamais connecté |
| Agent | avertissement | Agent à mettre à jour |
| APT | avertissement | Mises à jour de sécurité disponibles |
| APT | avertissement | Redémarrage requis |
| APT | avertissement | Listes de paquets non rafraîchies depuis plus de 2 jours (sauf hôte itinérant hors ligne) |
| APT | avertissement | Home Assistant OS ou Core à mettre à jour (hôtes HAOS) |
| Docker | avertissement | Stack partielle (une partie des conteneurs seulement tourne) |
| Docker | avertissement | Conteneur en mauvaise santé (`unhealthy`) |
| Docker | avertissement | Conteneur qui redémarre en boucle |
| Onduleur | critique | Batterie à remplacer, alarme, sur batterie, batterie faible, surcharge, arrêt forcé |
| Onduleur | avertissement | Charge ou autonomie sous le seuil NUT, auto-test en échec, statut inhabituel |
| Services | critique | Sonde hors service (les sondes inconnues ne comptent pas) |
| Sauvegardes | critique | Vérification ou dernière exécution en échec |
| Sauvegardes | avertissement | Groupe en retard, disparu du PBS, job désactivé ou pas encore appliqué ; VM / CT couvert par aucun job |

« Paquets à nettoyer » n'apparaît qu'avec un agent récent (0.1.1 et plus) : l'agent annonce au hub ce qu'il sait faire.

Une stack arrêtée volontairement ne déclenche pas d'alerte.

## Sécurité des commandes

Le hub ne sait pas qui publie sur le broker : toute commande reçue sur `PREFIXE/APPAREIL/ENTITE/set` est exécutée, sans compte sur le hub. C'est pourquoi seules les **mises à jour** sont publiées en actions, et seulement si on les coche (cases *Actions* des lignes APT et Docker en Par hôte, option *Mettre à jour l'agent*) :

- recherche et installation des mises à jour APT ;
- vérification et mise à jour des images d'une stack (`docker compose pull` + `up -d`) ;
- mise à jour de l'agent (binaire signé).

Ni redémarrage d'un hôte, ni arrêt, démarrage ou redémarrage d'une stack, ni nettoyage des paquets : ces actions se lancent depuis le hub. Chaque commande reçue est écrite dans le journal du hub (topic, action, hôtes) et le job apparaît dans l'activité avec la mention « Home Assistant ».

Le hub signale un broker qui accepte les **connexions anonymes** (rôle Broker MQTT et page Home Assistant) : n'importe qui sur le réseau peut alors lancer ces mises à jour. Sur Mosquitto, désactiver l'accès anonyme et réserver l'écriture des commandes au compte de Home Assistant :

```
# mosquitto.conf
allow_anonymous false
password_file /mosquitto/config/passwd
acl_file /mosquitto/config/acl

# acl
user homeassistant
topic readwrite homeassistant/#
topic write homelab-manager/+/+/set
topic read homelab-manager/#

user homelab-manager
topic readwrite homelab-manager/#
topic readwrite homeassistant/#
```

Adapter `homelab-manager` au préfixe des états choisi, et donner aux autres clients (Zigbee2MQTT, ESPHome…) leur propre compte, sans écriture sur ces topics.

## Topics MQTT

| Topic (retenu) | Contenu |
|---|---|
| `PREFIXE/lwt` | `online` / `offline` (hub connecté ou non) |
| `PREFIXE/APPAREIL/ENTITE/state` | état de l'entité (valeur simple, ou JSON pour l'entité `update`) |
| `PREFIXE/APPAREIL/alerts/attributes` | JSON : `critical` et les 20 premières alertes |
| `PREFIXE/APPAREIL/ENTITE/set` | commande : `PRESS` (bouton), `INSTALL` (update) |

`APPAREIL` est le **nom de l'hôte** en minuscules, sans accents, les autres caractères remplacés par `_` : `pve1`, `pve1_apt`, `pve1_ups`, `pve1_backup`, `pve1_docker_STACK`, et `manager` pour Homelab Manager. Si deux hôtes donnent le même nom, le plus ancien le garde et l'autre reçoit en plus la fin de son identifiant (`pve1_0abc02`).

Topics de découverte, tous sous le *node id* `homelab` : `homeassistant/device/homelab/manager/config` (Homelab Manager), `homeassistant/device/homelab/pve1/config`, `homeassistant/device/homelab/pve1_apt/config`…

Les identifiants des appareils et des entités (`unique_id`) restent fondés sur l'identifiant interne de l'hôte (`hm_ID`, `hm_ID_apt`…). En revanche, un topic de découverte qui change (**hôte renommé**, ou passage des topics `hm_ID` aux noms) oblige le hub à vider l'ancienne configuration avant de publier la nouvelle : Home Assistant supprime puis recrée l'appareil, qui perd sa pièce et les personnalisations de ses entités. Jusqu'à la 0.1.6, les configurations étaient publiées directement sous `homeassistant/device/<identifiant>/config` ; ces anciens topics sont traités de la même façon.

Les valeurs ne sont publiées que lorsqu'elles changent ; tout est republié quand Home Assistant redémarre (`homeassistant/status`) ou avec « Republier la découverte ». Les états d'un appareil dont la découverte vient d'être (re)publiée sont renvoyés une seconde fois quelques secondes plus tard, le temps que Home Assistant crée ses entités. Les tâches lancées depuis Home Assistant apparaissent dans l'activité avec la mention « Home Assistant ».
