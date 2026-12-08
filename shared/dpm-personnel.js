/* =====================================================================
   PERSONNEL ACTIONS (Phase 2) - packs of hires, terminations, transfers, higher duties,
   contract renewals, promotions ... processed in Ascender by the PS Payroll Office.

   A batch of kind "Personnel action" has one line per officer action (DPM_PersonnelActions),
   the PSPO slip's details on the batch, its own reading and review (from dpm-trial.js:
   paSchema, paCrossChecks, PA_REVIEW_INSTRUCTIONS), and prints DPM's white PSPO
   Feedback Sheet as its cover. The three sign-offs (Team Leader, Manager HRMIS, Director
   PSPO) stay on paper.
   Loaded before index.html's own script; uses its helpers at run time.
   IDs only - this repo is public: no payroll data, names or file numbers in this file.
   ===================================================================== */
const PA_KIND = "Personnel action";
const isPA = b => !!b && b.BatchKind === PA_KIND;
const PA_L_FIELDS = ["FileNo","OfficerName","Designation","ActionType","EffectiveDate","EffectivePay","Reason","RowStatus","ActionTaken","Remarks","SourcePages"];
const PA_B_FIELDS = ["PspoRef","Division","ActionType","EffectivePay","Deadline","CompletedOn","FeedbackNotes","CrossChecks"];
const PA_ACTIONS = ["New hire","Termination - deceased","Termination - abscondment","Termination - resignation","Transfer","Higher duties","Allowance","Contract renewal","Contract - initial","Promotion","Reinstatement","Recategorisation","Leave"];
const blankPaLine = () => Object.fromEntries(PA_L_FIELDS.map(k => [k, ""]));
const paLinesOf = ref => (S.pactions || []).filter(l => l.BatchRef === ref).sort((a, b) => num(a.LineNo) - num(b.LineNo));
const paLineUsed = l => PA_L_FIELDS.some(k => String(l[k] ?? "").trim()) || !!l.id;
const isPaLine = l => l && ("OfficerName" in l || "FileNo" in l);
const PA_FORM = [["AgencyName","Agency","agency",1],["PspoRef","PSPO Ref","text",0,"e.g. PSPOJAN001"],["Division","Division / Branch","text",0,"e.g. HRA&CA - Momase Region"],
  ["ActionType","Type of transaction","text",1,"e.g. Termination - deceased"],["EffectivePay","Effective pay","text",0,"21/2026"],["ReceivedDate","Date received","date",1],
  ["Deadline","Deadline (PSPO slip)","date"],["CompletedOn","Completion date","date"]];
const PA_LABEL = k => (PA_FORM.find(x => x[0] === k) || [k, k])[1];

