#!/bin/bash
# Build / release Docker de homelab-manager.
#   build         : image locale homelab-manager:latest pour l'architecture courante (aucun push)
#   release       : build +1 (X.Y.Z → X.Y.Z+1 : VERSION, hub/ et web/package.json) commitée « Release X.Y.Z »,
#                   build multi-arch et push Docker Hub sur le canal dev (dev, X.Y.Z-dev, ref git), tag git vX.Y.Z
#                   — l'image X.Y.Z-dev contient exactement ce commit ; commit et tags poussés, puis synchro des
#                   applications HAOS dev lancée (gh workflow run, homelab-manager-haos)
#   release-minor : mineur +1, build remis à 0 (X.Y+1.0)
#   release-major : majeur +1, mineur et build remis à 0 (X+1.0.0)
#   promote       : prod : l'image X.Y.Z-dev (défaut : VERSION, sinon PROMOTE_VERSION) est publiée telle quelle
#                   (sans rebuild, toutes architectures) sous X.Y.Z et latest, puis release GitHub vX.Y.Z (notes = section « Non publié » du CHANGELOG.md, renommée en version
#                   et commitée), synchro des applications HAOS prod et déploiement de la doc publique (GitHub Pages,
#                   workflow docs.yml sur le tag vX.Y.Z) lancés ; confirmation demandée sauf YES=1
#   prune         : libère le disque : agent/hub/web dist, anciennes images locales de homelab-manager et
#                   homelab-agent-haos (restent latest, dev et la version courante), images orphelines, cache buildx au-delà de CACHE_MAX (15GB par builder)
#                   (proposé aussi en fin de release, avec confirmation ; YES=1 l'accepte d'office)
#   direct        : contournement de Docker Hub : build amd64 sans identifiants (config Docker vide), image
#                   transférée par ssh dans le CT du hub (docker save | docker load), puis compose up du service.
#                   Rien n'est publié ni commité ; tags locaux dev et X.Y.Z-<ref git>.
#                   Variables : DIRECT_SSH (pve1.lo), DIRECT_PCT (171, vide = hôte ssh lui-même),
#                   DIRECT_DIR (/home/mamath/homelab-manager), DIRECT_SERVICE (hub), YES=1 (sans confirmation)
# Les binaires de l'agent sont signés avec la clé de release (make release-key), passée en secret BuildKit :
# obligatoire pour une release, facultative pour build (sans elle : agents de développement non signés).
# Variables : DOCKER_USER (défaut mathmath350), PLATFORMS (défaut linux/amd64,linux/arm64),
#             RELEASE_KEY (défaut ~/.config/homelab-manager/release.key)
set -e
cd "$(dirname "$0")"

APP_NAME="homelab-manager"
DOCKER_USER=${DOCKER_USER:-"mathmath350"}
PLATFORMS=${PLATFORMS:-"linux/amd64,linux/arm64"}
BUILDER="homelab-manager-builder"
HAOS_REPO="Mamath2000/homelab-manager-haos"   # Home Assistant OS app, follows the agent of each release
action=${1:-build}

# next_version X.Y.Z (release|release-minor|release-major) : le build est incrémenté automatiquement
next_version() {
    local major minor patch
    IFS='.' read -r major minor patch <<< "$1"
    case "$2" in
        release-major) echo "$((major + 1)).0.0" ;;
        release-minor) echo "$major.$((minor + 1)).0" ;;
        *) echo "$major.$minor.$((patch + 1))" ;;
    esac
}

# cap_cache : ramène le cache de chaque builder sous CACHE_MAX, les couches les moins récemment utilisées d'abord.
# Une limite d'âge (until=…) ne suffit pas : BuildKit garde une vieille couche tant qu'une plus récente en dépend.
CACHE_MAX=${CACHE_MAX:-15GB}
cap_cache() {
    local builder
    for builder in default "$BUILDER"; do
        docker buildx inspect "$builder" >/dev/null 2>&1 || continue
        docker buildx prune -f --builder "$builder" --max-used-space "$CACHE_MAX" >/dev/null \
            || echo "⚠️  Cache du builder $builder non réduit"
    done
}

# prune_old : supprime les anciens artefacts de build (les erreurs sont ignorées : image en cours d'utilisation…)
prune_old() {
    echo "🧹 Nettoyage des anciens artefacts de build"
    rm -rf agent/dist hub/dist web/dist
    local keep
    keep=$(cat VERSION)
    docker images --format '{{.Repository}}:{{.Tag}}' \
        | grep -E "^($DOCKER_USER/$APP_NAME|$APP_NAME|homelab-agent-haos)(:|$)" \
        | grep -Ev ":(latest|dev|local|$keep|$keep-dev|$keep-[0-9a-f]+)$" \
        | xargs -r docker rmi 2>/dev/null || true
    docker image prune -f >/dev/null 2>&1 || true
    cap_cache
    docker system df
}

