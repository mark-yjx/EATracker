"""Synthetic messages delivered through SMTP to the isolated Docker mailbox."""

import csv
import io
import smtplib
from datetime import UTC, datetime
from email.message import EmailMessage
from email.policy import SMTP
from typing import Literal
from uuid import uuid4

from openpyxl import Workbook

SampleKind = Literal["csv", "xlsx", "text", "duplicate"]


def sample_bytes(kind: SampleKind, recipient: str) -> bytes:
    key = uuid4().hex[:12].upper()
    reference = "DEMO-SMTP-" + key
    header = [
        "Payment Reference",
        "Title",
        "Description",
        "Approved Hours",
        "Agreed Rate",
        "Work Start Date",
        "Work End Date",
    ]
    row = [
        reference,
        "Synthetic SMTP payment " + key,
        "Fictional SMTP demonstration",
        "8",
        "100",
        "2026-10-01",
        "2026-10-02",
    ]
    message = EmailMessage(policy=SMTP)
    message["From"] = "Demo Course Coordinator <coordinator@donut.test>"
    message["To"] = recipient
    message["Date"] = datetime.now(UTC)
    message["Message-ID"] = f"<{uuid4()}@donut.test>"
    message["Subject"] = f"SMTP test payment [{reference}] — {kind.upper()}"
    message.set_content(
        "Please review this fictional payment request before confirming a Case.\n"
        f"Payment Reference: {reference}\nTitle: Synthetic SMTP payment {key}\n"
        "Approved Hours: 8\nAgreed Rate: 100\n"
        "Work Start Date: 2026-10-01\nWork End Date: 2026-10-02\n"
        "Synthetic demonstration only. No real payment is authorized.\n"
    )
    if kind in {"csv", "duplicate"}:
        output = io.StringIO(newline="")
        writer = csv.writer(output)
        writer.writerows([header, row])
        message.add_attachment(
            output.getvalue().encode(),
            maintype="text",
            subtype="csv",
            filename="payment-request.csv",
        )
    elif kind == "xlsx":
        workbook = Workbook()
        sheet = workbook.active
        if sheet is None:
            raise RuntimeError("New workbook has no worksheet")
        sheet.title = "Cases"
        sheet.append(header)
        sheet.append(row)
        data = io.BytesIO()
        workbook.save(data)
        message.add_attachment(
            data.getvalue(),
            maintype="application",
            subtype="vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            filename="payment-request.xlsx",
        )
    return message.as_bytes()


def send_sample(kind: SampleKind, recipient: str) -> int:
    raw = sample_bytes(kind, recipient)
    count = 2 if kind == "duplicate" else 1
    with smtplib.SMTP("mailpit", 1025, timeout=10) as smtp:
        for _ in range(count):
            smtp.sendmail("coordinator@donut.test", [recipient], raw)
    return count
