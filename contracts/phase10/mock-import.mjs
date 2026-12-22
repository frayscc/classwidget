import {randomUUID} from "node:crypto";
import {calendarIssue, planIssue, findTerm} from "./rules.mjs";
import {digest} from "./campus.mjs";

const id = randomUUID;
export function createImportHandlers({stages,now,utc,dayAt,fail,rule,missing,versionConflict,currentMutation,displayBump,activateTerm,invalidateLeave,stageMs,verifyMs,activeBinding,isOnline}) {
  const matches=(guard,c)=>Object.entries(guard).every(([key,value])=>c.revisions[key]===value);
  function lookup(key,c,binding) {
    const stage=stages.get(key);
    if (!stage || stage.classId!==c.classId || (binding && binding.bindingId!==stage.bindingId)) missing();
    if (stage.expires<=now() || !activeBinding(stage.bindingId)) {
      stages.delete(key);
      fail(410,"IMPORT_EXPIRED","STAGE_UNAVAILABLE");
    }
    return stage;
  }
  function view(s) {
    const {importId,sourceDigest,sourceVersion,bindingId,expires,package:pkg}=s;
    return {importId,sourceDigest,sourceVersion,bindingId,expiresAt:utc(expires),package:pkg};
  }
  function metadata(s) {
    const {package:discarded,...details}=view(s);
    return details;
  }
  return {
    listImports:({c})=>({imports:[...stages.values()].filter(s=>s.classId===c.classId &&
      s.expires>now() && activeBinding(s.bindingId)).map(metadata)}),
    stageImport:({c,binding,body})=>{
      const {sourceDigest,sourceVersion,package:pkg}=body;
      if (sourceDigest!==digest({sourceVersion,package:pkg})) rule("SOURCE_DIGEST_MISMATCH");
      const importId=id();
      const stage={classId:c.classId,bindingId:binding.bindingId,importId,sourceDigest,
        sourceVersion,package:pkg,expires:now()+stageMs};
      stages.set(importId,stage);
      return metadata(stage);
    },
    getImport:({params,c})=>view(lookup(params.importId,c)),
    cancelImport:({params,c,body})=>{
      lookup(params.importId,c);
      stages.delete(params.importId);
      return {operationId:body.operationId};
    },
    previewImport:({c,body})=>{
      if (!matches(body.guard,c)) versionConflict(c);
      const stage=lookup(body.importId,c);
      const pkg=stage.package;
      const issues=[];
      const issue=(path,code)=>issues.push({path,code,message:code});
      const categories=new Set(body.categories);
      if (!categories.size || categories.size!==body.categories.length) issue("categories","INVALID_CATEGORIES");
      for (const kind of categories) {
        if (!Object.hasOwn(pkg,kind==="roster"?"students":kind==="calendar"?"terms":kind)) issue(kind,"SOURCE_CATEGORY_MISSING");
      }
      if (categories.has("calendar") && c.terms.length) issue("calendar","TARGET_CALENDAR_EXISTS");
      if (categories.has("plan") && c.versions.length) issue("plan","TARGET_PLAN_EXISTS");
      if (categories.has("balances") && (Object.keys(c.balances).length || c.records.some(e=>e.type==="confirm"))) {
        issue("balances","TARGET_BALANCE_EXISTS");
      }
      const roster=structuredClone(c.students);
      const links=new Map();
      const source=new Map((pkg.students ?? []).map(s=>[s.sourceStudentId,s]));
      if ((pkg.students?.length ?? 0)!==source.size) issue("mapping","DUPLICATE_SOURCE");
      for (const mapping of body.mapping) {
        const from=mapping.sourceStudentId;
        if (links.has(from)) { issue("mapping","DUPLICATE_MAPPING"); continue; }
        if (mapping.kind==="new") {
          const row=source.get(from);
          if (!row || !categories.has("roster")) { issue("mapping/"+from,"SOURCE_STUDENT_MISSING"); continue; }
          if (roster.some(s=>s.active && s.number===row.number)) { issue("mapping/"+from,"NUMBER_REQUIRES_MAPPING"); continue; }
          const studentId=id();
          roster.push({studentId,number:row.number,name:row.name,active:true});
          links.set(from,studentId);
        } else {
          if (!roster.some(s=>s.studentId===mapping.studentId && s.active)) issue("mapping/"+from,"TARGET_STUDENT_MISSING");
          if (pkg.students && !source.has(from)) issue("mapping/"+from,"SOURCE_STUDENT_MISSING");
          links.set(from,mapping.studentId);
        }
      }
      if (categories.has("roster")) for (const from of source.keys()) {
        if (!links.has(from)) issue("mapping/"+from,"MAPPING_REQUIRED");
      }
      if (new Set(links.values()).size!==links.size) issue("mapping","DUPLICATE_TARGET");
      function use(from) {
        if (!links.get(from)) issue("mapping/"+from,"MAPPING_REQUIRED");
        return links.get(from) ?? from;
      }
      const terms=categories.has("calendar") && pkg.terms ? pkg.terms : c.terms;
      const calendarError=calendarIssue(terms);
      if (calendarError) issue("calendar",calendarError);
      const plan=categories.has("plan") && pkg.plan ? structuredClone(pkg.plan) : null;
      if (plan) {
        for (const group of plan.groups) {
          for (const member of group.members) member.studentId=use(member.studentId);
          if (group.leadership.captainId) group.leadership.captainId=use(group.leadership.captainId);
        }
        for (const entry of plan.unassignedAreas ?? []) entry.studentId=use(entry.studentId);
        const planError=planIssue(plan,roster,terms);
        if (planError) issue("plan",planError);
        if (!findTerm(terms,dayAt())) issue("calendar","CURRENT_TERM_REQUIRED_BY_MOCK");
      }
      const balances={};
      if (categories.has("balances")) for (const entry of pkg.balances ?? []) {
        const studentId=use(entry.sourceStudentId);
        if (Object.hasOwn(balances,studentId)) issue("balances","DUPLICATE_BALANCE");
        balances[studentId]=entry.count;
      }
      const rotationNext={};
      if (categories.has("rotationNext")) for (const row of pkg.rotationNext ?? []) {
        const studentId=use(row.sourceStudentId);
        if (rotationNext[row.groupId] || !plan?.groups.some(g=>g.groupId===row.groupId &&
          g.leadership.policy==="rotate" && g.members.some(m=>m.studentId===studentId))) {
          issue("rotationNext","INVALID_ROTATION_SEED");
        }
        rotationNext[row.groupId]=studentId;
      }
      if (plan?.groups.some(g=>g.leadership.policy==="rotate" && g.members.length && !rotationNext[g.groupId])) {
        issue("rotationNext","ROTATION_SEED_REQUIRED");
      }
      const previewId=id();
      stage.preview={previewId,verificationId:id(),guard:structuredClone(body.guard),canCommit:!issues.length,
        roster,terms,plan,categories,balances,rotationNext,verifiedUntil:0};
      return {operationId:body.operationId,importId:stage.importId,previewId,sourceDigest:stage.sourceDigest,
        guard:body.guard,issues,mapping:body.mapping,canCommit:!issues.length};
    },
    getImportVerification:({c,binding,params})=>{
      const stage=lookup(params.importId,c,binding);
      if (!stage.preview?.canCommit) missing();
      return {verificationId:stage.preview.verificationId,sourceDigest:stage.sourceDigest,expiresAt:utc(stage.expires)};
    },
    verifyImport:({c,binding,params,body})=>{
      const stage=lookup(params.importId,c,binding);
      const p=stage.preview;
      if (!p?.canCommit || p.verificationId!==body.verificationId ||
          stage.sourceDigest!==body.sourceDigest || stage.sourceVersion!==body.sourceVersion) {
        if (p) { p.canCommit=false; p.verifiedUntil=0; }
        fail(409,"IMPORT_SOURCE_CHANGED","REFRESH_LOCAL_PREVIEW");
      }
      p.verifiedUntil=now()+verifyMs;
      return {operationId:body.operationId};
    },
    commitImport:({c,params,body,session})=>{
      const stage=lookup(params.importId,c);
      const p=stage.preview;
      if (!p?.canCommit || p.previewId!==body.previewId) fail(409,"IMPORT_CONFLICT","REVIEW_IMPORT_PREVIEW");
      if (stage.sourceDigest!==body.sourceDigest || p.verifiedUntil<=now() || !isOnline(activeBinding(stage.bindingId))) fail(409,"IMPORT_SOURCE_CHANGED","SOURCE_NOT_VERIFIED");
      if (!matches(body.guard,c) || !matches(p.guard,c)) versionConflict(c);
      if (p.categories.has("roster")) { c.students=p.roster; c.revisions.rosterRevision++; invalidateLeave(c,"INCOMPLETE_MAPPING"); }
      if (p.categories.has("calendar")) { c.terms=p.terms; c.revisions.calendarRevision++; }
      activateTerm(c,dayAt());
      if (p.plan) {
        c.versions.push({effectiveFrom:dayAt(),plan:p.plan,publishedAt:utc(),
          publishedBy:{kind:"teacher",teacherId:session.teacher.teacherId}});
        c.revisions.planRevision++;
      }
      if (p.categories.has("balances")) {
        c.balances=p.balances;
        c.periodBalances.set(c.periodId,c.balances);
        c.revisions.counterRevision++;
      }
      c.rotationNext=p.rotationNext;
      c.historyFrom=dayAt();
      stages.delete(params.importId);
      displayBump(c);
      return currentMutation(c,body);
    }
  };
}
