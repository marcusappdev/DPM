/* =====================================================================
   TRIAL RUNS (Admin only) - test the review against DPM's own checkers.

   Each PDF is one personnel-action pack (hires, terminations, transfers ...) that a
   checker has already checked by hand: their typed Feedback Sheet is scanned with it.
   For every pack the Hub:
     1. reads every page (blank backs of duplex scans are skipped)
     2. sets the Feedback Sheet aside - the review never sees it
     3. reviews the rest of the pack (Personnel action review)
     4. reads the Feedback Sheet on its own (the checker's answer)
     5. compares the two: Caught / Partly / Missed, and the Hub's extra points
   Results go to the TrialRuns list (one row per pack). Nothing here touches batches.
   Loaded after index.html's own script - uses its helpers (callAws, callReader, pageTurn ...).
   IDs only - this repo is public: no payroll data, names or file numbers in this file.
   ===================================================================== */

// Personnel-action packs: the kinds of page found in them
const PA_TYPES = ["Feedback Sheet","PSPO Assessment Slip","Reference Form A","Action Minute","Secretary's Letter","Agency Letter","Officer List",
  "Termination Advice","Separation Advice","Variation Advice","Higher Duties Request","Batch Control Form","Tracker Printout","Disciplinary Notice",
  "Other Supporting Document","Blank or back of page"];

// US$ per million tokens, list prices (Sydney / "au" inference may cost a little more) - for an ESTIMATE only
const TRIAL_PRICE = { haiku:{ in:1, out:5 }, sonnet:{ in:3, out:15 } };
const trialCost = m => m ? (m.haiku.in * TRIAL_PRICE.haiku.in + m.haiku.out * TRIAL_PRICE.haiku.out + m.sonnet.in * TRIAL_PRICE.sonnet.in + m.sonnet.out * TRIAL_PRICE.sonnet.out) / 1e6 : 0;
const usd = v => "US$" + num(v).toFixed(num(v) < 1 ? 3 : 2);

const TRIAL = { files:[], running:false, stop:false, runs:null, loadErr:"", prog:null, skipBlank:true, needSheet:true, rerun:false, limit:10, spent:0, open:null, lessons:null, lessonsBusy:false };
try { TRIAL.lessons = JSON.parse(localStorage.getItem("dpmTrialLessons") || "null"); } catch {}

/* ---------------- reading a personnel-action page ---------------- */
function paSchema(){
  const base = readSchema().properties;
  return { type:"object", required:["upright","documentType"], properties:{
    upright: base.upright,
    documentType:{ type:"string", enum:PA_TYPES, description:"Which kind of document this page is" },
    doc: obj({
      title:sS("the heading or form name printed on the page"),
      reference:sS("reference or file number, e.g. a PSPO REF like PSPOJAN001, or a file ref"),
      date:sS("the date of the document"), from:sS("who wrote or sent it: name and title, or office"), to:sS(),
      signedBy:sS("the NAME of the person who signed, then their title"),
      subject:sS(),
      agency:sS("the agency (department, provincial administration, authority) whose officers the action is for - NEVER the Department of Personnel Management or one of its own wings, directorates or regions"),
      actionType:sS("e.g. New hire, Termination - deceased, Termination - abscondment, Transfer, Higher duties, Contract renewal, Recategorisation, Promotion, Reinstatement"),
      officersStated:sN("how many officers the document SAYS the action covers, e.g. 'x3 New Hires' -> 3, 'TWO (2) OFFICERS' -> 2"),
      effectivePay:sS("the pay period the action takes effect or starts, from ANY wording on the page - 'pay 21/2026', 'EP 17/2026', 'PPE 15/2026', 'w.e.f. pay 19', typed or handwritten"),
      formCode:sS("a form number printed on the page, e.g. FC029, PAT4.13"),
      effectiveDate:sS(),
      deadline:sS("a deadline written on the page, e.g. on the PSPO slip"),
      assessment:sS("PSPO slip: the Assessment box, as written"),
      delegatedInstructions:sS("PSPO slip: the Delegated Instructions, as written"),
      criticalObservations:sS("PSPO slip: the Critical Observations, as written"),
      approvalConditions:sS("conditions in a letter or minute, e.g. budget checks, 'subject to ...'"),
      officers:{ type:"array", description:"every officer the page is about: each row of a table AND each officer named in the text of a letter, minute or slip as subject of an action",
        items: obj({ fileNo:sS("the officer's employee / file number only - digits, keep leading zeros. NEVER a position number, NID / identity card number, student, certificate or reference number"), name:sS("as written"), designation:sS(), action:sS(), effectiveDate:sS(), reason:sS(),
          status:sS("status or remark on the row, e.g. Applicant Decline, DO NOT HIRE, OK for PPE 15/2026") }) },
      formsCount:sN("number of forms the page says are attached, e.g. on a Batch Control Form"),
      handwrittenNotes:{ type:"array", items:{ type:"string" }, description:"handwritten instructions or remarks, other than signatures, dates and received stamps" } }),
    unclear: base.unclear
  } };
}
function paInstructions(){
  return `First decide which kind of document this page is. First fill "upright": look at which way the text runs before reading anything else.
Kinds of page:
- Feedback Sheet: the typed DPM FEEDBACK SHEET (Division, Type of Transaction, Brief Description of Actions Taken, Issues, Notes, signed by a Team Leader, Manager HRMIS and Director) -> ONLY documentType. Do not read anything else on it.
- PSPO Assessment Slip: the pink Public Service Payroll Office slip with AGENCY, REF, Assessment, Delegated Instructions, Critical Observations and a Deadline. Leave out the box FEEDBACK FROM MANAGER / TEAM LEADER and everything handwritten in it, completely - it is not part of the request.
- Reference Form A: the routing slip titled REFERENCE "A" FORM (To, Date, Documents, Subject, Action Officer, Checked by)
- Action Minute: a DPM minute authorising the action, often with a table of officers
- Secretary's Letter: the DPM Secretary's letter to the agency approving or answering the request
- Agency Letter: the agency's own letter asking for the action
- Officer List: a list or table of officers on its own page
- Termination Advice, Separation Advice (form PAT4.13), Variation Advice (Employee Salary / Permanent Variation Advice), Higher Duties Request, Batch Control Form (the agency's cover listing the type of forms and number of forms)
- Tracker Printout: a printed register table (No, Date Received, Employee No, Name, Transaction Type, Status, Comments ...)
- Disciplinary Notice: a notice or letter about an officer's conduct, suspension or dismissal
- Blank or back of page: nothing but faint marks, a stamp showing through or the reverse of another page -> ONLY documentType
- anything else -> Other Supporting Document
For every page except a Feedback Sheet or a blank page, fill "doc" with what is on the page.
Effective pay: look everywhere on the page, including handwritten notes and stamps (e.g. 'EP 17/2026', 'OK for PPE 15/2026').
Officers: include every officer the page is about - in tables AND named in the text (e.g. 'Mr X is to be promoted to ...'). Never list signatories, committee members, referees, course or subject names as officers.
Officer tables: one entry in "officers" for EVERY row, copying status words such as 'Applicant Decline' or 'DO NOT HIRE' into status.
Copy names letter by letter as written; don't correct spelling. Employee / file numbers keep leading zeros.
Dates on these documents are written day / month / year (PNG). Return them as YYYY-MM-DD.
The Department of Personnel Management (DPM) and its wings, directorates and regions write and receive these documents - they are never the agency.
"unclear" is only for something WRITTEN that is hard to read.`;
}
const paHow = () => ({ schema:paSchema(), instructions:paInstructions() });

// The checker's Feedback Sheet - read on its own, with the stronger model
function fbSchema(){
  const list = d => ({ type:"array", items:{ type:"string" }, description:d });
  return { type:"object", required:["isFeedbackSheet"], properties:{
    isFeedbackSheet: sB("true if this page is a DPM FEEDBACK SHEET or a continuation of one"),
    division:sS(), branch:sS(), agency:sS(), typeOfTransaction:sS("as written"), dateReceived:sS("Date Rec'd"), completionDate:sS(),
    actions:{ type:"array", description:"every row of Brief Description of Actions Taken", items: obj({ no:sS(), name:sS("officer named in the row, if any"), fileOrAgency:sS(), action:sS("the action taken, as written") }) },
    issues:list("each point under Issues, as written - leave out empty bullets"),
    notes:list("each point under Notes, as written"),
    recommendations:list("each point under Recommendations, if the sheet has that box"),
    actionedBy:sS(), actionedDate:sS(), qualityCheckBy:sS(), qualityCheckDate:sS(), clearedBy:sS(), clearedDate:sS(),
    handwritten:list("anything handwritten on the sheet other than signatures, dates and stamps")
  } };
}
const FB_INSTRUCTIONS = `This page should be the checker's typed FEEDBACK SHEET for a pack of personnel actions. Read it completely and exactly as written.
Dates are written day / month / year (PNG): return YYYY-MM-DD. Copy names as written. Leave empty boxes out.`;

