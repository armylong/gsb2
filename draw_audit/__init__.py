"""口试抽签记录复核工具（纯标准库，精确计数）。

常用公开 API::

    from draw_audit import load_case, audit, compare_queries
    from draw_audit import compute_distribution
    from draw_audit import iter_legal_assignments, enumeration_distributions
    from draw_audit.invariance import check_invariance, permute_case_dict

命令行见 ``python3 -m draw_audit.cli --help`` 与 README.md。
"""

from .engine import (
    AuditResult,
    Distribution,
    audit,
    compare_queries,
    compute_all_subject_distributions,
    compute_distribution,
)
from .enumerate import (
    enumeration_distributions,
    iter_legal_assignments,
    write_enumeration_jsonl,
)
from .model import (
    Case,
    CaseFormatError,
    Feasibility,
    case_from_dict,
    instance_feasibility,
    load_case,
    validate_observed,
)

__version__ = "1.0.0"

__all__ = [
    "Case",
    "CaseFormatError",
    "Feasibility",
    "load_case",
    "case_from_dict",
    "validate_observed",
    "instance_feasibility",
    "Distribution",
    "AuditResult",
    "compute_distribution",
    "compute_all_subject_distributions",
    "audit",
    "compare_queries",
    "iter_legal_assignments",
    "enumeration_distributions",
    "write_enumeration_jsonl",
    "__version__",
]