/* ---------------- the form ---------------- */
function paLineRow(l, i, bad){
  const A = k => l._auto?.has(k) ? "auto" : "";
  const t = (k, w, list) => `<input class="${A(k)}" data-l="${i}" data-k="${k}" value="${esc(l[k])}" ${list ? `list="${list}"` : ""} style="min-width:${w}px">`;
  return `<tr class="${bad ? "bad" : ""}" data-row="${i}"><td class="rn">${i + 1}</td><td>${t("FileNo", 100)}</td><td>${t("OfficerName", 180)}</td><td>${t("Designation", 140)}</td>
    <td>${t("ActionType", 150, "dlPaAct")}</td><td><input class="${A("EffectiveDate")}" type="date" data-l="${i}" data-k="EffectiveDate" value="${esc(l.EffectiveDate)}"></td><td>${t("EffectivePay", 80)}</td>
    <td>${t("Reason", 150)}</td><td>${t("RowStatus", 110)}</td><td>${t("ActionTaken", 220)}</td><td>${t("Remarks", 140)}</td><td class="mono note">${esc(l.SourcePages || "")}</td>
    <td><button class="x" data-del="${i}" title="Remove line">×</button></td></tr>`;
}
// Sections 1-3 of the batch form for a personnel-action pack (checks, review, documents and history follow as usual)
function paSectionsHtml(can, badLines){
  const b = ed.b, cross = lines(b.CrossChecks);
  const fld = f => field(f).replace(`data-f="ActionType"`, `data-f="ActionType" list="dlPaAct"`);
  return `<div class="sec s-ctl"><h3>1 · Pack - PSPO slip and authorising documents</h3>
      <div class="fg">${field(["BatchKind","Batch kind","kind"])}<p class="note w2" style="align-self:end;margin:0">Personnel actions keyed in Ascender - hires, terminations, transfers, higher duties, contracts, promotions. The Feedback Sheet is printed as its cover.</p></div>
      <div class="fg" style="margin-top:12px">${PA_FORM.map(fld).join("")}</div></div>
    <div class="sec s-lines"><h3>2 · Officers - one line per officer action</h3>
      <div class="tablewrap" style="box-shadow:none"><table class="lines"><thead><tr><th>#</th><th>File No</th><th>Officer</th><th>Designation</th><th>Action</th><th>Effective date</th><th>Effective pay</th><th>Reason</th><th>Status (as written)</th><th>Action taken by DPM</th><th>Remarks</th><th>Pages</th><th></th></tr></thead>
      <tbody id="lnBody">${ed.lines.map((l, i) => paLineRow(l, i, badLines.has(i))).join("")}</tbody>
      <tfoot><tr><td colspan="13">${ed.lines.filter(paLineUsed).length} officer action(s)</td></tr></tfoot></table></div>
      ${can ? `<div style="margin-top:10px"><button class="btn" id="addLn">+ Add line</button> <span class="note"><b>Action taken by DPM</b> is what was done in Ascender - it goes in the Feedback Sheet's <i>Actions Taken</i> table.</span></div>` : ""}
      ${cross.length ? `<details class="rn" style="margin-top:10px"><summary>The Hub's cross-checks from the scan</summary><p class="note" style="white-space:pre-line">${esc(cross.join("\n"))}</p></details>` : ""}</div>
    <div class="sec s-sum"><h3>3 · Notes for the Feedback Sheet</h3><div class="fg">
      <label class="fld w3"><span>Notes (one per line) - printed under <i>Notes</i></span><textarea data-f="FeedbackNotes">${esc(b.FeedbackNotes)}</textarea></label>
      <label class="fld w3"><span>Batch notes (not printed)</span><textarea data-f="BatchNotes">${esc(b.BatchNotes)}</textarea></label></div></div>
    <datalist id="dlPaAct">${PA_ACTIONS.map(a => `<option value="${esc(a)}">`).join("")}</datalist>`;
}

/* ---------------- checks ---------------- */
function paCheckBatch(b, ls){
  const out = [], E = (rule, msg, line) => out.push({ sev:"e", rule, msg, line }), W = (rule, msg, line) => out.push({ sev:"w", rule, msg, line });
  if (!String(b.AgencyName || "").trim()) E("Agency", "Enter the agency.");
  else if (!matchAgency(b.AgencyName)) W("Agency", `"${b.AgencyName}" isn't in the Agencies list - check the spelling or add it.`);
  if (!b.ReceivedDate) E("Date received", "Enter the date DPM received the pack.");
  const used = ls.map((l, i) => ({ l, i })).filter(x => paLineUsed(x.l));
  if (!used.length) E("Officers", "Enter at least one officer.");
  if (!String(b.ActionType || "").trim() && used.some(x => !String(x.l.ActionType || "").trim())) E("Type of transaction", "Enter the type of transaction - for the pack, or on every officer's line.");
  used.forEach(({ l, i }) => {
    const who = l.OfficerName || `line ${i + 1}`;
    if (!String(l.OfficerName || "").trim()) E("Officer", `Line ${i + 1}: enter the officer's name.`, i);
    if (!String(l.FileNo || "").trim()) W("File No", `${who}: no file number - confirm it in Ascender before keying.`, i);
    else if (!/^[\d\s\-\/]+$/.test(String(l.FileNo).trim())) W("File No", `${who}: "${l.FileNo}" has letters - a file number is digits only (is it a position or ID number?).`, i);
    if (DECLINED.test(`${l.RowStatus || ""} ${l.Reason || ""}`)) W("Not to be actioned", `${who} is marked "${l.RowStatus || l.Reason}" - don't key unless that's confirmed.`, i);
  });
  // the same officer twice for the same action
  const seen = new Map();
  used.forEach(({ l, i }) => {
    const k = `${digitsOf(l.FileNo).replace(/^0+/, "") || nameWords(l.OfficerName).sort().join(" ")}|${actionKind(l.ActionType || b.ActionType)}`; if (k.startsWith("|")) return;
    if (seen.has(k)) W("Repeated officer", `${l.OfficerName || l.FileNo} is on lines ${seen.get(k) + 1} and ${i + 1} for the same action.`, i); else seen.set(k, i);
  });
  if (!String(b.EffectivePay || "").trim() && !used.some(x => String(x.l.EffectivePay || "").trim())) W("Effective pay", "No effective pay stated - confirm which pay it is keyed in.");
  if (b.Deadline && !b.CompletedOn && b.Deadline < TODAY) W("Deadline", `Past the PSPO slip's deadline of ${fmtDate(b.Deadline)}.`);
  // the Hub's cross-checks from the scan: each flagged finding with its detail lines
  let cur = null;
  lines(b.CrossChecks).forEach(x => {
    if (/^- /.test(x)){ if (cur) cur.msg += (cur.n++ ? "; " : ": ") + x.slice(2); return; }
    cur = null;
    if (/<-|DIFFER|INTEGRITY|NO AUTHORISING|OFFLINE PAYMENT|SPELLED|span \d{4}/.test(x)){ cur = { sev:"w", rule:"Cross-check", msg:x.replace(/\s*\(\d+\):?$/, "").replace(/\s+<- /, " - "), n:0 }; out.push(cur); }
  });
  out.forEach(c => delete c.n);
  return out;
}