/* ---------------- the Hub's own cross-checks (worked out in code, before the review) ----------------
   Officers are grouped across every page: the same file number, or the same name (words in any order,
   so a given name and surname swapped is still one person). Then file numbers, counts, action types,
   effective pay and dates are compared. The review gets these as facts, so it doesn't recount. */
const DECLINED = /declin|do\s*not\s*hire|withdr[ae]w|not\s+to\s+be|reject|cancel|not\s+approved|not\s+eligible/i;
// a file number is digits only (spaces or dashes allowed); anything with letters is a position, ID or reference number
const digitsOf = v => /^[\d\s\-\/]+$/.test(String(v ?? "").trim()) ? String(v).replace(/\D/g, "") : "";
function editDist(a, b){
  if (Math.abs(a.length - b.length) > 2) return 9;
  let prev = Array.from({ length:b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++){ const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
  return prev[b.length];
}
// names match with words in any order and a letter or two misread (APIANA PETER = PETER APANA)
function nameNear(a, b){
  const x = nameWords(a), y = nameWords(b); if (!x.length || !y.length) return false;
  const used = new Set(); let hits = 0;
  x.forEach(w => { const j = y.findIndex((v, k) => !used.has(k) && (v === w || (w.length >= 4 && v.length >= 4 && editDist(w, v) <= (Math.min(w.length, v.length) >= 7 ? 2 : 1)))); if (j >= 0){ used.add(j); hits++; } });
  return hits >= Math.min(2, x.length, y.length);
}
const fileSame = (a, b) => { const x = digitsOf(a).replace(/^0+/, ""), y = digitsOf(b).replace(/^0+/, ""); return !!x && x === y; };
function actionKind(v){
  const s = String(v || "").toLowerCase();
  if (!s.trim()) return "";
  for (const [re, k] of [[/deceas|death|died/, "Termination"], [/abscon|terminat|separat|resign|retire|dismiss/, "Termination"], [/reinstat/, "Reinstatement"], [/transfer/, "Transfer"],
    [/higher\s*dut|\bhda\b|h\.d\.a/, "Higher duties"], [/allowance|\bdma\b/, "Allowance"], [/recategor/, "Recategorisation"], [/promot/, "Promotion"], [/renew|extension|\bsoc\b|\bstc\b|contract/, "Contract"],
    [/hire|appoint|recruit|engage|new\s*entr/, "New hire"]]) if (re.test(s)) return k;
  return s.slice(0, 40);
}
const payOf = v => { const m = String(v || "").match(/(\d{1,2})\s*\/\s*(20\d{2})/); return m ? `pay ${Number(m[1])}/${m[2]}` : ""; };
const isoOf = v => { const m = String(v || "").match(/(20\d{2})-(\d{2})-(\d{2})/); return m ? `${m[1]}-${m[2]}-${m[3]}` : ""; };
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const pgList = xs => [...new Set(xs)].sort((a, b) => a - b).map(n => "p" + n).join(", ");

function paCrossChecks(pages){
  // every officer row, with where it came from
  const rows = [];
  pages.forEach(p => (p.read?.doc?.officers || []).forEach(o => { if (o && (o.name || o.fileNo)) rows.push({ ...o, page:p.n, type:p.type }); }));
  // group rows into people (union-find)
  const up = rows.map((_, i) => i), root = i => up[i] === i ? i : (up[i] = root(up[i]));
  for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++){
    const a = rows[i], b = rows[j];
    if (fileSame(a.fileNo, b.fileNo) || (a.name && b.name && nameNear(a.name, b.name))) up[root(i)] = root(j);
  }
  const groups = new Map(); rows.forEach((r, i) => { const k = root(i); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); });
  const people = [...groups.values()].map(g => ({ rows:g, name:g.map(r => r.name).filter(Boolean).sort((a, b) => b.length - a.length)[0] || `file ${g[0].fileNo}`,
    declined:g.some(r => DECLINED.test(`${r.status || ""} ${r.action || ""} ${r.reason || ""}`)) }));
  const L = [], issues = { files:0, names:0, counts:0, actions:0, pay:0, dates:0, integrity:0, offline:0 }, doubt = new Set();

  // file numbers
  const fileLines = [];
  people.forEach(pp => {
    const byNo = new Map();
    pp.rows.filter(r => digitsOf(r.fileNo)).forEach(r => { const k = digitsOf(r.fileNo).replace(/^0+/, ""); if (!byNo.has(k)) byNo.set(k, { shown:String(r.fileNo).trim(), pages:[] }); byNo.get(k).pages.push(r.page); });
    if (byNo.size > 1) pp.rows.forEach(r => doubt.add(r.page));
    if (byNo.size > 1) fileLines.push(`${pp.name}: ${[...byNo.values()].map(v => `${v.shown} (${pgList(v.pages)})`).join(" vs ")}`);
  });
  issues.files = fileLines.length;
  L.push(fileLines.length ? `FILE NUMBERS THAT DIFFER for the same officer (${fileLines.length}):` : "File numbers: each officer has one file number wherever it appears.");
  fileLines.slice(0, 15).forEach(x => L.push(`- ${x}`)); if (fileLines.length > 15) L.push(`- ... and ${fileLines.length - 15} more`);

  // names spelled differently for the same officer (grouped by file number)
  const nameLines = [];
  people.forEach(pp => {
    const byName = new Map();
    pp.rows.filter(r => r.name).forEach(r => { const k = nameWords(r.name).sort().join(" "); if (!k) return; if (!byName.has(k)) byName.set(k, { shown:String(r.name).trim(), pages:[] }); byName.get(k).pages.push(r.page); });
    if (byName.size > 1){ pp.rows.forEach(r => doubt.add(r.page)); nameLines.push(`${[...byName.values()].map(v => `"${v.shown}" (${pgList(v.pages)})`).join(" vs ")}`); }
  });
  issues.names = nameLines.length;
  if (nameLines.length){ L.push(`NAMES SPELLED DIFFERENTLY for the same file number (${nameLines.length}):`); nameLines.slice(0, 10).forEach(x => L.push(`- ${x}`)); }

  // no authorising document at all
  if (!pages.some(p => ["PSPO Assessment Slip","Action Minute","Secretary's Letter"].includes(p.type))){ issues.noAuth = 1; L.push("NO AUTHORISING DOCUMENT: no PSPO slip, action minute or Secretary's letter was found in the pack."); }

  // pack integrity: officers named only on supporting papers, not on any authorising document
  // "supporting papers" = forms and other papers; letters, minutes, the PSPO slip and officer lists or trackers name who the action is for
  const SUPPORT = ["Termination Advice","Separation Advice","Variation Advice","Higher Duties Request","Disciplinary Notice","Other Supporting Document","Batch Control Form"];
  const extra = people.filter(pp => pp.rows.every(r => SUPPORT.includes(r.type))), authorised = people.filter(pp => !extra.includes(pp));
  if (authorised.length && extra.length){
    issues.integrity = extra.length;
    L.push(`PACK INTEGRITY: ${authorised.length} officer(s) named on the letters, minute, PSPO slip or officer lists; ${extra.length} more named ONLY on supporting papers - possibly misfiled or not covered by the approval: ${extra.slice(0, 10).map(pp => `${pp.name} (${pgList(pp.rows.map(r => r.page))})`).join("; ")}${extra.length > 10 ? "; ..." : ""}`);
  }
  const years = pages.map(p => (isoOf(p.read?.doc?.date) || "").slice(0, 4)).filter(Boolean).map(Number).sort((a, b) => a - b);
  if (years.length > 1 && years.at(-1) - years[0] >= 5){ issues.integrity++; L.push(`DOCUMENT DATES span ${years[0]} to ${years.at(-1)} - check older papers belong to this action.`); }

  // counts
  const stated = pages.filter(p => num(p.read?.doc?.officersStated) > 0).map(p => ({ n:num(p.read.doc.officersStated), page:p.n, type:p.type }));
  const base = authorised.length && extra.length ? authorised : people;      // when papers look misfiled, count the authorised officers
  const declined = base.filter(pp => pp.declined), toAction = base.length - declined.length;
  const statedVals = [...new Set(stated.map(s => s.n))];
  if (statedVals.length > 1 || (statedVals.length === 1 && statedVals[0] !== toAction && statedVals[0] !== base.length)) issues.counts = 1;
  L.push(`OFFICERS: ${people.length} different officer(s) named across the pack${base !== people ? ` (${base.length} on the authorising documents - counted below)` : ""}${declined.length ? `, of whom ${declined.length} marked declined / not to be actioned (${declined.slice(0, 8).map(d => d.name).join("; ")}${declined.length > 8 ? "; ..." : ""})` : ""} -> ${toAction} to action.`);
  L.push(stated.length ? `Number of officers the documents SAY: ${stated.map(s => `${s.n} (p${s.page} ${s.type})`).join("; ")}${issues.counts ? "  <- does not agree" : ""}` : "No document states a number of officers.");
  if (people.length <= 12) L.push(`Officers found: ${people.map(pp => `${pp.name}${pp.rows.find(r => r.fileNo)?.fileNo ? ` [${pp.rows.find(r => r.fileNo).fileNo}]` : ""} (${pgList(pp.rows.map(r => r.page))})`).join("; ")}`);

  // action types - for the pack, and for each officer
  const acts = new Map();
  pages.forEach(p => { const k = actionKind(p.read?.doc?.actionType); if (k){ if (!acts.has(k)) acts.set(k, []); acts.get(k).push(`p${p.n} ${p.type}`); } });
  const offActs = people.map(pp => ({ pp, kinds:[...new Set(pp.rows.map(r => actionKind(r.action)).filter(Boolean))] })).filter(x => x.kinds.length > 1);
  issues.actions = (acts.size > 1 ? 1 : 0) + offActs.length;
  L.push(acts.size ? `ACTION TYPE by document: ${[...acts].map(([k, v]) => `${k} (${v.join(", ")})`).join("; ")}${acts.size > 1 ? "  <- more than one" : ""}` : "No action type stated.");
  offActs.slice(0, 8).forEach(x => L.push(`- ${x.pp.name}: ${x.kinds.join(" vs ")} on different documents`));

  // effective pay
  const pays = new Map();
  const PAY_RE = /\b(?:pay|ppe|ep|pp|pay\s*period)\s*(?:no\.?\s*)?(\d{1,2})\s*\/\s*(20\d{2})/gi;
  pages.forEach(p => {
    const found = new Set([payOf(p.read?.doc?.effectivePay)].filter(Boolean));
    for (const m of JSON.stringify(p.read?.doc || {}).matchAll(PAY_RE)) found.add(`pay ${Number(m[1])}/${m[2]}`);
    found.forEach(k => { if (!pays.has(k)) pays.set(k, []); pays.get(k).push(p.n); });
  });
  issues.pay = pays.size > 1 ? 1 : 0;
  L.push(pays.size ? `PAY PERIODS mentioned: ${[...pays].map(([k, v]) => `${k} (${pgList(v)})`).join("; ")}${pays.size > 1 ? "  <- more than one: say which is the effective pay and what the others are for" : ""}` : "No pay period mentioned anywhere in the pack.");
  // an offline payment form in the pack
  const offline = pages.filter(p => /fc\s*0?29/i.test(`${p.read?.doc?.formCode || ""} ${p.read?.doc?.title || ""}`) || /offline\s*payment/i.test(`${p.read?.doc?.title || ""} ${p.read?.doc?.subject || ""}`));
  if (offline.length){ issues.offline = 1; L.push(`OFFLINE PAYMENT FORM in the pack (${pgList(offline.map(p => p.n))}): check which periods it pays against any back pay to be keyed in Ascender - double-payment risk.`); }

  // effective dates: per officer, and across the pack's documents
  const dateLines = [];
  people.forEach(pp => {
    const ds = pp.rows.map(r => ({ d:isoOf(r.effectiveDate), page:r.page })).filter(x => x.d).sort((a, b) => a.d.localeCompare(b.d));
    if (ds.length > 1 && ds[0].d !== ds.at(-1).d){ const gap = daysBetween(ds[0].d, ds.at(-1).d); dateLines.push(`${pp.name}: ${[...new Set(ds.map(x => `${x.d} (p${x.page})`))].join(" vs ")}${gap > 92 ? ` - ${gap} days apart` : ""}`); }
  });
  const docDates = pages.map(p => ({ d:isoOf(p.read?.doc?.effectiveDate), page:p.n })).filter(x => x.d).sort((a, b) => a.d.localeCompare(b.d));
  const docDates2 = [...new Set(docDates.map(x => x.d))];
  if (docDates2.length > 1) dateLines.push(`documents: ${docDates.map(x => `${x.d} (p${x.page})`).join(" vs ")} - ${daysBetween(docDates[0].d, docDates.at(-1).d)} days from first to last`);
  issues.dates = dateLines.length;
  if (dateLines.length){ L.push(`EFFECTIVE DATES THAT DIFFER (${dateLines.length}):`); dateLines.slice(0, 10).forEach(x => L.push(`- ${x}`)); }
  else L.push("Effective dates: no differences found.");

  const facts = { officersListed:people.length, declined:declined.length, toAction, stated:statedVals, actionTypes:[...acts.keys()], effectivePay:[...pays.keys()],
    fileConflicts:issues.files, agency:[...new Set(pages.map(p => cleanAgency(p.read?.doc?.agency)).filter(Boolean))].slice(0, 3),
    reference:[...new Set(pages.map(p => p.read?.doc?.reference).filter(r => r && /^PSPO/i.test(String(r).replace(/\s/g, ""))))].slice(0, 3) };
  return { lines:L, issues, facts, doubt:[...doubt].sort((a, b) => a - b) };
}
const cleanAgency = v => String(v || "").trim().replace(/^external\s*\((.*)\)$/i, "$1").replace(/^external\s*[-:]\s*/i, "").trim();

