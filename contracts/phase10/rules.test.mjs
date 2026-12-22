import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {addDays,assign,compareStudents,leader} from "./rules.mjs";

const read = file => JSON.parse(readFileSync(new URL("./fixtures/"+file+".json",import.meta.url)));
const {classes,plans}=read("campus");
const {students,terms}=classes[0];
const cases=read("rule-cases");

test("49 fictional students; 100 teaching days yield the seven exact rotation counts",()=>{
  assert.equal(students.length,49);
  const counts=Array(7).fill(0);
  for (let date=cases.baseline.start;date<=cases.baseline.end;date=addDays(date,1)) {
    const {group}=assign(plans.continuous,terms,date);
    if (group) counts[Number(group.groupId.slice(1))-1]++;
  }
  assert.deepEqual(counts,cases.baseline.distribution);
  assert.equal(counts.reduce((a,b)=>a+b,0),cases.baseline.schoolDays);
});

test("Saturday makeup, cancellation, override priority and cross-term restart",()=>{
  const special=[{...terms[0],exceptions:cases.exceptions}];
  const {makeup}=cases;
  assert.equal(assign(plans.weekly,special,makeup.date).group.groupId,makeup.weekly);
  assert.equal(assign(plans.alternating,special,makeup.date).group.groupId,makeup.alternating);
  const plan={...plans.continuous,rotation:{...plans.continuous.rotation,startDate:makeup.continuous.anchor}};
  const check = (date,override) => assign(plan,special,date,override);
  assert.equal(check("2026-12-18").state,"rest");
  assert.equal(check(makeup.date).group.groupId,makeup.continuous.expected);
  assert.equal(check(makeup.date,{kind:"group",groupId:"g7"}).group.groupId,"g7");
  assert.equal(check(makeup.continuous.followingDate).group.groupId,makeup.continuous.following);
  assert.equal(check(cases.betweenTerms.date).state,cases.betweenTerms.state);
  const next={...plan,rotation:{...plan.rotation,startDate:cases.nextTerm.firstMonday}};
  const nextTerm={...terms[0],termId:"term-next",firstMonday:cases.nextTerm.firstMonday};
  assert.equal(assign(next,[...terms,nextTerm],cases.nextTerm.date).group.groupId,cases.nextTerm.expected);
});

test("fixed waiting state, forced flexible least, surnames, leading zeros and final stable ID",()=>{
  const choose=(ids,policy,balances={},mode="fixed")=>leader({groupId:"g",members:ids.map(studentId=>({studentId})),
    leadership:{policy}},mode,students,[],balances,"p","2026-12-16");
  for (const pair of [cases.sameSurname,cases.multiPronunciation]) {
    assert.equal(choose(pair.students.toReversed(),"least"),pair.expected);
  }
  assert.equal(choose(["a-01","a-07"],"fixed"),null);
  assert.equal(choose(["a-01","a-07"],"fixed",{"a-01":1},"flexible"),"a-07");
  const rows=cases.leadingZero.numbers.map(number=>({studentId:number,number,name:"李明"})).reverse();
  assert.deepEqual(rows.sort(compareStudents).map(r=>r.number),cases.leadingZero.expected);
  assert(compareStudents({...rows[0],studentId:"a"},{...rows[0],studentId:"b"})<0);
});

test("substitute credits actual, rotate retries planned then advances after confirmation",()=>{
  const sample=cases.substitute;
  const group={...plans.weekly.groups[0],leadership:{policy:"rotate"}};
  const event=(date,actual,substitute)=>({date,type:"confirm",reversedBy:null,
    fact:{periodId:"old",policy:"rotate",group:{groupId:group.groupId},planned:{studentId:sample.planned},
      actual:{studentId:actual},substitute}});
  const facts=[event(sample.first,sample.actual,true)];
  assert.equal(leader(group,"fixed",students,facts,{},"old",sample.repeat),sample.planned);
  facts.push(event(sample.repeat,sample.planned,false));
  assert.equal(leader(group,"fixed",students,facts,{},"new",sample.advance),sample.actual);
  facts[1].reversedBy="reversal";
  assert.equal(leader(group,"fixed",students,facts,{},"new",sample.advance),sample.planned);
});

test("A1 compound surnames, polyphonic names and mixed student numbers use stable ordering",()=>{
  const pair=cases.compoundVsPolyphonic;
  const compared=students.filter(s=>pair.students.includes(s.studentId)).toSorted(compareStudents);
  assert.equal(compared[0].studentId,pair.expected);
  const mixed=cases.mixedNumbers;
  const rows=mixed.numbers.map(number=>({studentId:number,number,name:"李虚构"}));
  assert.deepEqual(rows.toSorted(compareStudents).map(s=>s.number),mixed.expected);
});
