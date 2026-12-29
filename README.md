# Gemini Budget for Orca

Follow a Google Cloud budget in the Gemini Budget sidebar and the desktop Usage menu. The worker receives reports while the panel is closed. Optional estimates show local Gemini API chat activity since the latest report.

## Install

Use an **extended Orca desktop build** with the `usage:publish` and `usage:read` capabilities and host API 1.11. The manifest floor is 1.4.326. A matching version number alone does not guarantee these extensions. Earlier hosts may reject the manifest.

1. Open **Settings → Plugins**, enable plugins and open **⋯ → Catalog sources** beside **Add plugin**.
2. Add `https://github.com/evanq123/orca-gemini-budget-plugin.git` with the default ref. Review the source before trusting it.
3. Find **Gemini Budget** in the **Gemini Budget for Orca** catalog. Verify the publisher, commit and permissions, then install and approve. A trusted worker runs code on your computer. The Google client is bundled. Git installs need Git on the host. No separate Node.js, npm, Google Cloud CLI or service is required.
4. Open **Gemini Budget** using the gauge in the sidebar. Keep automatic plugin updates enabled for future releases.

## Updates

Catalog installs follow versioned releases pinned by commit and content hash. Orca checks periodically and waits at least 12 hours after first seeing a custom catalog release before applying it automatically. New access or a repository change requires review. A disabled plugin or a version you rolled back from will not update automatically to that version.

Alternatively, run these commands inside a compatible Orca terminal. Review each approval prompt and repeat the command with the exact fingerprint it supplies before proceeding.

```sh
orca plugin catalog add evanq123/orca-gemini-budget-plugin
orca plugin install evanq123.gemini-budget --catalog https://github.com/evanq123/orca-gemini-budget-plugin.git
```

Direct Git and folder installations do not follow catalog auto-updates. Adding the catalog alone does not convert an existing installation. Back up settings and keep the original credential file before switching sources. Uninstalling deletes plugin data. Never run two subscribers on the same subscription.

