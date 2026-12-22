import {build} from "esbuild";
import {join} from "node:path";
await build({
  stdin: { resolveDir: process.cwd(), contents: `
    import {parseData} from "../../../src/schedule/parse.ts";
    import {weekState,newAnchor} from "../../../src/schedule/weeks.ts";
    import {resolveDay} from "../../../src/schedule/rules.ts";
    globalThis.validateSchedule = input => {
      const {settings,anchor,parseOnly,termOnly,today,terms} = JSON.parse(input);
      const parsed = parseData(settings.dataJson);
      if (parsed.error || parseOnly) return parsed.error;
      const now = today ? new Date(today+"T12:00:00") : new Date();
      const base = anchor?.currentWeek === settings.currentWeek && Number.isInteger(anchor.monday)
        ? anchor : newAnchor(now,settings.currentWeek);
      const semester = weekState(now,settings,base);
      if (semester.kind === "invalid") return semester.message;
      if (termOnly) return JSON.stringify(semester);
      for(const rule of parsed.data.exceptions){
        const date = new Date(rule.date+"T12:00:00");
        // A published timetable can span several terms. Resolve each dated
        // patch with the term governing that date, including a parity reset.
        const term = terms?.find(t => t.firstMonday <= rule.date && rule.date <= t.end);
        const effective = term ? {...settings,firstWeekStart:term.firstMonday,lastWeek:term.weeks} : settings;
        const day = resolveDay(parsed.data,date,weekState(date,effective,base).parity);
        if(day.error) return rule.date+" · "+day.error;
      }
      return "";
    };
    globalThis.sampleSchedule = JSON.stringify(parseData("").data);
  `},
  bundle:true, platform:"neutral", target:"es2020", outfile:join(process.argv[2],"schedule-model.js")
});
