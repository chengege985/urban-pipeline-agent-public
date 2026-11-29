"""Internal Schutterwald research workflow for trusted, read-authorized callers."""
from dataclasses import asdict, dataclass
import math
from typing import Literal, TypedDict

from . import schutterwald
from .fusion_inputs import digest, encode
from .fusion_store import FusionRepository

ACTION = "single_distribution_pipe_outage"
WORKFLOW = "fusion-research/1"
SOLVER = "pandapipes-0.12.0"
Mode = Literal["topology", "steady_hydraulics"]
UNITS = {"demand": "kg/s", "pressure": "bar", "mass_flow": "kg/s"}
LIMITS = [
    "Reachability concerns model load points and does not establish real service or population impacts.",
    "PHMSA figures concern US reported repaired or eliminated leaks, including the hazardous subset; "
    "they do not estimate failure probability or describe Schutterwald history.",
    "NTSB references are general knowledge with no event-to-model asset identity or cause attribution.",
    "Stages are research states without elapsed time, field actions, or transient recovery.",
]


def fingerprint(value):
    return digest(encode(value))


class QueryResult(TypedDict):
    model: dict
    historical_reference: dict
    case_knowledge: dict
    capabilities: dict


@dataclass(frozen=True)
class ScenarioDraft:
    cohort_id: str
    target_pipe_id: str
    original_pipe_index: int
    model_version: str
    model_snapshot_id: str
    fusion_snapshot_sha256: str
    action: str
    mode: Mode
    history_requested: bool
    cases_requested: bool
    historical_references: tuple[str, ...]
    case_references: tuple[str, ...]
    assumptions: tuple[str, ...]
    capability_limits: tuple[str, ...]
    confirmation_status: Literal["pending_user_confirmation"] = "pending_user_confirmation"
    execution_status: Literal["not_run"] = "not_run"

    @property
    def input_sha256(self) -> str:
        return fingerprint(asdict(self))


@dataclass(frozen=True)
class ScenarioConfirmation:
    """Attestation by the trusted caller that the human approved this exact draft."""

    confirmed: Literal[True]
    draft_sha256: str
    actor_id: str
    evidence_ref: str


def stage(phase, state_input, raw, baseline, demands):
    reachable = {row["id"] for row in raw["buildings"] if row["reachable"]}
    disconnected = demands.keys() - reachable
    newly_disconnected = baseline - reachable
    hydraulic = raw["hydraulics"]
    if hydraulic["status"] == "ok":
        hydraulic = {key: value for key, value in hydraulic.items() if key != "baseline_pressure_bar"}
    else:
        hydraulic = {key: hydraulic[key] for key in ("status", "reason") if key in hydraulic}
    return {
        "phase": phase, "topology_status": "available", "model_state_input_sha256": fingerprint(state_input),
        "reachable_load_points": len(reachable), "active_load_points": len(demands),
        "baseline_disconnected": len(demands.keys() - baseline),
        "disconnected_load_points": len(disconnected), "newly_disconnected_load_points": len(newly_disconnected),
        "demand_loss_kg_s": math.fsum(demands[key] for key in sorted(disconnected)),
        "newly_disconnected_demand_kg_s": math.fsum(demands[key] for key in sorted(newly_disconnected)),
        "hydraulics": hydraulic, "solver_run_id": raw["run_id"],
        "solver_result_sha256": raw["stable_result_sha256"],
    }


def hydraulic_changes(reference, current):
    statuses = {reference["status"], current["status"]}
    if statuses != {"ok"}:
        status = "failed" if "failed" in statuses else "unavailable"
        return {"status": "not_applicable" if statuses == {"not_requested"} else status}
    changes = {"status": "available"}
    for key in ("pressure_bar", "mass_flow_kg_s"):
        before, after = reference[key], current[key]
        common = before.keys() & after.keys()
        changes[key] = {"common_count": len(common), "reference_only_count": len(before.keys() - after.keys()),
                        "current_only_count": len(after.keys() - before.keys()),
                        "max_abs_delta": max((abs(after[i] - before[i]) for i in common), default=None)}
    return changes