/* ---------------- the review for a personnel-action pack ---------------- */
function paReviewSchema(){
  return { type:"object", required:["summary","findings"], properties:{
    summary:{ type:"string", description:"ALWAYS start: 'Action: <action>; officers to action: <number and who, if few>; effective pay: <pay N/YYYY or 'not stated'>.' Then at most one sentence on the pack overall." },
    findings:{ type:"array", maxItems:8, description:"the points to query or check, most important first",
      items:{ type:"object", required:["severity","point"], properties:{
        severity:{ type:"string", enum:["Query","Check","Note"], description:"Query = must be resolved with the agency or DPM before keying in Ascender; Check = the checker should look at it; Note = for information" },
        point:{ type:"string", description:"one or two plain sentences, naming the officer, the documents and what differs" },
        documents:{ type:"string", description:"the documents and pages it comes from, e.g. 'PSPO slip p2; Variation Advice p7'" } } } },
    confirm:{ type:"array", maxItems:6, items:{ type:"string" }, description:"things the checker must CONFIRM outside the pack (in Ascender, the establishment, or with the agency) before keying - not problems found in the documents" } } };
}
const PA_REVIEW_INSTRUCTIONS = `You are an experienced officer of the Public Service Payroll Office (PSPO) at the PNG Department of Personnel Management, checking one pack of personnel actions (new hires, terminations, transfers, higher duties, allowances, contract renewals, recategorisations, promotions and similar) BEFORE it is actioned in the Ascender payroll system.
Below are the Hub's own cross-checks (worked out from all the pages - treat them as facts and don't recount), then what was read from each scanned page.
Summary: always start with the action, the officers to action and the effective pay, exactly as the field says.
Findings - at most 8, only what matters for keying the action correctly, ordered: first what BLOCKS keying (severity Query - use Query only for these), then what the checker should look at (Check), then background (Note). Look across ALL the documents together:
- an instruction NOT to action, or to hold or return the pack (a 'DO NOT ACTION' note, a manager's written direction, a Secretary's 'shall not proceed', a duplicate already implemented): the FIRST finding, as a Query saying nothing is to be keyed until it is resolved
- NO AUTHORISING DOCUMENT in the cross-checks: the next finding - list which are missing (PSPO slip, action minute, Secretary's letter)
- PACK INTEGRITY from the cross-checks (officers only on supporting papers, papers years apart): lead with it - say the pack may hold misfiled papers and that only the authorising documents should be relied on
- a file number or name that differs for the same officer (from the cross-checks): a Query - say which documents agree with each other. Pages with a difference have been read twice, more closely; if one reading looks like a slip (a digit added or dropped) say so
- an offline payment form (FC029) in the pack: a double-payment risk - which periods does it pay, and would back pay keyed in Ascender pay them again
- the number of officers stated against those to action (from the cross-checks): only a point if they disagree
- the action type: if the documents disagree (e.g. higher duties on one, an allowance backdate on another), say which the authorising documents (PSPO slip, action minute, Secretary's letter) support - it decides which Ascender transaction is keyed. Check the Secretary's approval covers every action type in the pack
- effective dates or pay periods that differ, and gaps of more than three months between the event and the effective pay: say what may need back-paying or recovering
- a RETRO cut-off: name the cut-off date, the period that would stay unpaid, and whether an offline payment is directed
- an earlier separation, termination or the same request already in the pack for an officer: a possible duplicate or an action already done
- allowances or conditions starting in a different pay than the main action, and conditions in the Secretary's letter or minute (budget, 'subject to')
- forms missing for an officer, or not signed by the agency head or delegate
- conditions attached to an officer's action that change what is keyed: forgoing substantive allowances, allowances paid at the acting level through HDA, 'without allowances', LWOP to reverse, sub-occupants to be moved or repositioned (each is its own keying action)
- standing instructions in a minute, slip or note: 'next available pay', 'agency to monitor threshold', limits on the agency's own Ascender / A-Pay access (e.g. only for unattached officers), routing of papers - a Note each
- officers named in the letters, minute or PSPO slip: every one of them is to be actioned unless the papers say otherwise - make sure the officers to action includes them all
- pages that belong to another officer or pack: a Note
- the Critical Observations and Delegated Instructions on the PSPO slip that point to a problem in the documents
Confirm - at most 6 short items the checker must confirm OUTSIDE the pack before keying, e.g. the position is vacant and funded; the officer isn't already on (or already off) the payroll; leave bookings (SUSWP, LWOP) to reverse; that an offline payment has been arranged; the reason, if the pack is past the deadline on the PSPO slip. Only items that apply to this pack.
Rules: be specific - name officers, documents and pages. A file number that differs by one or two digits on a single page is often a misreading - a Check, not a Query, unless the authorising documents themselves disagree. Judge dates against each other, not against today: packs can be months old. Leave out anything you work through and find is fine, and don't repeat a point. How the pages were scanned is not a point. Never invent a value that isn't below. Each finding under 50 words.`;