/* ---------------- saving the lines ---------------- */
async function savePaLines(b, fields, errs){
  const st = b.BatchStatus;
  for (let i = 0; i < ed.lines.length; i++){
    const l = ed.lines[i], le = errs.filter(c => c.line === i);
    const lf = { Title:`${b.Title}-${pad(i + 1, 2)}`, BatchRef:b.Title, AgencyName:b.AgencyName, LineNo:i + 1, ...clean(l, PA_L_FIELDS),
      LineStatus: st === "Rejected" || st === "Returned to agency" ? "Rejected" : st === "Accepted" ? "OK" : le.length ? "Query" : "Pending", ValidationFlags: le.map(c => c.msg).join("\n") };
    const r = DEMO ? { id: l.id || "pa" + Date.now() + i } : await saveListItem(L.pactions, l.id, lf);
    l.id = l.id || r.id; Object.assign(l, lf);
    S.pactions = S.pactions || [];
    const copy = { ...l }; delete copy._auto; delete copy._edited; delete copy._fromPage;
    const k = S.pactions.findIndex(x => String(x.id) === String(l.id)); if (k >= 0) S.pactions[k] = copy; else S.pactions.push(copy);
  }
  for (const g of ed.removed){ if (!DEMO) await deleteListItem(L.pactions, g.id); S.pactions = (S.pactions || []).filter(x => String(x.id) !== String(g.id)); }
  ed.removed = [];
}
const sizeText = () => isPA(ed.b) ? `${ed.lines.filter(paLineUsed).length} officer action(s)` : `${ed.lines.length} line(s), ${kina(sumOf(ed.lines, "Gross"))} gross`;
const sizeTextNet = () => isPA(ed.b) ? `${ed.lines.filter(paLineUsed).length} officer action(s)` : `${ed.lines.length} line(s), ${kina(sumOf(ed.lines, "Net"))} net`;

// Changing the batch kind swaps the line columns - only while the lines are still empty
function paKindChanged(prevKind){
  const want = isPA(ed.b), have = ed.lines.some(isPaLine);
  if (want === have && ed.lines.length) return true;
  const filled = ed.lines.some(l => isPaLine(l) ? paLineUsed(l) : L_FIELDS.some(k => l[k] !== "" && l[k] != null && !(k === "PinkFormMatched" && l[k] === "No")) || l.id);
  if (filled){ ed.b.BatchKind = prevKind; tell(`Remove the ${want ? "payment" : "officer"} lines first - a ${want ? "personnel-action pack" : "payment batch"} has different columns.`, { title:"Batch kind" }); return false; }
  ed.lines = [blankLine()]; return true;
}

