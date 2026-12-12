# The installer test's GitHub (scripts/lib/installer-github.ts; scripts/test-installer.sh): the same
# pinned Node.js base as deploy/Dockerfile, with Git, which the fake GitHub's Git server and the
# fixtures' commits need. The test runs it with the checkout mounted; nothing is copied in.
# TEST-ONLY: no installation uses it.
FROM node:24.18.0-trixie-slim@sha256:ae91dcc111a68c9d2d81ff2a17bda61be126426176fde6fe7d08ab13b7f50573
RUN apt-get update \
  && apt-get install --yes --no-install-recommends ca-certificates git \
  && rm -rf /var/lib/apt/lists/*
