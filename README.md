# DPM Document Management Hub

Registers batches of payroll documents that government agencies submit to the Department of Personnel Management. Each batch is a Batch Control Form, a DPM Validated Summary, and one Special Offline Payment Form (the pink form) per employee. The Hub checks every entry and rejects the whole batch if any form fails. It keeps the scanned documents in SharePoint with their details and shows a dashboard.

It replaces the weekly "Master Register - Overspending Agencies" spreadsheet: officers enter each batch in the Hub instead.

**Status:** proof of concept on Concept Group's Microsoft 365 tenant (`/sites/DPM`). Once it's right, it moves to DPM's own tenant.

## How it's built

- A single-page app on GitHub Pages: `index.html` plus `shared/`. There's no build step.
- **Data:** SharePoint Online lists and a document library with the prefix `DPM_`, created by the **DPM Hub setup kit** (`Setup-DPM-Hub.ps1`). The kit is kept outside this repo.
- **Sign-in and access:** Microsoft Graph with MSAL (PKCE). Access follows the person's SharePoint permissions, and their **Hub Role** (Data Entry, Checker, Manager, Admin) comes from the `DPM_Users` list.
- **Demo mode:** while `CLIENT_ID` in `shared/dpm-config.js` is the placeholder, the app runs on made-up data held in the browser.

## Files

| File | What it is |
| --- | --- |
| `index.html` | The app: dashboard, batches, batch entry and checks, register, agencies & codes, settings |
| `shared/dpm-config.js` | Tenant, site and list prefix. The **only** file to change when moving tenants |
| `shared/dpm-core.js` | Sign-in, Graph calls, document upload, date helpers (same patterns as the MJE Hubs) |
| `shared/dpm-trial.js` | Trial runs (Admin), and the personnel-action reading, cross-checks and review they tested |
| `shared/dpm-personnel.js` | Personnel-action packs as batches: officer lines, checks, reading a scan, review and the Feedback Sheet |
| `shared/dpm.css` | Look and feel |
| `shared/dpm-crest.png`, `dpm-icon*.png` | PNG national crest - logo and tab icon |
| `aws/dpm-reader.yaml` | CloudFormation template for the "Read automatically" service (Claude on Amazon Bedrock, Australia) |
| `aws/README-AWS.md` | Step-by-step AWS console setup for that service |

## Checks on every batch

One error anywhere rejects the whole batch.

- Required Batch Control Form and summary fields are filled; Pay No looks like `23/26`.
- Every date is a real calendar date, and summary sign-offs are in date order.
- The Number of Forms equals the number of payment lines, and each line has its pink form ticked.
- Employee / file numbers are 8 characters, which catches a dropped digit.
- On each line, net = gross − tax; the summary totals equal the lines; tax is no more than 40% (setting `MaxTaxPct`) and matches any rate stated in the remarks.
- The payment period is given, and the nature of claim is given where the transaction type needs it (e.g. Final Entitlement).
- A line with a handwritten "Paid" note is held.
- Possible duplicate: the same employee, transaction type and period already in another live batch.
- Warning when an employee number has a different name elsewhere in the register.

### Endorsement packs

Some packs come from DPM itself: a DPM minute, a Secretary's endorsement letter or a Reference Form A, with the schedules, but no Batch Control Form and often no pink forms. Set **Batch kind** to *Endorsement pack* (a scan sets it automatically). Section 1 then records the cover document instead of the Batch Control Form, and:

- the Batch Control Form fields and the pink form per line aren't required (missing pink forms are a warning);
- the cover's own figures must add up (gross − tax = net), and its totals must equal the lines when it covers the same number of claims (a warning when it covers more, e.g. some already paid);
- any other total the cover states, e.g. in the subject line, is listed as a warning;
- the cover's gross, tax and net all come from one document - the strongest cover in the pack. Another letter's different totals (e.g. an earlier letter to the Board Chairman) are listed as *other amounts*, never mixed in.

**Digits swapped?** When a total differs from the lines only by two neighbouring digits swapped (K401,014.77 against K401,041.77), the error says so and names the page: one figure was almost certainly misread. Correct the form rather than reject the batch.

When the batch includes the Power BI *PE & Budget Monitoring* printout, its budget, spending to date and forecast are kept on the batch. A warning shows when the agency is over budget, and the dashboard shows each agency's latest position.

**Rejecting a batch:** the dialog lists the errors and the review's points to query with tick boxes. Errors are ticked, a likely misreading and the review's points are not; the Checker ticks only what the agency must put right and can type anything else. Only the ticked reasons are kept on the batch, printed on the cover sheet and shown on the batch page.

