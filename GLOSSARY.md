# DONUT Payment Operations

DONUT tracks payment obligations and the evidence, allocation and investigation needed to establish whether each obligation has been paid and reconciled. This language distinguishes a payment event, its assignment to an obligation and a decision about the resulting comparison.

## Language

### Obligations and identities

**Case**:
An independently tracked payment obligation together with its business progress, evidence and follow-up work. Several cases may concern the same employee, SOW or payroll ticket.
_Avoid_: Employee account, payment transaction

**Payment Reference**:
The external business reference used to identify a payment obligation within its team. It is distinct from the internal Payment ID and a payroll ticket number.
_Avoid_: Payment ID, transaction ID

**Payment ID**:
The identifier DONUT assigns to a case's payment obligation. A source explicitly carrying this identifier can refer to that obligation without making the identifier a payroll transaction number.
_Avoid_: Payment Reference, payroll ticket number

**Payroll ticket**:
A payroll request or support-tracking reference that may cover more than one payment obligation or project.
_Avoid_: Unique payment obligation

**Payment recipient**:
The employee or other payee whose payment is being investigated. The recipient is distinct from the Operations user responsible for handling the case.
_Avoid_: Case owner, operator

**Case owner**:
The Operations user currently responsible for coordinating a case and its next action. Ownership does not by itself identify the payment recipient or grant exclusive team access.
_Avoid_: Payee, payment recipient

**Chartfield**:
The financial coding that identifies the relevant project or accounting attribution of a payment obligation.
_Avoid_: Payment reference

### Payment evidence and comparison

**Expected payment**:
The confirmed amount and terms that the case's obligation is expected to satisfy, expressed on a stated amount basis.
_Avoid_: Actual payment, forecast treated as payment evidence

**Actual payment**:
A payment evidenced as having occurred, with a stated amount, currency, basis and source identity. A request for payment is not itself an actual payment.
_Avoid_: Payment request, expected payment

**Payment source**:
The record or material from which actual-payment evidence is obtained, including its identity, period and stated coverage.
_Avoid_: Filename as transaction identity

**Amount basis**:
The component of pay represented by an amount, such as Above EA supplement or total pay. Amounts on different bases are not directly comparable.
_Avoid_: Currency, review threshold

**Source coverage**:
The scope and completeness of the payment evidence for a stated period and cutoff. Missing records in incomplete coverage do not establish that no payment occurred.
_Avoid_: No rows means zero

**Candidate match**:
A possible association between source material and a case that still needs confirmation or investigation.
_Avoid_: Confirmed match

**Identity conflict**:
A disagreement among identifiers or attribution information that prevents confidently associating a payment with an obligation.
_Avoid_: Amount difference

**Reconciliation**:
The examination of payment evidence against an obligation to establish its attribution, monetary result, timing and remaining issues.
_Avoid_: Import, approval, matching alone

**Variance**:
The comparable actual amount minus the expected amount. A non-zero variance remains a monetary fact even when its explanation has been accepted.
_Avoid_: Processing status, review threshold

**Accepted difference**:
A documented decision that an understood variance is acceptable under the applicable review rule. It does not make the amounts equal or by itself prove that payment has occurred.
_Avoid_: Amount corrected, payment completed

### Allocation and review

**Allocation**:
The amount of an actual payment attributed to a particular case. One payment may have several allocations, and one case may receive allocations from several payments.
_Avoid_: Full payment row copied to each case

**Unallocated amount**:
The part of an actual payment that has not yet been effectively attributed to cases.
_Avoid_: Unpaid amount

**Allocation draft**:
A proposed set of allocations being prepared by a user. It is not yet an effective attribution of money.
_Avoid_: Confirmed allocation

**Correction proposal**:
A specific proposed change to existing financial evidence or allocations, with its reasons and affected cases. A proposal is distinct from the effective records it seeks to change.
_Avoid_: Approved correction

**Correction group**:
The complete set of related allocation changes that must be considered together to preserve the payment's attribution and balance.
_Avoid_: Independent edits to each case

**Independent review**:
A decision by a qualified Supervisor who did not submit or edit the financial proposal being reviewed.
_Avoid_: Administrator override, self-approval through another submitter

**Review threshold**:
A configurable financial condition that determines whether an applicable operation requires an independent reviewer. It does not determine whether a variance exists or should be shown.
_Avoid_: Acceptable difference, hidden tolerance

### Business progress and retained work

**Payroll Processing**:
The case is in the payment-execution process and does not yet have confirmed completion of its payment. It may already have evidenced partial payments.
_Avoid_: No payment has ever occurred

**Paid**:
Payment execution for the obligation has been confirmed complete with verifiable evidence. Reconciliation issues can still remain.
_Avoid_: Reconciled, amount necessarily correct

**Reconciled**:
The case's current payment attribution, comparison and outstanding issues have been checked against current evidence, with all necessary review decisions complete.
_Avoid_: Imported, allocated, paid alone

**Recheck**:
Renewed examination required because a concern or a material change may invalidate a previous reconciliation conclusion.
_Avoid_: Payment reversed

**Late payment**:
A payment that has not been confirmed complete by its evidenced expected payment date, or that was completed after that date.
_Avoid_: Payroll submission cutoff risk

**Archive**:
A reversible change that removes a case from ordinary active use while preserving its business state, evidence, allocations and work history. It does not resolve payment issues or release allocated money.
_Avoid_: Deprecate, delete, revoke allocation

**Restore**:
The Supervisor-authorized return of an archived case to active use, with its outstanding work and current evidence evaluated again.
_Avoid_: New case, automatic approval, automatic deadline extension

**Next action**:
The concrete follow-up assigned to advance a case or resolve an outstanding issue. Finishing the task does not by itself resolve a financial finding or change the case's business stage.
_Avoid_: Reconciliation outcome

**Needs assignment**:
Outstanding work whose previous owner no longer has the required active team business access and which needs an explicitly selected current responsible person.
_Avoid_: Automatically owned by the restoring Supervisor