function paReviewText(name, pages, cross){
  const P = [`PACK: ${name} (${pages.length} page(s) read; page numbers are the pages of the scanned PDF)`, "", "THE HUB'S OWN CROSS-CHECKS (facts, worked out from every page)", ...cross.lines, "", "WHAT WAS READ FROM EACH SCANNED PAGE (JSON per page)"];
  pages.forEach(p => P.push(`Page ${p.n} - ${p.type}: ${JSON.stringify(compact({ ...(p.read?.doc || {}), unclear:p.read?.unclear }) || {})}`));
  P.push("", `Agencies the Hub knows (other names after =): ${S.agencies.map(a => [a.Title, ...lines(a.Aliases).filter(x => x.length <= 45 && !/batch/i.test(x))].join(" = ")).join("; ")}`);
  return P.join("\n");
}

/* ---------------- comparing the review with the Feedback Sheet ---------------- */
const NOT_COUNTED = ["Outcome","Completed","About the sheet"];     // checker's points the review couldn't find in the pack
function cmpSchema(){
  return { type:"object", required:["checkerPoints","hubExtras"], properties:{
    summary:{ type:"string", description:"one sentence: how the Hub's review compares with the checker's feedback" },
    checkerPoints:{ type:"array", maxItems:20, description:"the checker's points - see the instructions for what counts",
      items:{ type:"object", required:["point","kind","hub"], properties:{
        point:{ type:"string", description:"the checker's point in a short sentence" },
        kind:{ type:"string", enum:["Issue","Note","Recommendation","Action","Outcome","Completed","About the sheet"], description:"Completed = the action was simply done as requested, or 'no issues' (e.g. 'executed on Ascender as per approved'); About the sheet = about the Feedback Sheet itself (its own dates, typos, stamps, missing entries on the sheet); Outcome = known only from outside the pack or after processing (a delay reason, a confirmation made in Ascender or the establishment, where the papers were sent, the agency's system access); the rest are found in the pack's documents" },
        hub:{ type:"string", enum:["Caught","Partly","Missed"], description:"Caught = a Hub finding, Confirm item or the summary covers the same concern; Partly = close but misses what matters; Missed = nothing covers it" },
        hubPoint:{ type:["integer","null"], description:"the number of the matching Hub item" },
        lesson:{ type:"string", description:"for Partly or Missed: what the Hub would have needed" } } } },
    hubExtras:{ type:"array", maxItems:10, description:"every Hub FINDING (not Confirm items) that matches none of the checker's points",
      items:{ type:"object", required:["hubPoint","verdict"], properties:{
        hubPoint:{ type:"integer" },
        verdict:{ type:"string", enum:["Useful","Minor","Noise","Unsure"], description:"Useful = a real problem shown in the documents that would change what is keyed in Ascender or needs the agency before keying; Minor = true but would not change what is keyed (wording, presentation, an already-explained difference, a point the authorising documents settle); Noise = wrong, a misreading, or a repeat; Unsure = can't tell from what is here" },
        why:{ type:"string", description:"a few words" } } } },
    facts: obj({
      agency:{ type:"string", enum:["Same","Different","Not stated"], description:"the agency the Hub read against the Feedback Sheet" },
      actionType:{ type:"string", enum:["Same","Different","Not stated"] },
      officersChecker:sN("officers the Feedback Sheet says were actioned"), officersHub:sN("officers the Hub says are to be actioned"),
      effectivePay:{ type:"string", enum:["Same","Different","Not stated"] },
      note:sS("any fact that differs, in a few words") }),
    lessons:{ type:"array", maxItems:3, items:{ type:"string" }, description:"up to 3 concrete changes to what the Hub reads or how it reviews, that would apply in normal use - when the Hub reviews a pack BEFORE any checker has seen it" } } };
}
const CMP_INSTRUCTIONS = `You are testing the DPM Document Management Hub. For one pack of personnel actions, below are (1) the checker's own Feedback Sheet, written by a DPM officer after checking the pack by hand, and (2) the Hub's review of the same pack, made WITHOUT seeing the Feedback Sheet: its summary, its numbered findings and its Confirm items.
In normal use the Hub reviews a pack BEFORE the checker - so never suggest the Hub should compare itself with a Feedback Sheet, or check whether its points were already resolved by the checker.
The checker's points: every Issue, Note and Recommendation, and every action that was NOT done as requested (not actioned, returned, rejected, part only, delayed, duplicate). A plain completed action or 'no issues' ('actioned', 'executed on Ascender as per approved', 'ready for next pay') is NOT a point - leave it out, or mark it Completed - UNLESS it is for an officer the Hub's review and cross-checks never mention: then it is an Action point (Missed), because the Hub would not have had that officer keyed. Mark a point About the sheet when it is about the Feedback Sheet itself (a typo or stamp date on the sheet, an entry missing from the sheet), and Outcome when it could only be known from outside the pack or after processing - including what the checker did with the pack ('returned to the Director', 'documents scanned, originals sent to ...'), the state of the system ('officers not yet online', 'agency has no Alesco / A-Pay access, training needed') and delay reasons.
For each point: Caught, Partly or Missed. Different words for the same concern count as Caught; a Confirm item that asks the checker to confirm the same thing counts as Caught.
Then judge every Hub finding that matches no checker point - strictly: Useful only if it is a real problem in the documents that changes what is keyed or needs the agency. A checker usually writes down only what went wrong, so a Useful extra is possible - but most extras should be Minor unless they meet that test.
Compare the main facts, then give up to 3 lessons. Be brief; use only what is below.`;

// Only what the checker found and did goes to the comparison - not the sheet's dates, sign-offs, stamps or handwriting,
// which the review can never see in the pack and kept being counted as "missed".
const FB_CONTENT = ["agency","typeOfTransaction","actions","issues","notes","recommendations"];
function cmpText(fb, review, cross){
  const sheet = Object.fromEntries(FB_CONTENT.filter(k => fb?.[k] != null).map(k => [k, fb[k]]));
  const P = ["(1) THE CHECKER'S FEEDBACK SHEET (what the checker found and did)", JSON.stringify(compact(sheet) || {}), "", "(2) THE HUB'S REVIEW"];
  if (review.summary) P.push(`Summary: ${review.summary}`);
  review.findings.forEach((f, i) => P.push(`Hub item ${i + 1}. [${f.severity}] ${f.point}${f.documents ? ` (${f.documents})` : ""}`));
  if (!review.findings.length) P.push("No findings.");
  (review.confirm || []).forEach((c, i) => P.push(`Hub item ${review.findings.length + i + 1}. [Confirm] ${c}`));
  P.push("", "THE HUB'S CROSS-CHECKS", ...cross.lines);
  return P.join("\n");
}

/* ---------------- calling AWS (counts tokens for the cost estimate) ---------------- */
async function trialText(text, instructions, schema){
  const r = await callAws(JSON.stringify({ mode:"review", text, instructions, schema }));
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(r.status === 401 ? "the reading service didn't accept your sign-in" : r.status === 429 ? "too many requests at once" : r.status === 503 || r.status === 504 ? "took longer than 30 seconds" : j.error || j.message || `service error ${r.status}`);
  countUsage(j);
  return j.fields || {};
}
// try again after a pause when AWS is busy or slow
async function patient(fn, tries = 3){
  for (let i = 1; ; i++){
    try { return await fn(); }
    catch(e){ if (i >= tries || !/too many|30 seconds|429|503|504|Throttl|timed out|Failed to fetch/i.test(e.message)) throw e; await new Promise(ok => setTimeout(ok, 2500 * i)); }
  }
}
async function pool(items, n, fn){ let i = 0; await Promise.all(Array.from({ length:Math.min(n, items.length) }, async () => { while (i < items.length){ const x = items[i++]; await fn(x); } })); }

