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

const TRIAL = { files:[], running:false, stop:false, runs:null, loadErr:"", prog:null, skipBlank:true, rerun:false, limit:10, spent:0, open:null, lessons:null, lessonsBusy:false };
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
      effectivePay:sS("the pay period the action takes effect, e.g. 'pay 21/2026'"),
      effectiveDate:sS(),
      deadline:sS("a deadline written on the page, e.g. on the PSPO slip"),
      assessment:sS("PSPO slip: the Assessment box, as written"),
      delegatedInstructions:sS("PSPO slip: the Delegated Instructions, as written"),
      criticalObservations:sS("PSPO slip: the Critical Observations, as written"),
      approvalConditions:sS("conditions in a letter or minute, e.g. budget checks, 'subject to ...'"),
      officers:{ type:"array", description:"every officer row on the page",
        items: obj({ fileNo:sS("employee / file number - keep leading zeros"), name:sS("as written"), designation:sS(), action:sS(), effectiveDate:sS(), reason:sS(),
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

/* ---------------- the review for a personnel-action pack ---------------- */
const PA_REVIEW_INSTRUCTIONS = `You are an experienced officer of the Public Service Payroll Office (PSPO) at the PNG Department of Personnel Management, checking one pack of personnel actions (new hires, terminations, transfers, higher duties, contract renewals, recategorisations, promotions and similar) before it is actioned in the Ascender payroll system.
Below is what was read from each scanned page of the pack. List what the checker should query or confirm. Look across ALL the documents together, for example:
- names, file / employee numbers, designations and effective dates that differ between the agency's letter, the action minute, the Secretary's letter and the forms (a given name and surname swapped is the same person - a Note at most)
- the number of officers the documents say against the officers actually listed, and rows whose status says they should not be actioned (declined, DO NOT HIRE, withdrawn)
- an officer listed under one action whose own forms show a different action (e.g. a transfer inside a new-hire pack)
- forms missing for an officer (termination or separation advice, variation advice, higher duties request), or forms not signed or authorised by the agency head
- the effective pay or date: not the same across documents, or long after the event (a termination dated a year before the request means pay may need recovering)
- the PSPO slip's deadline, and the time between the agency's letter, DPM's minute and the deadline
- the Critical Observations and Delegated Instructions on the PSPO slip: turn each into a point to confirm (e.g. check leave bookings, check the officer isn't already terminated)
- a request that looks like a repeat of an earlier one, or an action that may already have been done
- budget or approval conditions in the Secretary's letter or minute, and whether the pack meets them
Rules: be specific - name the officers, documents and pages. Judge dates against each other, not against today: these packs can be months old. Leave out any point you work through and find is fine - never write "wait" or correct yourself in a point. How the pages were scanned is not a point to raise. Say "check" or "may" where you're not sure; never invent a value that isn't below. At most 12 points, most important first, each under 60 words. If there is nothing to query, return no findings.`;

function paReviewText(name, pages){
  const P = [`PACK: ${name} (${pages.length} page(s) read; page numbers are the pages of the scanned PDF)`, "", "WHAT WAS READ FROM EACH SCANNED PAGE (JSON per page)"];
  pages.forEach(p => P.push(`Page ${p.n} - ${p.type}: ${JSON.stringify(compact({ ...(p.read?.doc || {}), unclear:p.read?.unclear }) || {})}`));
  P.push("", `Agencies the Hub knows (other names after =): ${S.agencies.map(a => [a.Title, ...lines(a.Aliases).filter(x => x.length <= 45 && !/batch/i.test(x))].join(" = ")).join("; ")}`);
  return P.join("\n");
}

/* ---------------- comparing the review with the Feedback Sheet ---------------- */
function cmpSchema(){
  return { type:"object", required:["checkerPoints","hubExtras"], properties:{
    summary:{ type:"string", description:"one sentence: how the Hub's review compares with the checker's feedback" },
    checkerPoints:{ type:"array", maxItems:20, description:"the checker's points: every Issue, Note and Recommendation, and every action that was NOT simply done as requested (not actioned, returned, rejected, delayed, already done, duplicate, part only). Plain completed actions are not points.",
      items:{ type:"object", required:["point","hub"], properties:{
        point:{ type:"string", description:"the checker's point in a short sentence" },
        kind:{ type:"string", enum:["Issue","Note","Recommendation","Action"] },
        hub:{ type:"string", enum:["Caught","Partly","Missed"], description:"Caught = a Hub point raises the same concern; Partly = a Hub point comes close but misses what matters; Missed = no Hub point covers it" },
        hubPoint:{ type:["integer","null"], description:"the number of the matching Hub point" },
        lesson:{ type:"string", description:"for Partly or Missed: what the Hub would have needed - something it should read, or look for in the review" } } } },
    hubExtras:{ type:"array", maxItems:12, description:"every Hub point that matches none of the checker's points",
      items:{ type:"object", required:["hubPoint","verdict"], properties:{
        hubPoint:{ type:"integer" },
        verdict:{ type:"string", enum:["Useful","Noise","Unsure"], description:"Useful = a fair point a checker should look at, even though this checker didn't write it down; Noise = wrong, trivial or a misreading; Unsure = can't tell from what is here" },
        why:{ type:"string" } } } },
    facts: obj({
      agency:{ type:"string", enum:["Same","Different","Not stated"], description:"the agency the Hub read against the Feedback Sheet" },
      actionType:{ type:"string", enum:["Same","Different","Not stated"] },
      officersChecker:sN("officers the Feedback Sheet says were actioned"), officersHub:sN("officers the Hub found in the pack to be actioned"),
      effectivePay:{ type:"string", enum:["Same","Different","Not stated"] },
      note:sS("any fact that differs, in a few words") }),
    lessons:{ type:"array", maxItems:3, items:{ type:"string" }, description:"up to 3 concrete changes that would make the Hub's review closer to the checker's - to its reading or its review instructions" } } };
}
const CMP_INSTRUCTIONS = `You are testing the DPM Document Management Hub. For one pack of personnel actions, below are (1) the checker's own Feedback Sheet, written by a DPM officer after checking the pack by hand - this is the answer - and (2) the Hub's review of the same pack, made WITHOUT seeing the Feedback Sheet, with the main facts the Hub read.
Compare them fairly:
- List the checker's points (see the field description) and say for each whether a Hub point caught it. Different words for the same concern count as Caught.
- List every Hub point that matches none of the checker's points and judge it. A checker often writes down only what went wrong, so a sound extra point is Useful, not Noise.
- Compare the main facts.
- Give up to 3 lessons: concrete changes to what the Hub reads or how it reviews.
Be brief. Use only what is below.`;

function hubFacts(pages){
  const take = k => [...new Set(pages.map(p => p.read?.doc?.[k]).filter(Boolean).map(String))];
  const offs = new Map();
  pages.forEach(p => (p.read?.doc?.officers || []).forEach(o => { const k = empKey(o.fileNo) || norm(o.name); if (k && !offs.has(k)) offs.set(k, o); }));
  return { agency:take("agency"), reference:take("reference"), actionType:take("actionType"), effectivePay:take("effectivePay"), deadline:take("deadline"),
    officersStated:take("officersStated"), officersListed:[...offs.values()].map(o => [o.fileNo, o.name, o.action, o.status].filter(Boolean).join(" | ")) };
}
function cmpText(fb, review, facts){
  const P = ["(1) THE CHECKER'S FEEDBACK SHEET", JSON.stringify(compact(fb) || {}), "", "(2) THE HUB'S REVIEW"];
  if (review.summary) P.push(`Summary: ${review.summary}`);
  review.findings.forEach((f, i) => P.push(`Hub point ${i + 1}. [${f.severity}] ${f.point}${f.documents ? ` (${f.documents})` : ""}`));
  if (!review.findings.length) P.push("No points raised.");
  P.push("", "MAIN FACTS THE HUB READ", JSON.stringify(compact(facts) || {}));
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
    await pool(todo, 3, async p => {
      try {
        if (!p.rot){ const t = await patient(() => pageTurn(p)); if (t) p.rot = t; }
        let f = await patient(() => callReader(p, false, paHow()));
        const turn = [90, 180, 270].includes(f.upright) ? f.upright : 0;
        if (turn){ p.rot = (p.rot + turn) % 360; f = await patient(() => callReader(p, false, paHow())); }
        p.read = f; p.type = PA_TYPES.includes(f.documentType) ? f.documentType : "Other Supporting Document";
      } catch(e){ p.err = e.message; p.type = "Not read"; }
      prog(`reading pages… ${++done} of ${todo.length}${run.BlankPages ? ` (${run.BlankPages} blank skipped)` : ""} · ${usd(trialCost(meter))} so far`);
    });
    const failed = todo.filter(p => p.err);
    if (failed.length === todo.length) throw new Error(`no page could be read: ${failed[0]?.err || ""}`);
    run.PageTypes = pages.map(p => `p${p.n} ${p.blank ? "blank" : p.type}${p.err ? ` (not read: ${p.err})` : ""}`).join("\n");
    const fbPages = todo.filter(p => p.type === "Feedback Sheet"), rest = todo.filter(p => p.read && p.type !== "Feedback Sheet" && p.type !== "Blank or back of page");
    run.FeedbackPages = fbPages.map(p => p.n).join(", ");
    run.ReadData = JSON.stringify(rest.map(p => ({ page:p.n, type:p.type, read:compact(p.read?.doc) || {} }))).slice(0, 60000);
    const facts = hubFacts(rest);
    run.Agency = facts.agency[0] || ""; run.PspoRef = facts.reference.find(r => /^PSPO/i.test(r.replace(/\s/g, ""))) || ""; run.ActionType = facts.actionType[0] || "";
    // 2. the review - without the Feedback Sheet
    prog("reviewing the pack (the Feedback Sheet set aside)…");
    const rv = await patient(() => trialText(paReviewText(file.name, rest), PA_REVIEW_INSTRUCTIONS, reviewSchema()));
    const review = { summary:rv.summary || "", findings:(rv.findings || []).filter(x => x && x.point).slice(0, 12) };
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
    if (!run.Agency && fb.agency) run.Agency = fb.agency;
    if (!run.ActionType && fb.typeOfTransaction) run.ActionType = fb.typeOfTransaction;
    // 4. compare
    prog("comparing the review with the Feedback Sheet…");
    const c = await patient(() => trialText(cmpText(fb, review, facts), CMP_INSTRUCTIONS, cmpSchema()));
    run.Comparison = JSON.stringify(c);
    const pts = c.checkerPoints || [], ex = c.hubExtras || [];
    Object.assign(run, { CheckerPoints:pts.length, Caught:pts.filter(x => x.hub === "Caught").length, Partly:pts.filter(x => x.hub === "Partly").length, Missed:pts.filter(x => x.hub === "Missed").length,
      ExtraUseful:ex.filter(x => x.verdict === "Useful").length, ExtraNoise:ex.filter(x => x.verdict === "Noise").length });
    run.RunStatus = "Done";
    return run;
  } catch(e){ run.RunStatus = "Error"; run.ErrorText = e.message; return run; }
  finally { run.CostUsd = Math.round(trialCost(meter) * 10000) / 10000; usageMeter = null; pages.length = 0; }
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
    (c.checkerPoints || []).filter(x => x.hub !== "Caught").forEach(x => P.push(`- ${x.hub}: ${x.point}${x.lesson ? ` -> lesson: ${x.lesson}` : ""}`));
    (c.hubExtras || []).filter(x => x.verdict === "Noise").forEach(x => P.push(`- Hub noise: ${rv.findings[x.hubPoint - 1]?.point || ""}${x.why ? ` (${x.why})` : ""}`));
    (c.lessons || []).forEach(l => P.push(`- Suggested: ${l}`)); P.push(""); });
  TRIAL.lessonsBusy = true; render();
  try {
    const f = await patient(() => trialText(P.join("\n").slice(0, 140000),
      `These are the results of testing the DPM Hub's review of personnel-action packs against the Feedback Sheets DPM's own checkers wrote for the same packs: what the Hub missed, where it was noise, and the lessons suggested for each pack. Group them into at most 12 lessons, the ones that affect the most packs first. Each lesson is one concrete change, with the area it belongs to, how many packs it affects and a short example.`,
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
      <div class="card kpi k-a"><div class="l">Checker's points caught</div><div class="v">${rate == null ? "-" : rate + "%"}</div><div class="s">${t("Caught")} caught · ${t("Partly")} partly · ${t("Missed")} missed of ${pts}</div></div>
      <div class="card kpi k-h"><div class="l">Extra points from the Hub</div><div class="v">${t("ExtraUseful") + t("ExtraNoise")}</div><div class="s">${t("ExtraUseful")} useful · ${t("ExtraNoise")} noise</div></div>
      <div class="card kpi k-s"><div class="l">Estimated cost</div><div class="v sm">${usd(cost)}</div><div class="s">${runs.length ? usd(cost / runs.length) + " a pack · " : ""}${pages} pages, ${blanks} blank skipped</div></div>
    </div>
    <div class="card" style="margin-top:14px"><h3>Lessons</h3>
      ${TRIAL.lessons ? `${TRIAL.lessons.summary ? `<p>${esc(TRIAL.lessons.summary)}</p>` : ""}<ul class="chk">${TRIAL.lessons.lessons.map(l => `<li class="w"><span class="tag">${esc(l.area || "")}</span><span><b>${esc(l.lesson)}</b>${l.packs ? ` <span class="note">(${l.packs} pack${l.packs === 1 ? "" : "s"})</span>` : ""}${l.example ? `<div class="docref">${esc(l.example)}</div>` : ""}</span></li>`).join("")}</ul>
        <p class="note">From ${TRIAL.lessons.packs} pack(s), ${esc(TRIAL.lessons.at)}.</p>` : `<p class="note">When some packs have been compared, this groups what was missed and what was noise into the changes worth making.</p>`}
      <div class="revbar"><button class="btn ${TRIAL.lessons ? "" : "primary"}" id="trLessons" ${done.length && !TRIAL.lessonsBusy && readOn() ? "" : "disabled"}>${TRIAL.lessonsBusy ? "Summarising… (up to 30 seconds)" : TRIAL.lessons ? "Summarise again" : "Summarise the lessons"}</button>
        ${TRIAL.lessons ? `<button class="btn" id="trLessonsCopy">Copy the lessons</button>` : ""}
        ${runs.length ? `<button class="btn" id="trCsv">Export CSV</button>` : ""}</div>
    </div>
    <div class="tablewrap" style="margin-top:14px"><table><thead><tr><th>Pack</th><th>Agency</th><th>Action</th><th>Pages</th><th>Checker's points</th><th>Caught</th><th>Partly</th><th>Missed</th><th>Extra useful</th><th>Extra noise</th><th>Cost</th><th>Status</th><th>Run</th></tr></thead>
    <tbody>${runs.map(r => `<tr data-trial="${esc(r.id || r.FileKey)}" style="cursor:pointer"><td><b>${esc(r.Title)}</b></td><td>${esc(r.Agency)}</td><td>${esc(r.ActionType)}</td><td class="mono">${num(r.Pages)}${num(r.BlankPages) ? ` <span class="note">(${num(r.BlankPages)} blank)</span>` : ""}</td>
      <td class="mono">${r.RunStatus === "Done" ? num(r.CheckerPoints) : ""}</td><td class="mono">${r.RunStatus === "Done" ? num(r.Caught) : ""}</td><td class="mono">${r.RunStatus === "Done" ? num(r.Partly) : ""}</td><td class="mono">${r.RunStatus === "Done" ? num(r.Missed) : ""}</td>
      <td class="mono">${r.RunStatus === "Done" ? num(r.ExtraUseful) : ""}</td><td class="mono">${r.RunStatus === "Done" ? num(r.ExtraNoise) : ""}</td><td class="mono">${usd(r.CostUsd)}</td><td>${pill2(r.RunStatus)}</td><td class="mono">${esc(r.RunOn)}</td></tr>
      ${TRIAL.open === (r.id || r.FileKey) ? `<tr><td colspan="13">${trialDetail(r)}</td></tr>` : ""}`).join("") || `<tr><td colspan="13" class="empty">No packs run yet.</td></tr>`}</tbody></table></div>
    <p class="count">${runs.length} pack(s) · click a pack for the details</p>`;
}
function trialDetail(r){
  const c = parse(r.Comparison) || {}, rv = parse(r.ReviewFindings) || { findings:[] }, fb = parse(r.FeedbackRead) || {}, fx = c.facts || {};
  const cls = { Caught:"n", Partly:"w", Missed:"e", Useful:"n", Noise:"e", Unsure:"w" };
  return `<div style="padding:6px 4px">
    ${r.ErrorText ? `<div class="banner err">${esc(r.ErrorText)}</div>` : ""}
    ${c.summary ? `<p><b>${esc(c.summary)}</b></p>` : ""}
    <div class="grid two">
      <div><h3>The checker's points</h3><ul class="chk">${(c.checkerPoints || []).map(x => `<li class="${cls[x.hub] || "w"}"><span class="tag">${esc(x.hub)}</span><span>${esc(x.point)}${x.hubPoint ? ` <span class="note">(Hub point ${x.hubPoint})</span>` : ""}${x.lesson ? `<div class="docref">Lesson: ${esc(x.lesson)}</div>` : ""}</span></li>`).join("") || `<li><span class="note">${r.RunStatus === "Done" ? "The Feedback Sheet raises nothing beyond the actions done." : "Not compared."}</span></li>`}</ul>
        ${(fb.issues || []).length || (fb.notes || []).length ? `<p class="note" style="margin-top:8px">Feedback Sheet${r.FeedbackPages ? ` (page ${esc(r.FeedbackPages)})` : ""} - issues: ${esc((fb.issues || []).join("; ") || "none")} · notes: ${esc((fb.notes || []).join("; ") || "none")}</p>` : ""}</div>
      <div><h3>The Hub's review</h3>${rv.summary ? `<p class="note">${esc(rv.summary)}</p>` : ""}<ul class="chk">${rv.findings.map((f, i) => { const ex = (c.hubExtras || []).find(x => x.hubPoint === i + 1), hit = (c.checkerPoints || []).some(x => x.hubPoint === i + 1 && x.hub !== "Missed");
          return `<li class="${ex ? cls[ex.verdict] : hit ? "n" : "w"}"><span class="tag">${i + 1} · ${ex ? esc(ex.verdict) : hit ? "matched" : esc(f.severity)}</span><span>${esc(f.point)}${f.documents ? `<div class="docref">${esc(f.documents)}</div>` : ""}${ex?.why ? `<div class="docref">${esc(ex.why)}</div>` : ""}</span></li>`; }).join("") || `<li><span class="note">No points raised.</span></li>`}</ul></div>
    </div>
    ${Object.keys(fx).length ? `<p class="note" style="margin-top:8px">Facts - agency: ${esc(fx.agency || "-")} · action: ${esc(fx.actionType || "-")} · effective pay: ${esc(fx.effectivePay || "-")} · officers: checker ${fx.officersChecker ?? "-"}, Hub ${fx.officersHub ?? "-"}${fx.note ? ` · ${esc(fx.note)}` : ""}</p>` : ""}
    ${(c.lessons || []).length ? `<p class="note">Lessons: ${esc(c.lessons.join(" · "))}</p>` : ""}
    <details class="rn"><summary>Pages</summary><p class="note" style="white-space:pre-line">${esc(r.PageTypes || "")}</p></details></div>`;
}
function bindTrial(){
  const pick = e => { TRIAL.files = [...e.target.files].filter(f => /\.pdf$/i.test(f.name)).sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name)); render(); };
  $("#trFiles")?.addEventListener("change", pick); $("#trDir")?.addEventListener("change", pick);
  $("#trBlank")?.addEventListener("change", e => TRIAL.skipBlank = e.target.checked);
  $("#trRerun")?.addEventListener("change", e => { TRIAL.rerun = e.target.checked; render(); });
  $("#trLimit")?.addEventListener("change", e => TRIAL.limit = Math.max(1, num(e.target.value) || 10));
  $("#trGo")?.addEventListener("click", trialStart);
  $("#trStop")?.addEventListener("click", () => { TRIAL.stop = true; render(); });
  $("#trLessons")?.addEventListener("click", trialLessons);
  $("#trLessonsCopy")?.addEventListener("click", e => copyText(`Trial run lessons (${TRIAL.lessons.packs} packs, ${TRIAL.lessons.at})\n${TRIAL.lessons.summary}\n\n${TRIAL.lessons.lessons.map((l, i) => `${i + 1}. [${l.area}] ${l.lesson}${l.packs ? ` (${l.packs} packs)` : ""}${l.example ? `\n   e.g. ${l.example}` : ""}`).join("\n")}`, e.target));
  $("#trCsv")?.addEventListener("click", () => csv(`${BRAND.SHORT}-trial-runs-${TODAY}.csv`, TRIAL.runs.map(r => { const c = parse(r.Comparison) || {};
    return { ...r, Missed_points:(c.checkerPoints || []).filter(x => x.hub !== "Caught").map(x => `${x.hub}: ${x.point}`).join(" | "), Lessons:(c.lessons || []).join(" | ") }; }),
    [["Title","Pack"],["Agency","Agency"],["PspoRef","PSPO Ref"],["ActionType","Action"],["Pages","Pages"],["BlankPages","Blank pages"],["CheckerPoints","Checker's points"],["Caught","Caught"],["Partly","Partly"],["Missed","Missed"],["ExtraUseful","Extra useful"],["ExtraNoise","Extra noise"],["CostUsd","Cost US$"],["RunStatus","Status"],["RunOn","Run on"],["Missed_points","Not caught"],["Lessons","Lessons"],["ErrorText","Error"]]));
  const m = $("#main"), prev = m.onclick;   // bindView sets #main's click on every render; add the pack rows to it
  m.onclick = e => { const tr = e.target.closest("tr[data-trial]"); if (!tr) return prev?.(e); TRIAL.open = TRIAL.open === tr.dataset.trial ? null : tr.dataset.trial; render(); };
}
