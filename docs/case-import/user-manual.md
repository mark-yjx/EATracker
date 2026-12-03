# Importing payment cases: user guide

Use **Imports** to create many new payment cases from one CSV or Excel file. An import only creates new cases. It never changes a case that already exists. All example data in this guide is synthetic.

## Before you start

- You need an Operations account. The **Imports** link appears next to **Workspace** at the top of the page.
- Download a template from the Imports page: **CSV template** or **Excel template**. Keep the header row exactly as it is.
- A file can hold at most **100 records** (the header row does not count) and be at most **1 MiB**. Larger files must be split.
- Allowed formats: `.csv` (UTF-8) and `.xlsx`. Older `.xls` files and macro workbooks (`.xlsm`) are not supported.

## Fill in the file

| Column | Required | Notes |
| --- | --- | --- |
| Payment Reference | Yes | Your own stable reference for one payment. Unique in your team. Spaces at the ends are removed and letters become upper case, so `" pay-007/a "` is saved as `PAY-007/A`. Leading zeros and punctuation are kept |
| Title | Yes | Up to 200 characters |
| Description | Yes | Up to 2000 characters |
| SOW Reference | No | Shared by several payments, so it is never used to detect duplicates |
| Approved Hours, Agreed Rate | No | Plain numbers with at most two decimals (`12`, `12.5`). No currency symbols or negative numbers |
| Work Start Date, Work End Date | No | Australian format `DD/MM/YYYY` (day/month/year), e.g. `03/04/2026` for 3 April 2026, or an Excel date cell. The end date cannot be before the start date |
| Expected Pay Cycle, PS Code, Chartfield | No | Free text |

Tips:

- One payment per row. Two payments under the same SOW need two different Payment References.
- Leave unknown values **blank**. Only type `0` when the value really is zero.
- Excel: keep the data on the **Cases** sheet, type values rather than formulas, and do not hide, filter or merge cells. Keep the reference columns formatted as Text so leading zeros are not lost.

## Import step by step

1. Open **Imports**, choose your file and select **Preview file**. Previewing creates no cases.
2. Check the summary: how many rows will be created, left out, skipped, in conflict or invalid.
3. Read each row. Where the import changed a value (for example upper-casing a reference or writing `7.5` as `7.50`) the row shows the original and the new value. You do not need to accept these one by one. Confirming accepts them.
4. **Rows with the same reference but different values** appear together under "Same reference, different values". Pick the row to create, or leave all of them out. Nothing is chosen for you, and you cannot confirm until every group is decided.
5. Untick any ready row you do not want to create.
6. Select **Review and confirm**. The dialog states how many cases will be created and that automatic changes are accepted. Select **Create** to finish. The cases are created together or not at all.
7. The result page lists every record once: created (with a link to open the case), left out by you, skipped as a duplicate, not imported because of a conflict, or invalid. Open the same import again at any time to see this result.

## What the labels mean

| Label | Meaning | What to do |
| --- | --- | --- |
| Ready | Valid and new | Nothing, or untick to leave it out |
| Choose one | Same reference as another row, different values | Pick one or leave the group out |
| Duplicate, skipped | Same reference and same values as an earlier row, or as the original import of that reference | Nothing |
| Conflicts with earlier import | The reference was imported before with different values | It is not imported. Case edits are never overwritten. Fix the file if the earlier import was wrong |
| Needs correction | A value is invalid. The message names the field and, for Excel, the cell | Fix the file and upload it again |

Repeat uploads are compared with the **original import**, not with later edits to the case. If a payment was imported with 10 hours and later edited to 12, uploading 10 again is a duplicate and the case keeps 12. Uploading 11 is a conflict.

## If something goes wrong

- **The file is rejected**: the message says which column, sheet or cell to fix. Nothing was saved. Common causes: a missing or extra column, a formula (paste values only), a hidden or filtered row with data, merged cells, or more than 100 records.
- **The page stops responding while confirming**: do not upload the file again. The screen shows "We could not tell whether the cases were created". Select **Check this import** to see its real state.
- **"This preview is out of date"**: another import used one of the references first. Nothing was created. Preview the file again.
- **The preview expired** (after 24 hours): choose the file again.
- **You see no Imports link**: your account has no Operations access. Ask an account administrator.