For an offline installation, download the ZIP and SHA-256 sidecar from [Releases](https://github.com/evanq123/orca-gemini-budget-plugin/releases), verify the checksum, extract into a clean directory and select **From a folder**. Folder installs use `local.gemini-budget` and have separate storage from `evanq123.gemini-budget`.

## Connect a budget

1. In Google Cloud Billing, create or verify a fixed **monthly USD** budget scoped to the billed project and Gemini API service. Exclude savings. Confirm the project there because budget notifications omit it.
2. Route budget notifications to a Pub/Sub topic. Give this plugin its **own pull subscription**. It acknowledges all messages on that subscription, including unrelated or malformed messages. Sharing a subscription can deprive other consumers of reports.
3. Grant a dedicated service account **Pub/Sub Subscriber** on that subscription. Prefer an impersonated service account ADC JSON with an authorized-user source and permission to impersonate the target. A service account JSON with an RSA private key also works. Keep the original file private. Gemini API keys, plain authorized-user ADC and executable credential sources are unsupported.
4. Enter the billed project ID, full subscription path such as `projects/example-project/subscriptions/budget`, billing account ID such as `AAAAAA-BBBBBB-CCCCCC`, and the budget ID without its resource path. The topic and subscription may belong to a different project from the one being billed.
5. Choose the JSON file and select **Connect**. The panel accepts UTF-8 files up to 64 KiB, with a compact request limit of 60 KiB. The worker validates the configuration, stores only supported credential fields and checks the subscription consume permission.

**Waiting for report** means the subscription check succeeded and no matching report for the current Pacific calendar month is available. Cloud Billing can lag behind usage. The budget does not enforce a spend limit. Reports become stale after 24 hours, during a connection failure or when a delivery fails validation. A later correction may reduce the cost. Repeated and older deliveries do not reset the original publication time.

## Controls and privacy

- **Pause** stops subscription pulls and activity polling, clears the Usage entry and preserves the saved connection and report. **Resume** restores them. **Retry now** reloads saved data and reconnects. Failures retry automatically with increasing delays up to five minutes.
- **Estimate new API chat costs** is off by default. Enable it in the panel or plugin settings. The worker reads the local Gemini activity feed every 15 seconds while enabled. An authentication-source revision change turns tracking off and clears the local activity history. Review the source before opting in again.
- **Update connection** requires a fresh credential file. Changing the budget scope replaces the cached report and turns off activity estimates. **Disconnect → Remove saved data** removes the plugin's credentials, connection, cached report and activity on this device. It leaves the original file and cloud resources untouched.
- **Secrets** use Orca's OS-backed keyring protection. A locked or unavailable keyring prevents connection. The plugin never asks for a file path, scans for ambient credentials or saves a raw credential in settings or ordinary storage.
- **Private storage** contains project and subscription identifiers, billing account and budget IDs, the latest report, up to 128 delivery IDs and up to 10,000 activity records. Each activity record holds a host-hashed turn ID, time and optional cost. Activity is pruned as reports arrive and on activity polls after 32 days. Treat this local data as sensitive. Only credentials use the encrypted secrets store.
- **Network and permissions**. The worker uses Google's authentication and Pub/Sub APIs for the chosen credential and subscription. It never sends local chat activity to Google. The Usage menu gets the report, status, receipt times and optional totals. Connection IDs stay in the plugin. The worker does not request workspace, chat history or terminal permissions.

## Interpreting estimates

Local estimates never change the reported Cloud Billing total. The feed contains a model name and token counts or step sizes, with no prompt or response text. Only turns after the report's publication time count. If turn totals are available, cached input and thought tokens are counted once. With complete step data only, the fallback estimates one output token per four characters. Unknown models and inconsistent totals are counted as unpriced.

The standard text rates in `src/estimate.mjs` come from the Orca pricing snapshot dated 2026-12-23. Actual charges may differ with model changes, tools, media, discounts, project selection or missing activity. Review [Gemini API pricing](https://ai.google.dev/gemini-api/docs/pricing) and Cloud Billing for current amounts.

## Build and verify

Development requires Node.js 22.13 or newer and npm. Use the lockfile and keep optional platform packages enabled for esbuild.

```sh
npm ci --ignore-scripts --no-fund --no-audit
npm run build
npm test
npm run package
```

`npm run build` updates the two committed ES modules and third-party notices in `dist/`. The SDK bundle uses the Google client’s REST transport and includes its protobuf data. Tests use synthetic data and an in-memory host. They exercise the packaged client against simulated HTTP responses without making external calls.

`npm run package` rebuilds and writes a deterministic ZIP and SHA-256 checksum under `artifacts/`. Extract the ZIP into a clean directory before installing from a folder. Development dependencies and test fixtures are excluded. The manual **Verify plugin** workflow checks the bundle, runs tests and compares ZIPs built in two time zones. It does not publish a release.

## Publish a plugin release

Bump the versions in the manifest, package and lockfile together. Commit the rebuilt worker, SDK and notices on main. Run `orca plugin release-entry .` with a compatible Orca CLI on that commit and review the output. As owner, run **Release Gemini Budget** on main with the matching `vX.Y.Z` tag and reviewed `contentHash`.

The workflow runs verification, checks the tree hash, publishes the ZIP and checksum, downloads both for comparison, then commits the catalog separately. The tag identifies the plugin commit before the catalog update. Keep the earlier releases for older hosts. If publication succeeds but the catalog push fails, recover the release entry from the tagged commit and prepend it to the catalog after validation. Never move a published tag.

## License

[MIT](LICENSE). Adapted from the Gemini budget subscriber, ledger, activity pricing and tests in [Orca](https://github.com/stablyai/orca), copyright 2026 Lovecast Inc. Bundled dependencies retain their own terms in [third-party notices](dist/THIRD-PARTY-NOTICES.txt).
