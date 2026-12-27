#!/usr/bin/env bash
# Offline customer-read gate: no real model credentials or business database required.
set -euo pipefail
cd "$(dirname "$0")/.."
suite=integrations/customer-read-contract

go test -count=1 ./internal/conversation ./internal/customerservice ./internal/webchat
node --test --test-concurrency=3 --test-reporter=spec \
  "$suite"/*.test.mjs "$suite"/ordering-lab.mjs \
  integrations/device-repair/*.test.mjs integrations/host-kit/*.test.mjs \
  integrations/fresh-onboarding/acceptance.test.mjs integrations/business-login/acceptance.test.mjs \
  integrations/cross-system/isolation.test.mjs

for check in integrations/crmeb/{identity_revision,bridge,desk_bridge,shipping_dialogue,ordering}_test.php; do
  echo "$check"
  php "$check"
done

lab() {
  local name=$1
  shift
  echo "$name $*"
  node "$suite/$name-lab.mjs" --offline "$@"
}
lab intent
lab mixed-intent
lab mixed-intent --pairs
lab generalization
lab pair-stability
lab pair-stability --thinking
lab numeric-pair
lab numeric-pair --parallel
echo 'Customer-read offline checks passed.'
