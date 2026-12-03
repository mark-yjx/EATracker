# Payment Reconciliation

One file says what should be paid. A second file records what was paid. When the totals disagree, a reviewer needs to find the individual payment and see the evidence on both sides.

I built the file comparison and batch review workflows for a team project. The comparison matches payments across files, flags discrepancies and retains the source row for each amount. The batch workflow lets staff review several payments together. The application uses React, TypeScript, FastAPI and PostgreSQL.

## Trace a five-dollar shortfall

I ran two synthetic CSVs through the application. The expected file has three payments. The recorded file has two, in a different order. Each row uses the same currency and represents an individual payment.

| Payment | Expected (USD) | Recorded (USD) | Finding |
| --- | ---: | ---: | --- |
| PAY-201 | 48.00 | 48.00 | Both records agree. |
| PAY-202 | 95.00 | 90.00 | The recorded amount is 5.00 short. |
| PAY-203 | 72.00 | — | The recorded file has no row for this ID. The amount paid is unknown. |

For **PAY-202**, the application matched row 3 in the expected file to row 2 in the recorded file. Subtracting 95.00 from 90.00 gives **−5.00 USD**. The result card shows both file locations so a reviewer can check the finding.

![Payment comparison showing 95.00 USD on expected row 3, 90.00 USD on recorded row 2 and a difference of minus 5.00 USD.](images/discrepancy.png)

The public report includes the payment ID, source row numbers and amounts from the application's export. All identifiers and amounts in this example are fictional. [Expected payments](examples/expected.csv) · [Recorded payments](examples/recorded.csv) · [Comparison report](examples/comparison.csv)

## Check it locally

Download or clone this repository and run the following command with Python 3. It reads the two source rows named in the report and checks the difference using decimal arithmetic.

```sh
python3 trace.py PAY-202
```

```text
PAY-202 (difference)
expected.csv, row 3 | 95.00 USD
recorded.csv, row 2 | 90.00 USD
Recorded minus expected | -5.00 USD
```

Try `PAY-201` for an exact match or `PAY-203` for a payment with no recorded counterpart.
