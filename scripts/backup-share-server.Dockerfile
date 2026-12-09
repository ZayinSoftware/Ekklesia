# A disposable SMB 3 server for scripts/test-backup-share-host.sh (ADR 0102 §11, ADR 0103 §4; slice
# S6a): the installer's backup share is mounted from it on a real kernel. The test configures and
# starts it; this image only holds Samba. Test-only: no installation runs it.
FROM alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
RUN apk add --no-cache samba-server samba-common-tools
