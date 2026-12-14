import {build} from "esbuild";
import {join} from "node:path";
await build({
  stdin: { resolveDir: process.cwd(), contents: `
    import {parseData} from "../../../schedule/src/parse.ts";
    import {weekState,newAnchor} from "../../../schedule/src/weeks.ts";
    import {resolveDay} from "../../../schedule/src/rules.ts";
    globalThis.validateSchedule = input => {
      const {settings,anchor,parseOnly,termOnly,today} = JSON.parse(input);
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
        const day = resolveDay(parsed.data,date,weekState(date,settings,base).parity);
        if(day.error) return rule.date+" · "+day.error;
      }
      return "";
    };
    globalThis.sampleSchedule = JSON.stringify(parseData("").data);
  `},
  bundle:true, platform:"neutral", target:"es2020", outfile:join(process.argv[2],"schedule-model.js")
});
