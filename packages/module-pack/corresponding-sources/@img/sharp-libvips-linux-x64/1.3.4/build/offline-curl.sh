#!/bin/sh
# Stands in for curl in sharp-libvips's build/posix.sh, so the build reads only this artifact's
# sources. Given the URL posix.sh would download, it prints the recorded local copy, or with -O
# writes it to the current directory under the URL's file name. A URL with no recorded copy fails:
# the build never reaches the network for source.
set -eu
write=""
url=""
for argument in "$@"; do
  case "$argument" in
    -O) write=yes ;;
    -*) ;;
    *) url="$argument" ;;
  esac
done
file="$(awk -F '\t' -v url="$url" '$1 == url { print $2 }' /packaging/offline/url-map.tsv)"
if [ -z "$file" ]; then
  echo "offline-curl: no recorded source for $url" >&2
  exit 22
fi
if [ -n "$write" ]; then
  cp "/packaging/offline/files/$file" "./${url##*/}"
else
  cat "/packaging/offline/files/$file"
fi
