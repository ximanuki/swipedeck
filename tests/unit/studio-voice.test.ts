import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { appearanceFrom } from "../../src/client/theme-editor";
import { defaultVoice, DeliveryVoice, recordings, StudioVoice, TakeRotation, takesFor, type Line } from "../../src/client/studio-voice";
import { surfaces } from "../../src/client/surfaces";

const lines = Object.keys(recordings) as Line[];

describe("Studio voice", () => {
  test("Carbon and On Air play the mix by default while other themes stay silent", () => {
    for (const surface of surfaces) {
      expect(defaultVoice(surface.id), surface.id).toBe(surface.id === "onair" || surface.id === "carbon" ? "mc" : "off");
    }
  });

  test("omitted design stays silent by default", () => {
    expect(defaultVoice()).toBe("off");
  });

  test("retired offair design stays silent by default and is absent from surfaces", () => {
    expect(defaultVoice("offair")).toBe("off");
    expect(surfaces.some(s => String(s.id) === "offair")).toBe(false);
  });

  test("appearanceFrom keeps valid voices, silences retired booth voice, and rejects invalid values", () => {
    expect(appearanceFrom({voice:"off", sound:"pearl"})).toMatchObject({voice:"off",sound:"pearl"});
    expect(appearanceFrom({voice:"booth",level:72})).toMatchObject({voice:"off",level:72});
    for (const voice of ["mc","se","host"] as const) expect(appearanceFrom({voice}).voice).toBe(voice);
    expect(appearanceFrom({voice:"../file"}).voice).toBeUndefined();
  });

  test("the catalogue, local PCM masters and previews match exactly", () => {
    const files = new Set<string>(), content = new Set<bigint>();
    for (const line of lines) {
      expect(takesFor("off",line)).toEqual([]);
      const speech = takesFor("host",line), effects = takesFor("se",line);
      if (["swipe","undo","card"].includes(line)) {
        expect(speech).toHaveLength(5);
        expect(effects).toHaveLength(3);
      }
      expect(speech.every(t => !t.effect && t.file.startsWith("mc-"))).toBe(true);
      expect(effects.every(t => t.effect && t.file.startsWith("se-") && t.en)).toBe(true);
      expect(takesFor("mc",line)).toHaveLength(speech.length + effects.length);
      for (const {file,text,effect} of recordings[line]) {
        expect(text.length).toBeGreaterThan(0);
        expect(file).toMatch(/^(mc|se)-[a-z-]+$/);
        const wav = readFileSync(new URL("../../public/voice/"+file+".wav",import.meta.url));
        expect(wav.subarray(0,4).toString()).toBe("RIFF");
        expect(wav.readUInt16LE(20)).toBe(1);
        expect(wav.readUInt16LE(22)).toBe(1);
        expect(wav.readUInt32LE(24)).toBe(48000);
        expect(wav.readUInt16LE(34)).toBe(16);
        expect(wav.length).toBeGreaterThan(16000);
        if (effect || line === "swipe") expect(wav.length).toBeLessThan(79000);
        files.add(file+".wav"); content.add(Bun.hash.wyhash(wav));
      }
    }
    expect(files.size).toBe(48);
    expect(content.size).toBe(files.size);
    expect(readdirSync(new URL("../../public/voice/",import.meta.url)).filter(s=>s.endsWith(".wav")).sort()).toEqual([...files].sort());
  });

  test("no repeats, even at the refill. Mixed takes never go more than two lines without a sound prop", () => {
    let seed=17;
    const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    for (const rng of [() => 0, () => .99999, random]) for (const role of ["mc","se","host"] as const) {
      const rack = new TakeRotation(role,rng);
      for (const line of lines) {
        const titles=takesFor(role,line).map(v=>v.file).sort();
        let last="", spoken=0;
        for (let i=0; i<17; i++) {
          const cycle = [];
          for (let j=0; j<titles.length; j++) {
            const front=rack.peek(line);
            expect(rack.peek(line)).toBe(front);
            expect(rack.draw(line)).toBe(front);
            expect(front.file).not.toBe(last);
            spoken = front.effect ? 0 : spoken+1;
            if (role==="mc") expect(spoken).toBeLessThan(3);
            cycle.push(front.file);
            last=front.file;
          }
          expect(cycle.sort()).toEqual(titles);
        }
      }
    }
  });

  test("no receipt before confirmed success or after undo, and only for the latest action", () => {
    const voice = new DeliveryVoice();
    voice.arm("1","approved");
    voice.arm("2","sent");
    expect(voice.finish("1","sent")).toBeUndefined();
    expect(voice.finish("2","failed")).toBeUndefined();
    expect(voice.finish("2","sent")).toBeUndefined();
    voice.arm("3","approved");
    expect(voice.finish("3","verifying")).toBeUndefined();
    expect(voice.finish("3","sent")).toBe("approved");
    expect(voice.finish("3","sent")).toBeUndefined();
    voice.arm("4","sent");
    voice.clear();
    expect(voice.finish("4","sent")).toBeUndefined();
  });

  test("only a slow transfer plays one progress cue, never while pending or after settling", async () => {
    const v = new DeliveryVoice(12);
    let n=0;
    const mark = () => { n++; };
    v.arm("a","sent");
    v.start("unrelated",mark);
    await Bun.sleep(25);
    expect(n).toBe(0);
    v.start("a",mark);
    v.start("a",mark);
    expect(v.finish("a","sent")).toBe("sent");
    v.arm("b","sent"); v.start("b", mark); v.clear();
    v.arm("c","sent"); v.start("c", mark);
    await Bun.sleep(25);
    expect(n).toBe(1);
    expect(v.inProgress("c")).toBe(true);
    expect(v.finish("c","sent")).toBeUndefined();
    expect(v.inProgress("c")).toBe(false);
    v.arm("d","approved"); v.start("d",mark);
    await Bun.sleep(25);
    expect(n).toBe(1);
    expect(v.finish("d","sent")).toBe("approved");
  });

  test("cancel invalidates an in-flight decode even before a buffer source exists", async() => {
    const original=globalThis.fetch;
    let decode!: (value: AudioBuffer) => void;
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    let plays = 0;
    const ctx = {
      state:"running",
      decodeAudioData() {
        started();
        return new Promise<AudioBuffer>(resolve=>{decode=resolve;});
      },
      createBufferSource(){ plays++; throw new Error("should not play stale speech"); }
    } as unknown as AudioContext;
    const voice=new StudioVoice();
    voice.setRole("mc");
    try {
      globalThis.fetch=(async ()=>new Response(new Uint8Array([0]))) as unknown as typeof fetch;
      const sound=voice.say(ctx,"card",1);
      await ready;
      voice.cancel();
      decode({} as AudioBuffer);
      await sound;
      expect(plays).toBe(0);
    } finally { globalThis.fetch=original; }
  });
});
