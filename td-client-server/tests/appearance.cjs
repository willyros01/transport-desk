'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../client/app.js'),'utf8');
const code=source.slice(source.indexOf('function loadAppearance(){'),source.indexOf('loadAppearance();')+'loadAppearance();'.length);
let hour=5,apply,change;const root={dataset:{}},elements={'#theme-toggle':{},'#text-toggle':{addEventListener(_,cb){change=cb}}};
const ctx={document:{documentElement:root,hidden:false,addEventListener(){}},window:{addEventListener(){}},localStorage:{getItem(){return null},setItem(){}},Date:class{getHours(){return hour;}},$:s=>elements[s],setInterval(cb){apply=cb}};
vm.runInNewContext(code,ctx);assert.equal(root.dataset.theme,'dark');hour=6;apply();assert.equal(root.dataset.theme,'light');hour=17;apply();assert.equal(root.dataset.theme,'light');hour=18;apply();assert.equal(root.dataset.theme,'dark');change();assert.equal(root.dataset.text,'extra');assert.equal(root.dataset.theme,'dark');console.log('PASS automatic device-local 06:00/18:00 day/night boundaries and independent text-size control.');