class FusionResearchService:
    """Local service only. Any API/Agent adapter must enforce existing read authorization."""

    def __init__(self, repository: FusionRepository):
        self.repository = repository

    def _snapshot(self):
        stable = self.repository.audit()
        overview = self.repository.overview()
        if overview["stable_sha256"] != stable:
            raise ValueError("Fusion snapshot changed during read")
        return stable, {c["capability_id"]: c for c in overview["capabilities"]}

    def _check_snapshot(self, stable):
        if self.repository.audit() != stable:
            raise ValueError("Fusion snapshot changed during read or execution")

    def _context(self, cohorts):
        histories, statistics, knowledge = {}, {}, {}
        for cohort_id in cohorts:
            cohort = self.repository.cohort(cohort_id)
            source = cohort["history"]
            links = {}
            for kind, reference in source["statistics"].items():
                statistic = reference["statistic"]
                stat_id = statistic["stat_id"] if statistic is not None else None
                links[kind] = {"stat_id": stat_id, "status": reference["status"],
                               "reason": reference["reason"], "source": reference["source"]}
                if stat_id is not None:
                    statistics[stat_id] = reference
            histories[cohort_id] = {"status": "available" if any(link["stat_id"] for link in links.values()) else "unavailable",
                                    "links": links, "within_cohort_hazardous_share": source["within_cohort_hazardous_share"]}
            histories[cohort_id]["within_cohort_hazardous_share_status"] = (
                "available" if source["within_cohort_hazardous_share"] is not None else
                "not_applicable" if histories[cohort_id]["status"] == "available" else "unavailable"
            )
            knowledge[cohort_id] = {"status": cohort["knowledge_status"], "topics": cohort["knowledge"]}
        return {"cohorts": histories, "statistics_by_id": statistics, "scope": LIMITS[1]}, {
            "cohorts": knowledge, "scope": LIMITS[2]}

    def query(self, *, pipe: str | None = None, cohort: str | None = None,
              offset: int = 0, limit: int = 50) -> QueryResult:
        if (pipe is None) == (cohort is None):
            raise ValueError("Select one model pipe or cohort")
        stable, capabilities = self._snapshot()
        if pipe is None:
            row = self.repository.cohort(cohort)
            model = {"cohort": row["model"], "source": row["model_source"],
                     "members": self.repository.members(cohort, offset=offset, limit=limit)}
            cohorts = (cohort,)
        else:
            model = self.repository.asset(pipe)
            cohorts = [row["cohort_id"] for row in model["cohorts"]]
            model["field_status"] = {
                key: "unknown" if model["asset"][key] is None else "available"
                for key in ("installation_year", "material_grade", "outer_diameter_mm", "sdr")
            }
        history, knowledge = self._context(cohorts)
        self._check_snapshot(stable)
        return {"model": {**model, "status": "available", "fusion_snapshot_sha256": stable},
                "historical_reference": history, "case_knowledge": knowledge, "capabilities": capabilities}

    def topic(self, topic_id: str) -> dict:
        stable, _ = self._snapshot()
        result = self.repository.topic(topic_id)
        self._check_snapshot(stable)
        return result

    def prepare(self, *, cohort: str, pipe: str, model_version: str, fusion_snapshot_sha256: str,
                action: str = ACTION, mode: Mode = "topology", history: bool = False,
                cases: bool = False) -> ScenarioDraft:
        stable, capabilities = self._snapshot()
        if stable != fusion_snapshot_sha256 or model_version != schutterwald.VERSION:
            raise ValueError("Stale fusion snapshot or model version")
        if action != ACTION or mode not in ("topology", "steady_hydraulics"):
            raise ValueError("Unsupported research action or mode")
        required = ["model_topology"]
        if mode == "steady_hydraulics":
            required.append("model_steady_hydraulics")
        if any(capabilities[key]["status"] != "available" for key in required):
            raise ValueError("Requested model capability is unavailable")
        contract = self.repository.validate_scenario(cohort, mode, model_version=model_version, history=history, cases=cases)
        item = self.repository.asset(pipe)
        record, source = item["asset"], item["source"]
        index = record["original_pipe_id"]
        if (contract["action"] != action or cohort not in {row["cohort_id"] for row in item["cohorts"]}
                or source["source_snapshot_id"] != contract["model_snapshot_id"]
                or source["model_file_sha256"] != schutterwald.SHA or source["version"] != model_version
                or record["facility_type"] != "MAIN" or record["execution_pipe_id"] != f"p-{index}"
                or not record["raw_attributes"]["in_service"]):
            raise ValueError("Unsupported research target or mismatched model identity")
        self._check_snapshot(stable)
        return ScenarioDraft(
            cohort_id=cohort, target_pipe_id=record["execution_pipe_id"], original_pipe_index=index,
            model_version=model_version, model_snapshot_id=contract["model_snapshot_id"], fusion_snapshot_sha256=stable,
            action=action, mode=mode, history_requested=history, cases_requested=cases,
            historical_references=tuple(contract["historical_references"]), case_references=tuple(contract["case_references"]),
            assumptions=tuple(contract["assumptions"]), capability_limits=tuple(contract["capability_limits"]),
        )

    def execute(self, draft: ScenarioDraft, confirmation: ScenarioConfirmation | None) -> dict:
        if (confirmation is None or confirmation.confirmed is not True or confirmation.draft_sha256 != draft.input_sha256
                or not confirmation.actor_id.strip() or not confirmation.evidence_ref.strip()):
            raise ValueError("Explicit confirmation of the exact research draft is required")
        current = self.prepare(cohort=draft.cohort_id, pipe=draft.target_pipe_id, model_version=draft.model_version,
                               fusion_snapshot_sha256=draft.fusion_snapshot_sha256, action=draft.action, mode=draft.mode,
                               history=draft.history_requested, cases=draft.cases_requested)
        if current != draft:
            raise ValueError("Research draft does not match the current contract")
        model = schutterwald.load_model()
        demands = {f"b-{key}": row["mdot_kg_per_s"] * row["scaling"]
                   for key, row in model["sink"].items() if row["in_service"]}
        solve = draft.mode == "steady_hydraulics"
        algorithms = {"workflow": WORKFLOW, "topology": schutterwald.METHOD, "hydraulics": SOLVER if solve else None}
        model_input = {"model_sha256": schutterwald.SHA, "model_version": draft.model_version,
                       "model_snapshot_id": draft.model_snapshot_id, "algorithms": algorithms, "mode": draft.mode,
                       "edge_id": "baseline"}
        base_raw = schutterwald.execute("baseline", draft.model_version, solve)
        outage_raw = schutterwald.execute(draft.target_pipe_id, draft.model_version, solve)
        reachable_at_base = {row["id"] for row in base_raw["buildings"] if row["reachable"]}
        baseline = stage("baseline", model_input, base_raw, reachable_at_base, demands)
        outage = stage("outage", {**model_input, "edge_id": draft.target_pipe_id}, outage_raw, reachable_at_base, demands)

        restored_input = {**model_input, "model_sha256": digest(schutterwald.model_path().read_bytes())}
        if restored_input != model_input:
            raise ValueError("Original model failed restoration input verification")
        restored_topology = schutterwald.execute("baseline", draft.model_version)
        topology_matches = restored_topology["buildings"] == base_raw["buildings"]
        if not topology_matches or restored_topology["input_sha256"] != restored_input["model_sha256"]:
            raise ValueError("Restored model failed baseline topology verification")
        reuse = not solve or base_raw["hydraulics"]["status"] == "ok"
        restored_raw = base_raw if reuse else schutterwald.execute("baseline", draft.model_version, solve)
        restored = stage("restored", restored_input, restored_raw, reachable_at_base, demands)
        changes = {row["phase"]: hydraulic_changes(baseline["hydraulics"], row["hydraulics"])
                   for row in (baseline, outage, restored)}
        failures = {row["phase"]: row["hydraulics"] for row in (baseline, outage, restored)
                    if row["hydraulics"]["status"] in {"failed", "unavailable"}}
        history, cases = self._context((draft.cohort_id,)) if draft.history_requested or draft.cases_requested else (None, None)
        if digest(schutterwald.model_path().read_bytes()) != restored_input["model_sha256"]:
            raise ValueError("Model bytes changed during research execution")
        self._check_snapshot(draft.fusion_snapshot_sha256)
        result = {"execution_status": "partial" if failures else "completed", "algorithms": algorithms,
                  "input": asdict(draft), "input_sha256": draft.input_sha256, "confirmation": asdict(confirmation),
                  "units": UNITS.copy(), "stages": [baseline, outage, restored], "hydraulic_changes": changes,
                  "errors": failures, "restoration": {"input_verified": True, "topology_verified": topology_matches,
                                                       "baseline_result_reused": reuse,
                                                       "hydraulic_status": changes["restored"]["status"]},
                  "evidence": {"model": {"source": schutterwald.SOURCE, "model_sha256": schutterwald.SHA,
                                         "stage_result_hashes": [row["solver_result_sha256"] for row in (baseline, outage, restored)]},
                               "historical_reference": history if draft.history_requested else {"status": "not_applicable"},
                               "case_knowledge": cases if draft.cases_requested else {"status": "not_applicable"},
                               "scope_limits": LIMITS.copy()}}
        return {**result, "result_sha256": fingerprint(result)}


