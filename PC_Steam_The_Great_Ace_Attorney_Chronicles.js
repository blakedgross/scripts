// ==UserScript==
// @name         The Great Ace Attorney Chronicles
// @version      1.0.0
// @author       blakedgross
// @description  Steam
// * CAPCOM Co., Ltd.
// * MT Framework
//
// https://store.steampowered.com/app/1158850/
// ==/UserScript==

const __e = Process.enumerateModules()[0];
const handlerLine = trans.send((s) => s, "250+");

console.warn(`
Known issues:
- Menus are not captured.
- Lines of a scene that was already running when the script was attached are skipped until the next scene.
`);

// Dialogue is stored as script blocks: "<RDFG id>" followed by pages separated by "<PAGE>",
// with commands (<E800 n>, <E025 4>, ...) and ruby markup inline. The message system parses a whole
// block when it jumps to it, then marks each page as read with its read-flag id (block id + page index)
// right before showing it.
let blockId = -1;
let pages = [];
let lastLineId = -1;

// speaker name box; "" for narration
let currentName = "";
let lastSentName = "";

function stripMarkup(s) {
    return s
        .replace(/<RT>[\s\S]*?<\/RT>/g, "")  // ruby reading: <RUBY><RB>弁護</RB><RT><COL ..>べんご</COL></RT></RUBY>
        .replace(/<[^>]*>/g, "");             // commands and markup
}

function clean(s) {
    return stripMarkup(s)
        .replace(/\r?\n\u3000?/g, "")         // wrapped lines (and their indent)
        .trim();
}

function onBlock(s) {
    const m = /^<RDFG (\d+)>/.exec(s);
    if (m === null) return;
    blockId = parseInt(m[1], 10);
    pages = s.split("<PAGE>");
    lastLineId = -1;
}

function onName(s) {
    currentName = clean(s);
}

// Court Record title / description and choice buttons: each set in one go, merged by trans.send.
// Choice buttons are initialized with the placeholder "ダミー" when a chapter loads.
function onUIText(s) {
    const text = clean(s);
    if (text !== "" && text !== "ダミー") handlerLine(text);
}

// Court Record "details" pages: structured lists (■見出し / indented entries), keep the line breaks
function onRecordDetails(s) {
    const text = stripMarkup(s).replace(/\r\n/g, "\n").trim();
    if (text !== "") handlerLine(text);
}

function onLine(id) {
    if (id === lastLineId) return;
    lastLineId = id;

    const index = id - blockId;
    if (blockId < 0 || index < 0 || index >= pages.length) return;

    const text = clean(pages[index]);
    if (text === "") return;

    if (currentName !== "" && currentName !== lastSentName) handlerLine(currentName + "\n" + text);
    else handlerLine(text);
    lastSentName = currentName;
}

function find(name, pattern) {
    const results = Memory.scanSync(__e.base, __e.size, pattern);
    if (results.length === 0) {
        console.error(`[${name}] pattern not found`);
        return null;
    }
    console.log(`[${name}] ${results[0].address}`);
    return results[0].address;
}

// GUI text parser: (this, const char* text, int length)
const parseText = find("ParseText", "48 89 5C 24 08 57 48 83 EC 20 F6 41 10 10");
// read flag for the page about to be shown: (?, message, int id, ?)
const setReadFlag = find("SetReadFlag", "48 8B 89 30 09 00 00 48 85 C9 74 13 83 B9 A8 20 00 00 01");
// text setter of GUI text objects: (text object, const char* text, int length); tail-jumps to a virtual
const setText = find("SetText", "48 8B 01 41 B9 FF FF FF FF 48 FF A0");

// setText call sites (pattern, offset of the return address from the match)
const setTextCallers = new Map();
function addCaller(name, pattern, returnOffset, handler) {
    const address = find(name, pattern);
    if (address !== null) setTextCallers.set(address.add(returnOffset).toString(), handler);
}
addCaller("NameBox", "D8 00 00 00 49 C7 C0 FF FF FF FF 0F 1F 44 00 00 49 FF C0 42 80 3C 00 00 75 F6 48 8B D0 E8 ?? ?? ?? ??", 0x22, onName);
addCaller("RecordTitle", "10 49 8B F8 48 C7 C3 FF FF FF FF 48 85 D2 75 0B 48 8B 01 FF 90 D8 00 00 00 EB 12 4C 8B C3 49 FF C0 42 80 3C 02 00 75 F6 E8 ?? ?? ?? ??", 0x2d, onUIText);
addCaller("RecordDescription", "07 00 00 48 8B D6 E8 ?? ?? ?? ??", 0xb, onUIText);
addCaller("RecordDetails", "F7 4C 8B C3 48 8B D7 E8 ?? ?? ?? ??", 0xc, onRecordDetails);
addCaller("Choice", "D8 00 00 00 49 C7 C0 FF FF FF FF 49 FF C0 42 80 3C 00 00 75 F6 48 8B D0 E8 ?? ?? ?? ??", 0x1d, onUIText);

const RDFG = 0x4644523c; // "<RDF" little endian

if (parseText !== null) {
    Interceptor.attach(parseText, {
        onEnter(args) {
            const text = args[1];
            if (text.isNull() === true || text.readU32() !== RDFG) return;
            onBlock(text.readUtf8String(args[2].toInt32()));
        }
    });
}

if (setReadFlag !== null) {
    Interceptor.attach(setReadFlag, {
        onEnter(args) {
            onLine(args[2].toInt32());
        }
    });
}

if (setText !== null && setTextCallers.size !== 0) {
    Interceptor.attach(setText, {
        onEnter(args) {
            const handler = setTextCallers.get(this.returnAddress.toString());
            if (handler === undefined) return;
            handler(args[1].readUtf8String(args[2].toInt32()));
        }
    });
}
