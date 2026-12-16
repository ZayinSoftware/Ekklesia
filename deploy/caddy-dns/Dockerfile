# The routing service's Caddy for CERTIFICATES=dns-01 (ADR 0112 §1, §5; slice S3b-3): the pinned Caddy
# of deploy/compose.proxy.yaml with one more module, the DNS provider's, which the stock image lacks.
# deploy/ekklesia-install builds it from this directory of the commit it installs, in its limited
# builder, and records the image it made. Everything is pinned: the Go toolchain and the Caddy image by
# digest, every Go module by go.sum, fetched from the Go module proxy alone and checked against the
# checksum database; nothing outside this directory reaches the build.
FROM golang:1.27.5-alpine@sha256:116c17d8c68fa18fe4d06e6701246279c4640780f2b45d91282fa33b3bc8e3b1 AS build
ENV CGO_ENABLED=0 GOTOOLCHAIN=local GOFLAGS=-mod=readonly GOPROXY=https://proxy.golang.org GOSUMDB=sum.golang.org
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download && go mod verify
COPY . .
RUN go build -trimpath -ldflags '-s -w' -o /out/caddy .

# The pinned image itself, with its binary replaced. That binary carried one file capability, binding
# ports 80 and 443, and the new one carries the same: nothing more.
FROM caddy:2.11.4-alpine@sha256:6aeddd44c3078b0f9a35206472a11420648a79c184603ef95957d0a20044cb2b
COPY --from=build /out/caddy /usr/bin/caddy
RUN setcap cap_net_bind_service=+ep /usr/bin/caddy