# ask_prune : fin de release, nettoyage après confirmation (sans terminal et sans YES=1 : seul le cache buildx est réduit)
ask_prune() {
    cap_cache
    if [ "${YES:-}" != "1" ]; then
        [ -t 0 ] || { echo "⏸️  Nettoyage non lancé (pas de terminal) : bash docker-release.sh prune"; return 0; }
        read -r -p "Nettoyer les anciens artefacts de build (dist, anciennes images, cache buildx) ? [o/N] " answer
        case "$answer" in o|O|oui|y|Y) ;; *) echo "⏸️  Nettoyage ignoré (bash docker-release.sh prune)"; return 0 ;; esac
    fi
    prune_old
}

for cmd in docker git npm; do
    command -v $cmd >/dev/null 2>&1 || { echo "❌ $cmd est requis mais non installé."; exit 1; }
done

# agent/VERSION est incrémenté par `make check` (agent/build.sh) quand les sources de l'agent ont changé :
# s'il est le seul fichier modifié, il est commité à part avant le contrôle de propreté.
commit_agent_version() {
    [ "$(git status --porcelain)" = " M agent/VERSION" ] || return 0
    git add agent/VERSION
    git commit -q -m "🔖 Agent $(cat agent/VERSION)"
    echo "📌 agent/VERSION commité ($(cat agent/VERSION))"
}

VERSION=$(cat VERSION)
RELEASE_KEY=${RELEASE_KEY:-"$HOME/.config/homelab-manager/release.key"}

# Arguments de build pour signer les binaires de l'agent, après vérification de la clé.
signing_args() {
    [ -f "$RELEASE_KEY" ] && [ -f agent/release.pub ] || return 1
    local pub
    pub=$(cat agent/release.pub)
    [ "$(cd agent && go run ./cmd/hm-sign pub -key "$RELEASE_KEY")" = "$pub" ] || {
        echo "❌ $RELEASE_KEY ne correspond pas à agent/release.pub" >&2
        exit 1
    }
    # client image of the backups, pinned by digest in the release agents (they refuse any other one)
    local client="${PBS_CLIENT_IMAGE:-mathmath350/pbs-client:latest}" digest
    digest=$(docker buildx imagetools inspect "$client" --format '{{json .Manifest.Digest}}' | tr -d '"') && [[ $digest == sha256:* ]] || {
        echo "❌ digest de l'image du client $client introuvable" >&2
        exit 1
    }
    SIGNING=(--secret "id=release_key,src=$RELEASE_KEY" --build-arg "RELEASE_PUB=$pub" --build-arg "CLIENT_IMAGES=${client%:*}@$digest")
}

if [ "$action" = "prune" ]; then
    prune_old
    exit 0
fi

if [ "$action" = "build" ]; then
    SIGNING=()
    signing_args || echo "⚠️  Pas de clé de release ($RELEASE_KEY) : agents de développement non signés"
    docker build "${SIGNING[@]}" -t "$APP_NAME:latest" .
    echo "✅ Image locale $APP_NAME:latest construite (aucun push)"
    exit 0
fi

# haos_sync CHANNEL : synchro de l'application HAOS de l'agent du canal, sans bloquer en cas d'échec
haos_sync() {
    gh workflow run sync.yaml -R "$HAOS_REPO" -f channel="$1" \
        && echo "✅ Synchro HAOS $1 lancée (sync.yaml) : gh run list -R $HAOS_REPO" \
        || echo "⚠️  Synchro HAOS $1 non lancée : make -C ../homelab-manager-haos sync CHANNEL=$1 (sinon cron quotidien)"
}

# docs_deploy VERSION : doc publique (GitHub Pages) construite depuis le tag vX.Y.Z, sans bloquer en cas d'échec
docs_deploy() {
    gh workflow run docs.yml --ref "v$1" \
        && echo "✅ Doc publique v$1 lancée (docs.yml → GitHub Pages) : gh run list --workflow docs.yml" \
        || echo "⚠️  Doc publique non lancée : gh workflow run docs.yml --ref v$1"
}

