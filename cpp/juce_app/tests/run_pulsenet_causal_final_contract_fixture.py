#!/usr/bin/env python3
"""Build a synthetic causal-final40 ledger and exercise the native loaders."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any


FINAL_COUNT = 40
ALIASES_PER_GROUP = 43
FINAL_ALIAS_COUNT = FINAL_COUNT * ALIASES_PER_GROUP
LOGICAL_FINAL_SET_ID = "a" * 64
RAW_TARGETS = [
    {"signalIndex": 4, "signalKey": "onset", "value": 1.0},
    {"signalIndex": 6, "signalKey": "drumsLikelihood", "value": 1.0},
]
CAUSAL_THRESHOLD_V2 = "causal-threshold-v2"
CAUSAL_FRAME_V3 = "causal-frame-v3"
EXACT_SAMPLE_CLOCK_FRAME_CONTRACT = {
    "schema": "strukture.audio.frame_contract.v1",
    "id": "exact_sample_clock_15hz_floor_v1",
    "frameRateHz": 15,
    "boundaryRule": ("start=floor(i*sampleRate/15), end=floor((i+1)*sampleRate/15)"),
    "includeFinalPartial": True,
    "finalPartialRule": "clip_end_to_total_samples",
}
V3_SELECTION_ALGORITHM = (
    "grouped_maximin_margin_with_neighbor_plateau_then_fold_f1_then_"
    "full_f1_then_precision_then_threshold_v1"
)
FIXED_THRESHOLD_MATCHING_ALGORITHM = "render_local_maximum_cardinality_v1"
ROBUST_FOLD_ASSIGNMENT_ALGORITHM = (
    "deterministic_greedy_kit_reference_balance_sha256_v1"
)
CANONICAL_LEDGER_RELATIVE_PATH = Path(
    "StruKtureAudioLearning/evaluations/pulsenet/final-set-ledger"
)


def canonical_bytes(value: Any) -> bytes:
    return json.dumps(
        value,
        allow_nan=False,
        ensure_ascii=True,
        separators=(",", ":"),
        sort_keys=True,
    ).encode("ascii")


def digest(value: Any) -> str:
    return hashlib.sha256(canonical_bytes(value)).hexdigest()


def byte_digest(value: str) -> str:
    return hashlib.sha256(value.encode("ascii")).hexdigest()


def binding(path: Path) -> dict[str, Any]:
    raw = path.read_bytes()
    return {
        "path": os.fspath(path.absolute()),
        "byteCount": len(raw),
        "sha256": hashlib.sha256(raw).hexdigest(),
    }


def write_json(
    path: Path, value: dict[str, Any], *, private: bool = False
) -> dict[str, Any]:
    path.write_bytes(canonical_bytes(value) + b"\n")
    if private:
        os.chmod(path, 0o600)
    return binding(path)


def frame_v3_head(activation_threshold: float) -> dict[str, Any]:
    true_positive = 80
    false_positive = 5
    false_negative = 10
    precision = true_positive / (true_positive + false_positive)
    recall = true_positive / (true_positive + false_negative)
    f1 = 2.0 * precision * recall / (precision + recall)
    return {
        "activationThreshold": activation_threshold,
        "minimumPrecision": 0.80,
        "minimumRecall": 0.60,
        "validationCounts": {
            "truePositive": true_positive,
            "falsePositive": false_positive,
            "falseNegative": false_negative,
            "precision": precision,
            "recall": recall,
            "f1": f1,
        },
        "robustValidation": {
            "foldAssignmentSha256": "a" * 64,
            "foldCount": 7,
            "groupCount": 77,
            "minimumFoldPrecision": 0.90,
            "minimumFoldRecall": 0.80,
            "minimumFoldF1": 0.84,
            "robustMargin": 0.10,
            "neighborThresholds": [
                round(activation_threshold - 0.01, 12),
                round(activation_threshold + 0.01, 12),
            ],
            "neighborPlateauPass": True,
            "allFoldsPass": True,
        },
    }


def build_fixture(root: Path, event_extraction: str = CAUSAL_THRESHOLD_V2) -> None:
    root = root.absolute()
    ledger = root / CANONICAL_LEDGER_RELATIVE_PATH
    dataset_root = root / "dataset"
    ledger.mkdir(mode=0o700, parents=True)
    dataset_root.mkdir()
    os.chmod(ledger, 0o700)

    profile_base = (
        {
            "eventExtraction": CAUSAL_FRAME_V3,
            "extractor": "causal_current_frame_threshold_per_frame_v3",
            "candidateRule": (
                "one_event_per_current_frame_at_or_above_activation_threshold"
            ),
            "scoreAvailability": "feature_frame_end",
            "maximumEventsPerFramePerHead": 1,
            "futureLookaheadFrames": 0,
            "refractoryFrames": 0,
            "releaseRatio": 1.0,
            "releaseThresholdUsed": False,
            "rearmPolicy": "stateless_each_frame",
            "primaryToleranceMs": 100.0,
            "featureFrameContract": EXACT_SAMPLE_CLOCK_FRAME_CONTRACT,
            "selectionAlgorithm": V3_SELECTION_ALGORITHM,
            "selectionMinimumPrecision": 0.82,
            "selectionMinimumRecall": 0.62,
            "fixedThresholdMatchingAlgorithm": (FIXED_THRESHOLD_MATCHING_ALGORITHM),
            "robustFoldAssignmentAlgorithm": ROBUST_FOLD_ASSIGNMENT_ALGORITHM,
            "robustFoldAssignmentSha256": "a" * 64,
            "robustFoldCount": 7,
            "robustGroupCount": 77,
            "robustEveryFoldMinimumPrecision": 0.80,
            "robustEveryFoldMinimumRecall": 0.60,
            "robustNeighborPlateauRequired": True,
            "thresholdStep": 0.01,
            "onset": frame_v3_head(0.40),
            "drumsLikelihood": frame_v3_head(0.50),
        }
        if event_extraction == CAUSAL_FRAME_V3
        else {
            "extractor": "causal_inactive_to_active_threshold_crossing_current_frame_v2",
            "scoreAvailability": "feature_frame_end",
            "futureFrameLookahead": False,
            "primaryToleranceMs": 100.0,
            "releaseRatio": 0.75,
            "onset": {
                "activationThreshold": 0.40,
                "minimumPrecision": 0.80,
                "minimumRecall": 0.60,
            },
            "drumsLikelihood": {
                "activationThreshold": 0.50,
                "minimumPrecision": 0.80,
                "minimumRecall": 0.60,
            },
        }
    )
    profile = {**profile_base, "thresholdProfileId": digest(profile_base)}
    model_version_contract = {
        "schema": "strukture.pulsenet.parameter_bound_version.v1",
        "modelVersion": "candidate.synthetic-causal-final40",
        "parameterDigest": {"algorithm": "sha256", "sha256": "b" * 64},
        "suffixHexCharacters": 16,
    }
    native_path = root / "native-fixture.json"
    native = {
        "schema": "strukture.realtime.native_gru.v2",
        "artifactFormat": "native_gru_json",
        "featureSchemaVersion": "strukture.realtime.native_gru.v2",
        "modelId": "pulsenet-v2",
        "modelVersion": model_version_contract["modelVersion"],
        "inputDim": 7,
        "outputDim": 10,
        "featureNames": [
            "rms",
            "lowBand",
            "midBand",
            "highBand",
            "derivative",
            "zeroCrossing",
            "spectralFlux",
        ],
        "valueNames": [
            "low",
            "mid",
            "high",
            "energy",
            "onset",
            "bassLikelihood",
            "drumsLikelihood",
            "vocalLikelihood",
            "otherLikelihood",
            "tempoConfidence",
        ],
        "layerNorm": {"eps": 1.0e-5},
        "trainingContracts": {
            "version": model_version_contract,
            **(
                {"featureFrames": EXACT_SAMPLE_CLOCK_FRAME_CONTRACT}
                if event_extraction == CAUSAL_FRAME_V3
                else {}
            ),
            "targets": {
                "schema": "strukture.pulsenet.causal_event_targets.v1",
                "segmentStrategy": "dense",
                "preEventPositiveAllowed": False,
                "onset": {
                    "shape": "causal_binary_impulse",
                    "positiveFrameCount": 1,
                },
                "drumsLikelihood": {
                    "shape": "causal_binary_impulse",
                    "positiveFrameCount": 1,
                    "releaseFrames": 0,
                },
            },
        },
        "eventThresholdProfile": profile,
    }
    write_json(native_path, native)
    native_binding = binding(native_path)
    model_card = {
        "schema": "strukture.pulsenet_v2.model_card.v1",
        "modelId": "pulsenet-v2",
        "modelVersion": "candidate.synthetic-causal-final40",
        "candidateTrainingOnly": True,
        "promotionAuthorized": False,
        "promotionReady": False,
        "nativeArtifactPath": native_path.name,
        "nativeArtifactSha256": native_binding["sha256"],
        "thresholdProfileId": profile["thresholdProfileId"],
        "modelVersionContract": model_version_contract,
    }
    if event_extraction == CAUSAL_FRAME_V3:
        model_card["eventThresholdProfile"] = profile
    model_card_path = root / "model-card.json"
    model_card_binding = write_json(model_card_path, model_card)

    selected_rows: list[dict[str, Any]] = []
    frozen_groups: list[dict[str, Any]] = []
    materialized_aliases: list[dict[str, Any]] = []
    materialized_by_render: dict[str, dict[str, Any]] = {}
    all_render_ids: list[str] = []
    for group_index in range(FINAL_COUNT):
        performance_id = f"synthetic-performance-{group_index:02d}"
        source_group_id = byte_digest(f"source:{performance_id}")
        planned_aliases: list[dict[str, Any]] = []
        for alias_index in range(ALIASES_PER_GROUP):
            render_id = byte_digest(f"render:{group_index}:{alias_index}")
            kit_name = f"synthetic-kit-{alias_index:02d}"
            audio_relative = f"audio/{render_id}.wav"
            midi_relative = f"midi/{render_id}.mid"
            planned_aliases.append(
                {
                    "renderId": render_id,
                    "kitName": kit_name,
                    "audioRelativePath": audio_relative,
                    "midiRelativePath": midi_relative,
                }
            )
            materialized = {
                "performanceId": performance_id,
                "sourceGroupId": source_group_id,
                "renderId": render_id,
                "kitName": kit_name,
                "audio": {
                    "path": os.fspath(dataset_root / audio_relative),
                    "byteCount": 1,
                    "sha256": byte_digest(f"audio:{render_id}"),
                },
                "midi": {
                    "path": os.fspath(dataset_root / midi_relative),
                    "byteCount": 1,
                    "sha256": byte_digest(f"midi:{render_id}"),
                },
            }
            materialized_aliases.append(materialized)
            materialized_by_render[render_id] = materialized
            all_render_ids.append(render_id)
            if alias_index == 0:
                selected_rows.append(
                    {
                        "performanceId": performance_id,
                        "sourceGroupId": source_group_id,
                        "renderId": render_id,
                        "kitName": kit_name,
                        "audio": {"relativePath": audio_relative},
                        "midi": {"relativePath": midi_relative},
                    }
                )
        frozen_groups.append(
            {
                "performanceId": performance_id,
                "sourceGroupId": source_group_id,
                "aliasCount": ALIASES_PER_GROUP,
                "aliases": planned_aliases,
                "aliasesSha256": digest(planned_aliases),
            }
        )
    all_render_ids.sort()
    final_allocation = {
        "selectedRenders": selected_rows,
        "aliasesPerGroup": ALIASES_PER_GROUP,
        "frozenAliasCount": FINAL_ALIAS_COUNT,
        "frozenAliasGroups": frozen_groups,
        "frozenAliasGroupsSha256": digest(frozen_groups),
        "allFinalRenderIds": all_render_ids,
        "allFinalRenderIdsSha256": digest(all_render_ids),
    }
    plan_base = {
        "schema": "strukture.pulsenet.egmd_validation_holdout_plan.v1",
        "finalSetId": LOGICAL_FINAL_SET_ID,
        "sourceBindings": {"datasetRoot": {"path": os.fspath(dataset_root)}},
        "allocation": {"final": final_allocation},
    }
    plan = {**plan_base, "planDigest": {"sha256": digest(plan_base)}}
    plan_path = root / "plan.json"
    plan_binding = write_json(plan_path, plan)

    materialization_base = {
        "schema": "strukture.pulsenet.egmd_validation_final_set_materialization.v1",
        "dataset": "E-GMD",
        "datasetRelease": "v1.0.0",
        "logicalFinalSetId": LOGICAL_FINAL_SET_ID,
        "assetBytesResolved": True,
        "aliasCount": FINAL_ALIAS_COUNT,
        "aliases": materialized_aliases,
        "aliasesSha256": digest(materialized_aliases),
    }
    materialized_final_set_id = digest(materialization_base)
    materialization = {
        **materialization_base,
        "materializedFinalSetId": materialized_final_set_id,
    }
    materialization_path = root / "materialization.json"
    materialization_binding = write_json(materialization_path, materialization)

    freeze_base = {
        "schema": "strukture.pulsenet.causal_event_calibration_freeze.v3",
        "status": "causal_thresholds_frozen_final40_unopened",
        "qualityThresholdsFrozen": True,
        "finalEvaluationConsumed": False,
        "humanApprovalRequired": False,
        "humanVerificationRequired": False,
        "promotionReady": False,
        "candidate": {
            "modelId": model_card["modelId"],
            "modelVersion": model_card["modelVersion"],
            "modelVersionContract": model_version_contract,
        },
        "freshHoldout": {
            "validationHoldoutPlan": {
                **plan_binding,
                "planDigest": plan["planDigest"]["sha256"],
            },
            "logicalFinalSetId": LOGICAL_FINAL_SET_ID,
            "finalSetMaterialization": {
                **materialization_binding,
                "materializedFinalSetId": materialized_final_set_id,
            },
            "calibrationGroupCount": 77,
            "finalGroupCount": FINAL_COUNT,
            "frozenFinalAliasCount": FINAL_ALIAS_COUNT,
            "oneUseRequired": True,
            "annotationsOpened": False,
            "annotationAccessRequiresAtomicReservation": True,
            "trustedLedgerRoot": os.fspath(ledger),
            "reserved": False,
            "consumed": False,
        },
        "thresholdProfile": profile,
    }
    freeze = {**freeze_base, "freezeId": digest(freeze_base)}
    freeze_path = root / "freeze.json"
    freeze_binding = write_json(freeze_path, freeze)

    stem = f"{LOGICAL_FINAL_SET_ID}.causal-final40-v2"
    reservation_path = ledger / f"{stem}.reservation.json"
    consumption_path = ledger / f"{stem}.consumed.json"
    annotations_path = ledger / f"{stem}.annotations.json"
    outcome_path = ledger / f"{stem}.outcome.json"
    evaluation_path = ledger / f"{stem}.evaluation-started.json"
    report_path = ledger / f"{stem}.evaluation-report.json"
    reservation_base = {
        "schema": "strukture.pulsenet.egmd_causal_final40_reservation.v2",
        "status": "reserved_semantic_annotation_access_not_started",
        "freeze": {**freeze_binding, "freezeId": freeze["freezeId"]},
        "logicalFinalSetId": LOGICAL_FINAL_SET_ID,
        "materializedFinalSetId": materialized_final_set_id,
        "thresholdProfileId": profile["thresholdProfileId"],
        "modelCard": model_card_binding,
        "nativeArtifact": native_binding,
        "ledgerDirectory": os.fspath(ledger),
        "reservationPath": os.fspath(reservation_path),
        "annotationsPath": os.fspath(annotations_path),
        "consumptionMarkerPath": os.fspath(consumption_path),
        "outcomePath": os.fspath(outcome_path),
        "evaluationMarkerPath": os.fspath(evaluation_path),
        "evaluationReportPath": os.fspath(report_path),
        "accessPolicy": {
            "preReservationOpaqueAssetHashingAllowed": True,
            "preReservationMidiByteRetentionAllowed": False,
            "preReservationSemanticMidiParsingAllowed": False,
            "preReservationAnnotationGenerationAllowed": False,
            "preReservationScoringAllowed": False,
            "preReservationEvaluationAllowed": False,
            "semanticAnnotationAccess": "not_started",
        },
        "humanApprovalRequired": False,
        "humanVerificationRequired": False,
        "promotionReady": False,
    }
    if event_extraction == CAUSAL_FRAME_V3:
        reservation_base["eventExtraction"] = CAUSAL_FRAME_V3
    reservation = {
        **reservation_base,
        "reservationId": digest(reservation_base),
    }
    write_json(reservation_path, reservation, private=True)
    consumption_base = {
        "schema": "strukture.pulsenet.egmd_causal_final40_consumption.v2",
        "status": "consumed_semantic_annotation_access_started_no_retry",
        "reservationId": reservation["reservationId"],
        "freezeId": freeze["freezeId"],
        "logicalFinalSetId": LOGICAL_FINAL_SET_ID,
        "materializedFinalSetId": materialized_final_set_id,
        "annotationsPath": os.fspath(annotations_path),
        "accessBoundary": "semantic_midi_parse_annotation_generation_and_evaluation",
        "semanticAnnotationAccess": "started",
        "startedAt": "2026-07-13T00:00:00Z",
        "retryAllowed": False,
    }
    consumption = {
        **consumption_base,
        "consumptionId": digest(consumption_base),
    }
    write_json(consumption_path, consumption, private=True)

    annotation_rows: list[dict[str, Any]] = []
    semantic_rows: list[dict[str, Any]] = []
    for index, selected in enumerate(selected_rows):
        materialized = materialized_by_render[selected["renderId"]]
        semantic_digest = byte_digest(f"semantic:{selected['renderId']}")
        event = {
            "tick": 0,
            "secondsRational": {"numerator": 1, "denominator": 1000},
            "hitCount": 1,
            "onset": True,
            "drumsLikelihood": 1.0,
            "rawSignalTargets": RAW_TARGETS,
        }
        annotation_rows.append(
            {
                "performanceId": selected["performanceId"],
                "sourceGroupId": selected["sourceGroupId"],
                "renderId": selected["renderId"],
                "kitName": selected["kitName"],
                "publisherSplit": "validation",
                "provenanceKind": "publisherMachineAnnotation",
                "localHumanReviewed": False,
                "promotionReady": False,
                "audio": {
                    **materialized["audio"],
                    "relativePath": selected["audio"]["relativePath"],
                },
                "audioWave": {
                    "encoding": "PCM",
                    "channels": 1,
                    "bitsPerSample": 16,
                    "frameCount": 48000 + index,
                    "sampleRate": 48000,
                },
                "midi": {
                    **materialized["midi"],
                    "relativePath": selected["midi"]["relativePath"],
                },
                "midiAnnotations": {
                    "normalizedSemanticDigest": {"sha256": semantic_digest},
                    "audioBoundedEvaluation": {
                        "includedCollapsedEventCount": 1,
                        "evaluationEvents": [event],
                    },
                },
            }
        )
        semantic_rows.append(
            {
                "renderId": selected["renderId"],
                "sourceGroupId": selected["sourceGroupId"],
                "sha256": semantic_digest,
            }
        )
    parser_binding = binding(Path(__file__).resolve())
    annotations_base = {
        "schema": "strukture.pulsenet.egmd_causal_final40_annotations.v2",
        "dataset": "E-GMD",
        "datasetRelease": "v1.0.0",
        "status": "publisher_final40_annotations_ready_one_use_consumed",
        "purpose": "publisher_causal_final_evaluation_only",
        "evaluationRole": "fresh_validation_final",
        "logicalFinalSetId": LOGICAL_FINAL_SET_ID,
        "materializedFinalSetId": materialized_final_set_id,
        "renderCount": FINAL_COUNT,
        "sourceGroupCount": FINAL_COUNT,
        "humanApprovalRequired": False,
        "humanVerificationRequired": False,
        "trainingEligible": False,
        "promotionReady": False,
        "finalEvaluationConsumed": True,
        "rawSignalTargets": RAW_TARGETS,
        "sourceBindings": {
            "validationHoldoutPlan": plan_binding,
            "finalSetMaterialization": materialization_binding,
            "reservation": {
                "path": os.fspath(reservation_path),
                "reservationId": reservation["reservationId"],
            },
            "consumption": {
                "path": os.fspath(consumption_path),
                "consumptionId": consumption["consumptionId"],
            },
            "parserSource": parser_binding,
        },
        "rows": annotation_rows,
        "semanticAliasIndex": semantic_rows,
    }
    annotations = {
        **annotations_base,
        "manifestId": digest(annotations_base),
    }
    annotations_binding = write_json(annotations_path, annotations, private=True)
    outcome_base = {
        "schema": "strukture.pulsenet.egmd_causal_final40_outcome.v2",
        "status": "final40_annotations_ready_consumed_no_retry",
        "reservationId": reservation["reservationId"],
        "consumptionId": consumption["consumptionId"],
        "logicalFinalSetId": LOGICAL_FINAL_SET_ID,
        "finishedAt": "2026-07-13T00:00:01Z",
        "retryAllowed": False,
        "annotations": {
            **annotations_binding,
            "manifestId": annotations["manifestId"],
        },
        "error": None,
    }
    outcome = {**outcome_base, "outcomeId": digest(outcome_base)}
    write_json(outcome_path, outcome, private=True)


def main() -> int:
    if len(sys.argv) not in {2, 3}:
        raise SystemExit(
            "usage: run_pulsenet_causal_final_contract_fixture.py "
            "BINARY [causal-threshold-v2|causal-frame-v3]"
        )
    executable = Path(sys.argv[1]).resolve(strict=True)
    event_extraction = sys.argv[2] if len(sys.argv) == 3 else CAUSAL_THRESHOLD_V2
    if event_extraction not in {CAUSAL_THRESHOLD_V2, CAUSAL_FRAME_V3}:
        raise SystemExit(f"unsupported event extraction: {event_extraction}")
    with tempfile.TemporaryDirectory(prefix="strukture-causal-final40-") as temporary:
        root = Path(temporary).resolve()
        build_fixture(root, event_extraction)
        self_test = (
            "--self-test-causal-frame-v3-final-contract-fixture"
            if event_extraction == CAUSAL_FRAME_V3
            else "--self-test-causal-final-contract-fixture"
        )
        completed = subprocess.run(
            [
                os.fspath(executable),
                self_test,
                os.fspath(root),
            ],
            check=False,
            capture_output=True,
            text=True,
            env={**os.environ, "HOME": os.fspath(root)},
        )
        if completed.returncode != 0:
            sys.stderr.write(completed.stdout)
            sys.stderr.write(completed.stderr)
            return completed.returncode
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
