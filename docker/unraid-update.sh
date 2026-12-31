#!/bin/bash
# For Unraid's User Scripts plugin: updates the container only when a new image is out.
# Setup is in docs/self-hosting.md.
name=obra-memoir # as shown on Unraid's Docker tab

# Follows the tag set in the container's settings, so one held on an older version stays there.
image=$(docker inspect -f '{{.Config.Image}}' "$name") || exit 1
running=$(docker inspect -f '{{.Image}}' "$name")
docker pull -q "$image" >/dev/null || exit 1
[ "$running" = "$(docker image inspect -f '{{.Id}}' "$image")" ] && exit 0

echo "Updating $name"
# Unraid's own updater keeps the settings from the container's template.
/usr/bin/php -q /usr/local/emhttp/plugins/dynamix.docker.manager/scripts/update_container "$name"
# Removes the replaced version. Docker refuses if anything still uses it.
docker rmi "$running" >/dev/null 2>&1
exit 0
