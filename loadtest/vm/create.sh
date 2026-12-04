#!/bin/bash
# Creates the two load-test VMs. Run from Cloud Shell (or anywhere gcloud is logged in),
# from the repo root:   bash loadtest/vm/create.sh
# Override sizes or zone if you like:   ZONE=us-central1-a APP_MACHINE=e2-standard-8 bash loadtest/vm/create.sh
set -euo pipefail

ZONE=${ZONE:-us-central1-a}
APP_MACHINE=${APP_MACHINE:-e2-standard-4}
K6_MACHINE=${K6_MACHINE:-e2-small}
BRANCH=${BRANCH:-main}
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)

for vm in "lt-app:$APP_MACHINE" "lt-k6:$K6_MACHINE"; do
  gcloud compute instances create "${vm%%:*}" \
    --zone="$ZONE" \
    --machine-type="${vm##*:}" \
    --image-family=debian-12 --image-project=debian-cloud \
    --boot-disk-size=30GB \
    --labels=purpose=loadtest \
    --metadata=branch="$BRANCH" \
    --metadata-from-file=startup-script="$SCRIPT_DIR/startup.sh"
done

echo
echo "App VM internal IP (k6 uses this as BASE_URL):"
gcloud compute instances describe lt-app --zone="$ZONE" --format='get(networkInterfaces[0].networkIP)'
echo "Remember: bash loadtest/vm/delete.sh when you're done today."
