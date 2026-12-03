#!/usr/bin/env bash
# One-time (and on certificate renewal): copies the Apple signing material from Proton Pass
# (pass-cli, vault "Personal") into the GitHub "release" environment, and restricts that
# environment to the dev branch and v* tags. Secret values never touch disk or the terminal.
#   scripts/load-signing-secrets.sh [owner/repo]
set -euo pipefail
cd "$(dirname "$0")/.."

repo=${1:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}
vault=Personal
cert_item='Developer ID Application certificate (.p12, CI signing)'
asc_item='App Store Connect API key (NetWarden CI)'

pass() { pass-cli item view --vault-name "$vault" --item-title "$1" --output json; }
cert=$(pass "$cert_item")
asc=$(pass "$asc_item")

# Certificate fields live in a custom section; the API key's ids and PEM live in a note.
field() { python3 -c '
import json, sys
for s in json.load(sys.stdin)["item"]["content"]["content"]["Custom"]["sections"]:
    for f in s["section_fields"]:
        if f["name"] == sys.argv[1]:
            print(next(iter(f["content"].values())), end=""); sys.exit()
sys.exit("field not found: " + sys.argv[1])' "$1" <<<"$cert"; }
note() { python3 -c '
import json, re, sys
n = json.load(sys.stdin)["item"]["content"]["note"]
if sys.argv[1] == "pem":
    m = re.search(r"-----BEGIN PRIVATE KEY-----.*?-----END PRIVATE KEY-----", n, re.S)
    print(m.group(0) if m else sys.exit("no PEM in note"), end="")
else:
    m = re.search(r"^" + sys.argv[1] + r":\s*(\S+)", n, re.M)
    print(m.group(1) if m else sys.exit("note field not found: " + sys.argv[1]), end="")' "$1" <<<"$asc"; }

gh api -X PUT "repos/$repo/environments/release" --input - >/dev/null <<'JSON'
{"deployment_branch_policy": {"protected_branches": false, "custom_branch_policies": true}}
JSON
gh api -X POST "repos/$repo/environments/release/deployment-branch-policies" -f name=dev -f type=branch >/dev/null 2>&1 || true
gh api -X POST "repos/$repo/environments/release/deployment-branch-policies" -f name='v*' -f type=tag >/dev/null 2>&1 || true

set_secret() { printf '%s' "$2" | gh secret set "$1" --env release --repo "$repo"; }
set_secret APPLE_CERTIFICATE "$(field 'p12 (base64)')"
set_secret APPLE_CERTIFICATE_PASSWORD "$(field 'p12 password')"
set_secret APPLE_SIGNING_IDENTITY "$(field Identity)"
set_secret APPLE_API_ISSUER "$(note 'Issuer ID')"
set_secret APPLE_API_KEY "$(note 'Key ID')"
set_secret APPLE_API_KEY_P8 "$(note pem)"
echo "release environment on $repo updated"
