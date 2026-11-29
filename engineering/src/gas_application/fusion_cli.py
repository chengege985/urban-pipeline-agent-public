"""Local entry point for building, auditing and querying the frozen research DB."""
import argparse
import json
import os
from pathlib import Path
import sqlite3

from .fusion_inputs import COHORTS
from .fusion_store import FusionRepository, build_database

def required(value, option, environment):
    if not value:
        raise ValueError(f"Configure {option} or {environment}")
    return Path(value)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", default=os.getenv("GAS_FUSION_DB"))
    commands = parser.add_subparsers(dest="command", required=True)
    build = commands.add_parser("build")
    build.add_argument("--inputs", default=os.getenv("GAS_FUSION_INPUT_ROOT"))
    build.add_argument("--model", default=os.getenv("SCHUTTERWALD_MODEL_FILE"))
    commands.add_parser("audit")
    commands.add_parser("overview")
    for action in ("cohort", "history", "members", "draft"):
        command = commands.add_parser(action)
        command.add_argument("cohort", choices=COHORTS)
        if action == "members":
            command.add_argument("--offset", type=int, default=0)
            command.add_argument("--limit", type=int, default=50)
        if action == "draft":
            command.add_argument("--mode", default="topology")
            command.add_argument("--model-version")
            command.add_argument("--history", action="store_true")
            command.add_argument("--cases", action="store_true")
    commands.add_parser("asset").add_argument("pipe")
    commands.add_parser("topic").add_argument("topic")
    args = parser.parse_args()
    try:
        database = required(args.db, "--db", "GAS_FUSION_DB")
        if args.command == "build":
            stable = build_database(required(args.inputs, "--inputs", "GAS_FUSION_INPUT_ROOT"),
                                    required(args.model, "--model", "SCHUTTERWALD_MODEL_FILE"), database)
            result = {"stable_sha256": stable}
        else:
            repo = FusionRepository(database)
            if args.command in {"audit", "overview"}:
                result = getattr(repo, args.command)()
            elif args.command == "members":
                result = repo.members(args.cohort, offset=args.offset, limit=args.limit)
            elif args.command == "draft":
                result = repo.validate_scenario(args.cohort, args.mode, model_version=args.model_version,
                                                history=args.history, cases=args.cases)
            elif args.command == "asset":
                result = repo.asset(args.pipe)
            elif args.command == "topic":
                result = repo.topic(args.topic)
            else:
                result = getattr(repo, args.command)(args.cohort)
    except (OSError, KeyError, ValueError, sqlite3.Error) as error:
        parser.exit(1, f"Fusion database: {error}\n")
    print(json.dumps(result, ensure_ascii=False, indent=2))

if __name__ == "__main__":
    main()
