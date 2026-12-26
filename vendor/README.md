# Fingerprint upstreams

## Current detector · Dubias 32eb2a4 with OpenPangu (2026-12-21)

The 90 identities in 18 families have 4,285 responses. The first 86 entries
and their aliases are preserved. To refit, reconstruct the 9db0f21 reference
as below and append the four LF-terminated batches from 32eb2a4 in source
order: claude-opus-5.6, claude-sonnet-5.6, mistral-5-flash, mistral-5-nano.
Verify the combined SHA-256 in lm-detector/UPSTREAM.json before training.
Use 32eb2a4's prepareReferenceRows, fitRobustBank and offline/retrain.ts with
ml-matrix 6.15.0, first-seen model order and bank date 2026-12-21T00:00:00.000Z.
For offline import use --source-dir f9fd532 and --upstream-dir 32eb2a4 with
the pinned combined detector. The runtime scoring code is unchanged.

On the 32eb2a4 holdout, 168 of 180 complete groups ranked the labeled model
first, including both groups for each addition. Two Kimi K2.8 Preview groups
were incomplete. These are regression checks, not a production accuracy estimate.

## Previous detector · Dubias 9db0f21 with OpenPangu (2026-12-19)

The 86 identities in 17 families have 4,141 reference responses. The 360 additional
OpenRouter responses cover xhigh and max for five requested GPT versions, with
GPT-6 Astra and GPT-6.1 Sol sharing an identity. The original model order, aliases,
two OpenPangu entries and all four Gemini Helium batches are retained.

With three valid answers the detector reranks the top four using the v2 WebAssembly
kernel and calibrates with transition_tau. The kernel includes 100 lagged pair,
125 triple and 24 jump/turn features. One or two answers yield initial rankings
without confidence. The browser and the job worker use the same bundled kernel.

To refresh pinned files offline, use scripts/import-lm-fingerprint.py with
--source-dir pointing to f9fd532 and --upstream-dir pointing to 9db0f21.
Keep the combined binary in data/ or pass it via --detector, then run the
existing scripts/build-fingerprints.cjs with esbuild 0.25.12. The importer
checks the combined binary and inputs before replacing the site files.

To refit, retain the LF-terminated f9fd532 data/unified_reference.jsonl, append the
four gemini-helium batches and then the ten new GPT batches, each in 9db0f21
source order. Check the SHA-256 against lm-detector/UPSTREAM.json. Use 9db0f21's
prepareReferenceRows, fitRobustBank and offline/retrain.ts with ml-matrix 6.15.0.
Recalibration produces a new run ID and digest. Verify the model order, hashes,
calibration and holdout results before pinning a new release.

On 172 complete holdout groups (170 retained and two for Helium), the first
candidate matched the reference label in 160 groups, up from 158. Four groups
improved, two regressed and two switched to a different incorrect candidate.
The two regressions were Gemini 3.8 Flash group 2 and DeepSeek V4 Flash 0731
group 1. No complete holdout was available for Kimi K2.8 Preview.

## Previous detector · Helium addition (2026-12-19)

The previous ModelTool bank contains 86 models in 17 families and 3,781 reference responses.
It keeps all 85 identities from Dubias f9fd532, including both OpenPangu models and the original GPT batches.
Only the four gemini-helium reference batches from 9db0f21 were added (144 Google AI Studio responses via OpenRouter).
The alias google/gemini-helium maps to the same identity. The API still receives the selected model ID.

The importer checks the combined detector shipped in data/ against its pinned hash and binding.
For offline import pass both --source-dir (f9fd532) and --helium-dir (9db0f21).
The upstream binary at either revision is incompatible with the combined set.

To refit, keep the LF-terminated data/unified_reference.jsonl from f9fd532 intact and append only lines whose
model.id equals gemini-helium from 9db0f21, in source order. The resulting SHA-256 is recorded in
lm-detector/UPSTREAM.json under combined.reference_sha256. Use f9fd532's prepareReferenceRows and
fitRobustBank with first-seen model order, then offline/retrain.ts with ml-matrix 6.15.0.
The release uses 2026-12-19T00:00:00.000Z as its bank date. A fresh training run generates a new run ID and digest.
Recheck calibration and the holdout set before repinning. The previous detector is kept for already-open tabs.

## Reference refresh (2026-12-17)

The reference bank and binary are paired at Dubias revision `f9fd5321d348601934828ebd88b5eab7b00a10a7`. It adds `deepseek-v4.1-flash-1214` with 36 OpenRouter reference responses. The bank now covers 85 models in 17 families, with 3,637 reference responses.

## Reference refresh (2026-12-12)

Dubias revision `dbd87fdc57e20a7f4409e54f24009154968ee680` adds `gpt-6.3-astra` and `muse-ember-1.1`, each with 36 OpenRouter reference responses. The paired detector now covers 84 models in 17 families, with 3,601 reference responses. File digests are recorded in `lm-detector/UPSTREAM.json`.

## Reference refresh (2026-12-07)

