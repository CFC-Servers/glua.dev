branch=$1 # Branch name
version=$2 # Game version
tag=$3 # Gluadev tag

slim build \
    --target "glua-dev-$branch-fat" \
    --http-probe-off \
    --continue-after 60 \
    --show-clogs --show-blogs \
    --include-bin "/usr/bin/date" \
    --include-bin "/usr/bin/echo" \
    --include-bin "/usr/bin/cp" \
    --include-bin "/usr/bin/screen" \
    --include-bin "/home/steam/luals/bin/lua-language-server" \
    --include-path "/home/steam/gmodserver/bin" \
    --include-path "/home/steam/gmodserver/garrysmod/bin" \
    --include-path "/www" \
    --include-path "/home/steam/metadata" \
    --include-path "/home/steam/luals" \
    --include-path "/home/steam/gmodserver/glua-dev-workspace" \
    --include-shell \
    --expose 8080 \
    --tag "glua-dev-$branch:cf"
