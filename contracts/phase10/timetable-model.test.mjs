import assert from "node:assert/strict";
import test from "node:test";
import {sampleData} from "../../src/schedule/defaults.ts";
import {resolveDay} from "../../src/schedule/rules.ts";
import {addDays, sourceDay} from "./rules.mjs";
import {projectTimetable, validateTimetable, validateTimetableVersion} from "./timetable-model.mjs";

const term = {
  firstMonday:"2026-08-31", weeks:20,
  exceptions:[
    {date:"2026-09-07", type:"cancel"},
    {date:"2026-09-12", type:"makeup", sourceWeekday:1, sourceParity:"odd"},
    {date:"2026-12-19", type:"makeup", sourceWeekday:1, sourceParity:"even"}
  ]
};
const at = date => new Date(date + "T12:00:00");

test("an entire term agrees with duty for regular days, weekends and makeups", () => {
  const projected = projectTimetable(sampleData, [term]);
  assert.equal(validateTimetable(sampleData,[term]), null);
  for (let i=0; i<140; i++) {
    const date = addDays(term.firstMonday,i);
    const source = sourceDay(term,date);
    const {lessons,error} = resolveDay(projected, at(date), Math.floor(i/7)%2 ? "even" : "odd");
    assert.equal(error,"",date);
    assert.deepEqual(lessons,source ? sampleData[source.parity][source.weekday] : [],date);
  }
  assert.deepEqual(sampleData.exceptions,[]);
});

test("single-day edits follow the makeup source, do not rewrite duty and yield to all-day closure", () => {
  const data = structuredClone(sampleData);
  const date = "2026-12-19";
  const before = structuredClone(term);
  data.exceptions = [
    {date, patches:[{id:"1", subject:"实验课"}, {id:"2",remove:true}]},
    {date:"2026-09-07", patches:[{...data.even[1][0],subject:"停课前的安排"}]}
  ];
  assert.equal(validateTimetable(data,[term]),null);
  const projection = projectTimetable(data,[term]);
  const result = resolveDay(projection,at(date),"even");
  assert.deepEqual(result.lessons,[{...data.even[1][0],subject:"实验课"}, ...data.even[1].slice(2)]);
  assert.deepEqual(resolveDay(projection,at("2026-09-07"),"even").lessons,[]);
  assert.equal(data.exceptions[1].patches[0].subject,"停课前的安排");
  assert.deepEqual(term,before);
});

test("reject invalid patches after calendar changes and retain independent snapshots", () => {
  const data = structuredClone(sampleData);
  data.exceptions = [{date:"2026-12-19",patches:[{id:"1",subject:"科学"}]}];
  assert.equal(validateTimetable(data,[term]),null);
  assert.match(validateTimetable(data,[{...term,exceptions:[]}]),/2026-12-19/);
  assert.match(validateTimetable(data,[{...term,weeks:1,exceptions:[]}]),/学期内/);
  assert.equal(validateTimetableVersion(data),null);
  assert.match(validateTimetable(data,[]),/学期/);
  data.exceptions[0].patches[0].end="09:00";
  assert.match(validateTimetable(data,[term]),/重叠/);
  data.exceptions = [{date:"2026-12-19",holiday:true}];
  assert.match(validateTimetableVersion(data),/教学日历/);
  data.exceptions = [];
  data.odd[6] = [];
  assert.match(validateTimetableVersion(data),/周末/);
});

test("projection must fit the legacy 730-day limit after merging calendar exceptions", () => {
  const terms = Array.from({length:2}, (_,i) => {
    const firstMonday = addDays(term.firstMonday,i*420);
    const exceptions = Array.from({length:366},(_,day) => ({type:"cancel",date:addDays(firstMonday,day)}));
    return {firstMonday, weeks:60, exceptions};
  });
  assert.match(validateTimetable(sampleData,terms),/730/);
});