# github_release VERSION : release GitHub vX.Y.Z (notes = section « Non publié » du CHANGELOG.md, renommée en
# version et commitée), sans bloquer en cas d'échec : l'image est déjà publiée
github_release() {
    local tag="v$1" repo prev notes day
    repo=$(git remote get-url origin | sed -E 's#^(git@github.com:|https://github.com/)##; s#\.git$##')
    if gh api "repos/$repo/releases/tags/$tag" >/dev/null 2>&1; then
        echo "⚠️  Release GitHub $tag déjà existante, ignorée"
        return 0
    fi
    prev=$(gh api "repos/$repo/releases" --jq '[.[] | select(.draft | not)][0].tag_name // empty' 2>/dev/null || true)
    notes=$(awk '/^## Non publié/{f=1;next} /^## /{f=0} f' CHANGELOG.md | sed '/./,$!d')
    if [ -n "$notes" ]; then
        day=$(date +%F)
        awk -v v="$1" -v d="$day" '/^## Non publié/{print; print ""; print "## " v " - " d; next} {print}' CHANGELOG.md > CHANGELOG.md.tmp \
            && mv CHANGELOG.md.tmp CHANGELOG.md
        git commit -q -m "📝 Changelog $1" CHANGELOG.md && git push -q origin HEAD \
            || { echo "⚠️  Changelog $1 non commité/poussé : à faire à la main"; return 0; }
        echo "📌 CHANGELOG.md : « Non publié » devient $1 ($day)"
        printf '%s\n' "$notes" | gh release create "$tag" -R "$repo" --title "$tag" --notes-file - --verify-tag \
            && echo "✅ Release GitHub $tag créée (notes : CHANGELOG)" \
            || echo "⚠️  Release GitHub $tag non créée : gh release create $tag -R $repo --generate-notes"
    else
        echo "⚠️  Section « Non publié » vide : notes générées par GitHub"
        gh release create "$tag" -R "$repo" --title "$tag" --generate-notes --verify-tag ${prev:+--notes-start-tag "$prev"} \
            && echo "✅ Release GitHub $tag créée (notes générées depuis ${prev:-le début})" \
            || echo "⚠️  Release GitHub $tag non créée : gh release create $tag -R $repo --generate-notes"
    fi
}

if [ "$action" = "promote" ]; then
    command -v gh >/dev/null 2>&1 || { echo "❌ gh est requis (release GitHub, synchro HAOS, doc publique)."; exit 1; }
    docker buildx version >/dev/null 2>&1 || { echo "❌ docker buildx est requis."; exit 1; }
    docker info 2>/dev/null | grep -q Username || { echo "❌ Non connecté à Docker Hub (docker login)."; exit 1; }
    IMAGE="$DOCKER_USER/$APP_NAME"
    PROMOTE=${PROMOTE_VERSION:-$VERSION}
    docker buildx imagetools inspect "$IMAGE:$PROMOTE-dev" >/dev/null 2>&1 \
        || { echo "❌ $IMAGE:$PROMOTE-dev introuvable sur Docker Hub"; exit 1; }
    if docker buildx imagetools inspect "$IMAGE:$PROMOTE" >/dev/null 2>&1; then
        echo "❌ $IMAGE:$PROMOTE existe déjà en prod"
        exit 1
    fi
    git rev-parse -q --verify "refs/tags/v$PROMOTE" >/dev/null \
        && git ls-remote --exit-code --tags origin "refs/tags/v$PROMOTE" >/dev/null 2>&1 \
        || { echo "❌ Tag v$PROMOTE absent en local ou sur origin (créé par docker-release)"; exit 1; }
    echo "🚀 Promotion $IMAGE:$PROMOTE-dev → $PROMOTE, latest"
    if [ "${YES:-}" != "1" ]; then
        read -r -p "Publier $PROMOTE en prod (image publique et applications HAOS) ? [o/N] " answer
        case "$answer" in o|O|oui|y|Y) ;; *) echo "Annulé"; exit 1 ;; esac
    fi
    # le manifeste multi-arch est recopié : mêmes images, mêmes labels que la dev testée
    docker buildx imagetools create -t "$IMAGE:$PROMOTE" -t "$IMAGE:latest" "$IMAGE:$PROMOTE-dev"
    echo "✅ $IMAGE:{$PROMOTE,latest} publiées"
    github_release "$PROMOTE"
    haos_sync prod
    docs_deploy "$PROMOTE"
    exit 0
fi

