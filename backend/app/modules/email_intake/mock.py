"""Deterministic synthetic delivery for the explicitly enabled mock mailbox."""

from email.message import EmailMessage
from uuid import UUID

RECIPIENT = "mock-intake@donut.invalid"


def message_bytes(delivery_id: UUID) -> bytes:
    """Retrying a delivery generates identical bytes, including the MIME boundary."""
    message = EmailMessage()
    message["From"] = "Synthetic Operations <sample@donut.invalid>"
    message["To"] = RECIPIENT
    message["Date"] = "Thu, 01 Oct 2026 09:00:00 +1000"
    message["Message-ID"] = f"<{delivery_id}@donut.invalid>"
    message["Subject"] = f"Mock payment review {str(delivery_id)[:8]}"
    message["X-DONUT-Source"] = "synthetic-mock-mailbox"
    message.set_content(
        "Synthetic email for MVP verification. Review the attachment before confirming. "
        "No real email was sent and no real payroll data is included."
    )
    csv = (
        "Payment Reference,Title,Description,Approved Hours,Agreed Rate,"
        "Work Start Date,Work End Date\n"
        f"MOCK-{delivery_id.hex},Synthetic email payment,Mock mailbox acceptance,"
        "8,100,2026-10-01,2026-10-02\n"
    )
    message.add_attachment(
        csv.encode(), maintype="text", subtype="csv", filename="synthetic-payment.csv"
    )
    message.set_boundary(f"donut-mock-{delivery_id.hex}")
    return message.as_bytes()