// A blank back of a duplex scan: almost no dark ink. A faint stamp showing through stays light.
async function isBlankPage(p){
  const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error("couldn't open the page")); i.src = p.jpg; });
  const k = Math.min(1, 700 / Math.max(img.width, img.height)), c = whiteCanvas(img.width * k, img.height * k), x = c.getContext("2d");
  x.drawImage(img, 0, 0, c.width, c.height);
  const d = x.getImageData(0, 0, c.width, c.height).data, m = Math.round(c.width * 0.03);   // leave out a thin margin (scanner edge shadows)
  let dark = 0, all = 0;
  for (let yy = m; yy < c.height - m; yy += 2) for (let xx = m; xx < c.width - m; xx += 2){ const o = (yy * c.width + xx) * 4; all++; if (0.299 * d[o] + 0.587 * d[o + 1] + 0.114 * d[o + 2] < 150) dark++; }
  p.ink = all ? dark / all : 0;
  return p.ink < 0.0015;
}

/* ---------------- one pack ---------------- */
const fileKey = f => `${f.size}|${f.webkitRelativePath || f.name}`.slice(0, 255);
const trialDone = f => (TRIAL.runs || []).find(r => r.FileKey === fileKey(f) && r.RunStatus !== "Error");
function prog(text){ TRIAL.prog = { ...TRIAL.prog, text }; const el = $("#trProg"); if (el) el.innerHTML = progHtml(); }

async function trialPack(file){
  const meter = usageMeter = { haiku:{ in:0, out:0 }, sonnet:{ in:0, out:0 } };
  const run = { Title:file.name.slice(0, 250), FileKey:fileKey(file), RunOn:`${TODAY} ${hhmm(new Date())}`, RunBy:me.name };
  let pages = [];
  try {
    prog("opening the PDF…");
    pages = await pagesFromFiles([file], n => prog(`opening the PDF… page ${n}`));
    pages.forEach((p, i) => p.n = i + 1);
    run.Pages = pages.length;
    if (TRIAL.skipBlank) for (const p of pages) p.blank = await isBlankPage(p);
    const todo = pages.filter(p => !p.blank);
    run.BlankPages = pages.length - todo.length;
    // 1. read every page, three at a time
    let done = 0;
    const readOne = async p => {
      try {
        if (!p.rot){ const t = await patient(() => pageTurn(p)); if (t) p.rot = t; }
        let f = await patient(() => callReader(p, false, paHow()));
        const turn = [90, 180, 270].includes(f.upright) ? f.upright : 0;
        if (turn){ p.rot = (p.rot + turn) % 360; f = await patient(() => callReader(p, false, paHow())); }
        p.read = f; p.type = PA_TYPES.includes(f.documentType) ? f.documentType : "Other Supporting Document";
      } catch(e){ p.err = e.message; p.type = "Not read"; }
      prog(`reading pages… ${++done} of ${todo.length}${run.BlankPages ? ` (${run.BlankPages} blank skipped)` : ""} · ${usd(trialCost(meter))} so far`);
    };
    // the checker's Feedback Sheet is scanned on top (sometimes at the back): look there first, and skip a pack without one
    const first = [...new Set([...todo.slice(0, 3), ...todo.slice(-2)])];
    if (TRIAL.needSheet){
      await pool(first, 3, readOne);
      if (!first.some(p => p.type === "Feedback Sheet")){
        run.PageTypes = pages.map(p => `p${p.n} ${p.blank ? "blank" : p.read ? p.type : "not read (skipped)"}`).join("\n");
        run.RunStatus = "No Feedback Sheet found";
        run.ErrorText = `Skipped: none of the first and last pages (${pgList(first.map(p => p.n))}) is a Feedback Sheet, so the rest wasn't read.`;
        return run;
      }
    }
    await pool(todo.filter(p => !p.read && !p.err), 3, readOne);
    const failed = todo.filter(p => p.err);
    if (failed.length === todo.length) throw new Error(`no page could be read: ${failed[0]?.err || ""}`);
    run.PageTypes = pages.map(p => `p${p.n} ${p.blank ? "blank" : p.type}${p.err ? ` (not read: ${p.err})` : ""}`).join("\n");
    const fbPages = todo.filter(p => p.type === "Feedback Sheet"), rest = todo.filter(p => p.read && p.type !== "Feedback Sheet" && p.type !== "Blank or back of page");
    run.FeedbackPages = fbPages.map(p => p.n).join(", ");
    run.ReadData = JSON.stringify(rest.map(p => ({ page:p.n, type:p.type, read:compact(p.read?.doc) || {} }))).slice(0, 60000);
    let cross = paCrossChecks(rest);
    // a second, closer look at pages where file numbers or names differ - many differences are misreads
    const again = rest.filter(p => cross.doubt.includes(p.n)).slice(0, 6);
    if (again.length){
      prog(`reading ${again.length} page(s) again, more closely (file numbers or names differ)…`);
      await pool(again, 2, async p => { try { const f = await patient(() => callReader(p, true, paHow())); if (f && f.doc){ p.read = f; p.second = true; } } catch {} });
      cross = paCrossChecks(rest);
      cross.lines.unshift(`(${again.length} page(s) read a second time, more closely, because file numbers or names differed: ${pgList(again.map(p => p.n))}. The differences below remain after that.)`);
      run.ReadData = JSON.stringify(rest.map(p => ({ page:p.n, type:p.type, second:p.second || undefined, read:compact(p.read?.doc) || {} }))).slice(0, 60000);
      run.PageTypes = pages.map(p => `p${p.n} ${p.blank ? "blank" : p.type}${p.second ? " (read twice)" : ""}${p.err ? ` (not read: ${p.err})` : ""}`).join("\n");
    }
    run.Agency = cross.facts.agency[0] || ""; run.PspoRef = cross.facts.reference[0] || ""; run.ActionType = cross.facts.actionTypes[0] || "";
    // 2. the review - without the Feedback Sheet
    prog("reviewing the pack (the Feedback Sheet set aside)…");
    const rv = await patient(() => trialText(paReviewText(file.name, rest, cross), PA_REVIEW_INSTRUCTIONS, paReviewSchema()));
    const review = { summary:rv.summary || "", findings:(rv.findings || []).filter(x => x && x.point).slice(0, 8), confirm:(rv.confirm || []).filter(Boolean).slice(0, 6), cross:cross.lines, issues:cross.issues };
    run.ReviewFindings = JSON.stringify(review);
    if (!fbPages.length){ run.RunStatus = "No Feedback Sheet found"; return run; }
    // 3. the checker's answer
    prog("reading the checker's Feedback Sheet…");
    const fb = { actions:[], issues:[], notes:[], recommendations:[], handwritten:[] };
    for (const p of fbPages){
      const f = await patient(() => callReader(p, true, { schema:fbSchema(), instructions:FB_INSTRUCTIONS }));
      if (f.isFeedbackSheet === false) continue;
      Object.entries(f).forEach(([k, v]) => { if (Array.isArray(v)) fb[k] = [...(fb[k] || []), ...v]; else if (v != null && v !== "" && fb[k] == null) fb[k] = v; });
    }
    delete fb.isFeedbackSheet;
    run.FeedbackRead = JSON.stringify(compact(fb) || {});
    if (!run.Agency && fb.agency) run.Agency = cleanAgency(fb.agency);
    if (!run.ActionType && fb.typeOfTransaction) run.ActionType = fb.typeOfTransaction;
    // 4. compare
    prog("comparing the review with the Feedback Sheet…");
    Object.assign(run, await compareRun(fb, review, cross.lines));
    run.RunStatus = "Done";
    return run;
  } catch(e){ run.RunStatus = "Error"; run.ErrorText = e.message; return run; }
  finally { run.CostUsd = Math.round(trialCost(meter) * 10000) / 10000; usageMeter = null; pages.length = 0; }
}

// Compare a review with the checker's sheet; returns the columns to save. judged = your Real / Not real marks, kept.
async function compareRun(fb, review, crossLines, judged){
  const c = await patient(() => trialText(cmpText(fb, review, { lines:crossLines || [] }), CMP_INSTRUCTIONS, cmpSchema()));
  // Confirm items are a checklist, never extras; points the review couldn't find in the pack stay out of the catch rate
  const nF = review.findings.length;
  c.hubExtras = (c.hubExtras || []).filter(x => num(x.hubPoint) >= 1 && num(x.hubPoint) <= nF);
  if (judged && Object.keys(judged).length) c.judged = judged;
  c.scoredOn = `${TODAY} ${hhmm(new Date())}`;
  const pts = (c.checkerPoints || []).filter(x => !NOT_COUNTED.includes(x.kind)), ex = c.hubExtras;
  return { Comparison:JSON.stringify(c), CheckerPoints:pts.length, Caught:pts.filter(x => x.hub === "Caught").length, Partly:pts.filter(x => x.hub === "Partly").length,
    Missed:pts.filter(x => x.hub === "Missed").length, ExtraUseful:ex.filter(x => x.verdict === "Useful").length, ExtraNoise:ex.filter(x => x.verdict === "Noise").length };
}

