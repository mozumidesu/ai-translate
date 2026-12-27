/*
 * Settings navigation: exercise the actual page's effects and scroll handlers
 * with deterministic geometry, including the update panel changing height.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const compiler = process.env.ESBUILD;
const esbuild = require(compiler ? (isAbsolute(compiler) ? compiler : resolve(root, compiler)) : "esbuild");
const source = readFileSync(new URL("../ui/SettingsPage.tsx", import.meta.url), "utf8");
const first = source.indexOf("const sections =");
assert.ok(first >= 0);
const { code } = esbuild.transformSync(source.slice(first), { loader: "tsx", format: "cjs" });
const factory = new Function("module", "exports", "React", "useEffect", "useRef", "useState", "settings", "t",
    "localizeHeadings", "isRightToLeft", "FormSwitch", "Select", "TextInput", "KeepHelp", "LearnPanel", "Providers", "LogsPanel",
    "ResizeObserver", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle", "window", "sendsWatched", code);

function fixture(native, reduced = true, height = 540, watched = false) {
    let scrollTop = 0, scrollHeight = 1390, visible = height, selected = "providers", frameId = 0;
    let time = performance.now();
    const frameQueue = new Map(), effects = [], resizeCallbacks = [], attrs = new Set(native ? ["data-ait-native-scroll"] : []);
    const eventTarget = () => {
        const events = new Map();
        return {
            addEventListener(name, fn) { if (!events.has(name)) events.set(name, new Set()); events.get(name).add(fn); },
            removeEventListener(name, fn) { events.get(name)?.delete(fn); },
            emit(name, event = {}) { for (const fn of events.get(name) ?? []) fn({ target: this, currentTarget: this, ...event }); }
        };
    };
    const rect = (top, bottom) => ({ top, bottom });
    const pane = Object.assign(eventTarget(), {
        clientWidth: 800, clientTop: 0,
        getBoundingClientRect() { return rect(100, 100 + visible); },
        scrollTo({ top }) { scrollTop = Math.max(0, Math.min(scrollHeight - visible, top)); this.emit("scroll"); }
    });
    Object.defineProperties(pane, {
        clientHeight: { get: () => visible }, scrollHeight: { get: () => scrollHeight }, scrollTop: { get: () => scrollTop }
    });
    const host = Object.assign(eventTarget(), {
        clientHeight: visible, scrollHeight, scrollTop: 0, clientTop: 0,
        contains: () => true, parentElement: null,
        getBoundingClientRect: () => rect(100, 100 + visible)
    });
    const viewport = pane; // actual native branch uses this as host ancestor
    const scrollingHost = native ? Object.assign(pane, { contains: () => true, parentElement: null }) : host;
    const cards = {};
    const headings = {};
    for (const [id, top, bottom] of [["providers", 0, 390], ["behaviour", 400, 640], ["translation", 650, 998], ["look", 1012, 1230]]) {
        const card = { getBoundingClientRect: () => rect(100 + top - scrollTop, 100 + bottom - scrollTop) };
        cards[id] = card;
        headings[id] = { parentElement: card, getBoundingClientRect: () => rect(100 + top - scrollTop, 125 + top - scrollTop), focus() {} };
    }
    const footer = {};
    const content = { children: [] };
    const page = {
        contains(node) { return node === this; },
        parentElement: native ? scrollingHost : null,
        clientWidth: 1000, offsetHeight: visible,
        style: { setProperty() {}, removeProperty() {} },
        hasAttribute: key => attrs.has(key), toggleAttribute(key, value) { if (value) attrs.add(key); else attrs.delete(key); },
        setAttribute: key => attrs.add(key), removeAttribute: key => attrs.delete(key),
        closest(selector) { return native ? (selector === '[role="dialog"]' ? scrollingHost : content) : null; },
        querySelector(selector) {
            const id = /data-ait-section="([^"]+)"/.exec(selector)?.[1];
            return id ? headings[id] : null;
        }
    };
    content.children = [page];
    pane.children = [...Object.values(cards), footer];
    const refs = [{current:page},{current:native ? { ...pane, children: pane.children } : pane},{current:null}];
    // In native layout the nested groups exist but are not the scrolling host.
    if(native) { refs[1].current = Object.assign(eventTarget(), {clientWidth:800, children:pane.children}); }
    const React = {
        useId: () => "test",
        Fragment: "fragment",
        createElement(type, props, ...children) { return {type,props:props ?? {},children}; }
    };
    const fakeSettings = { use: () => ({showOriginal:true, aiLearn:true}), store: {showOriginal:true, aiLearn:true}, def: new Proxy({}, {get: (_,key) => ({default:"",displayName:key,description:key+".description",options:[]})}) };
    class Observer { constructor(fn) { resizeCallbacks.push(fn); } observe() {} disconnect() {} }
    const fakeWindow = Object.assign(eventTarget(), {matchMedia: () => ({matches:reduced})});
    const mod = {exports:{}};
    const noop = () => null;
    factory(mod,mod.exports,React,fn=>effects.push(fn),()=>refs.shift(),()=>[selected,v=>{selected=v}],fakeSettings,k=>k,
        ()=>{},()=>false,noop,noop,noop,noop,noop,noop,noop,Observer,
        fn=>{const id=++frameId;frameQueue.set(id,fn);return id;},id=>frameQueue.delete(id),
        node=>({overflowY: node === scrollingHost ? "auto" : "visible"}),fakeWindow,()=>watched);
    const tree = mod.exports.SettingsPage();
    const cleanups = effects.map(fn=>fn());
    function step() { const tasks = [...frameQueue.values()]; frameQueue.clear(); time += 20; for (const fn of tasks) fn(time); }
    function flush() { for(let n=0;frameQueue.size&&n<30;n++)step(); assert.equal(frameQueue.size,0); }
    flush();
    function find(node,id) {
        if(Array.isArray(node)) return node.map(child=>find(child,id)).find(Boolean);
        if(!node || typeof node!=="object")return;
        if(node.type==="button"&&node.children?.includes("section."+id))return node;
        return find(node.children,id);
    }
    return {
        get selected(){return selected;},
        get stored(){return fakeSettings.store;},
        switchProps(key){function findSwitch(node){if(Array.isArray(node))return node.map(findSwitch).find(Boolean);if(!node||typeof node!=="object")return;if(node.props?.title===key&&typeof node.props?.onChange==="function")return node.props;return findSwitch(node.children);}return findSwitch(tree);}, get top(){return scrollTop;}, get end(){return scrollHeight-visible;},
        scroll(top) {viewport.emit("wheel");viewport.scrollTo({top});flush();},
        resizeFooter(delta){scrollHeight+=delta;scrollTop=Math.min(scrollTop,scrollHeight-visible);for(const cb of resizeCallbacks)cb();flush();},
        click(id, finish=true){find(tree,id).props.onClick();if(finish)flush();},
        step, flush,
        footerClick(){viewport.emit("pointerdown");flush();},
        close(){for(const fn of cleanups)if(typeof fn==="function")fn();}
    };
}

let passed=0, failed=0;
function check(name, run) {
    try{run();passed++;console.log("PASS "+name);}catch(e){failed++;console.log("FAIL "+name+": "+e.message);}
}
for(const native of [false,true]){
    const label=native?"native modal":"inner pane";
    const run=(name,body)=>check(label+" "+name,()=>{const f=fixture(native);try{body(f);}finally{f.close();}});
    run("initial section is Providers",f=>assert.equal(f.selected,"providers"));
    run("Show Original is paused without losing the saved preference",f=>{const props=f.switchProps("showOriginal");assert.equal(props.disabled,true);assert.equal(props.value,false);props.onChange(false);assert.equal(f.stored.showOriginal,true);});
    check(label+" Show Original is editable and shows the saved choice once sends are watched",()=>{const f=fixture(native,true,540,true);try{const props=f.switchProps("showOriginal");assert.equal(props.disabled,false);assert.equal(props.value,true);props.onChange(false);assert.equal(f.stored.showOriginal,false);}finally{f.close();}});
    run("AI Learn remains enabled and editable",f=>{const props=f.switchProps("aiLearn");assert.equal(props.disabled,false);assert.equal(props.value,true);props.onChange(false);assert.equal(f.stored.aiLearn,false);});
    run("footer update status retains Appearance",f=>{f.scroll(f.end);assert.equal(f.selected,"look");f.footerClick();f.resizeFooter(28);assert.equal(f.selected,"look");});
    run("wrapped status text retains Appearance",f=>{f.scroll(f.end);f.resizeFooter(100);assert.equal(f.selected,"look");});
    run("clearing status retains Appearance",f=>{f.scroll(f.end);f.resizeFooter(28);f.resizeFooter(-28);assert.equal(f.selected,"look");});
    run("manual scroll back to Translation still selects Translation",f=>{f.scroll(f.end);f.resizeFooter(28);f.scroll(670);assert.equal(f.selected,"translation");});
    run("status changes cannot jump to Appearance from Translation",f=>{f.scroll(670);assert.equal(f.selected,"translation");f.resizeFooter(100);assert.equal(f.selected,"translation");});
    run("navigation click works and footer pointer does not change it",f=>{f.click("look");assert.equal(f.selected,"look");f.footerClick();f.resizeFooter(28);assert.equal(f.selected,"look");});
    run("scroll to top resets selection to Providers",f=>{f.scroll(f.end);f.resizeFooter(28);f.scroll(0);assert.equal(f.selected,"providers");});
    check(label+" animated click keeps target selected and lands smoothly",()=>{
        const f=fixture(native,false);try{f.click("look",false);assert.equal(f.selected,"look");f.step();assert.ok(f.top>0&&f.top<f.end);assert.equal(f.selected,"look");f.flush();assert.equal(f.top,f.end);assert.equal(f.selected,"look");f.resizeFooter(28);assert.equal(f.selected,"look");}finally{f.close();}
    });
    check(label+" no-scroll viewport still starts with Providers",()=>{const f=fixture(native,true,1500);try{assert.equal(f.selected,"providers");f.resizeFooter(28);assert.equal(f.selected,"providers");}finally{f.close();}});
    run("footer growth before pointerdown preserves the old bottom anchor",f=>{f.click("look");f.resizeFooter(28);f.footerClick();assert.equal(f.selected,"look");});
    run("manual scroll within added footer retains Appearance",f=>{f.scroll(f.end);const oldEnd=f.end;f.resizeFooter(100);f.scroll(oldEnd+20);assert.equal(f.selected,"look");f.scroll(oldEnd);assert.equal(f.selected,"look");f.scroll(670);assert.equal(f.selected,"translation");});
    for (const height of [640, 700]) {
        check(label+" height "+height+" keeps Translation selectable on scroll and click",()=>{const f=fixture(native,true,height);try{f.scroll(650);assert.equal(f.selected,"translation");f.click("translation");assert.equal(f.selected,"translation");if(native)f.scroll(650);f.footerClick();assert.equal(f.selected,"translation");f.scroll(f.end);assert.equal(f.selected,"look");f.resizeFooter(28);assert.equal(f.selected,"look");}finally{f.close();}});
    }
    check(label+" height 900 keeps Behaviour selected before the end",()=>{const f=fixture(native,true,900);try{f.scroll(f.end-5);assert.equal(f.selected,"behaviour");f.scroll(f.end);assert.equal(f.selected,"look");f.resizeFooter(28);assert.equal(f.selected,"look");}finally{f.close();}});
    check(label+" tall viewport does not select Appearance after a tiny scroll",()=>{const f=fixture(native,true,1250);try{f.scroll(1);assert.equal(f.selected,"providers");f.scroll(f.end);assert.equal(f.selected,"look");f.resizeFooter(28);assert.equal(f.selected,"look");}finally{f.close();}});
}
console.log(passed+" passed, "+failed+" failed");
if(failed) throw new Error("Settings navigation regression");
