import { processSMCStream } from "@/lib/smc/pipeline";
import { closedUpTo } from "@/lib/smc/backtest";
import { MATRIX_A, MATRIX_B, MATRIX_C } from "@/lib/smc/matrix";
import { CONFLUENCE_THRESHOLD } from "@/lib/smc/confluence";
import type { Candle } from "@/lib/smc/types";

const TF_MS: any = { M1:60000, M5:300000, M15:900000, "1H":3600000, "4H":14400000, "1D":86400000 };
const MEXC: any = { M1:"1m", M5:"5m", M15:"15m", "1H":"60m", "4H":"4h", "1D":"1d" };
async function fetchMexcRaw(symbol: string, tf: string, limit: number): Promise<Candle[]> {
  const byTs = new Map<number, Candle>(); const span = TF_MS[tf]*500; let endTime: number|undefined;
  for (let p=0;p<8 && byTs.size<limit;p++){
    const params = new URLSearchParams({symbol, interval: MEXC[tf], limit:"500"});
    if (endTime!=null){params.set("startTime",String(endTime-span));params.set("endTime",String(endTime));}
    const r = await fetch(`https://api.mexc.com/api/v3/klines?${params}`); if(!r.ok) break;
    const rows = await r.json() as any[][]; if(!rows.length) break;
    for(const x of rows) byTs.set(Number(x[0]),{ts:Number(x[0]),open:+x[1],high:+x[2],low:+x[3],close:+x[4],volume:+x[5]});
    const oldest = Math.min(...rows.map(x=>Number(x[0]))); if(endTime!=null&&oldest>=endTime) break; endTime=oldest-1;
  }
  return [...byTs.values()].sort((a,b)=>a.ts-b.ts).slice(-limit);
}

import fs from "fs";
async function fetchMexc(symbol:string,tf:string,limit:number){const f=`/tmp/diag/${symbol}-${tf}-${limit}.json`;
 if(fs.existsSync(f)) return JSON.parse(fs.readFileSync(f,"utf8"));
 const d=await fetchMexcRaw(symbol,tf,limit); fs.writeFileSync(f,JSON.stringify(d)); return d;}
const matrices: any = { A: MATRIX_A, B: MATRIX_B, C: MATRIX_C };
const symbols = ["BTCUSDT","ETHUSDT","SOLUSDT","XRPUSDT","BNBUSDT","DOGEUSDT","ADAUSDT","LINKUSDT"];
const rows: any[] = [];

for (const sym of symbols) for (const mk of ["A","B","C"]) {
  const m = matrices[mk];
  const ltf = closedUpTo(await fetchMexc(sym, m.ltf, 2000), Date.now())!;
  const mtf = await fetchMexc(sym, m.mtf, 1000);
  const htf = await fetchMexc(sym, m.htf, 500);
  const crossLtf = m.ltf==="M15" ? await fetchMexc(sym,"M5",1500) : undefined;
  const crossHtf = m.ltf==="M15" ? await fetchMexc(sym,"4H",500) : undefined;
  const window=200, fillWindow=30, holdWindow=60;
  const seen = new Set<string>(); let busy=-1;
  for(let i=window;i<ltf.length-5;i++){
    if(i<=busy) continue;
    const slice = ltf.slice(i-window,i); const cutoff = slice.at(-1)!.ts;
    const cl = m.ltf==="M15"?closedUpTo(crossLtf,cutoff):undefined;
    const res = processSMCStream({symbol:sym,matrix:m,mode:"strict" as any,ltfCandles:slice,
      mtfCandles:closedUpTo(mtf,cutoff),htfCandles:closedUpTo(htf,cutoff),
      crossHierarchy: cl&&cl.length>=60?{matrix:MATRIX_B,ltfCandles:cl,mtfCandles:closedUpTo(mtf,cutoff),htfCandles:closedUpTo(crossHtf,cutoff)}:undefined,
      requirePoiReach:false});
    if(res.confluence.total<CONFLUENCE_THRESHOLD) continue;
    const entry=res.entryConservative, sl=res.stopLoss, tp=res.tp2, tp1=res.tp1;
    const key=`${res.direction}|${res.poi.ob.ts}|${res.poi.ob.high.toPrecision(6)}`;
    if(seen.has(key)) continue; seen.add(key);
    const risk=Math.abs(entry-sl); if(!(risk>0)||!isFinite(tp)) continue;
    const dir=res.direction;
    if(dir==="LONG"? sl>=entry||tp<=entry : sl<=entry||tp>=entry) continue;
    let fill=-1;
    for(let j=i;j<Math.min(i+fillWindow,ltf.length);j++){const c=ltf[j];
      if(c.low<=entry&&c.high>=entry){fill=j;break;}
      if(dir==="LONG"?c.low<=sl:c.high>=sl) break;
      if(dir==="LONG"?c.high>=tp:c.low<=tp) break;}
    if(fill<0) continue;
    let reason="TIMEOUT", exit=ltf[Math.min(fill+holdWindow,ltf.length)-1].close, ei=fill, tp1T=false;
    const lastIdx=Math.min(fill+holdWindow,ltf.length)-1;
    for(let j=fill;j<=lastIdx;j++){const c=ltf[j];ei=j;
      const t1=dir==="LONG"?c.high>=tp1:c.low<=tp1;
      const s=dir==="LONG"?c.low<=sl:c.high>=sl;
      const t2=dir==="LONG"?c.high>=tp:c.low<=tp;
      if(s){if(t1)tp1T=true;reason="SL";exit=sl;break;}
      if(t1){tp1T=true; if(m.ltf==="M1"||m.ltf==="M15"){reason="TP1";exit=tp1;break;}}
      if(t2){reason="TP2";exit=tp;break;}}
    const r=(dir==="LONG"?exit-entry:entry-exit)/risk;
    rows.push({sym,mk,dir,reason,r,tp1T,
      counterTrend:res.counterTrendAllowed, override:!!(res as any).hierarchyOverride?.active,
      biasTf:res.biasTimeframe, htfBias:res.htfBias, aligned:res.htfBias===dir,
      unswept:res.unsweptPools, fibZone:res.fibZone, kz:res.killzone.name,
      rr:+(Math.abs(tp-entry)/risk).toFixed(2), score:res.confluence.total,
      poiLabel:res.poi.label, atrR:+(risk/(res.atr14||1)).toFixed(2)});
    busy=ei;
  }
}
console.log("TOTAL",rows.length);
function group(key:string){const g:any={};for(const r of rows){const k=String((r as any)[key]);g[k]??={n:0,w:0,sumR:0};g[k].n++;if(r.r>0)g[k].w++;g[k].sumR+=r.r;}
 console.log("--",key);for(const [k,v] of Object.entries<any>(g))console.log(`  ${k}: n=${v.n} win%=${(100*v.w/v.n).toFixed(0)} avgR=${(v.sumR/v.n).toFixed(2)}`);}
