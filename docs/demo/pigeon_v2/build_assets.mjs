// Builds the paper textures used by the Blender scene (HTML -> PNG via Puppeteer).
// Usage: node docs/demo/pigeon_v2/build_assets.mjs <outDir>
import puppeteer from 'puppeteer';
import path from 'node:path';
import fs from 'node:fs';

const out = path.resolve(process.argv[2] ?? 'data/demo_project_pigeon_30s_v2/assets');
fs.mkdirSync(out, { recursive: true });

const paperBg = `
  background:
    radial-gradient(ellipse at 20% 15%, rgba(255,250,235,.9), transparent 55%),
    radial-gradient(ellipse at 85% 90%, rgba(150,110,60,.35), transparent 50%),
    #e9dcbd;`;

const contract = `<!doctype html><html><body style="margin:0;width:1700px;height:2200px;${paperBg}
 font-family:'Courier New',monospace;color:#221c17;position:relative;overflow:hidden">
<svg width="0" height="0"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="3"/><feColorMatrix values="0 0 0 0 .35  0 0 0 0 .25  0 0 0 0 .1  0 0 0 .22 0"/></filter></svg>
<div style="position:absolute;inset:0;filter:url(#n);opacity:.9"></div>
<div style="position:absolute;inset:0;box-shadow:inset 0 0 220px rgba(110,70,20,.55)"></div>
<div style="padding:150px 140px;position:relative;height:2200px;box-sizing:border-box">
  <div style="text-align:center;font:700 40px Georgia,serif;letter-spacing:8px">UNITED STATES GOVERNMENT</div>
  <div style="text-align:center;font:400 30px Georgia,serif;letter-spacing:5px;margin-top:14px">RESEARCH &amp; DEVELOPMENT CONTRACT</div>
  <div style="border-top:5px double #221c17;margin:44px 0 36px"></div>
  <div style="display:flex;justify-content:space-between;font-size:34px"><span>DATE: JUNE 1943</span><span>CONTRACT No. ________</span></div>
  <div style="font-size:38px;line-height:1.75;margin-top:60px">
    <p><b>SUBJECT:</b> Guidance of an aerial bomb by trained birds.</p>
    <p>The Contractor shall develop a nose-cone guidance unit carrying <b>three (3) live pigeons</b>, each trained to peck at the image of the target.</p>
    <p>Pecks on the screen shall steer the control surfaces of the weapon. <span style="background:#221c17;color:#221c17">XXXXXXXXXXXXXXXXXXXXXXXXXXXX</span></p>
    <p>Testing: <span style="background:#221c17;color:#221c17">XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX</span></p>
    <p style="color:#a8301f"><b>THE BIRDS ARE THE GUIDANCE SYSTEM.</b></p>
  </div>
  <div style="position:absolute;left:140px;right:140px;bottom:170px;display:flex;justify-content:space-between;font-size:30px">
    <div style="width:560px;border-top:3px solid #221c17;padding-top:10px">For the Government</div>
    <div style="width:560px;border-top:3px solid #221c17;padding-top:10px">For the Contractor</div>
  </div>
</div></body></html>`;

const stamp = `<!doctype html><html><body style="margin:0;width:1200px;height:520px;background:transparent">
<svg width="0" height="0"><filter id="r"><feTurbulence type="fractalNoise" baseFrequency=".05 .9" numOctaves="2" seed="4"/><feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -1.1 1.2"/><feComposite in="SourceGraphic" operator="in"/></filter></svg>
<div style="position:absolute;inset:30px;border:22px solid #b32a1c;border-radius:26px;color:#b32a1c;display:flex;flex-direction:column;align-items:center;justify-content:center;font:900 190px Impact,'Arial Black',sans-serif;letter-spacing:14px;line-height:.95;filter:url(#r);opacity:1">
 <div>PROJECT</div><div>PIGEON</div></div></body></html>`;

const browser = await puppeteer.launch({ headless: true });
const shot = async (html, name, w, h, transparent) => {
  const p = await browser.newPage();
  await p.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
  await p.setContent(html, { waitUntil: 'load' });
  await p.screenshot({ path: path.join(out, name), omitBackground: transparent });
  await p.close();
};
await shot(contract, 'contract.png', 1700, 2200, false);
await shot(stamp, 'stamp.png', 1200, 520, true);
await browser.close();
console.log('assets ->', out);