// Re-score every compared pack with the current rules - the saved review and Feedback Sheet are used again, nothing is re-read
async function trialRescore(){
  if (TRIAL.running) return;
  const todo = (TRIAL.runs || []).filter(r => r.RunStatus === "Done" && r.FeedbackRead && r.ReviewFindings);
  if (!todo.length) return tell("There are no compared packs to re-score.", { title:"Re-score all" });
  if (!(await ask(`Compare the saved review of ${todo.length} pack(s) with their Feedback Sheets again, using the current rules? Nothing is re-read - roughly US$0.04 a pack, about ${usd(todo.length * 0.04)} in all. Your Real / Not real marks are kept.`, { title:"Re-score all", ok:"Re-score" }))) return;
  const meter = usageMeter = { haiku:{ in:0, out:0 }, sonnet:{ in:0, out:0 } };
  TRIAL.running = true; TRIAL.stop = false; TRIAL.spent = 0; TRIAL.prog = { i:0, n:todo.length, file:"", text:"" }; render();
  let i = 0, bad = 0;
  try {
    for (const r of todo){
      if (TRIAL.stop) break;
      TRIAL.prog = { i:++i, n:todo.length, file:r.Title, text:"" }; prog("re-scoring…");
      try {
        const review = parse(r.ReviewFindings) || { findings:[] }; review.findings = review.findings || [];
        const cols = await compareRun(parse(r.FeedbackRead) || {}, review, review.cross, (parse(r.Comparison) || {}).judged);
        Object.assign(r, cols);
        if (!DEMO) await saveListItem(L.trials, r.id, cols);
      } catch(e){ bad++; }
      TRIAL.spent = trialCost(meter);
    }
  } finally { usageMeter = null; TRIAL.running = false; TRIAL.prog = null; render(); }
  toast(`Re-scored ${i - bad} pack(s)${bad ? `, ${bad} couldn't be` : ""}. Estimated cost ${usd(trialCost(meter))}. Press Summarise again for lessons on the new scores.`);
}

async function saveRun(run){
  const old = (TRIAL.runs || []).find(r => r.FileKey === run.FileKey);
  ["Title","FileKey","Agency","PspoRef","ActionType","FeedbackPages","RunOn","RunBy"].forEach(k => { if (run[k] != null) run[k] = String(run[k]).slice(0, 255); });   // SharePoint text columns
  ["PageTypes","ReviewFindings","FeedbackRead","Comparison","ReadData","ErrorText"].forEach(k => { if (run[k] != null) run[k] = String(run[k]).slice(0, 60000); });
  if (DEMO){ run.id = old?.id || "tr" + Math.random().toString(36).slice(2, 8); }
  else { const res = await saveListItem(L.trials, old?.id, run); run.id = res?.id || old?.id; }
  TRIAL.runs = [...(TRIAL.runs || []).filter(r => r !== old), run];
}

async function trialStart(){
  if (TRIAL.running) return;
  if (!readOn()) return tell("Read automatically is off. An Admin sets AwsApiUrl and ReadAutomatically in Settings.", { title:"Trial run" });
  if (TRIAL.loadErr) return tell(TRIAL.loadErr, { title:"Trial run" });
  const todo = TRIAL.files.filter(f => TRIAL.rerun || !trialDone(f));
  if (!todo.length) return tell(TRIAL.files.length ? "Every pack chosen has already been run. Tick 'Run packs already done again' to run them again." : "Choose the packs first.", { title:"Trial run" });
  const est = todo.reduce((a, f) => a + f.size, 0) / 1e6;
  if (!(await ask(`Run ${todo.length} pack(s) (${est.toFixed(0)} MB)? It stops by itself once the estimated cost reaches ${usd(TRIAL.limit)}. Keep this tab open while it runs.`, { title:"Start the trial run", ok:"Start" }))) return;
  TRIAL.running = true; TRIAL.stop = false; TRIAL.spent = 0; TRIAL.prog = { i:0, n:todo.length, file:"", text:"" }; render();
  let i = 0, why = "";
  for (const f of todo){
    if (TRIAL.stop){ why = "Stopped as asked."; break; }
    if (TRIAL.spent >= TRIAL.limit){ why = `Stopped: the estimated cost reached ${usd(TRIAL.spent)}.`; break; }
    TRIAL.prog = { i:++i, n:todo.length, file:f.webkitRelativePath || f.name, text:"" }; prog("starting…");
    const run = await trialPack(f);
    TRIAL.spent += num(run.CostUsd);
    try { await saveRun(run); } catch(e){ run.RunStatus = "Error"; run.ErrorText = `couldn't save the result: ${e.message}`; TRIAL.runs = [...(TRIAL.runs || []), run]; }
    render();
  }
  TRIAL.running = false; TRIAL.prog = null; render();
  toast(`${why || "Trial run finished."} Estimated cost ${usd(TRIAL.spent)}.`);
}

/* ---------------- lessons across every pack ---------------- */
async function trialLessons(){
  const done = (TRIAL.runs || []).filter(r => r.RunStatus === "Done");
  if (!done.length || TRIAL.lessonsBusy) return;
  const P = [];
  done.forEach(r => { const c = parse(r.Comparison) || {}, rv = parse(r.ReviewFindings) || { findings:[] };
    P.push(`PACK ${r.Title} - ${r.ActionType || ""} - ${r.Agency || ""}`);
    (c.checkerPoints || []).filter(x => x.hub !== "Caught" && !NOT_COUNTED.includes(x.kind)).forEach(x => P.push(`- ${x.hub}: ${x.point}${x.lesson ? ` -> lesson: ${x.lesson}` : ""}`));
    (c.hubExtras || []).filter(x => x.verdict === "Noise" || x.verdict === "Minor").forEach(x => P.push(`- Hub ${x.verdict.toLowerCase()}: ${rv.findings[x.hubPoint - 1]?.point || ""}${x.why ? ` (${x.why})` : ""}`));
    Object.entries(c.judged || {}).forEach(([n, v]) => P.push(`- Judged by a DPM reviewer as ${v === "Real" ? "REAL" : v === "Misread" ? "NOT REAL - a misreading of the page" : "NOT REAL - not a problem"}: ${rv.findings[n - 1]?.point || ""}`));
    (c.lessons || []).forEach(l => P.push(`- Suggested: ${l}`)); P.push(""); });
  TRIAL.lessonsBusy = true; render();
  try {
    const f = await patient(() => trialText(P.join("\n").slice(0, 140000),
      `These are the results of testing the DPM Hub's review of personnel-action packs against the Feedback Sheets DPM's own checkers wrote for the same packs: what the Hub missed, where it was noise, and the lessons suggested for each pack. In normal use the Hub reviews a pack BEFORE any checker sees it, so leave out any lesson about comparing with a Feedback Sheet or about issues already resolved by the checker. Points a DPM reviewer judged REAL or NOT REAL weigh most. Group them into at most 12 lessons, the ones that affect the most packs first. Each lesson is one concrete change, with the area it belongs to, how many packs it affects and a short example.`,
      { type:"object", required:["lessons"], properties:{ summary:{ type:"string", description:"two sentences on what the trial shows overall" },
        lessons:{ type:"array", maxItems:12, items:{ type:"object", required:["lesson","area"], properties:{ lesson:{ type:"string" },
          area:{ type:"string", enum:["Review instructions","Reading the pages","Automatic checks","Scanning","DPM process"] }, packs:{ type:["integer","null"] }, example:{ type:"string" } } } } } }));
    TRIAL.lessons = { at:`${TODAY} ${hhmm(new Date())}`, packs:done.length, summary:f.summary || "", lessons:f.lessons || [] };
    try { localStorage.setItem("dpmTrialLessons", JSON.stringify(TRIAL.lessons)); } catch {}
  } catch(e){ showError("The lessons couldn't be summarised", e, "Press Summarise the lessons to try again."); }
  TRIAL.lessonsBusy = false; render();
}

/* ---------------- the page ---------------- */
const parse = s => { try { return JSON.parse(s || "null"); } catch { return null; } };
async function loadTrialRuns(){
  if (TRIAL.runs) return;
  if (DEMO){ TRIAL.runs = []; return; }
  try { TRIAL.runs = await listItems(L.trials); TRIAL.loadErr = ""; }
  catch(e){ TRIAL.runs = []; TRIAL.loadErr = isMissingList(e) ? `The SharePoint list ${L.trials} isn't there yet - run setup kit v1.5 (Setup-DPM-Hub.ps1: Enter at STEP 3, 5 and 10, S at the rest).` : `Couldn't load ${L.trials}: ${e.message}`; }
  render();
}
function progHtml(){
  const g = TRIAL.prog; if (!g) return "";
  return `<b>Pack ${g.i} of ${g.n}</b>: ${esc(g.file)}<br><span class="note">${esc(g.text)}</span><br><span class="note">Estimated cost of this run so far: ${usd(TRIAL.spent)} (stops at ${usd(TRIAL.limit)})</span>`;
}
function viewTrial(){
  if (!isAdmin()) return `<div class="banner">Trial runs are for Admins.</div>`;
  if (!TRIAL.runs){ loadTrialRuns(); return `<div class="empty">Loading the trial runs…</div>`; }
  const runs = [...TRIAL.runs].sort((a, b) => String(b.RunOn || "").localeCompare(String(a.RunOn || ""))), done = runs.filter(r => r.RunStatus === "Done");
  const t = k => done.reduce((a, r) => a + num(r[k]), 0);
  const cmps = done.map(r => parse(r.Comparison) || {}), minor = cmps.reduce((a, c) => a + (c.hubExtras || []).filter(x => x.verdict === "Minor").length, 0);
  const outcomes = cmps.reduce((a, c) => a + (c.checkerPoints || []).filter(x => NOT_COUNTED.includes(x.kind)).length, 0);
  const judged = cmps.flatMap(c => Object.values(c.judged || {})), real = judged.filter(v => v === "Real").length, misread = judged.filter(v => v === "Misread").length;
  const pts = t("CheckerPoints"), rate = pts ? Math.round((t("Caught") + t("Partly") / 2) / pts * 100) : null;
  const cost = runs.reduce((a, r) => a + num(r.CostUsd), 0), pages = runs.reduce((a, r) => a + num(r.Pages), 0), blanks = runs.reduce((a, r) => a + num(r.BlankPages), 0);
  const chosen = TRIAL.files, newOnes = chosen.filter(f => TRIAL.rerun || !trialDone(f)), mb = newOnes.reduce((a, f) => a + f.size, 0) / 1e6;
  const pill2 = s => `<span class="pill ${s === "Done" ? "p-ok" : s === "Error" ? "p-bad" : s === "Running" ? "p-vh" : "p-grey"}">${esc(s || "")}</span>`;
  return `<div class="bar"><h2>Trial runs</h2><span class="grow"></span></div>
    ${TRIAL.loadErr ? `<div class="banner err">${esc(TRIAL.loadErr)}</div>` : ""}
    ${readOn() ? "" : `<div class="banner">Read automatically is off - an Admin sets AwsApiUrl and ReadAutomatically in Settings first.</div>`}
    <div class="card"><h3>Test the review against DPM's checkers</h3>
      <p>Choose personnel-action packs that have already been checked by hand - one PDF per pack, with the checker's Feedback Sheet scanned in it. For each pack the Hub reads the pages, <b>sets the Feedback Sheet aside</b>, reviews the rest, then reads the Feedback Sheet and compares the two. The results show what the review catches, what it misses, and what to change. Nothing is added to the batches or the register.</p>
      <div class="revbar">
        <label class="btn">Choose PDFs<input type="file" id="trFiles" accept=".pdf,application/pdf" multiple hidden ${TRIAL.running ? "disabled" : ""}></label>
        <label class="btn">Choose a folder<input type="file" id="trDir" webkitdirectory multiple hidden ${TRIAL.running ? "disabled" : ""}></label>
        <span>${chosen.length ? `<b>${chosen.length}</b> pack(s) chosen · <b>${newOnes.length}</b> to run (${mb.toFixed(0)} MB)` : `<span class="note">No packs chosen yet</span>`}</span>
      </div>
      <div class="revbar">
        <label><input type="checkbox" id="trBlank" ${TRIAL.skipBlank ? "checked" : ""}> Skip blank pages</label>
        <label title="Reads the first and last pages first; a pack without a Feedback Sheet can't be compared, so the rest isn't read"><input type="checkbox" id="trSheet" ${TRIAL.needSheet ? "checked" : ""}> Skip packs with no Feedback Sheet</label>
        <label><input type="checkbox" id="trRerun" ${TRIAL.rerun ? "checked" : ""}> Run packs already done again</label>
        <label>Stop when the estimated cost reaches US$ <input type="number" id="trLimit" min="1" step="1" value="${TRIAL.limit}" style="width:70px"></label>
      </div>
      <div class="revbar">
        ${TRIAL.running ? `<button class="btn" id="trStop" ${TRIAL.stop ? "disabled" : ""}>${TRIAL.stop ? "Stopping after this pack…" : "Stop after this pack"}</button>`
          : `<button class="btn primary" id="trGo" ${newOnes.length && readOn() ? "" : "disabled"}>Start the trial run</button>`}
        <span class="note">A pack of about 15 pages takes 1-2 minutes and costs roughly US$0.20-0.40. Keep this tab open while it runs.</span>
      </div>
      <div id="trProg" style="margin-top:10px">${progHtml()}</div>
    </div>
    <div class="grid kpis dash" style="margin-top:14px">
      <div class="card kpi k-b"><div class="l">Packs compared</div><div class="v">${done.length}</div><div class="s">${runs.length - done.length} other (no sheet found or error)</div></div>
      <div class="card kpi k-a"><div class="l">Checker's points caught</div><div class="v">${rate == null ? "-" : rate + "%"}</div><div class="s">${t("Caught")} caught · ${t("Partly")} partly · ${t("Missed")} missed of ${pts}${outcomes ? ` · ${outcomes} not counted (done as asked, about the sheet itself, or only knowable outside the pack)` : ""}</div></div>
      <div class="card kpi k-h"><div class="l">Extra points from the Hub</div><div class="v">${t("ExtraUseful") + minor + t("ExtraNoise")}</div><div class="s">${t("ExtraUseful")} useful · ${minor} minor · ${t("ExtraNoise")} noise${judged.length ? `<br>You judged ${judged.length}: <b>${real} real</b> · ${misread} misread · ${judged.length - real - misread} not a problem` : ""}</div></div>
      <div class="card kpi k-s"><div class="l">Estimated cost</div><div class="v sm">${usd(cost)}</div><div class="s">${runs.length ? usd(cost / runs.length) + " a pack · " : ""}${pages} pages, ${blanks} blank skipped</div></div>
    </div>
    <div class="card" style="margin-top:14px"><h3>Lessons</h3>
      ${TRIAL.lessons ? `${TRIAL.lessons.summary ? `<p>${esc(TRIAL.lessons.summary)}</p>` : ""}<ul class="chk">${TRIAL.lessons.lessons.map(l => `<li class="w"><span class="tag">${esc(l.area || "")}</span><span><b>${esc(l.lesson)}</b>${l.packs ? ` <span class="note">(${l.packs} pack${l.packs === 1 ? "" : "s"})</span>` : ""}${l.example ? `<div class="docref">${esc(l.example)}</div>` : ""}</span></li>`).join("")}</ul>
        <p class="note">From ${TRIAL.lessons.packs} pack(s), ${esc(TRIAL.lessons.at)}.</p>` : `<p class="note">When some packs have been compared, this groups what was missed and what was noise into the changes worth making.</p>`}
      <div class="revbar"><button class="btn ${TRIAL.lessons ? "" : "primary"}" id="trLessons" ${done.length && !TRIAL.lessonsBusy && readOn() ? "" : "disabled"}>${TRIAL.lessonsBusy ? "Summarising… (up to 30 seconds)" : TRIAL.lessons ? "Summarise again" : "Summarise the lessons"}</button>
        ${TRIAL.lessons ? `<button class="btn" id="trLessonsCopy">Copy the lessons</button>` : ""}
        ${runs.length ? `<button class="btn" id="trCsv">Export CSV</button>` : ""}
        ${done.length ? `<button class="btn" id="trRescore" ${TRIAL.running || !readOn() ? "disabled" : ""} title="Compare the saved reviews with the Feedback Sheets again using the current rules - nothing is re-read">Re-score all</button>` : ""}</div>
    </div>
    <div class="tablewrap" style="margin-top:14px"><table><thead><tr><th>Pack</th><th>Agency</th><th>Action</th><th>Pages</th><th>Checker's points</th><th>Caught</th><th>Partly</th><th>Missed</th><th>Extra useful</th><th>Extra noise</th><th>Cost</th><th>Status</th><th>Run</th></tr></thead>
    <tbody>${runs.map(r => `<tr data-trial="${esc(r.id || r.FileKey)}" style="cursor:pointer"><td><b>${esc(r.Title)}</b></td><td>${esc(r.Agency)}</td><td>${esc(r.ActionType)}</td><td class="mono">${num(r.Pages)}${num(r.BlankPages) ? ` <span class="note">(${num(r.BlankPages)} blank)</span>` : ""}</td>
      <td class="mono">${r.RunStatus === "Done" ? num(r.CheckerPoints) : ""}</td><td class="mono">${r.RunStatus === "Done" ? num(r.Caught) : ""}</td><td class="mono">${r.RunStatus === "Done" ? num(r.Partly) : ""}</td><td class="mono">${r.RunStatus === "Done" ? num(r.Missed) : ""}</td>
      <td class="mono">${r.RunStatus === "Done" ? num(r.ExtraUseful) : ""}</td><td class="mono">${r.RunStatus === "Done" ? num(r.ExtraNoise) : ""}</td><td class="mono">${usd(r.CostUsd)}</td><td>${pill2(r.RunStatus)}</td><td class="mono">${esc(r.RunOn)}</td></tr>
      ${TRIAL.open === (r.id || r.FileKey) ? `<tr><td colspan="13">${trialDetail(r)}</td></tr>` : ""}`).join("") || `<tr><td colspan="13" class="empty">No packs run yet.</td></tr>`}</tbody></table></div>
    <p class="count">${runs.length} pack(s) · click a pack for the details</p>`;
}
function trialDetail(r){
  const c = parse(r.Comparison) || {}, rv = parse(r.ReviewFindings) || { findings:[] }, fb = parse(r.FeedbackRead) || {}, fx = c.facts || {}, jd = c.judged || {};
  const cls = { Caught:"n", Partly:"w", Missed:"e", Useful:"n", Minor:"w", Noise:"e", Unsure:"w" }, key = esc(r.id || r.FileKey);
  const nF = rv.findings.length;
  return `<div style="padding:6px 4px">
    ${r.ErrorText ? `<div class="banner err">${esc(r.ErrorText)}</div>` : ""}
    ${c.summary ? `<p><b>${esc(c.summary)}</b></p>` : ""}
    <div class="grid two">
      <div><h3>The checker's points</h3><ul class="chk">${(c.checkerPoints || []).map(x => `<li class="${NOT_COUNTED.includes(x.kind) ? "w" : cls[x.hub] || "w"}"><span class="tag">${NOT_COUNTED.includes(x.kind) ? `${esc(x.kind)} · not counted` : esc(x.hub)}</span><span>${esc(x.point)}${x.hubPoint ? ` <span class="note">(Hub item ${x.hubPoint})</span>` : ""}${x.lesson ? `<div class="docref">Lesson: ${esc(x.lesson)}</div>` : ""}</span></li>`).join("") || `<li><span class="note">${r.RunStatus === "Done" ? "The Feedback Sheet raises nothing beyond the actions done." : "Not compared."}</span></li>`}</ul>
        ${(fb.issues || []).length || (fb.notes || []).length ? `<p class="note" style="margin-top:8px">Feedback Sheet${r.FeedbackPages ? ` (page ${esc(r.FeedbackPages)})` : ""} - issues: ${esc((fb.issues || []).join("; ") || "none")} · notes: ${esc((fb.notes || []).join("; ") || "none")}</p>` : ""}</div>
      <div><h3>The Hub's review</h3>${rv.summary ? `<p class="note">${esc(rv.summary)}</p>` : ""}
        <ul class="chk">${rv.findings.map((f, i) => { const n = i + 1, ex = (c.hubExtras || []).find(x => x.hubPoint === n), hit = (c.checkerPoints || []).some(x => x.hubPoint === n && x.hub !== "Missed"), j = jd[n];
          return `<li class="${ex ? cls[ex.verdict] : hit ? "n" : "w"}"><span class="tag">${n} · ${ex ? esc(ex.verdict) : hit ? "matched" : esc(f.severity)}</span><span>${esc(f.point)}${f.documents ? `<div class="docref">${esc(f.documents)}</div>` : ""}${ex?.why ? `<div class="docref">${esc(ex.why)}</div>` : ""}
            <div style="margin-top:4px"><span class="note">Your view:</span> <button class="btn sm ${j === "Real" ? "primary" : ""}" data-judge="${key}|${n}|Real" title="A genuine problem a checker should act on">Real</button> <button class="btn sm ${j === "Misread" ? "primary" : ""}" data-judge="${key}|${n}|Misread" title="Not real - the page was read wrongly">Not real: misread</button> <button class="btn sm ${j === "Not a problem" || j === "Not real" ? "primary" : ""}" data-judge="${key}|${n}|Not a problem" title="Not real - read correctly, but not a problem (or the wrong conclusion)">Not real: not a problem</button></div></span></li>`; }).join("") || `<li><span class="note">No findings.</span></li>`}</ul>
        ${(rv.confirm || []).length ? `<h3 style="margin-top:10px">Confirm before keying</h3><ul class="chk">${rv.confirm.map((x, i) => { const hit = (c.checkerPoints || []).some(p => p.hubPoint === nF + i + 1 && p.hub !== "Missed"); return `<li class="${hit ? "n" : ""}"><span class="tag">${hit ? "matched" : "confirm"}</span><span>${esc(x)}</span></li>`; }).join("")}</ul>` : ""}</div>
    </div>
    ${Object.keys(fx).length ? `<p class="note" style="margin-top:8px">Facts - agency: ${esc(fx.agency || "-")} · action: ${esc(fx.actionType || "-")} · effective pay: ${esc(fx.effectivePay || "-")} · officers: checker ${fx.officersChecker ?? "-"}, Hub ${fx.officersHub ?? "-"}${fx.note ? ` · ${esc(fx.note)}` : ""}</p>` : ""}
    ${(c.lessons || []).length ? `<p class="note">Lessons: ${esc(c.lessons.join(" · "))}</p>` : ""}
    ${(rv.cross || []).length ? `<details class="rn"><summary>The Hub's cross-checks</summary><p class="note" style="white-space:pre-line">${esc(rv.cross.join("\n"))}</p></details>` : ""}
    <details class="rn"><summary>Pages</summary><p class="note" style="white-space:pre-line">${esc(r.PageTypes || "")}</p></details></div>`;
}
async function judge(id, n, v){
  const r = (TRIAL.runs || []).find(x => String(x.id || x.FileKey) === id); if (!r) return;
  const c = parse(r.Comparison) || {}; c.judged = c.judged || {};
  if (c.judged[n] === v) delete c.judged[n]; else c.judged[n] = v;     // a second press clears it
  r.Comparison = JSON.stringify(c); render();
  if (!DEMO) try { await saveListItem(L.trials, r.id, { Comparison:r.Comparison }); } catch(e){ showError("Your view couldn't be saved", e, "Try again."); }
}
function bindTrial(){
  const pick = e => { TRIAL.files = [...e.target.files].filter(f => /\.pdf$/i.test(f.name)).sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name)); render(); };
  $("#trFiles")?.addEventListener("change", pick); $("#trDir")?.addEventListener("change", pick);
  $("#trBlank")?.addEventListener("change", e => TRIAL.skipBlank = e.target.checked);
  $("#trSheet")?.addEventListener("change", e => TRIAL.needSheet = e.target.checked);
  $("#trRerun")?.addEventListener("change", e => { TRIAL.rerun = e.target.checked; render(); });
  $("#trLimit")?.addEventListener("change", e => TRIAL.limit = Math.max(1, num(e.target.value) || 10));
  $("#trGo")?.addEventListener("click", trialStart);
  $("#trStop")?.addEventListener("click", () => { TRIAL.stop = true; render(); });
  $("#trLessons")?.addEventListener("click", trialLessons);
  $("#trRescore")?.addEventListener("click", trialRescore);
  $("#trLessonsCopy")?.addEventListener("click", e => copyText(`Trial run lessons (${TRIAL.lessons.packs} packs, ${TRIAL.lessons.at})\n${TRIAL.lessons.summary}\n\n${TRIAL.lessons.lessons.map((l, i) => `${i + 1}. [${l.area}] ${l.lesson}${l.packs ? ` (${l.packs} packs)` : ""}${l.example ? `\n   e.g. ${l.example}` : ""}`).join("\n")}`, e.target));
  $("#trCsv")?.addEventListener("click", () => csv(`${BRAND.SHORT}-trial-runs-${TODAY}.csv`, TRIAL.runs.map(r => { const c = parse(r.Comparison) || {};
    return { ...r, Missed_points:(c.checkerPoints || []).filter(x => x.hub !== "Caught").map(x => `${x.hub}: ${x.point}`).join(" | "), Lessons:(c.lessons || []).join(" | ") }; }),
    [["Title","Pack"],["Agency","Agency"],["PspoRef","PSPO Ref"],["ActionType","Action"],["Pages","Pages"],["BlankPages","Blank pages"],["CheckerPoints","Checker's points"],["Caught","Caught"],["Partly","Partly"],["Missed","Missed"],["ExtraUseful","Extra useful"],["ExtraNoise","Extra noise"],["CostUsd","Cost US$"],["RunStatus","Status"],["RunOn","Run on"],["Missed_points","Not caught"],["Lessons","Lessons"],["ErrorText","Error"]]));
  const m = $("#main"), prev = m.onclick;   // bindView sets #main's click on every render; add the pack rows to it
  m.onclick = e => { const jb = e.target.closest("[data-judge]"); if (jb){ const [id, n, v] = jb.dataset.judge.split("|"); return judge(id, n, v); }
    const tr = e.target.closest("tr[data-trial]"); if (!tr) return prev?.(e); TRIAL.open = TRIAL.open === tr.dataset.trial ? null : tr.dataset.trial; render(); };
}
