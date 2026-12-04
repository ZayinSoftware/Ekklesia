# The checkout as one exact release would carry it: the release workflow's own version edit
# (`scripts/release-version.ts`) for RELEASE_VERSION applied to a clean copy, and nothing else. The
# deploy smoke builds its platform image and its test module package from this, so the image is tested
# as that release (ADR 0082): a checkout of `main` states a development version, and a development
# build is never presented as a release. At a release commit, whose files already state the version,
# nothing is edited.
#
#   DOCKER_BUILDKIT=1 docker build --file scripts/lib/release-version-context.Dockerfile \
#     --build-arg RELEASE_VERSION=<version> --output type=local,dest=<directory> .
#
# writes the edited checkout (minus what .dockerignore excludes) to <directory>. No image is produced,
# nothing is committed, and nothing outside <directory> changes. TEST-ONLY: a real release is made
# only by the Release Ekklesia workflow.
FROM node:24.18.0-trixie-slim@sha256:ae91dcc111a68c9d2d81ff2a17bda61be126426176fde6fe7d08ab13b7f50573 AS edit
WORKDIR /context
COPY . .
ARG RELEASE_VERSION
RUN test -n "$RELEASE_VERSION" && \
    if [ "$(node -p "require('./package.json').version")" != "$RELEASE_VERSION" ]; then \
      node scripts/release-version.ts "$RELEASE_VERSION"; \
    fi

FROM scratch AS context
COPY --from=edit /context/ /
