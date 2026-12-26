// Real Chromium, isolated demo queue. No credentials, no live bot connections.
import "../isolate-data-dir";
import { chromium, type Page } from "playwright-core";
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { startServer } from "../../src/server/index";
import { timbres } from "../../src/client/sound-bank";

const executablePath = [process.env.SWIPEDECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"), Bun.which("google-chrome"), Bun.which("chrome")].find((p): p is string => !!p && existsSync(p));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
const browser = await chromium.launch({ executablePath, headless:true });
const { app,server } = startServer({ host:"127.0.0.1",port:0,demoMode:true,liveEnabled:false,
  inboxStorePath:null,historyStorePath:null,lexiconPath:null,log:()=>{} });
const base="http://127.0.0.1:"+server.port;
const errors:string[]=[], outside:string[]=[];
const shots = process.env.SWIPEDECK_STUDIO_SHOTS;
async function capture(p:Page,id:string) {
  if (!shots) return;
  await p.waitForTimeout(300);
  await p.screenshot({path:shots+"/"+id+".png"});
}
async function one(width:number,lang:string) {
  const mobile=width<900, height=mobile?852:900;
  const p=await browser.newPage({viewport:{width,height},isMobile:mobile,hasTouch:mobile,locale:lang,serviceWorkers:"block"});
  p.setDefaultTimeout(7000);
  p.on("pageerror", e=>errors.push(e.message));
  p.on("request", req=>{
    if (req.url().startsWith("blob:") || req.url().startsWith("data:")) return;
    if (new URL(req.url()).origin!==base || req.method()!=="GET" || req.url().includes("tester-image"))
      outside.push(req.method()+" "+new URL(req.url()).pathname);
  });
  await p.addInitScript(()=>{
    const marks:number[]=[];
    const read=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...a: Parameters<typeof read>) {
      if (this.buffer) marks.push(Math.round(this.buffer.duration*1000));
      read.apply(this,a);
    };
    Object.assign(window,{ marks });
  });
  const sounds=()=>p.evaluate(()=>(window as Window & {marks?:number[]}).marks??[]);
  const ready=async()=>{await p.waitForSelector("body[data-ready='1'] #card"); await p.evaluate(()=>document.fonts.ready);};
  const click=(s:string)=>p.locator(s).first().click();
  const open=async(section:string)=>{
    await click("#openSettings");
    await click('[data-studio="'+section+'"]');
    await p.waitForSelector('#edit-'+section+':visible');
  };
  const switchTo=async(id:string)=>{
    await click("#showDesign");await click('[data-design-choice="'+id+'"]');
    await p.waitForFunction(i=>document.documentElement.dataset.design===i,id);
  };
  await p.goto(base+"/?theme=mist");
  await ready();
  // Choose from the full original without ever committing.
  await click("#card [data-act=original]");
  const scope=mobile?"#origBody":"#readerBody";
  await p.waitForSelector(scope+" [data-source-choice]");
  assert.equal(await p.locator(scope+" [data-source-choice]").count(),4);
  const choose=(n:number)=>click(scope+' [data-source-choice="'+n+'"]');
  await p.locator(scope+' [data-source-choice="2"]').scrollIntoViewIfNeeded();
  await capture(p,"original-"+width);
  await choose(2);
  assert.equal(await p.getByTestId("opt-up").evaluate(e=>e.classList.contains("is-selected")),true);
  if(mobile){
    await p.waitForSelector("#origBackdrop",{state:"hidden"});
    await click("#card [data-act=original]");
  }
  assert.equal(await p.locator(scope+' [data-source-choice="2"]').getAttribute("aria-pressed"),"true");
  await choose(0);
  await p.waitForSelector("#card [data-confirm-mode=direct-hold]");
  assert.equal(await p.locator("#undoToast").isVisible(),false);
  if(!mobile){
    await p.keyboard.press("3");
    await p.waitForSelector('#readerBody [data-source-choice="2"][aria-pressed=true]');
    await click("#readerClose");
  }
  if (mobile) await click("#openQueue");
  await p.fill("#queueSearch","Planner");await click(".nav-row");
  await p.waitForSelector("#card [data-select=multi]");
  await click("#card [data-act=original]");
  await p.waitForSelector(scope+' [data-mode=multi] button');
  const row = p.locator(scope+' [data-source-choice="0"]');
  const initial=await row.getAttribute("aria-checked");
  await choose(0); assert.equal(await row.getAttribute("aria-checked"),String(initial!=="true"));
  assert.equal(await p.locator("#card .opt.multi").first().getAttribute("aria-checked"),String(initial!=="true"));
  await choose(0); assert.equal(await row.getAttribute("aria-checked"),initial);
  await click(mobile?"#origClose":"#readerClose");
  console.log("✓",width,"source controls mirror single and multi selections, hold still required");
  await open("visual");
  await click("#themeVariations [data-variant-id=Moss]");
  const file=await Bun.file("public/brand/sky.webp").arrayBuffer();
  await p.setInputFiles("#photoInput",{name:"tester-image.webp",mimeType:"image/webp",buffer:Buffer.from(file)});
  await p.waitForSelector("body[data-own-photo]");
  const change=async(selector:string,value:string)=>{
    await p.locator(selector).evaluate((el,v)=>{
      (el as HTMLInputElement).value=v;
      el.dispatchEvent(new Event("input",{bubbles:true}));
    },value);
  };
  await change("[data-position=amount]","69");await change("[data-position=x]","24");
  await change("[data-tint=cta]","#cc8844");
  assert.equal(await p.locator("#currentVariation").textContent(),"Custom");
  await click("#panel-type");await p.selectOption("[data-appearance=heading]","round");
  await p.selectOption("[data-appearance=logo]","terminal");
  await click("#panel-layout");await p.selectOption("[data-appearance=motion]","quiet");
  await click("#panel-sound");
  assert.equal(await p.locator("[data-bank]").count(),timbres.length+1);
  for(const timbre of timbres) {
    const n=(await sounds()).length;
    await click('[data-bank="'+timbre+'"]');
    await p.waitForFunction(count=>(window as Window & {marks?:number[]}).marks!.length>count,n);
  }
  await click('[data-bank="pearl"]');
  await p.waitForTimeout(350);
  await change("#effectLevel","59");
  const pad=p.locator("#testHold");
  await pad.scrollIntoViewIfNeeded();
  const b=(await pad.boundingBox())!;
  await p.mouse.move(b.x+b.width*.5,b.y+b.height*.5);
  const count=(await sounds()).length;
  await p.mouse.down();await p.waitForTimeout(145);await p.mouse.up();await p.waitForTimeout(640);
  assert.deepEqual((await sounds()).slice(count),[720],"early release never confirms");
  await p.mouse.down();await p.waitForTimeout(795);await p.mouse.up();
  assert.deepEqual((await sounds()).slice(count),[720,720,329],"hold completes once");
  await click("#playPair");await p.waitForTimeout(120);
  assert.deepEqual((await sounds()).slice(-2),[720,329],"paired preview shares a clock");
  const nRun = (await sounds()).length;
  await click("#auditionRun");
  await p.waitForFunction(n => (window as Window & {marks?:number[]}).marks!.length === n+6,nRun);
  assert.deepEqual((await sounds()).slice(nRun), Array(6).fill(329));
  await click("#auditionRun");
  assert.equal(await p.getAttribute("#auditionRun","aria-pressed"),"false");
  assert.equal(await p.locator("#undoToast").isVisible(),false);
  await click(".te-by-action summary");
  await p.selectOption('[data-cue=undo]',"off");await p.selectOption('[data-cue=sheet]',"relay");
  await click("#themeSave");
  await p.waitForSelector('#themeStatus[data-state="saved"]:visible');
  assert.equal(await p.locator("#themeEditor").evaluate((e) => (e as HTMLDialogElement).open), true);
  assert.equal(await p.locator("#settingsBackdrop").evaluate((e) => (e as HTMLElement).hidden), false);
  await click("#themeCancel");await p.waitForSelector("#themeEditor",{state:"hidden"});
  await click("#settingsClose");
  await p.reload();await ready();await p.waitForSelector("body[data-own-photo][data-variant=Moss]");
  assert.equal(await p.locator("#showDesign").getAttribute("data-logo"),"terminal");
  assert.equal(await p.locator("body").getAttribute("data-user-motion"),"quiet");
  assert.equal(await p.locator("body").evaluate(e=>e.style.getPropertyValue("--personal-amount")),"0.69");
  assert.equal(await p.locator("body").evaluate(e=>e.style.getPropertyValue("--personal-cta").toLowerCase()),"#cc8844");
  await open("sound");
  assert.equal(await p.inputValue("#effectLevel"),"59");
  assert.equal(await p.inputValue("[data-cue=undo]"),"off");
  assert.equal(await p.inputValue("[data-cue=sheet]"),"relay");
  await click("#themeReset");await click("#themeCancel");
  await click("#settingsClose");await p.waitForSelector("body[data-own-photo]");
  await switchTo("daily");await p.waitForSelector("body:not([data-own-photo])");
  await switchTo("mist");await p.waitForSelector("body[data-own-photo]");
  await open("visual");await click("#themeReset");await click("#themeSave");
  await p.waitForSelector('#themeStatus[data-state="saved"]:visible');
  assert.equal(await p.locator("#themeEditor").evaluate((e) => (e as HTMLDialogElement).open), true);
  await click("#themeCancel");
  await p.waitForSelector("#themeEditor",{state:"hidden"});
  await click("#settingsClose");
  await p.reload();await ready();await open("sound");
  assert.equal(await p.locator("body").getAttribute("data-own-photo"),null);
  assert.equal(await p.inputValue("#effectBank"),"");
  assert.equal(await p.inputValue("#effectLevel"),"74");
  assert.equal(await p.inputValue("[data-cue=undo]"),"");
  assert.equal(app.sandboxLog.length,0);
  console.log("✓",width,"theme-local photo, save, cancel, reset, all sound sets, hold and selective mute");
  await p.close();
}
try{
  await one(393,"ja-JP");await one(1440,"en-US");
  assert.deepEqual(errors,[]);assert.deepEqual(outside,[]);
  console.log("✓ no delivery, upload or outside request");
} finally {await browser.close();server.stop(true);}