/* ---------------- reading a personnel-action scan ---------------- */
async function paReadForEditor(p){
  let f = await callReader(p, false, paHow());
  const turn = [90, 180, 270].includes(f.upright) ? f.upright : 0;
  if (turn && !p.reTurned){ p.rot = (p.rot + turn) % 360; p.turned = p.reTurned = true; f = await callReader(p, false, paHow()); ed.scan.notes.push(`Page ${p.n}: scanned ${turn === 180 ? "upside down" : "sideways"} - turned and read again`); }
  return f;
}
function applyPaRead(p, f){
  const notes = [], P = `Page ${p.n}`, t = PA_TYPES.includes(f.documentType) ? f.documentType : "Other Supporting Document";
  p.type = t; p.paRead = f;
  if (t === "Feedback Sheet"){ notes.push(`${P}: a Feedback Sheet from an earlier check - not used`); return notes; }
  if (t === "Blank or back of page") return notes;
  const d = f.doc || {};
  const setB = (k, v) => {
    if (v == null || String(v).trim() === "") return;
    const cur = ed.b[k];
    const src = ed.src ||= {};
    if (cur == null || String(cur).trim() === "" || ed.defaults?.has(k)){ ed.defaults?.delete(k); ed.b[k] = v; ed.auto.add(k); src[k] = p.n; return; }
    if (same(cur, v)) src[k] ??= p.n;
    if (!same(cur, v)) notes.push(`${P}: ${PA_LABEL(k)} on the page is "${v}", the form has "${cur}" - kept the form's value`);
  };
  const ag = cleanAgency(d.agency);
  if (ag && !isDpmItself(ag)){ const a = matchAgency(ag); setB("AgencyName", a ? a.Title : ag); if (!a) notes.push(`${P}: agency "${ag}" isn't in the Agencies list`); }
  const ref = String(d.reference || "").replace(/\s/g, ""); if (/^PSPO/i.test(ref)) setB("PspoRef", ref.toUpperCase());
  const AUTHD = ["PSPO Assessment Slip","Action Minute","Secretary's Letter"];
  if (AUTHD.includes(t) && d.actionType) setB("ActionType", String(d.actionType).trim().slice(0, 80));
  const pay = payOf(d.effectivePay); if (pay && AUTHD.includes(t)) setB("EffectivePay", pay.replace(/^pay /, ""));
  if (t === "PSPO Assessment Slip"){ setB("Deadline", isoOf(d.deadline)); }
  // officers: one line each, matched by file number or a near-match of the name
  (d.officers || []).forEach(o => {
    const fileOk = digitsOf(o.fileNo) ? String(o.fileNo).trim() : "";
    if (!o.name && !fileOk) return;
    if (o.fileNo && !fileOk) notes.push(`${P}: "${o.fileNo}" for ${o.name || "an officer"} isn't a file number (letters in it) - left out`);
    let l = ed.lines.find(x => isPaLine(x) && ((fileOk && fileSame(x.FileNo, fileOk)) || (x.OfficerName && o.name && nameNear(x.OfficerName, o.name))));
    if (!l){ l = ed.lines.find(x => isPaLine(x) && !paLineUsed(x)); if (!l){ l = blankPaLine(); ed.lines.push(l); } l._fromPage = p.n; }
    l._auto = l._auto || new Set();
    const put = (k, v) => { if (v == null || String(v).trim() === "") return; if (!String(l[k] ?? "").trim()){ l[k] = String(v).trim(); l._auto.add(k); }
      else if (k === "FileNo" && !fileSame(l[k], v)) notes.push(`${P}: file number for ${l.OfficerName || o.name} is ${v} here but ${l[k]} on the form - check it`); };
    put("FileNo", fileOk); put("OfficerName", o.name); put("Designation", o.designation); put("ActionType", o.action || (AUTHD.includes(t) ? d.actionType : ""));
    put("EffectiveDate", isoOf(o.effectiveDate)); put("Reason", o.reason); put("RowStatus", o.status);
    const pg = new Set(String(l.SourcePages || "").split(/[ ,]+/).filter(Boolean)); pg.add("p" + p.n); l.SourcePages = [...pg].join(" ");
  });
  return notes;
}
// After reading: a closer second look where an officer's file number or name differs, then keep the cross-checks
async function paAfterRead(){
  const sc = ed.scan, pagesOf = () => sc.pages.filter(p => p.paRead && !["Feedback Sheet","Blank or back of page"].includes(p.type)).map(p => ({ n:p.n, type:p.type, read:p.paRead, src:p }));
  let cross = paCrossChecks(pagesOf());
  const again = pagesOf().filter(x => cross.doubt.includes(x.n)).slice(0, 6);
  if (again.length && readOn()){
    sc.busyText = `Reading ${again.length} page(s) again, more closely (file numbers or names differ)…`; keepScroll(render);
    for (const x of again){
      try { const f = await callReader(x.src, true, paHow()); if (f?.doc){ x.src.paRead = f; keepRead(x.src, f);
        (f.doc.officers || []).forEach(o => { const fn = digitsOf(o.fileNo) ? String(o.fileNo).trim() : ""; if (!fn || !o.name) return;
          const l = ed.lines.find(y => isPaLine(y) && y.OfficerName && nameNear(y.OfficerName, o.name));
          if (l && l._auto?.has("FileNo") && !l._edited && !fileSame(l.FileNo, fn)){ sc.notes.push(`Page ${x.n}: a closer reading gives ${l.OfficerName}'s file number as ${fn}, not ${l.FileNo} - changed; check it`); l.FileNo = fn; } }); } }
      catch(e){ sc.notes.push(`Page ${x.n}: the second look didn't run (${e.message})`); }
    }
    cross = paCrossChecks(pagesOf());
    cross.lines.unshift(`(${again.length} page(s) read a second time, more closely: ${pgList(again.map(x => x.n))}. The differences below remain after that.)`);
  }
  ed.b.CrossChecks = cross.lines.join("\n");
}