**Saving:** a spinner shows while the batch saves (and while the complete scan is kept with it). Then the Hub offers the next steps: **Print cover sheet**, then **Next scanned batch**, or stay on the batch. Short confirmations show in a box in the middle of the screen.

A Checker can't accept a batch they entered themselves. Every action (created, submitted, accepted, rejected with reasons, returned, resubmitted, document added) is written to `DPM_BatchEvents`.

## Scanning and reading

A web page can't drive a scanner. Scan the whole batch to a PDF with the scanner's own software or the Windows Scan app (phone photos also work), then load it in section **4 · Scanned batch** of the batch page.

- **Viewing:** every page is shown as a card in the *Pages in the scan* strip; click one to show it beside the form (with rotate and zoom). The page on screen is marked **On screen** in the strip, the strip keeps it in view, and the viewer's dark title bar says which page it is showing.
- **Read automatically** (once the AWS service is set up and the `ReadAutomatically` setting isn't `Off`):
  - Each page is identified and read, and the values fill empty fields. They stay highlighted until a person checks them.
  - Differences between documents are listed. Examples: a pink form that doesn't match its summary line, a handwritten "Paid", unreadable boxes, invalid dates.
  - A value already on the form is never overwritten; the difference is listed instead.
  - Pages scanned upside down or sideways are turned upright and read again (and filed upright).
  - When the Batch Control Form leaves Pay No blank, it is taken from the pink form's Pay Run.
  - The gratuity on an employment contract is compared with the amount claimed.
- **File documents:** each run of pages with the same document type and employee is saved as one PDF in `DPM_BatchDocuments/<Agency>/<Batch Ref>/`, with its details. The complete scan can be kept as well.

## Review the batch

When the Hub's AWS service is switched on, **Review the batch** (under Checks) sends the whole batch to Claude Sonnet as text, with no page images. That covers what was entered, the payment lines, the Hub's own checks, and what was read from every scanned page. Claude replies with a short list of points to query that the fixed checks can't catch, for example:

- figures that disagree between the letter, the schedules, the pink forms and the calculations;
- dates out of order;
- final entitlements worked out at today's salary rather than the salary on the date someone left;
- a gratuity basis or period that doesn't match the contract;
- matters on a minute that aren't in the pack.

Each point is marked **Query**, **Check** or **Note** and names the documents and pages. The list:

- is saved with the batch (`ReviewFindings`) and recorded in its history;
- can be copied for an email to the agency;
- adds its *Query* points to the rejection reasons.

It's advice for the Checker only: nothing is accepted or rejected automatically. The notes made while reading the scan (`ReadNotes`) and what was read from each page (`ReadData`) are also kept on the batch, so a review can be run later.

## Personnel-action packs

A batch of kind **Personnel action** is a pack of hires, terminations, transfers, higher duties, contracts or promotions to be keyed in Ascender (setup kit v1.6). Choose it in **Batch kind**, or on the first screen of a **Scanned batch**.

- **The pack:** agency, PSPO Ref, division, type of transaction, effective pay, date received, the PSPO slip's deadline and the completion date.
- **Officers:** one line per officer action, in `DPM_PersonnelActions`. Each line has file number, name, designation, action, effective date and pay, reason, status as written, *action taken by DPM* and remarks.
- **Reading a scan:**
  - blank backs are skipped;
  - each page is read for its kind (PSPO slip, minute, letters, advices, lists);
  - officers are matched across pages by file number or a near-match of the name;
  - pages where a file number or name differs are read a second time, more closely;
  - the Hub's cross-checks are kept with the batch.
- **Checks:**
  - agency, date received, officers and type of transaction are required;
  - warnings for no or non-numeric file numbers, officers marked declined, the same officer twice, no effective pay, a missed deadline, and each cross-check finding.
- **Review the batch:** uses the personnel-action review tested in the trial runs. Blockers come first, then a **Confirm before keying** list.
- **Feedback Sheet:** the cover is DPM's white PSPO Feedback Sheet. It carries the division, agency, type of transaction and dates, the *Actions Taken* table from the officer lines, the *Issues* (errors and review points), the *Notes* (your notes, review notes and items to confirm), the Batch Ref barcode and QR code, and three sign-off blocks (Team Leader, Manager HRMIS, Director PSPO) to sign by hand.

Personnel actions are not payments: they don't appear in the payment register or the dashboard's money totals.

## The complete scan

The first time a batch loaded from a scan is saved, the Hub keeps the complete PDF with it in the documents library ("<Batch Ref> Complete scan - <file name>"). Page links in the checks and review (p3, p18 …) then open the page on any PC, at any time, and **Show it beside the form** always works. **File documents** is still there for splitting the scan into separate documents. For a batch saved before this, a page link offers **Open the scan**; load the PDF, and the next Save keeps it.

## Trial runs (Admin)

**Trial runs** tests the review against DPM's own checkers before it is put in front of them. It uses personnel-action packs (hires, terminations, transfers and similar) that have already been checked by hand. Each pack is one PDF, with the checker's typed Feedback Sheet scanned in it.

For each pack the Hub:

1. opens the PDF in the browser and skips blank pages (the backs of duplex scans). It reads the first and last pages first, and if none of them is a Feedback Sheet it stops there (*Skip packs with no Feedback Sheet*), since a pack without one can't be compared;
2. reads every page, turning sideways and upside-down pages first;
3. **sets the Feedback Sheet aside**, along with the handwritten Team Leader feedback on the pink PSPO slip, so the review never sees the checker's answer;
4. works out its own **cross-checks** across every page. Pages where a file number or name differs for the same officer are first read a second time with the stronger model (at most 6 a pack), because many differences are misreads. The cross-checks cover officers grouped by file number or name (given name and surname swapped still counts as one person), file numbers and name spellings that differ for the same officer, officers named only on supporting forms (possibly misfiled), papers dated years apart, officers stated against those listed and declined, every pay period mentioned anywhere, an offline payment form (FC029) in the pack, action types, effective pay, and effective dates more than three months apart;
5. reviews the rest of the pack with those cross-checks as facts. The summary always opens with the action, the officers to action and the effective pay. There are at most 8 findings, plus a short **Confirm** list for things the checker must confirm outside the pack (position vacant and funded, leave bookings, offline payment);
6. reads the Feedback Sheet on its own with the stronger model;
7. compares the two. Each of the checker's points is **Caught**, **Partly** or **Missed**. Points that are just the action done as asked, points about the Feedback Sheet itself (its own dates, stamps or typos), and *Outcome* notes the checker could only know from outside the pack (delay reasons, vacancy confirmed) are shown but left out of the catch rate. Each extra Hub finding is **Useful** (changes what is keyed in Ascender), **Minor**, **Noise** or **Unsure**.

In each pack's details you can mark every Hub finding **Real**, **Not real: misread** (the page was read wrongly) or **Not real: not a problem**. Those judgements are saved with the pack, shown on the summary, and weigh most when the lessons are summarised.

The comparison sees only what the checker found and did (actions, issues, notes, recommendations), not the sheet's own dates, sign-offs, stamps or handwriting. **Re-score all** compares the saved reviews with the Feedback Sheets again under the current rules, without reading anything again, so every pack is scored the same way. Your Real / Not real marks are kept.

One row per pack goes to `DPM_TrialRuns` (setup kit v1.5). **Summarise the lessons** groups what was missed and what was noise across all the packs into the changes worth making. Results can be exported to CSV.

The page counts the tokens AWS reports and shows an **estimated** cost at list prices. A run stops by itself at the limit you set, and **Stop after this pack** ends it early. Packs already run are skipped unless you tick *Run packs already done again*, so a stopped run can be picked up later. Nothing is added to the batches or the register.

### Checkers judging the trial packs

Trial runs is open to **Checkers** as well as Admins. Only Admins run packs, re-score and summarise the lessons.

**How a checker judges a pack:**
1. Choose the folder of packs once with **Choose a folder**. Each pack's PDF then opens from the checker's own PC, and nothing is uploaded.
2. Click a pack, or press **Next pack to review**.
3. The Hub's review is shown with the scan beside it. Page numbers in each point open that page.
4. For every Hub point and Confirm item, choose **Agree - real**, **Disagree - misread** or **Disagree - not a problem**, and add a short note on why. The DPM rule is most useful. Pressing the same button again clears it.
5. Under **What did the Hub miss?**, add anything a checker would have queried.

Several checkers can judge the same pack: each sees the others' verdicts, and the summary shows where they agree. Verdicts are saved in `DPM_TrialJudgements` (setup kit v1.7). The lessons summary weighs them, and the checkers' reasons, above the automatic scoring.

**Giving a DPM checker access as a guest:**
1. Invite them as a guest user in Microsoft Entra (Users → New user → Invite external user).
2. Add them to the site's **DPM Officers** group.
3. Add them to `DPM_Users` with role **Checker**, using the email address they sign in with.

## Connecting to SharePoint

1. Run the setup kit on the site (see its README).
2. Register an Entra app named *DPM Document Management Hub*:
   - Type: single-page application.
   - Redirect URIs: `https://marcusappdev.github.io/DPM/` and `https://marcusappdev.github.io/DPM/index.html`.
   - Delegated permissions: Graph `Sites.ReadWrite.All` and `User.Read`, with admin consent granted.
3. Put its client ID in `shared/dpm-config.js`.

**IDs only in this repo.** It's public: never commit payroll data, employee names, file numbers or scans.
