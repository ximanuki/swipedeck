import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { contrastRatio } from "../../src/shared/color-engine";
import { appearanceFrom, cloneAppearance, readableInk } from "../../src/client/theme-editor";
import { SFX_CUES } from "../../src/client/fx";
import { defaultTimbre, recorded, themeCues, timbres } from "../../src/client/sound-bank";
import { chimes } from "../../src/client/score";
import { DeckState } from "../../src/client/state";
import { buildSandboxDeck, SANDBOX_BOTS } from "../../src/server/sandbox-deck";
import { UndoQueue } from "../../src/client/undo";
import { surfaces } from "../../src/client/surfaces";
import { variationsFor } from "../../src/client/variants";
import { flightTiming } from "../../src/client/choreography";
import { HOLD_MS } from "../../src/shared/answer";

describe("Theme studio", () => {
  test("named editions have readable foreground, background, panel and active detail",()=>{
    const ids=new Set<string>();
    for (const s of surfaces) {
      expect(ids.has(s.id)).toBe(false);
      ids.add(s.id);
      expect(timbres).toContain(defaultTimbre(s.id));
      const options=variationsFor(s.id);
      expect(new Set(options.map(v=>v.name)).size).toBe(options.length);
      for(const v of options) {
        for(const paper of [v.bg,v.light,v.paper]) expect(contrastRatio(v.ink,paper)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(v.accent,v.paper)).toBeGreaterThanOrEqual(4.5);
        for(const bg of [v.cta,v.selection]) expect(contrastRatio(readableInk(bg),bg)).toBeGreaterThanOrEqual(4.5);
      }
      for(const [k,name] of Object.entries(themeCues(s.id))) {
        expect(SFX_CUES as readonly string[]).toContain(k);
        expect([...timbres,"off"]).toContain(name);
      }
    }
  });

  test("Night has its own full family of sounds with a soft rising reply", () => {
    expect(defaultTimbre("night")).toBe("nocturne");
    expect(themeCues("night")).toEqual({});
    expect(defaultTimbre("halo")).toBe("phase");
    for (const cue of SFX_CUES) {
      const night = readFileSync("public/foley/nocturne-" + cue + ".wav");
      const phase = readFileSync("public/foley/phase-" + cue + ".wav");
      expect(night.equals(phase)).toBe(false);
    }
    const first = chimes("nocturne", 2)[0]!;
    expect(first.hz).toBeCloseTo(370, 0);
    expect(first.level).toBeLessThan(chimes("phase", 2)[0]!.level);
    expect(chimes("nocturne", 4)).toHaveLength(3);
    expect(chimes("nocturne", 24)[1]!.level).toBeLessThan(chimes("nocturne", 2)[1]!.level);
  });

  test("named banks use their own instruments for the action and the response",()=>{
    const waves = new Set<string>();
    const attacks = new Set<string>();
    for (const bank of recorded) {
      const response = chimes(bank,2)[0]!;
      expect(response.attack).toBeGreaterThan(0);
      expect(response.partials?.[0]).toBe(1);
      waves.add(JSON.stringify(response.partials));
      const data = readFileSync("public/foley/"+bank+"-slam.wav");
      attacks.add(data.subarray(44,44+4800).toString("base64"));
    }
    expect(waves.size).toEqual(recorded.length);
    expect(attacks.size).toEqual(recorded.length);
    expect(chimes("original",2)[0]?.partials).toBeUndefined();
    for (const {id} of surfaces) expect(Object.values(themeCues(id))).not.toContain("original");
  });

  test("retired sounds, arbitrary CSS, malformed images and unsupported settings are ignored",()=>{
    for (const sound of ["glass","air","wood","__proto__","not-a-bank"]) {
      const a=appearanceFrom({sound,sounds:{slam:sound,tick:"off",bad:"keys"},heading:"constructor",bg:"url(https://example.test)",
        x:301,y:-4,amount:Number.NaN,photo:new Blob(["not a photo"],{type:"image/svg+xml"}),level:300});
      expect(a).toEqual({sounds:{tick:"off"},x:100,y:0,amount:52,level:100});
    }
  });

  test("cloneAppearance deep-isolates nested sounds cue overrides without recreating photo blobs", () => {
    const photo = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
    const saved = appearanceFrom({
      bg: "#112233",
      heading: "round",
      sound: "pearl",
      sounds: { undo: "off", sheet: "relay" },
      level: 64,
      haptics: false,
      photo,
    });
    const draft = cloneAppearance(saved);
    expect(draft).toEqual(saved);
    expect(draft).not.toBe(saved);
    expect(draft.sounds).not.toBe(saved.sounds);
    expect(draft.photo).toBe(saved.photo);

    // Mutating draft (including nested cue overrides) must never leak into saved.
    draft.bg = "#445566";
    draft.heading = "mono";
    draft.level = 12;
    draft.sounds!.undo = "pearl";
    draft.sounds!.slam = "off";
    expect(saved.bg).toBe("#112233");
    expect(saved.heading).toBe("round");
    expect(saved.level).toBe(64);
    expect(saved.sounds).toEqual({ undo: "off", sheet: "relay" });
  });

  test("every recorded action is lossless, offline-capable and below full scale",()=>{
    const sw=readFileSync("public/sw.js","utf8");
    const assets=new Set(readdirSync("public/foley").filter(n=>!n.startsWith(".")));
    for (const bank of recorded) {
      for (const cue of SFX_CUES) {
        const name=bank+"-"+cue+".wav";
        expect(assets.delete(name)).toBe(true);
        const data=readFileSync("public/foley/"+name);
        expect(data.toString("ascii",0,4)).toBe("RIFF");
        expect(data.toString("ascii",8,12)).toBe("WAVE");
        expect(data.readUInt16LE(20)).toBe(1);
        expect(data.readUInt16LE(22)).toBe(2);
        expect(data.readUInt32LE(24)).toBe(48000);
        expect(data.readUInt16LE(34)).toBe(16);
        const start=data.indexOf("data",36)+8;
        expect(data.readInt16LE(start)).toBe(0);
        expect(data.readInt16LE(data.length-2)).toBe(0);
        const duration=(data.length-start)/192;
        if(cue==="hold-loop")expect(duration).toBeGreaterThanOrEqual(HOLD_MS+25);
        if(cue==="tick")expect(duration).toBeLessThan(90);
        let peak=0;
        for(let n=start;n<data.length;n+=2)peak=Math.max(peak,Math.abs(data.readInt16LE(n)));
        expect(peak).toBeGreaterThan(180);
        expect(peak).toBeLessThan(23500);
        expect(sw).toContain("/foley/"+name+"?v=");
      }
    }
    expect(assets.size).toBe(0);
  });

  test("the outgoing curve starts at finger velocity and cannot turn a release backwards",()=>{
    expect(flightTiming(220,0,340)).toEqual(flightTiming(220,-1,340));
    const fast=flightTiming(220,2,500);
    const match=fast.ease.match(/bezier\((.+)\)/)![1]!.split(",").map(Number);
    expect(fast.duration).toBeLessThan(220);
    expect((match[1]! / match[0]!) * 500/fast.duration).toBeCloseTo(2,2);
    expect(flightTiming(165,20,1).duration).toBeGreaterThanOrEqual(124);
    expect(flightTiming(170,Infinity,0).ease).not.toContain("NaN");
  });
});

