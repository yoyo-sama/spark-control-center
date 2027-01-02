# Spark Control Center

[![en](https://img.shields.io/badge/lang-en-red)](README.md) [![fr](https://img.shields.io/badge/lang-fr-blue)](README.fr.md)

Spark Control Center est un portail web de contrôle pour une station DGX Spark (puce GB10) : réglage de la machine, configuration des apps IA qui tournent dessus, et gestion de ses conteneurs Docker, le tout depuis le navigateur.

![Docker](https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=white) ![React](https://img.shields.io/badge/React-61DAFB?logo=react&logoColor=black) ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white) ![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)

## Fonctionnalités

La barre latérale comporte quatre sections, cinq sur une machine en cluster :

- **GB10** — la vue d'accueil, étiquetée dynamiquement avec le nom de la machine détectée. Réglage GPU et thermique :
  - **Santé de la plateforme** (lecture seule) : OS et build DGX, noyau, pilote NVIDIA (et concordance du module chargé), CUDA, accès GPU des conteneurs (runtime `nvidia` ou CDI), erreurs Xid des 7 derniers jours, modules DKMS, redémarrage requis, services en échec, paquets à moitié installés ; aussi remonté dans les Insights
  - **Firmware** (lecture seule) : versions des firmwares connus de fwupd et mises à jour disponibles, cartes ConnectX (modèle, firmware, PSID, ports) lues dans sysfs, et versions installées des paquets clés (noyau, pilote NVIDIA, CUDA, Docker, toolkit, paquets DGX)
  - **Historique** : un échantillon de télémétrie par minute conservé 7 jours (CPU, mémoire, utilisation / puissance / température GPU, zone thermique la plus chaude, réseau, disque), fenêtres 1 h / 6 h / 24 h / 7 j avec navigation vers le passé, moyenne et pic par fenêtre
  - **Journal d'activité** : chaque modification faite depuis la console (réglages GB10, vidages du cache, actions sur les conteneurs, déploiements, éditions de config / port / skill) avec son résultat, l'heure et le client ; seuls des détails sûrs sont gardés (valeurs désirées, dépôt déployé sans identifiants, chemins de sauvegarde), jamais de jeton ni de contenu de fichier
  - **Thermique et ventilateurs** (lecture seule) : vitesse des deux ventilateurs ACPI, zones thermiques ACPI (SoC, GPU, clusters CPU, uncore) et versions BIOS / Embedded Controller — exposés depuis le BIOS 5.0 ; les ventilateurs restent pilotés par l'EC
  - **Stockage** (lecture seule) : modèle, technologie (SSD NVMe / SSD / HDD) et interface (génération et voies PCIe), capacité, température de chaque disque, puis point de montage, système de fichiers et espace libre par partition, et **santé SMART** des NVMe (usure, réserve, erreurs média, heures de fonctionnement, arrêts brutaux, volume lu/écrit) via un timer hôte
  - **Mémoire unifiée** : une barre qui répartit la mémoire partagée CPU/GPU entre chaque processus CUDA (avec son conteneur), le reste de l'usage, le cache de pages récupérable et la mémoire libre, les plus gros processus, et un bouton **Vider le cache de pages** appliqué par l'hôte
  - **Espace disque** : ce qui remplit le système de fichiers racine (Docker, dossiers de modèles Hugging Face / Ollama / ComfyUI / LM Studio, répertoires personnels hors modèles, reste du système), mesuré chaque heure par l'hôte avec `du` en priorité basse
  - **Redémarrage propre** : un bouton **Redémarrer** avec confirmation ; l'hôte attend que le GPU soit au repos et refroidi (au plus 5 minutes, annulable pendant l'attente) puis redémarre
  - **Réglages** : plafond d'horloge GPU (préréglages **Équilibré 2200** / **Efficace 1800 MHz**), plafond CPU (cœurs X925), mode persistance, swap, `vm.swappiness`, monitoring thermique
  - **Un interrupteur ne ment jamais** : chaque réglage désiré est comparé à ce que la machine rapporte réellement, avec un état explicite par réglage (`ok`, `pending`, `failed`, `skipped`, `diverged`, `unverified`, `unset`) — certains firmwares GB10 ignorent silencieusement `nvidia-smi -lgc`, et une interface qui se contenterait de renvoyer la demande mentirait
  - **Uniquement ce que vous posez** : les réglages auxquels l'utilisateur n'a pas touché ne sont pas persistés
  - **Conteneur non privilégié** : il ne fait qu'écrire un JSON d'état désiré qu'un oneshot systemd root valide contre une liste blanche stricte et applique (détails plus bas sous « Réglages GB10 »)
- **Apps** — lit et modifie chirurgicalement la configuration des outils IA installés sur l'hôte :
  - **ComfyUI** : les flags de ligne de commande de son `compose.yaml`, et ses scripts utilisateur
  - **opencode** (`opencode.json`) : modèle par défaut, `limit.context`, compaction, chemins/urls de skills
  - **Claude Code** : fichiers de settings, plugins, serveurs MCP, hooks — en lecture seule sauf une courte liste blanche de clés inoffensives
  - **Pipeline d'édition** : aperçu → diff ligne à ligne → avertissements → confirmation explicite → écriture atomique préservant le propriétaire et les droits du fichier, avec un `.bak` horodaté et une vérification par hash de contenu qui refuse un aperçu si le fichier a changé entretemps. Les secrets sont masqués
  - **Gestionnaire de skills partagés** : les mêmes skills sont chargés par opencode et par Claude Code, donc les doublons entre racines sont signalés
  - **Moteur d'insights** : signale les vrais problèmes de cette machine (les règles vivent dans `backend/rules.js`) plutôt que de lister un catalogue
- **Conteneurs**
  - **Liste des conteneurs** : statut, image, politique de redémarrage, **répertoire de lancement** (bind mounts hôtes + WorkingDir) et **lien direct vers l'app** pour chaque port TCP publié
  - **Auto-détection des ports host-network** : les apps en `network_mode: host` (sans ports publiés) voient leurs ports d'écoute détectés via `/proc` (croisement inodes sockets ↔ tables TCP)
  - **Détail conteneur** : stats CPU/RAM (mémoire CPU + VRAM GPU), réseau, graphiques d'historique, configuration (commande, ports, montages)
  - **Terminal interactif** : shell in-browser (xterm.js + WebSocket) dans n'importe quel conteneur actif, avec détection automatique bash/sh et redimensionnement
  - **Déploiement GitHub** : clone → build → run d'un dépôt directement depuis l'UI, avec logs en direct (SSE), timeout et nettoyage automatique
  - **Actions** : start / stop / restart / delete avec confirmation
- **Cluster** (affichée si un câble ConnectX est branché ou si l'app est jumelée) — les deux GB10 côte à côte : GPU, mémoire, CPU, moteurs d'inférence et alertes de santé de chaque machine ; le **lien ConnectX** (adresses, vitesse négociée, MTU, trafic RDMA et TCP/IP) ; les **modèles répartis** sur les deux machines (vLLM, SGLang, Ray, llama.cpp RPC, torchrun) ; la **cohérence** (DGX OS, noyau, pilote, firmware ConnectX, MTU, plafonds), aussi remontée dans les Insights ; boutons **Redémarrer** et **Éteindre** sur chaque machine, avec confirmation
- **DGX Dashboard** — le propre dashboard NVIDIA de la machine, embarqué

En dehors de cette navigation :

- **Dashboard système** : CPU, mémoire, disque, GPU NVIDIA (via `nvidia-smi`), compteurs conteneurs/images/volumes, graphiques temps réel avec dégradés
- **Mises à jour système** : lues depuis apt — compteurs et liste par paquet, en lecture seule (l'installation reste sur l'hôte)
- **Détection automatique de l'identité machine** : vendeur, modèle, BIOS, numéros de série, plateforme DGX, puce, OS, interfaces réseau — ce qui rend l'app portable sur une autre DGX Spark quelle que soit sa marque — le répertoire personnel est détecté automatiquement, la variable `SPARK_HOME` n'est qu'une surcharge
- **Thème sombre / clair** : interface monochrome moderne (police Inter, icônes Lucide, JetBrains Mono pour les données techniques), bascule persistée et défaut selon la préférence système

## Stack

| Composant | Technologies |
|---|---|
| Frontend | React 19, Vite, TypeScript, TailwindCSS v4, xterm.js, Recharts, Lucide |
| Backend | Node.js, Express 5, dockerode, ws (WebSocket), SSE |
| Packaging | Image Docker unique multi-stage (build frontend + backend + compression gzip) |

## Installation

### Prérequis

- [Docker Engine](https://docs.docker.com/get-docker/) ≥ 20.10 avec [Compose v2](https://docs.docker.com/compose/) (`docker compose`)
- Le socket Docker `/var/run/docker.sock` doit être accessible à l'utilisateur qui lance le compose (le backend y accède via un bind mount)
- *(Optionnel)* Pilotes NVIDIA + [nvidia-container-toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html) pour les métriques GPU

### Installer et démarrer

```bash
# 1. Cloner le repo
git clone https://github.com/yoyo-sama/spark-control-center.git
cd spark-control-center

# 2. Construire et démarrer (aucune variable d'environnement requise)
docker compose up -d --build
```

`~/.claude.json` doit exister avant le premier démarrage. Si Claude Code n'a jamais tourné sur la machine, `docker compose up` s'arrête sur `bind source path does not exist` : lancez `touch ~/.claude.json`, puis recommencez.

L'application est disponible sur **http://localhost:8081**.

Tout tourne dans un **conteneur unique** : le backend Node sert à la fois l'API (y compris le terminal WebSocket) et le frontend statique.

### Sans GPU NVIDIA

Le `docker-compose.yml` réserve les GPU via `deploy.resources` (runtime nvidia). Sans GPU — ou sans nvidia-container-toolkit — retirez ce bloc :

```yaml
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: all
              capabilities: [gpu]
```

Tout le reste fonctionne normalement ; la section GPUs reste simplement vide.

### Mettre à jour

Les conteneurs ne se mettent jamais à jour eux-mêmes : ils continuent de tourner sur l'image avec laquelle ils ont été démarrés. Pour mettre à jour une installation existante :

```bash
cd spark-control-center

# 1. Récupérer le dernier code
git pull

# 2. Reconstruire l'image et redémarrer le conteneur
docker compose up -d --build
```

`docker compose up -d --build` s'occupe de tout : il reconstruit l'image unique à partir des nouvelles sources (frontend + backend), arrête le conteneur obsolète et en démarre un nouveau, en réutilisant les réglages de `docker-compose.yml` (socket Docker, `pid: host`, réservation GPU, mappage de port).

La mise à jour est sans risque pour votre environnement :
- le seul état écrit par l'application est l'**historique de télémétrie** (un fichier JSON Lines par jour, 7 jours) et le **journal d'activité** (`audit.jsonl`, rotation à 1 Mo, un fichier précédent conservé) dans le volume nommé `scc-data` : il survit à `docker compose up -d --build` ; `docker volume rm spark-control-center_scc-data` (app arrêtée) l'efface. Pas de base de données, rien d'autre à sauvegarder
- les conteneurs qu'elle gère ne **sont pas affectés** — ils continuent de tourner pendant la mise à jour
- votre préférence de thème est stockée dans le navigateur et survit aux mises à jour

Vérifier la mise à jour :

```bash
docker compose ps        # le conteneur app doit être "Up"
git log --oneline -1     # version installée
```

Pour revenir à une version précédente :

```bash
git checkout <hash-du-commit>
docker compose up -d --build
```

### Arrêter

```bash
docker compose down
```

### Configuration

Aucune configuration n'est nécessaire. Variables optionnelles (via `environment:` du service `app` dans le compose) :

| Variable | Défaut | Description |
|---|---|---|
| `PORT` | `3001` | Port interne du serveur (sert l'API et le frontend) |

> Pour exposer l'UI sur un autre port que 8081, modifiez la section `ports:` du service `app` (ex: `"9090:3001"`).

## Réglages GB10

### Le principe

Le conteneur reste **non privilégié** : l'app écrit `/etc/gb10-tuning/state.json`, l'unité systemd `gb10-tuning.path` détecte le changement et déclenche `gb10-tuning.service` (un oneshot exécuté en root) qui applique les réglages et écrit `result.json`, relu par l'app pour afficher l'état réel.

### Avertissement de sécurité

L'app n'a **pas d'authentification** (choix assumé de la v1) et ce JSON pilote des commandes root — d'où le bind sur `127.0.0.1` et la validation par liste blanche stricte dans `apply.py`.

### Installation

```bash
sudo install -d -m 755 /etc/gb10-tuning
sudo install -m 755 host/gb10-tuning/apply.py /usr/local/sbin/gb10-apply.py
sudo install -m 644 host/gb10-tuning/gb10-tuning.path \
                    host/gb10-tuning/gb10-tuning.service \
                    host/gb10-tuning/gb10-thermal-monitor.service \
                    host/gb10-tuning/gb10-drop-caches.path \
                    host/gb10-tuning/gb10-drop-caches.service \
                    host/gb10-tuning/gb10-reboot.path \
                    host/gb10-tuning/gb10-reboot.service \
                    host/gb10-tuning/gb10-poweroff.path \
                    host/gb10-tuning/gb10-poweroff.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now gb10-tuning.path gb10-tuning.service gb10-drop-caches.path gb10-reboot.path gb10-poweroff.path
```

**Vider le cache de pages.** Ce n'est pas un état désiré (rien à rejouer au boot), d'où un chemin à part : l'app dépose `/etc/gb10-tuning/drop-caches.request` (un identifiant aléatoire, rien d'autre), `gb10-drop-caches.path` lance `gb10-apply.py --drop-caches`, qui supprime la demande, fait `sync` puis écrit `3` dans `/proc/sys/vm/drop_caches` et note la mémoire libérée dans `drop-caches.result`. Au plus un vidage toutes les 30 secondes. Utile sur le GB10 car CUDA ne récupère pas toujours le cache de pages : un gros modèle peut échouer à se charger alors que `MemAvailable` semble suffisant.

**Redémarrage propre.** Même schéma : l'app dépose `/etc/gb10-tuning/reboot.request` (un identifiant aléatoire), `gb10-reboot.path` lance `gb10-apply.py --reboot`, qui supprime la demande puis interroge `nvidia-smi` toutes les 5 secondes et attend 3 mesures de suite à 10 % d'utilisation GPU et 60 °C au plus (au plus 5 minutes : au-delà, il redémarre quand même), avant `sync` et `systemctl reboot`. L'avancement est écrit dans `reboot.result` ; `reboot.cancel`, déposé par le bouton **Annuler**, interrompt l'attente. Garde-fou : rien n'est fait si la machine a démarré il y a moins de 5 minutes. L'API exige `{"confirm": "reboot"}` dans le corps. **Comme l'app n'a pas d'authentification, toute personne qui peut l'ouvrir peut redémarrer la machine** (choix assumé). Idée reprise de `gb10-safe-reboot.sh` de [MyDGX](https://github.com/yadox666/MyDGX) (licence MIT), réimplémentée.

**Extinction.** Même déroulement (attente du GPU, annulation possible) avec des fichiers et une unité à part : `poweroff.request`, `gb10-poweroff.path`, `gb10-apply.py --poweroff`, `systemctl poweroff`. Elle se demande depuis la page Cluster. Pour rallumer la machine, il faut appuyer sur son bouton.

`gb10-thermal-monitor.service` pointe sur `thermal-monitor.sh` par un chemin absolu : systemd n'expanse pas `$HOME`, adaptez donc cette ligne `ExecStart=` à la machine avant d'installer l'unité.

### Désinstallation

```bash
sudo systemctl disable --now gb10-tuning.path gb10-tuning.service gb10-drop-caches.path gb10-reboot.path gb10-poweroff.path
sudo nvidia-smi -rgc
for f in /sys/devices/system/cpu/cpu*/cpufreq; do cat $f/cpuinfo_max_freq | sudo tee $f/scaling_max_freq >/dev/null; done
```

`nvidia-smi -rgc` rend au GPU ses horloges d'usine, la boucle fait de même pour les cœurs CPU.

### Réglages v1 et effets mesurés

| Réglage | Effet mesuré |
|---|---|
| Cause racine des crashs | Un pic de puissance de 14 W à 85 W déclenche la protection de surintensité — **pas** un throttle thermique |
| Plafond d'horloge à 2100 MHz | Génération vidéo ComfyUI (GPU saturé) : 85 W en charge ramenés à ~50 W, 72–79 °C (quasi inchangé), plus de crash ([forum NVIDIA](https://forums.developer.nvidia.com/t/unlocking-the-power-of-the-spark-in-comfyui-no-crashes/360336)) |
| Plafond à 2200 MHz (variante) | Service LLM vLLM, **moyenne** sur 8 min (le décodage est limité par la mémoire, le GPU attend souvent) : 63 W → 40 W, pic 90 → 78 °C, plus de throttling thermique, au coût de 1% en décodage et 3,9% en préfill ([agjs/gb10-clock-cap](https://github.com/agjs/gb10-clock-cap)). Non comparable à la ligne 2100 MHz : charge et mesure différentes |
| Plafond CPU à 3000 MHz sur les cœurs X925 | S'ajoute au plafond GPU. Pendant que le GPU calcule, vLLM laisse 2 ou 3 gros cœurs tourner à vide à 3,9 GHz, et CPU et GPU partagent le même budget : avec le GPU déjà à 1800 MHz, plafonner les X925 (`cpu5-9`, `cpu15-19`) via `scaling_max_freq` de cpufreq a fait gagner encore 10 à 15 W et ramené le pic de 84–90 °C vers ~70 °C, sans perte de performance ([forum NVIDIA](https://forums.developer.nvidia.com/t/lets-optimize-dgx-spark/387929)). Jamais sous 2808 MHz (le max des cœurs A725) ; les gros cœurs sont détectés par `cpuinfo_max_freq`, les A725 ne sont donc jamais touchés. `gb10-tuning.service` passe `After=nv-cpu-governor.service`, qui réécrit les fréquences au boot, et l'app relit `scaling_max_freq` pour signaler un plafond écrasé |
| Limite de puissance | `nvidia-smi -q -d POWER` renvoie `Power Limit: N/A` sur ce GPU — le plafond d'horloge est le **seul** levier, aucune limite en watts n'est réglable |
| `CUDA_CACHE_MAXSIZE=4294967296` | 20 s/step → 6,6 s/step (×3) |

### Avertissement swap

`swapoff` sous pression mémoire peut déclencher un OOM kill — d'où le garde-fou (refus si plus de 512 MiB de swap sont actuellement utilisés).

### Réserve d'honnêteté

Certaines unités GB10 ignorent `nvidia-smi -lgc` selon leur firmware — l'UI compare donc l'état désiré à l'état réel et signale toute divergence.

### Variables d'environnement

- Recommandées : `CUDA_CACHE_MAXSIZE=4294967296`, `NCCL_P2P_DISABLE=1`
- À bannir : `CUDA_CACHE_DISABLE=1`, `PYTORCH_NO_CUDA_MEMORY_CACHING=1` (fragmentation mémoire et OOM)

### `GB10_STATE_DIR`

Cette variable d'environnement surcharge le répertoire d'état (backend et script), ce qui permet de tester sans toucher `/etc`.

## Mises à jour système

### Le principe

Les endpoints `/api/v1/updates/*` du DGX Dashboard exigent leur propre authentification et n'écoutent que sur `127.0.0.1`, injoignable depuis ce conteneur — la console lit donc la vraie source : apt, via les fichiers déjà entretenus par l'hôte.

Le flux est **à sens unique, hôte → app** : `dgx-updates.timer` tourne chaque heure sur l'hôte et écrit `/var/lib/spark-control-center/updates.json`, que cette app ne fait que lire. Contrairement au pipeline `gb10-tuning`, rien de ce que l'app écrit ne déclenche jamais de commande côté hôte : aucune liste blanche n'est nécessaire ici.

- Les compteurs (`85 mises à jour`, `14 de sécurité`) viennent de `updates.json`, où `dgx-updates.sh` range la sortie lisible par machine de `/usr/lib/update-notifier/apt-check` (les mêmes chiffres qu'update-notifier). Sans le timer, ils retombent sur `/var/lib/update-notifier/updates-available`, entretenu par `apt-daily.timer` ; ce fichier suit la langue du système et seules ses phrases anglaises sont comprises.
- Le script lance `apt` avec `LC_ALL=C` : en français, `apt list` écrit `[pouvant être mis à jour depuis : …]` et la liste de paquets sortait vide.
- La liste par paquet (nom/version actuelle/candidate) vient de `updates.json`, entretenu par `dgx-updates.timer` ci-dessous.
- L'installation des mises à jour se fait toujours via le DGX Dashboard ou `apt` sur l'hôte — pas depuis cette console.

### Installation

```bash
sudo install -m 755 host/dgx-updates/dgx-updates.sh /usr/local/sbin/dgx-updates.sh
sudo install -m 644 host/dgx-updates/dgx-updates.service \
                    host/dgx-updates/dgx-updates.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now dgx-updates.timer
```

### Désinstallation

```bash
sudo systemctl disable --now dgx-updates.timer
sudo rm /usr/local/sbin/dgx-updates.sh /etc/systemd/system/dgx-updates.service /etc/systemd/system/dgx-updates.timer
```

### Variables d'environnement

- `UPDATES_OUT` (script) : surcharge le chemin de sortie JSON, pour tester sans toucher `/var/lib`.
- `UPDATE_NOTIFIER_FILE`, `APT_STAMP_FILE`, `UPDATES_JSON` (backend) : surchargent les trois chemins d'entrée, pour tester.

Sans le timer installé, `/api/updates` renvoie quand même 200 avec `pipelineInstalled: false` et une `note` expliquant l'absence de la liste des paquets — les compteurs de synthèse (qui ne dépendent pas du timer) restent inchangés.

## Santé de la plateforme

Pilote, CUDA, noyau et runtimes Docker sont lus par l'app elle-même. Le reste demande root ou des chemins de l'hôte, d'où le même flux **à sens unique hôte → app** : `dgx-health.timer` lance `dgx-health.py` au boot puis toutes les 15 minutes, qui lit `journalctl -k` (erreurs Xid NVIDIA des 7 derniers jours), `dkms status`, `/var/run/reboot-required`, `systemctl list-units --state=failed`, `dpkg --audit`, `nvidia-ctk --version`, `/usr/local/cuda/version.json`, `fwupdmgr get-devices` / `get-updates` (métadonnées en cache uniquement, jamais rafraîchies) et `dpkg-query` pour les paquets clés, puis écrit `/var/lib/spark-control-center/health.json`. Toutes les commandes ne font que lire.

Une fois par heure, le même script mesure aussi avec `du -sx` ce qui occupe le système de fichiers racine : `/var/lib/docker`, les dossiers de modèles connus (`~/.cache/huggingface`, `~/.ollama`, `~/comfyui-spark/models`, `~/.cache/torch`, `~/.lmstudio/models`, `/usr/share/ollama/.ollama`, `/var/lib/ollama`) et chaque `/home/<user>` hors modèles ; le reste du disque utilisé est « système et le reste ». Le service tourne en `Nice=19` et `IOSchedulingClass=idle` pour ne pas gêner une inférence en cours.

- **Critique** : `nvidia-smi` échoue (par exemple « Driver/library version mismatch »), ou Xid matériel/firmware (48, 63, 64, 74, 79, 92, 94, 95, 119, 120). **Avertissement** : module nvidia chargé plus ancien que les paquets du pilote (redémarrer), aucun accès GPU pour les conteneurs (ni runtime `nvidia`, ni CDI), Xid applicatif (13, 31, 43…), module DKMS non installé, redémarrage requis, services en échec, paquets à moitié installés.
- Sans le timer, ces lignes apparaissent « inconnu » ; le reste fonctionne.

Idée reprise de [MyDGX](https://github.com/yadox666/MyDGX) (licence MIT), réimplémentée.

### Installation

```bash
sudo install -m 755 host/dgx-health/dgx-health.py /usr/local/sbin/dgx-health.py
sudo install -m 644 host/dgx-health/dgx-health.service \
                    host/dgx-health/dgx-health.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now dgx-health.timer
```

### Désinstallation

```bash
sudo systemctl disable --now dgx-health.timer
sudo rm /usr/local/sbin/dgx-health.py /etc/systemd/system/dgx-health.service /etc/systemd/system/dgx-health.timer
```

## Santé du stockage

La page SMART d'un NVMe demande root (ioctl d'administration sur `/dev/nvmeN`). Même principe que les mises à jour, **sens unique hôte → app** : `nvme-smart.timer` lance `nvme-smart.py` au boot puis toutes les 15 minutes, qui lit `nvme smart-log -o json` (ou, à défaut, `smartctl -a`) et écrit `/var/lib/spark-control-center/nvme-smart.json`, déjà monté en lecture seule dans le conteneur. L'app ne déclenche rien.

- État **Critique** : bit d'alerte critique levé par le disque, ou réserve sous le seuil du constructeur. **Avertissement** : erreurs média, 80 % de l'endurance nominale consommée, ou temps passé au-delà de la température critique. Un constat apparaît alors aussi dans les Insights.
- Un instantané de plus d'une heure est signalé « stale » (timer arrêté).
- « Arrêts brutaux » (`unsafe_shutdowns`) compte chaque coupure sans arrêt propre : freezes et resets forcés compris.
- Il faut `nvme-cli` (`sudo apt install nvme-cli` s'il manque) ou `smartmontools`.

Idée reprise de [MyDGX](https://github.com/yadox666/MyDGX) (licence MIT), réimplémentée.

### Installation

```bash
sudo install -m 755 host/nvme-smart/nvme-smart.py /usr/local/sbin/nvme-smart.py
sudo install -m 644 host/nvme-smart/nvme-smart.service \
                    host/nvme-smart/nvme-smart.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now nvme-smart.timer
```

### Désinstallation

```bash
sudo systemctl disable --now nvme-smart.timer
sudo rm /usr/local/sbin/nvme-smart.py /etc/systemd/system/nvme-smart.service /etc/systemd/system/nvme-smart.timer
```

## Cluster

### Le principe

Deux GB10 reliés par leur port ConnectX (guide NVIDIA [Connect Two Sparks](https://build.nvidia.com/spark/connect-two-sparks)). Chaque machine garde sa propre app sur `127.0.0.1`. Un second conteneur, le **relais** (`peer`), est le seul point que l'autre machine peut joindre : il écoute sur l'adresse du câble uniquement, exige un jeton partagé et n'accepte que deux requêtes : lire l'état de la machine, et lui demander un redémarrage, une extinction ou leur annulation. Il n'a ni `docker.sock`, ni montage, ni privilège. Ces deux boutons sont la seule action possible d'une machine sur l'autre ; ils demandent les unités `gb10-reboot` et `gb10-poweroff` sur la machine visée (« Réglages GB10 »). **Toute personne qui peut ouvrir l'une des deux apps peut donc éteindre les deux machines.**

Le jeton circule en HTTP simple : à utiliser sur le câble direct entre les deux machines, pas sur un réseau partagé.

### Installation

Relever l'adresse ConnectX de chaque machine (`ip -br addr`, interfaces `enp1s0f…`), créer un jeton une seule fois (`openssl rand -hex 32`), puis sur **chaque** machine ajouter au fichier `.env`, à côté de `docker-compose.yml` :

```bash
COMPOSE_PROFILES=cluster
CLUSTER_BIND=10.100.0.2      # adresse de CETTE machine
CLUSTER_PEERS=10.100.0.1     # adresse de l'AUTRE machine
CLUSTER_TOKEN=…              # le même jeton des deux côtés
```

```bash
chmod 600 .env
docker compose up -d --build
```

Les deux adresses sont inversées sur la seconde machine. Le relais écoute sur le port 8082 ; `docker compose logs peer` dit s'il attend encore l'adresse du câble.

### Désinstallation

`docker compose rm -sf peer`, retirer ces lignes de `.env`, puis `docker compose up -d`.

## Structure

```
├── backend/
│   ├── index.js        # API REST, WebSocket exec, déploiement GitHub, fichiers statiques
│   ├── cluster.js      # Vue cluster (cette machine + l'autre), avec clusterlink.js et workloads.js
│   ├── peer.js         # Relais de cluster (conteneur séparé, seul point joignable par l'autre machine)
│   ├── firmware.js     # Firmware (fwupd, ConnectX) et versions installées
│   ├── history.js      # Historique de télémétrie (échantillon par minute, JSONL par jour, 7 jours)
│   ├── audit.js        # Journal d'activité (middleware sur chaque requête qui modifie)
│   ├── health.js       # Contrôles de santé de la plateforme
│   ├── memory.js       # Mémoire unifiée + demande de vidage du cache de pages
│   ├── gb10.js         # État désiré/réel GB10
│   ├── apps.js         # Registre des apps + pipeline d'édition
│   ├── skills.js       # Gestionnaire de skills partagés
│   ├── insights.js     # Moteur d'insights
│   ├── rules.js        # Catalogue de règles d'insights
│   ├── machine.js      # Identité machine
│   ├── updates.js      # Mises à jour système
│   ├── hostports.js    # Détection des ports d'écoute (conteneurs host-network)
│   ├── metrics.js      # Métriques système / GPU / stats conteneurs
│   ├── *.test.js       # Suites de tests (node --test)
│   └── fixtures/       # Fixtures de test
├── frontend/
│   ├── src/
│   │   ├── components/ # Dashboard, ContainerDetail, Terminal, DeployModal…
│   │   ├── lib/        # hook de thème dark/light
│   │   ├── types.ts
│   │   └── App.tsx
│   └── vite.config.ts  # Proxy /api pour le dev local
├── host/
│   ├── gb10-tuning/    # apply.py + son test, unités systemd .path/.service
│   ├── dgx-health/     # Snapshot de santé plateforme (+ son test), service et timer systemd
│   ├── dgx-updates/    # Script de snapshot, service et timer systemd
│   └── nvme-smart/     # Snapshot SMART des NVMe (+ son test), service et timer systemd
├── Dockerfile          # Image unique multi-stage (build frontend + backend)
└── docker-compose.yml
```

## API

| Méthode | Route | Description |
|---|---|---|
| GET | `/api/containers` | Liste des conteneurs (+ ports détectés, répertoires) |
| GET | `/api/containers/:id` | Détail d'un conteneur |
| GET | `/api/containers/:id/stats` | Stats live (CPU/RAM/réseau/VRAM) |
| POST | `/api/containers/:id/start\|stop\|restart` | Actions du cycle de vie |
| DELETE | `/api/containers/:id` | Suppression |
| GET | `/api/system` | Métriques système + GPU |
| POST | `/api/deploy/github` | Déploiement d'un repo GitHub |
| GET | `/api/events/deploy/:id` | Logs de déploiement (SSE) |
| GET | `/api/gb10/state` | État désiré + réel GB10 |
| PUT | `/api/gb10/state` | Modifier l'état désiré GB10 |
| POST | `/api/gb10/reapply` | Redéclencher l'application côté hôte |
| GET | `/api/gb10/thermal` | Ventilateurs (tr/min, niveau ACPI), zones thermiques, versions BIOS / EC (lecture seule) |
| GET | `/api/gb10/memory` | Mémoire unifiée : processus CUDA, reste de l'usage, cache récupérable, libre, plus gros processus, dernier vidage du cache |
| POST | `/api/gb10/memory/drop-caches` | Demande à l'hôte de vider le cache de pages (202, 409 si une demande est en attente) |
| GET | `/api/gb10/reboot` | État du redémarrage propre (demande en attente, attente du GPU, dernier résultat) |
| POST | `/api/gb10/reboot` | Demande un redémarrage propre ; corps `{"confirm": "reboot"}` obligatoire (202, 400 sans confirmation, 409 si déjà en cours) |
| POST | `/api/gb10/reboot/cancel` | Annule un redémarrage en attente (409 s'il n'y en a pas) |
| GET | `/api/gb10/storage` | Disques (modèle, technologie, interface, capacité, température) et partitions (point de montage, système de fichiers, espace libre), santé SMART des NVMe, répartition de l'espace du système de fichiers racine, lecture seule |
| GET | `/api/apps` | Résumé du registre des apps |
| GET | `/api/apps/:id` | Détail d'une app (détection, facts) |
| POST | `/api/apps/:id/preview` | Aperçu d'une modification de config (diff + avertissements) |
| POST | `/api/apps/:id/apply` | Appliquer une modification prévisualisée |
| GET | `/api/skills` | Liste des skills sur toutes les racines |
| GET | `/api/skills/:name` | Détail d'un skill |
| POST | `/api/skills/preview` | Aperçu d'un toggle/import de skill |
| POST | `/api/skills/apply` | Appliquer une modification de skill prévisualisée |
| GET | `/api/insights` | Résultats du moteur d'insights |
| GET | `/api/health` | Contrôles de santé de la plateforme (pilote, CUDA, Xid, DKMS, redémarrage, services, paquets) |
| GET | `/api/firmware` | Firmware (appareils fwupd et mises à jour disponibles, cartes ConnectX) et versions installées des paquets clés |
| GET | `/api/history?range=1h\|6h\|24h\|7d&end=<ms>` | Historique de télémétrie de la fenêtre, réduit à 360 points au plus (moyenne et max chacun) |
| GET | `/api/audit?limit=200` | Journal d'activité, du plus récent au plus ancien |
| GET | `/api/cluster` | Les deux machines, le lien, les modèles répartis et les écarts |
| GET | `/api/cluster/node` | État de cette machine seule (ce que le relais transmet) |
| POST | `/api/cluster/power` | Redémarre ou éteint une machine du cluster ; corps `{"address", "action", "confirm"}`, `action` = `reboot`, `poweroff` ou `cancel`, répétée dans `confirm` |
| POST | `/api/cluster/node/power` | La même demande pour cette machine seule (appelée par le relais) |
| GET | `/api/machine` | Identité machine |
| GET | `/api/updates` | Mises à jour système (apt) |
| WS | `/api/exec/:id` | Terminal interactif |

## Développement

Environnement de dev local (hors Docker) :

```bash
# Backend (port 3001)
cd backend && npm install && npm start

# Frontend (port 5173, proxy /api → localhost:3001)
cd frontend && npm install && npm run dev
```

Les tests ne demandent aucune installation, les fixtures sont dans le repo :

```bash
cd backend && node --test              # suite backend
python3 host/gb10-tuning/test_apply.py # script d'apply côté hôte
```

## Note sécurité

L'application n'a **pas d'authentification** et le terminal donne un shell dans les conteneurs. L'app se lie uniquement à `127.0.0.1` (le relais de cluster, optionnel, n'expose, derrière un jeton, que l'état de la machine, son redémarrage et son extinction), les requêtes cross-origin sont refusées (aucun en-tête CORS n'est envoyé), et les upgrades WebSocket dont l'`Origin` ne correspond pas à l'hôte du serveur sont rejetées — un navigateur n'applique pas de CORS aux WebSockets, donc n'importe quelle page visitée aurait sinon pu ouvrir un shell dans un conteneur. Rien de tout cela n'est de l'authentification : à réserver à un réseau local ou un environnement de confiance ; placez-la derrière un proxy avec authentification si elle doit sortir de la machine.
