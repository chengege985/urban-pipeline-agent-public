"""Resolve the WaterPipNet engineering workspace root.

The code lives in ``urban-pipeline-agent/engineering/src`` while the authoritative
runtime data (``01_原始材料``, ``02_核查证据``, ``experiments``, ``outputs``) lives
in the surrounding engineering workspace.  A plain ``Path(__file__).parents[2]``
would point at ``engineering`` after the source trees are merged, so resolve the
workspace explicitly:

1. ``WATER_PROJECT_ROOT`` wins when set;
2. otherwise walk up until a directory containing ``01_原始材料`` is found;
3. otherwise fall back to the repository's ``engineering`` directory, which keeps
   a standalone clone and CI working without the private data tree.
"""
from __future__ import annotations

import os
from pathlib import Path


def project_root() -> Path:
    override = os.getenv("WATER_PROJECT_ROOT", "").strip()
    if override:
        return Path(override).expanduser().resolve()
    here = Path(__file__).resolve()
    for parent in here.parents:
        if (parent / "01_原始材料").is_dir():
            return parent
    return here.parents[1]