describe("Delivery feedback",()=>{
  test("undo rewinds the musical phrase even when restoring a non-latest answer",()=>{
    const deck = new DeckState();
    deck.load(buildSandboxDeck(),SANDBOX_BOTS,"sandbox");
    const a=deck.take("decide","right")!;
    deck.take("decide","left");
    deck.take("decide","right");
    const target=chimes("pearl",deck.combo);
    deck.restore(a);
    expect(deck.combo).toBe(2);
    expect(chimes("pearl",deck.combo)[0]!.hz).toBeLessThan(target[0]!.hz);
    deck.take("decide","right");
    expect(chimes("pearl",deck.combo)).toEqual(target);
  });
  test("celebration waits for the last verified delivery and never fires on an undo or a partial failure",async()=>{
    let count=0;
    const queue=new UndoQueue<string>({
      delayMs:99000,deliver:async task=>{
        if(task==="unknown")return "verifying";
        if(task==="rejected")throw new Error("refused");
      },onDelivered:()=>count++,
    });
    const check=queue.schedule("unknown");queue.schedule("ok");
    await queue.flushAll();expect(count).toBe(0);
    queue.settle(check,"sent");queue.settle(check,"sent");expect(count).toBe(1);
    queue.schedule("ok");queue.undo();expect(count).toBe(1);
    queue.schedule("rejected");queue.schedule("ok");await queue.flushAll();expect(count).toBe(1);
    queue.schedule("ok");await queue.flush();expect(count).toBe(2);
  });
});
