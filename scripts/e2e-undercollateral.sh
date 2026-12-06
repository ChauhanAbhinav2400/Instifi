#!/usr/bin/env bash
# Evidence run for the undercollateral liquidation path.
#
#   ./scripts/e2e-undercollateral.sh
#
# Writes artifacts/evidence/undercollateral-<UTC>.log and a matching .json
# summary. Exits non-zero if the contract test fails.
set -uo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
commit="$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
outdir="artifacts/evidence"
mkdir -p "$outdir"
log="$outdir/undercollateral-$stamp.log"
summary="$outdir/undercollateral-$stamp.json"

echo "commit $commit at $stamp" | tee "$log"
( cd contracts && forge test --match-contract UndercollateralLiquidation -vvv ) 2>&1 | tee -a "$log"
status="${PIPESTATUS[0]}"

python3 - "$summary" "$commit" "$stamp" "$log" "$status" <<'PY'
import json, pathlib, sys
summary, commit, stamp, log, status = sys.argv[1:6]
passed = status == "0"
pathlib.Path(summary).write_text(json.dumps({
    "kind": "undercollateral-liquidation",
    "commit": commit,
    "at": stamp,
    "agent": "contract-e2e",
    "network": "anvil/foundry local",
    "result": "pass" if passed else "fail",
    "exitCode": int(status),
    "log": log,
    "covers": [
        "ACTIVE loan at ~90% LTV is liquidated without a missed payment",
        "10% pool haircut produces recovery + bad debt",
        "recovery is paid to the lender vault and collateral moves to the pool",
        "a healthy loan reverts with CollateralHealthy",
    ],
}, indent=2) + "\n")
PY

echo "evidence: $log / $summary"
exit "$status"
