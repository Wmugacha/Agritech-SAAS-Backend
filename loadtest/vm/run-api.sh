#!/bin/bash
# Runs the three API scenarios one after another (about 15 minutes) on the k6 VM.
#   bash vm/run-api.sh <label> <app-internal-ip>        e.g. bash vm/run-api.sh before 10.128.0.5
# Results: loadtest/results/<scenario>-<label>.txt (summary) and .json (full k6 data)
set -euo pipefail
LABEL=${1:?label, e.g. before or after}
APP_IP=${2:?internal IP of lt-app}
: "${LOADTEST_PASSWORD:?export LOADTEST_PASSWORD first}"
cd "$(dirname "$0")/.."
mkdir -p results

for scenario in list dashboard crud; do
  echo ">>> $scenario ($LABEL)"
  # k6 exits non-zero when a threshold fails; keep going so every scenario runs
  k6 run -q -e SCENARIO="$scenario" -e LABEL="$LABEL" -e BASE_URL="http://$APP_IP:8000" api.js || true
  sleep 20   # let the server settle between scenarios
done
cat results/*-"$LABEL".txt
