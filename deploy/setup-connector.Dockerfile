# The setup connector's image (ADR 0135 §3): the one part of the browser setup that the network can
# reach. It is built from exactly the commit being installed, like the platform image, but before there
# is an installation and in seconds: it holds Node.js, two small packages of this repository, and the
# few libraries they use, at the versions and digests of `pnpm-lock.yaml`.
#
# The build context is this repository. No `# syntax=` directive, for the reason in deploy/Dockerfile.

# The platform image's own base, by the same digest (tests/setup-connector-image.test.ts).
FROM node:24.18.0-trixie-slim@sha256:ae91dcc111a68c9d2d81ff2a17bda61be126426176fde6fe7d08ab13b7f50573 AS base

FROM base AS toolchain
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    PNPM_HOME=/pnpm
WORKDIR /opt/ekklesia
COPY package.json ./
RUN corepack enable && corepack install
# Everything but the sources. pnpm installs what the lockfile says for the packages that are here.
COPY pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY packages/typescript-config/ packages/typescript-config/
COPY packages/setup-link/package.json packages/setup-link/
COPY apps/setup/package.json apps/setup/

FROM toolchain AS build
RUN --mount=type=cache,id=ekklesia-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store --filter "@ekklesia/setup-connector..."
COPY packages/setup-link/ packages/setup-link/
COPY apps/setup/ apps/setup/
RUN pnpm --filter "@ekklesia/setup-connector..." run build

# Production dependencies only: no compiler and no test runner reaches the image that listens.
FROM toolchain AS prod-deps
RUN --mount=type=cache,id=ekklesia-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --store-dir /pnpm/store --filter "@ekklesia/setup-connector..."

FROM base AS runtime
ENV NODE_ENV=production
# First, as in the platform's own (deploy/Dockerfile).
COPY --from=prod-deps /opt/ekklesia/ /opt/ekklesia/
WORKDIR /opt/ekklesia
COPY --from=build /opt/ekklesia/packages/setup-link/dist/ packages/setup-link/dist/
COPY --from=build /opt/ekklesia/apps/setup/dist/ apps/setup/dist/
# Readable by that user whatever the checkout's own file modes are. The key is published and proves
# nothing (packages/setup-link/src/transport.ts).
COPY --chmod=0755 apps/setup/transport/ apps/setup/transport/

# Files stay root-owned: the unprivileged user can read them, never change them. It needs no writable
# directory, no capability, and no network but its one UDP port. Its configuration, with the pairing
# code, comes on standard input, so neither the image, its environment nor `docker inspect` holds it.
USER node
CMD ["node", "apps/setup/dist/main.js"]