/* ---------------- the review ---------------- */
function paBatchReviewText(){
  const b = ed.b, rd = readDataOf(b);
  let pages = rd.map(x => ({ n:x.page, type:x.type, read:x.read })).filter(p => !["Feedback Sheet","Blank or back of page"].includes(p.type));
  const used = ed.lines.filter(paLineUsed);
  // nothing read from a scan: the review works from what was entered
  if (!pages.length) pages = [{ n:0, type:"Officer List", read:{ doc:{ agency:b.AgencyName, reference:b.PspoRef, actionType:b.ActionType, effectivePay:b.EffectivePay,
    officers:used.map(l => ({ fileNo:l.FileNo, name:l.OfficerName, designation:l.Designation, action:l.ActionType, effectiveDate:l.EffectiveDate, reason:l.Reason, status:l.RowStatus })) } } }];
  const cross = paCrossChecks(pages);
  const P = [`WHAT HAS BEEN ENTERED IN THE HUB (today is ${TODAY})`];
  [["AgencyName","Agency"],["PspoRef","PSPO Ref"],["Division","Division"],["ActionType","Type of transaction"],["EffectivePay","Effective pay"],["ReceivedDate","Received by DPM"],["Deadline","Deadline"]]
    .forEach(([k, lab]) => { if (String(b[k] ?? "").trim()) P.push(`${lab}: ${b[k]}`); });
  const ag = matchAgency(b.AgencyName); if (ag && lines(ag.Aliases).length) P.push(`The agency is also known as: ${lines(ag.Aliases).filter(x => !/batch/i.test(x)).join("; ")} - the same agency, not a mismatch`);
  P.push(`Officers entered (${used.length}):`, ...used.map((l, i) => `${i + 1}. ${[l.FileNo, l.OfficerName, l.Designation, l.ActionType, l.EffectiveDate && `effective ${l.EffectiveDate}`, l.EffectivePay && `pay ${l.EffectivePay}`, l.Reason, l.RowStatus].filter(Boolean).join(" | ")}`));
  const dis = dismissedOf(b);
  if (dis.length) P.push("", "ALREADY LOOKED AT BY THE CHECKER AND DISMISSED - do not raise these again, or the same point in other words", ...dis.map(d => `- ${d.text} (reason: ${d.reason})`));
  P.push("", paReviewText(b.Title || "new pack", pages, cross));
  return P.join("\n");
}

