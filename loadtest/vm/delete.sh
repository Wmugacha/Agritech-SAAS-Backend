#!/bin/bash
# Deletes both load-test VMs and their disks, then lists what's left so you can confirm.
set -euo pipefail
ZONE=${ZONE:-us-central1-a}
gcloud compute instances delete lt-app lt-k6 --zone="$ZONE" --quiet || true
echo "--- Remaining VMs (only your always-on demo server should be listed):"
gcloud compute instances list
echo "--- Remaining disks:"
gcloud compute disks list