if [ "$action" = "direct" ]; then
    DIRECT_SSH=${DIRECT_SSH:-"pve1.lo"}
    DIRECT_PCT=${DIRECT_PCT-"171"}
    DIRECT_DIR=${DIRECT_DIR:-"/home/mamath/homelab-manager"}
    DIRECT_SERVICE=${DIRECT_SERVICE:-"hub"}
    # commande exécutée sur la cible : dans le CT via pct exec, sinon sur l'hôte ssh
    remote() {
        if [ -n "$DIRECT_PCT" ]; then ssh "$DIRECT_SSH" "pct exec $DIRECT_PCT -- sh -c '$1'"
        else ssh "$DIRECT_SSH" "sh -c '$1'"; fi
    }
    command -v go >/dev/null 2>&1 || { echo "❌ go est requis (vérification de la clé de release)."; exit 1; }
    signing_args || { echo "❌ Clé de release absente ($RELEASE_KEY) : les agents de production doivent être signés."; exit 1; }
    commit_agent_version
    if [ -n "$(git status --porcelain)" ]; then
        echo "❌ Working directory non propre, commitez d'abord (l'image doit correspondre à un commit) :"
        git status --short
        exit 1
    fi
    GIT_REF=$(git rev-parse --short HEAD)
    IMAGE="$DOCKER_USER/$APP_NAME"
    TAG="$VERSION-$GIT_REF"
    TARGET="$DIRECT_SSH${DIRECT_PCT:+ / CT $DIRECT_PCT}:$DIRECT_DIR (service $DIRECT_SERVICE)"

    # config Docker vide : buildkit tire les images de base en anonyme, sans la session Docker Hub
    DOCKER_CONFIG=$(mktemp -d)
    export DOCKER_CONFIG
    trap 'rm -rf "$DOCKER_CONFIG"' EXIT
    echo "🔨 Build $IMAGE:$TAG (linux/amd64, sans identifiants Docker Hub)"
    docker buildx build \
        --builder default \
        --platform linux/amd64 \
        --label "org.opencontainers.image.version=$VERSION" \
        --label "org.opencontainers.image.revision=$GIT_REF" \
        --label "org.opencontainers.image.created=$(date -u +'%Y-%m-%dT%H:%M:%SZ')" \
        --label "org.opencontainers.image.source=https://github.com/Mamath2000/homelab-manager" \
        -t "$IMAGE:dev" \
        -t "$IMAGE:$TAG" \
        "${SIGNING[@]}" \
        --load \
        .

    echo "📤 Transfert vers $TARGET"
    docker save "$IMAGE:dev" "$IMAGE:$TAG" | gzip -1 | remote "gunzip | docker load"

    if [ "${YES:-}" != "1" ]; then
        read -r -p "Recréer le service $DIRECT_SERVICE sur $TARGET avec $IMAGE:$TAG ? [o/N] " answer
        case "$answer" in o|O|oui|y|Y) ;; *) echo "⏸️  Image chargée, service non redémarré (docker compose up -d $DIRECT_SERVICE dans $DIRECT_DIR)"; exit 0 ;; esac
    fi
    # pas de pull : compose prend l'image dev chargée localement
    remote "cd $DIRECT_DIR && docker compose up -d --pull never $DIRECT_SERVICE"
    sleep 5
    remote "cd $DIRECT_DIR && docker compose ps $DIRECT_SERVICE"
    # le conteneur doit tourner sur ce commit (label de révision ; les ID d'image changent selon le stockage)
    labels=$(remote "docker inspect --format {{.Config.Labels}} \$(cd $DIRECT_DIR && docker compose ps -q $DIRECT_SERVICE)")
    case "$labels" in *"org.opencontainers.image.revision:$GIT_REF"*) ;; *) echo "❌ Le conteneur ne tourne pas sur $IMAGE:$TAG"; exit 1 ;; esac
    echo "✅ $IMAGE:$TAG déployée sur $TARGET (non publiée sur Docker Hub)"
    echo "⚠️  Un docker compose pull / make apps-redeploy repasserait sur la dev de Docker Hub : faire la release Docker Hub dès que possible."
    exit 0
fi

case "$action" in
    release|release-minor|release-major) ;;
    *) echo "Usage: $0 [build|prune|release|release-minor|release-major|promote|direct]"; exit 1 ;;
esac