/* ---------------- the Feedback Sheet (cover) ---------------- */
async function printFeedbackSheet(){
  const b = ed.b; if (!b.Title) return tell("Save the batch first - the Feedback Sheet carries its Batch Ref.", { title:"Feedback Sheet" });
  let qr = "";
  try { const q = (await loadQr())(0, "M"); q.addData(batchLink(b)); q.make(); qr = q.createSvgTag({ cellSize:3, margin:0 }); } catch {}
  const all = checkBatch(b, ed.lines, ed.docs), errs = all.filter(c => c.sev === "e");
  const r = reviewData(), fs = activeFindings(), issues = [...errs.map(c => `${c.rule} - ${c.msg}`), ...fs.filter(f => f.severity !== "Note").map(f => f.point + (f.documents ? ` (${f.documents})` : ""))];
  const notes = [...lines(b.FeedbackNotes), ...fs.filter(f => f.severity === "Note").map(f => f.point), ...((r?.confirm || []).map(c => `To confirm: ${c}`))];
  const used = ed.lines.filter(paLineUsed);
  const row = (k, v) => `<tr><th>${esc(k)}</th><td>${v ? esc(v) : "&nbsp;"}</td></tr>`;
  const act = l => l.ActionTaken || [l.ActionType || b.ActionType, (l.EffectivePay || b.EffectivePay) && `effective pay ${l.EffectivePay || b.EffectivePay}`, l.EffectiveDate && `from ${fmtDate(l.EffectiveDate)}`].filter(Boolean).join(", ");
  const list = (xs, empty) => xs.length ? `<ol class="fbl">${xs.map(x => `<li>${esc(x)}</li>`).join("")}</ol>` : `<p class="none">${esc(empty)}</p>`;
  const html = `<div class="cv fb">
    <div class="cvhead"><img src="shared/dpm-crest.png" alt=""><div><div class="org">${esc(setting("OrganisationName", BRAND.ORGANISATION))}</div><div class="org">Public Service Payroll Office</div><h1>FEEDBACK SHEET</h1>
      <div class="ref">${esc(b.Title)}</div><div class="st">${esc([b.BatchStatus || "Draft", b.PspoRef].filter(Boolean).join(" · "))}</div></div>
      <div class="codes"><div class="bc">${code128Svg(b.Title)}<div>${esc(b.Title)}</div></div>${qr ? `<div class="qr">${qr}<div>Open in the Hub</div></div>` : ""}</div></div>
    <div class="cvcols"><table class="kv">${row("Division / Branch", b.Division)}${row("Agency", b.AgencyName)}${row("Type of Transaction", b.ActionType)}${row("PSPO Ref", b.PspoRef)}</table>
      <table class="kv">${row("Date Rec'd", b.ReceivedDate && fmtDate(b.ReceivedDate))}${row("Deadline", b.Deadline && fmtDate(b.Deadline))}${row("Completion Date", b.CompletedOn && fmtDate(b.CompletedOn))}${row("Effective pay", b.EffectivePay)}</table></div>
    <h2>Brief Description of Actions Taken (${used.length})</h2>
    <table class="ct"><thead><tr><th>No</th><th>Name</th><th>File # / Agency</th><th>Actions</th></tr></thead><tbody>
      ${used.map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.OfficerName)}${l.Designation ? `<br><span class="note">${esc(l.Designation)}</span>` : ""}</td><td>${esc(l.FileNo || "")}${b.AgencyName ? `<br><span class="note">${esc(b.AgencyName)}</span>` : ""}</td><td>${esc(act(l))}${l.Remarks ? `<br><i>${esc(l.Remarks)}</i>` : ""}</td></tr>`).join("") || `<tr><td></td><td colspan="3" class="none">No officers entered.</td></tr>`}</tbody></table>
    <h2>Issues</h2>${list(issues, r ? "None." : "None entered - the pack hasn't been reviewed.")}
    <h2>Notes</h2>${list(notes, "None.")}
    <div class="sign fbsign">
      <div><b>Actioned &amp; Submitted by</b><span></span><br>Team Leader<br>Date<span class="d"></span></div>
      <div><b>Quality Checks carried out by</b><span></span><br>Manager HRMIS<br>Date<span class="d"></span></div>
      <div><b>Noted &amp; cleared by</b><span></span><br>Director PSPO<br>Date<span class="d"></span><div class="stamp">stamp</div></div></div>
    <div class="foot">Printed ${esc(TODAY)} ${esc(hhmm(new Date()))} by ${esc(me.name)} · ${esc(BRAND.APP_NAME)} · Scan the barcode into the Batches search box to open this pack.</div></div>`;
  let box = $("#printCover"); if (!box){ box = document.createElement("div"); box.id = "printCover"; document.body.appendChild(box); }
  box.innerHTML = html; document.body.classList.add("printcover");
  const done = () => { window.removeEventListener("afterprint", done); document.body.classList.remove("printcover"); box.innerHTML = ""; };
  window.addEventListener("afterprint", done);
  await new Promise(ok => setTimeout(ok, 150)); window.print();
  if (b.id) logEvent(b.Title, "Feedback Sheet printed", `${used.length} officer action(s), ${issues.length} issue(s), ${notes.length} note(s)`);
}
