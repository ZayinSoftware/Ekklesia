# The storage machine of the guided setup's laboratory (scripts/lib/setup-lab.sh): an SMB 3 share, and
# the announcement that a church's network storage makes (ADR 0135 §9), so a new server finds it by
# itself. It also answers which address a `.local` name has, as any phone in the building would ask, and
# is the church's printer, for a recovery kit on paper.
# Test-only: no installation runs it.
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
RUN apt-get update -qq \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
    avahi-daemon avahi-utils dbus fonts-liberation poppler-utils samba >/dev/null \
  && rm -rf /var/lib/apt/lists/* /etc/avahi/services/*
COPY scripts/lib/setup-lab-storage.sh /usr/local/bin/setup-lab-storage
CMD ["bash", "/usr/local/bin/setup-lab-storage"]