The current detector is pinned to `aa45af3b51486be84e43c47a9c1dda806a1caf36` (2026-12-05), from the same MIT upstream.
It covers **82 canonical identities, 17 families and 3,529 reference responses**, including all 11 Gemini identities.
Added identities relative to the prior 78: `step-5`, `ergo-1.0`, `minimax-m4`, `qwen4-35b-a3b`; none removed.
The paired source, bank and calibration have been updated together. Scoring now uses the first N valid numbers requested by each prompt,
as upstream enrollment does; diagnostics continue to report the full parsed count.
The unchanged 6,809,644-byte binary has SHA-256 `46b98a0851359027e78ae621a21568a718e98ba5475140712630c48d85880b22`.
The bank's SHA-256 is `d0d5c8d4c16585c2806dff21b73db9172b8c7e1c1469bbe6bdff5f7d6563aaef`.
The selector lists exactly 82 canonical models. The older dated section below is preserved as historical documentation;
its model count, revision, sample count and detector digest describe the previous release.

## Active number fingerprint detector (2026-12-06)

New manual and API tests use **lm-detector / dubias**, https://github.com/Ikaleio/dubias,
pinned to `2a26c24c2d41f67e514c7e749476b3216751484a` (2026-11-30), MIT.
Unchanged upstream sources, hashes and license live in `lm-detector/`; `entry.ts` is this site's export adapter.
Some algorithm ideas and reference data originate from ModelTrace, credited in `lm-detector/NOTICE.txt`.
The 78 reference identities span 16 families and 2,953 upstream responses. Collection channels vary;
these are upstream references, not samples independently collected by ModelTool or exclusively from official APIs.

`data/lm-fingerprint-bank.json` is a minimal metadata projection of `data/unified_bank.json`.
`data/lm-fingerprint-detector.bin` is the **unchanged** upstream binary. Its SHA-256 is
`81beaaf57268fdda7e099c82f5354f7595aca2d082973361aa0972b45792871b`.
The browser downloads it only when a valid test is analyzed, checks the digest and bank binding, and ranks locally.
The backend worker reads the same local files. Answers and API keys are not sent to the upstream project or Awaara.

Ranks and calibrated probabilities apply only inside this closed set; they do not certify identity or reject all unseen models.
One or two valid answers may yield ranks, **without probabilities**. Three valid answers are required for calibrated probabilities.
Program-like sequences may produce no ranking. New results stay inconclusive for formal identity verdicts, including public reports and shares.
GPT-6 Astra / GPT-6.1 Sol is one merged upstream reference identity. Explicit Claude spelling aliases preserve existing site model IDs;
aliases do not add reference identities or change the model ID sent to a user's API. Historical v6 reports retain their prior rules.
The model selector displays exactly the 78 canonical reference IDs; compatibility aliases and supplementary single-token IDs are not additional dropdown options.

Reimport the pinned release and rebuild (network required for import; optional `--source-dir CHECKOUT` uses a local pinned checkout):

```powershell
python scripts/import-lm-fingerprint.py
node scripts/build-fingerprints.cjs .local/fingerprint-build/node_modules/esbuild
```

Bank and detector hashes are checked before writing imported files. Change the pinned revision and digest together when updating;
never replace only the bank or only the inference core.

## Legacy and supplementary references

Retrieved 2026-11-27. Source files are unchanged; entry files expose the subset used by this site.

* ModelTrace: https://github.com/xqy2006/ModelTrace, revision `09a0ae5009d943aa6cb5dd3c914b83b7e70826ac`, MIT (see modeltrace/LICENSE). `data/trace-bank.json` is its unified bank, 22 GPT/Claude models. GPT samples were collected through Codex; Claude samples through OAIPro. These are upstream references, not a claim that all were collected from official APIs.
* llm-fingerprint-detector: https://github.com/ToseaAI/llm-fingerprint-detector, revision `94dc44686a553595581b6d06405c17f070df9b8d`, version 0.1.0, MIT (see llm-fingerprint-detector/LICENSE). The site reuses its battery, normalizer, statistics and comparison thresholds. Transport/scheduling use the site's existing credential proxy and worker budgets.
* `data/token-reference-samples.json`: unchanged bundled sample dataset from the latter project, CC-BY-4.0. Author: Tomáš Bruckner, *Single-token output distributions as behavioral fingerprints of large language models*, DOI https://doi.org/10.5281/zenodo.21278557; paper https://arxiv.org/abs/2607.10252. Collected via OpenRouter under the paper's protocol. The file's `source` retains the full attribution. This differs from `one-token/v1`: all resulting comparisons are indicative and cannot produce a formal match/mismatch identity verdict.

Rebuild static browser/worker bundles (Node 18+):

```powershell
npm install --prefix .local/fingerprint-build --ignore-scripts --no-audit --no-fund esbuild@0.25.12
node scripts/build-fingerprints.cjs .local/fingerprint-build/node_modules/esbuild
```

There is no CDN runtime dependency. A bank update must include its matching inference core. New tests prefer the 78-model number bank; the seven supplementary exact IDs retain single-token comparisons when not covered there. Versions are never inferred from a family prefix. Legacy ModelTrace files remain for historical analysis and are not the default detector.
