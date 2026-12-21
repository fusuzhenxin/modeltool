"""Import pinned Dubias v2 inference sources and metadata for the calibrated 86-model detector."""
import argparse
import hashlib
import json
from pathlib import Path
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
LEGACY_REVISION = "f9fd5321d348601934828ebd88b5eab7b00a10a7"
UPSTREAM = "https://github.com/Ikaleio/dubias"
DETECTOR_SHA256 = "b02a3f0ab6dfb43a846a9db2d602b4a425d419abe432624de322639636c98c56"
LEGACY_BANK_SHA256 = "b9468c3c61ef3457156ae6f2b6a46a0578f99c40b1c9e5f5fd92c1c4e198cd5d"
REVISION = "9db0f219503bbad738f98d26624992486e47108a"
BANK_SHA256 = "088010abf352b534fbfe208c9fa70e45672cd389f5b41aa8bbd7a1c3a50368bf"
MERGED_REFERENCE_SHA256 = "3b4a5a9633832317d46fef3147485e35f9c6acd0bb4d8f2803b78f40759cde62"


def read_source(directory, revision, name):
    if directory:
        return (directory / name).read_bytes().replace(b"\r\n", b"\n")
    url = f"https://raw.githubusercontent.com/Ikaleio/dubias/{revision}/{name}"
    request = urllib.request.Request(url, headers={"User-Agent": "ModelTool-upstream-import"})
    with urllib.request.urlopen(request, timeout=60) as response:
        return response.read()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", type=Path, help="Checkout at LEGACY_REVISION for OpenPangu and model ordering")
    parser.add_argument("--upstream-dir", "--helium-dir", type=Path, help="Checkout at REVISION")
    parser.add_argument("--detector", type=Path, default=ROOT / "data/lm-fingerprint-detector.bin",
                        help="Calibrated combined binary, never an upstream replacement")
    args = parser.parse_args()
    files = ["LICENSE", "shared/challenge-browser.js", "shared/fingerprint-core.js",
             "shared/detector-codec.ts", "shared/shared-detector.ts", "shared/positional.ts", "shared/types.ts",
             "shared/rerank.ts", "shared/rerank-wasm.ts", "data/unified_bank.json"]
    downloaded = {name: read_source(args.upstream_dir, REVISION, name) for name in files}
    legacy = read_source(args.source_dir, LEGACY_REVISION, "data/unified_bank.json")
    detector = args.detector.read_bytes()
    for name, data, expected in [("base bank", downloaded["data/unified_bank.json"], BANK_SHA256),
                                 ("legacy bank", legacy, LEGACY_BANK_SHA256),
                                 ("combined detector", detector, DETECTOR_SHA256)]:
        if hashlib.sha256(data).hexdigest() != expected:
            raise ValueError(f"Pinned digest mismatch: {name}")
    source = json.loads(downloaded["data/unified_bank.json"])
    # Preserve the site's stable ordering and the two retired OpenPangu identities.
    active = {model["id"]: model for model in source["models"]}
    ordered = []
    for model in json.loads(legacy)["models"]:
        if model["id"] in active:
            ordered.append(active.pop(model["id"]))
        elif model["id"] in ("openpangu-2.0-flash", "openpangu-2.0-pro"):
            ordered.append(model)
            for channel, count in model["sources"].items():
                source["sources"][channel] = source["sources"].get(channel, 0) + count
        else:
            raise ValueError(f"Missing legacy model {model['id']}")
    source["models"] = ordered + list(active.values())
    header = json.loads(detector[4:4 + int.from_bytes(detector[:4], "little")])
    if (header["model_ids"] != [m["id"] for m in source["models"]]
            or header.get("rerank_version") != 2 or not header["calibration"]["transition_tau"]
            or header["source_reference_sha256"] != MERGED_REFERENCE_SHA256):
        raise ValueError("Detector does not match the combined reference bank")
    fields = ("id", "display_name", "family", "family_name", "response_count", "valid_number_count")
    aliases = {"gpt-6.1-sol": "gpt-6-astra", "claude-haiku-4-5-20251001": "claude-haiku-4.5"}
    for model in source["models"]:
        if model["id"].startswith("claude-") and "." in model["id"]:
            aliases[model["id"].replace(".", "-")] = model["id"]
    aliases["google/gemini-helium"] = "gemini-helium"
    bank = {
        "schema": source["schema"], "built_at": header["bank_built_at"],
        "recommended_queries": source["recommended_queries"], "minimum_valid_numbers": source["minimum_valid_numbers"],
        "source": {"repository": UPSTREAM, "revision": f"{REVISION[:7]}+openpangu-{LEGACY_REVISION[:7]}", "license": "MIT",
                   "base_revision": REVISION, "legacy_revision": LEGACY_REVISION,
                   "partial_data_origin": "https://github.com/xqy2006/ModelTrace",
                   "base_bank_sha256": BANK_SHA256, "legacy_bank_sha256": LEGACY_BANK_SHA256,
                   "reference_sha256": MERGED_REFERENCE_SHA256},
        "detector_file": "data/lm-fingerprint-detector.bin", "detector_sha256": DETECTOR_SHA256,
        "detector_bytes": len(detector), "rerank_version": header["rerank_version"],
        "sources": source["sources"], "aliases": aliases,
        "models": [{key: model[key] for key in fields} for model in source["models"]],
    }
    if "providers" in source:
        bank["providers"] = source["providers"]
    vendor = ROOT / "vendor/lm-detector"
    for name, contents in downloaded.items():
        if name.startswith("data/"):
            continue
        target = vendor / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(contents)
    manifest = {"repository": UPSTREAM, "revision": REVISION, "license": "MIT",
                "legacy": {"models": ["openpangu-2.0-pro", "openpangu-2.0-flash"],
                           "revision": LEGACY_REVISION, "bank_sha256": LEGACY_BANK_SHA256},
                "combined": {"reference_sha256": MERGED_REFERENCE_SHA256, "detector_sha256": DETECTOR_SHA256,
                             "calibration_run": header["source_run"], "rerank_version": header["rerank_version"]},
                "files": {name: hashlib.sha256(contents).hexdigest() for name, contents in downloaded.items()}}
    (vendor / "UPSTREAM.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    notice = (f"ModelTool number fingerprint detector\n\n"
              f"Detector code and base reference data: {UPSTREAM} (formerly Ikaleio/lm-detector)\n"
              f"Pinned revision: {REVISION}\n"
              f"Retained OpenPangu references: {LEGACY_REVISION}\n"
              "ModelTool trained and calibrated this detector on the combined reference set.\n"
              "Some reference data and algorithm ideas originate from https://github.com/xqy2006/ModelTrace.\n"
              "Upstream reference samples have mixed collection channels; they are not all direct official API samples.\n"
              "The site displays closed-set rankings, not identity certification.\n\n"
              "lm-detector / dubias license:\n" + downloaded["LICENSE"].decode("utf-8") +
              "\n\nModelTrace license:\n" + (ROOT / "vendor/modeltrace/LICENSE").read_text(encoding="utf-8"))
    (vendor / "NOTICE.txt").write_text(notice, encoding="utf-8")
    (ROOT / bank["detector_file"]).write_bytes(detector)
    (ROOT / "data/lm-fingerprint-bank.json").write_text(json.dumps(bank, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Imported {len(bank['models'])} model identities with calibrated v2 reranking. Detector digest verified.")


if __name__ == "__main__":
    main()
