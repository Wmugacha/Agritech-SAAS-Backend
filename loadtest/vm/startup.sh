#!/bin/bash
# GCE startup script for both load-test VMs (runs as root on every boot).
# Installs Docker and k6, clones the repo to /opt/agritech, and pre-builds the image on the app VM.
# Progress: sudo journalctl -u google-startup-scripts -f      Done when /opt/startup-done exists.
set -euxo pipefail

REPO=https://github.com/Wmugacha/Agritech-SAAS-Backend.git
BRANCH=$(curl -sf -H 'Metadata-Flavor: Google' \
  http://metadata.google.internal/computeMetadata/v1/instance/attributes/branch || echo main)
K6_VERSION=v0.54.0

command -v docker || curl -fsSL https://get.docker.com | sh
command -v git || apt-get install -y git

if ! command -v k6; then
  curl -fsSL "https://github.com/grafana/k6/releases/download/${K6_VERSION}/k6-${K6_VERSION}-linux-amd64.tar.gz" \
    | tar -xz -C /tmp
  mv "/tmp/k6-${K6_VERSION}-linux-amd64/k6" /usr/local/bin/k6
fi

if [ ! -d /opt/agritech ]; then
  git clone --branch "$BRANCH" "$REPO" /opt/agritech
  mkdir -p /opt/agritech/ml_models /opt/agritech/loadtest/results
  chmod -R a+rwX /opt/agritech   # so your SSH user can git pull and write results without sudo
fi
# The clone belongs to root; tell git that's expected, or `git checkout` as your user refuses ("dubious ownership")
git config --system --add safe.directory /opt/agritech

# Let every login user run docker without sudo. Fine on a throwaway load-test VM, not on a real server.
chmod 666 /var/run/docker.sock

# Build the image ahead of time on the app VM, so it's ready when you SSH in
if [[ "$(hostname)" == lt-app* ]]; then
  cd /opt/agritech/loadtest
  docker compose -f docker-compose.loadtest.yml build
  docker compose -f docker-compose.loadtest.yml pull db redis
fi

touch /opt/startup-done
