# The installer's test harness (scripts/test-installer.sh, ADR 0102 S1): a root shell with what
# `deploy/ekklesia-install` needs on a host (Docker's CLI with Compose and buildx, OpenSSL, git, flock,
# GNU coreutils) and, for the tests, jq and curl. The tests run the installer in it, with the Docker socket and a
# staging directory mounted at the same path the Docker daemon uses, so every path the installer
# writes is the path it hands the daemon: on a workstation and inside a CI job container alike.
#
# Test-only: no installation runs the installer in a container.
FROM docker:28-cli@sha256:625d9431a9f54c5a2bc90f24f0e1c3d55b1349fd857dd85035f98c2c9acbdd4d
RUN apk add --no-cache bash coreutils curl diffutils findutils iproute2 jq openssl tar
# The base image's entrypoint runs any argument that names a docker subcommand (`rm`, `cp`) through
# docker; the tests run plain commands.
ENTRYPOINT []
CMD ["bash"]
