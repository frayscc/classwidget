import assert from "node:assert/strict";
import test from "node:test";
import {validateCountdown} from "./countdown-model.mjs";
import {countdown} from "../../src/countdown/model.ts";
import {countdownProgress} from "../../src/countdown/progress.ts";

const event = {id:"exam",eventName:"期末考试",enabled:true,targetDate:"2028-02-29",targetTime:"",startDate:""};

test("published countdowns reject invalid or unset values instead of using local defaults", () => {
  assert.equal(validateCountdown(event),null);
  assert.ok(validateCountdown({...event,eventName:" 期末考试"}));
  for (const patch of [
    {eventName:"  "}, {eventName:"春季\n考试"}, {eventName:"考".repeat(81)},
    {targetDate:""}, {targetDate:"2027-02-29"}, {targetTime:"24:00"}, {targetTime:"8:00"},
    {targetTime:null}, {startDate:null}, {startDate:"2028-02-30"}, {startDate:"2028-03-01"}
  ]) {
    assert.ok(validateCountdown({...event,...patch}),JSON.stringify(patch));
  }
  assert.equal(validateCountdown({...event,eventName:"试".repeat(80)}), null);
});

test("natural-day and timed countdowns use the widget's exact end boundaries", () => {
  const date = event.targetDate;
  assert.equal(countdown(new Date(2028,1,28,23,59),date).value,"1");
  assert.equal(countdown(new Date(2028,1,29,23,59),date).kind,"today");
  assert.equal(countdown(new Date(2028,2,1,0,0),date).kind,"ended");
  assert.equal(countdown(new Date(2028,1,29,8,59,59),date,"09:00").kind,"today");
  assert.equal(countdown(new Date(2028,1,29,9,0),date,"09:00").kind,"ended");
  assert.equal(validateCountdown({...event,targetDate:"2025-03-15"}),null);
});

test("progress requires an explicit positive interval, including a same-day timed event", () => {
  const date = event.targetDate;
  const now = new Date(2028,1,29,6,0);
  assert.equal(countdownProgress(now,"",date,"12:00").progress, undefined);
  assert.ok(validateCountdown({...event,startDate:date,targetTime:"00:00"}));
  assert.equal(validateCountdown({...event,startDate:date,targetTime:"12:00"}),null);
  assert.equal(countdownProgress(now,date,date,"12:00").progress,0.5);
});