def compare_completed(first: dict, second: dict) -> dict:
    """Compare completed records from the trusted service or its authorized caller's store."""
    for run in (first, second):
        payload = {key: value for key, value in run.items() if key != "result_sha256"}
        if (run["execution_status"] != "completed" or fingerprint(payload) != run["result_sha256"]
                or run["confirmation"]["confirmed"] is not True or fingerprint(run["input"]) != run["input_sha256"]
                or run["confirmation"]["draft_sha256"] != run["input_sha256"]):
            raise ValueError("Comparison requires intact, confirmed, completed research runs")
    a_base, a_outage, _ = first["stages"]
    b_base, b_outage, _ = second["stages"]
    fields = ("fusion_snapshot_sha256", "model_snapshot_id", "model_version", "mode", "action")
    if (any(first["input"][k] != second["input"][k] for k in fields)
            or first["units"] != second["units"] or first["algorithms"] != second["algorithms"]
            or a_base["model_state_input_sha256"] != b_base["model_state_input_sha256"]
            or a_base["solver_result_sha256"] != b_base["solver_result_sha256"]):
        raise ValueError("Incompatible research snapshots, baselines, modes, algorithms or units")
    metrics = ("reachable_load_points", "newly_disconnected_load_points", "newly_disconnected_demand_kg_s")
    return {"run_result_hashes": [first["result_sha256"], second["result_sha256"]],
            "second_minus_first": {key: b_outage[key] - a_outage[key] for key in metrics},
            "hydraulic_changes": hydraulic_changes(a_outage["hydraulics"], b_outage["hydraulics"]),
            "evidence": [first["evidence"], second["evidence"]], "units": first["units"]}