command -v go >/dev/null 2>&1 || { echo "❌ go est requis (vérification de la clé de release)."; exit 1; }
signing_args || {
    echo "❌ Clé de release absente : $RELEASE_KEY et agent/release.pub sont requis pour signer les agents."
    echo "   Première fois : make release-key, puis commite agent/release.pub (et sauvegarde la clé privée)."
    exit 1
}
docker buildx version >/dev/null 2>&1 || { echo "❌ docker buildx est requis."; exit 1; }
docker info 2>/dev/null | grep -q Username || { echo "❌ Non connecté à Docker Hub (docker login)."; exit 1; }
commit_agent_version
if [ -n "$(git status --porcelain)" ]; then
    echo "❌ Working directory non propre, commitez d'abord :"
    git status --short
    exit 1
fi

NEW_VERSION=$(next_version "$VERSION" "$action")
echo "📦 Version : $VERSION → $NEW_VERSION"

# Plancher des mises à jour de l'agent (agent/MIN_VERSION, anti-rollback) : il ne redescend jamais d'une release à l'autre
FLOOR=$(cat agent/MIN_VERSION)
PREV_TAG=$(git describe --tags --abbrev=0 --match 'v*' 2>/dev/null || true)
PREV_FLOOR=""
[ -n "$PREV_TAG" ] && PREV_FLOOR=$(git show "$PREV_TAG:agent/MIN_VERSION" 2>/dev/null || true)
if [ -n "$PREV_FLOOR" ] && [ "$(printf '%s\n%s\n' "$PREV_FLOOR" "$FLOOR" | sort -V | head -n1)" != "$PREV_FLOOR" ]; then
    echo "❌ agent/MIN_VERSION $FLOOR est plus bas que celui de $PREV_TAG ($PREV_FLOOR) : le plancher ne peut pas redescendre"
    exit 1
fi
echo "🔒 Agents : $(cat agent/VERSION), plancher des mises à jour $FLOOR${PREV_FLOOR:+ ($PREV_TAG : $PREV_FLOOR)}"

VERSION_FILES="VERSION hub/package.json hub/package-lock.json web/package.json web/package-lock.json"
trap 'echo "❌ Échec : version restaurée"; git checkout -- $VERSION_FILES' ERR
echo "$NEW_VERSION" > VERSION
for dir in hub web; do
    (cd "$dir" && npm version "$NEW_VERSION" --no-git-tag-version --allow-same-version >/dev/null)
done
git add $VERSION_FILES
git commit -q -m "🔖 Release $NEW_VERSION"
trap - ERR
trap 'echo "❌ Échec du build/push : annuler le commit de release avec  git reset --hard HEAD~1"' ERR
GIT_REF=$(git rev-parse --short HEAD)

# Un builder docker-container sait produire et pousser une image multi-arch.
# Le Dockerfile compile tout sur la plateforme de build : pas besoin de QEMU.
# SBOM et provenance attachés à l'image (docker buildx imagetools inspect <image> --format '{{json .SBOM}}') ;
# la promotion les recopie avec le manifeste. Les secrets BuildKit (clé de release) n'y figurent pas.
docker buildx inspect "$BUILDER" >/dev/null 2>&1 || docker buildx create --name "$BUILDER" --driver docker-container >/dev/null

docker buildx build \
    --builder "$BUILDER" \
    --platform "$PLATFORMS" \
    --label "org.opencontainers.image.version=$NEW_VERSION" \
    --label "org.opencontainers.image.revision=$GIT_REF" \
    --label "org.opencontainers.image.created=$(date -u +'%Y-%m-%dT%H:%M:%SZ')" \
    --label "org.opencontainers.image.source=https://github.com/Mamath2000/homelab-manager" \
    -t "$DOCKER_USER/$APP_NAME:dev" \
    -t "$DOCKER_USER/$APP_NAME:$NEW_VERSION-dev" \
    -t "$DOCKER_USER/$APP_NAME:$GIT_REF" \
    "${SIGNING[@]}" \
    --sbom=true \
    --provenance=mode=max \
    --push \
    .
git tag "v$NEW_VERSION"

echo "✅ Version $NEW_VERSION publiée en dev : $DOCKER_USER/$APP_NAME:{dev,$NEW_VERSION-dev,$GIT_REF} ($PLATFORMS)"
echo "   Prod : make docker-promote"
trap - ERR

# The image is out: the release commit and its tag go to GitHub, then the HAOS dev apps check the
# image (agent rebuilt only when agent/VERSION changed). Failures here leave the release as it is.
BRANCH=$(git rev-parse --abbrev-ref HEAD)
git push -q origin "$BRANCH" --tags \
    && echo "✅ Poussé : $BRANCH et tag v$NEW_VERSION" \
    || echo "⚠️  Push échoué : git push origin $BRANCH --tags"
haos_sync dev
ask_prune
