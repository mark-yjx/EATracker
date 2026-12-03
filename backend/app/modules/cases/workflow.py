"""Lifecycle stages for payment cases.

The transition policy is data, kept in one place, because the client's process
review may still remove or merge steps. No individual person's sign-off is
hard-coded.

PROTOTYPE POLICY - permitted transitions still need client confirmation.
"""

from enum import StrEnum


class Stage(StrEnum):
    REQUESTED = "Requested"
    APPROVED = "Approved"
    SUBMITTED_TO_HR = "Submitted to HR"
    PAYROLL_PROCESSING = "Payroll Processing"
    PAID = "Paid"
    RECONCILED = "Reconciled"


INITIAL_STAGE = Stage.REQUESTED

# from-stage -> stages a manual update may move to.
# "Reconciled" is absent on purpose: reconciliation (EA-10) controls it.
ALLOWED_TRANSITIONS: dict[Stage, set[Stage]] = {
    Stage.REQUESTED: {Stage.APPROVED},
    Stage.APPROVED: {Stage.SUBMITTED_TO_HR, Stage.REQUESTED},
    Stage.SUBMITTED_TO_HR: {Stage.PAYROLL_PROCESSING, Stage.APPROVED},
    Stage.PAYROLL_PROCESSING: {Stage.SUBMITTED_TO_HR},
    Stage.PAID: set(),
    Stage.RECONCILED: set(),
}

_ORDER = list(Stage)


def is_allowed(current: Stage, target: Stage) -> bool:
    return target in ALLOWED_TRANSITIONS.get(current, set())


def is_backward(current: Stage, target: Stage) -> bool:
    """Moving to an earlier stage is a correction and needs a reason."""
    return _ORDER.index(target) < _ORDER.index(current)


def allowed_targets(current: Stage) -> list[str]:
    return [s.value for s in _ORDER if s in ALLOWED_TRANSITIONS.get(current, set())]


# Changing these fields needs a reason (EA-4, AC2).
CRITICAL_FIELDS = frozenset({"approved_hours", "agreed_rate"})

# Stages that rest on a recorded approval of the hours and rate. Changing either
# value there returns the Case to Requested (review finding P1-4). Paid and
# Reconciled keep their own evidenced recheck instead.
REAPPROVAL_STAGES = frozenset(
    {Stage.APPROVED.value, Stage.SUBMITTED_TO_HR.value, Stage.PAYROLL_PROCESSING.value}
)