rows.forEach((r:any)=>{r.slAfterTp1 = r.reason==="SL"&&r.tp1T?"SL_after_TP1":r.reason;});
["mk","reason","slAfterTp1","dir","counterTrend","override","aligned","fibZone","kz"].forEach(group);
const t1=rows.filter((r:any)=>r.tp1T).length; console.log("tp1 touched",t1,"of",rows.length);
console.log("hypothetical: exit at TP1 always ->", (rows.reduce((a:number,r:any)=>a+(r.tp1T? (Math.abs(0)+ (r.rr*0.6)) : r.r),0)/rows.length).toFixed(2), "avgR, win%", (100*rows.filter((r:any)=>r.tp1T).length/rows.length).toFixed(0));
const be=rows.map((r:any)=> r.tp1T ? (r.reason==="SL"?0:r.r) : r.r); console.log("hypothetical: BE stop after TP1 ->", (be.reduce((a:number,b:number)=>a+b,0)/be.length).toFixed(2),"avgR, loss trades", be.filter((x:number)=>x<0).length);
const bucket=(x:number,b:number[])=>b.find(v=>x<v)??999;
const g:any={};for(const r of rows){const k=String(bucket(r.rr,[1,1.5,2,3,5]));g[k]??={n:0,w:0,s:0};g[k].n++;if(r.r>0)g[k].w++;g[k].s+=r.r;}
console.log("-- rr bucket"); for(const[k,v] of Object.entries<any>(g))console.log(`  <${k}: n=${v.n} win%=${(100*v.w/v.n).toFixed(0)} avgR=${(v.s/v.n).toFixed(2)}`);
const ga:any={};for(const r of rows){const k=String(bucket(r.atrR,[1,2,3,4,6]));ga[k]??={n:0,w:0,s:0};ga[k].n++;if(r.r>0)ga[k].w++;ga[k].s+=r.r;}
console.log("-- risk/ATR bucket"); for(const[k,v] of Object.entries<any>(ga))console.log(`  <${k}: n=${v.n} win%=${(100*v.w/v.n).toFixed(0)} avgR=${(v.s/v.n).toFixed(2)}`);
const gu:any={};for(const r of rows){const k=r.unswept>0?"unswept>0":"clear";gu[k]??={n:0,w:0,s:0};gu[k].n++;if(r.r>0)gu[k].w++;gu[k].s+=r.r;}
console.log("-- unswept"); for(const[k,v] of Object.entries<any>(gu))console.log(`  ${k}: n=${v.n} win%=${(100*v.w/v.n).toFixed(0)} avgR=${(v.s/v.n).toFixed(2)}`);
