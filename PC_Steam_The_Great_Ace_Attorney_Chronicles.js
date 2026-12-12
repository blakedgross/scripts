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
- The line on screen when the script is attached is not sent.
`);

// Dialogue is stored as script blocks: "<RDFG id>" followed by pages separated by "<PAGE>",
// with commands (<E800 n>, <E025 4>, ...) and ruby markup inline. The message system parses a whole
// block when it jumps to it (before its first page is shown), and marks a page as read with its read-flag
// id (block id + page index) when the player advances past it.
// The page being shown is therefore the parsed block's first page or the page after the last read one.
// It is sent shortly after its speaker command (<E041 speaker ...>) has run, which is when the text box
// opens, after any camera move; the name box is updated by then (directly, or ~70 ms later when the
// name plate animates). Pages without a speaker command are sent after PAGE_FALLBACK_DELAY.
const PAGE_SPEAKER_DELAY = 150;
const PAGE_FALLBACK_DELAY = 1000;
let blockId = -1;
let pages = [];
let nextPageId = -1;
let lastPageId = -1;
let pageTimer = null;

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

function setBlock(s) {
    const m = /^<RDFG (\d+)>/.exec(s);
    if (m === null) return false;
    blockId = parseInt(m[1], 10);
    pages = s.split("<PAGE>");
    lastPageId = -1;
    return true;
}

function onBlock(s) {
    if (setBlock(s) === true) expectPage(blockId);
}

function onName(s) {
    currentName = clean(s);
}

// Court Record title / description: set together, merged by trans.send
function onUIText(s) {
    const text = clean(s);
    if (text !== "") handlerLine(text);
}

// Choice buttons are set together when a choice opens. When a chapter loads, the button pool is
// initialized with the same placeholder labels over and over ("ダミー", "もう一度聞く", ...):
// a batch that repeats a label is dropped.
let choiceBatch = [];
let choiceTimer = null;

function onChoice(s) {
    choiceBatch.push(clean(s));
    clearTimeout(choiceTimer);
    choiceTimer = setTimeout(sendChoices, 100);
}

function sendChoices() {
    const batch = choiceBatch.filter(s => s !== "");
    choiceBatch = [];
    if (batch.length === 0 || new Set(batch).size !== batch.length || batch.includes("ダミー") === true) return;
    handlerLine(batch.join("\n"));
}

// Court Record "details" pages: structured lists (■見出し / indented entries), keep the line breaks
function onRecordDetails(s) {
    const text = stripMarkup(s).replace(/\r\n/g, "\n").trim();
    if (text !== "") handlerLine(text);
}

// page `id` was read: the next one is about to be shown.
// findBlock(id) returns the script block containing page `id` (or null); used when the block was parsed
// before the script was attached.
function onRead(id, findBlock) {
    const index = id - blockId;
    if (blockId < 0 || index < 0 || index >= pages.length) {
        const block = findBlock(id);
        if (block !== null) setBlock(block);
    }
    expectPage(id + 1);
}

function expectPage(id) {
    nextPageId = id;
    clearTimeout(pageTimer);
    pageTimer = setTimeout(sendPage, PAGE_FALLBACK_DELAY);
}

// speaker command of the page being shown has run
function onSpeaker() {
    clearTimeout(pageTimer);
    pageTimer = setTimeout(sendPage, PAGE_SPEAKER_DELAY);
}

function sendPage() {
    const id = nextPageId;
    if (id === lastPageId) return;

    const index = id - blockId;
    if (blockId < 0 || index < 0 || index >= pages.length) return;
    lastPageId = id;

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
// read flag of the page the player advanced past: (?, message, int id, ?)
const setReadFlag = find("SetReadFlag", "48 8B 89 30 09 00 00 48 85 C9 74 13 83 B9 A8 20 00 00 01");
// <E041 speaker ...> handler: (message, int speaker, ...); updates the name box
const setSpeaker = find("SetSpeaker", "48 89 74 24 18 48 89 7C 24 20 41 56 48 83 EC 20 8B F2");
// text setter of GUI text objects: (text object, const char* text, int length); tail-jumps to a virtual
const setText = find("SetText", "48 8B 01 41 B9 FF FF FF FF 48 FF A0");

// setText call sites (pattern, offset of the return address from the match)
const setTextCallers = new Map();
function addCaller(name, pattern, returnOffset, handler) {
    const address = find(name, pattern);
    if (address !== null) setTextCallers.set(address.add(returnOffset).toString(), handler);
}
addCaller("NameBox", "D8 00 00 00 49 C7 C0 FF FF FF FF 0F 1F 44 00 00 49 FF C0 42 80 3C 00 00 75 F6 48 8B D0 E8", 0x22, onName);
addCaller("RecordTitle", "10 49 8B F8 48 C7 C3 FF FF FF FF 48 85 D2 75 0B 48 8B 01 FF 90 D8 00 00 00 EB 12 4C 8B C3 49 FF C0 42 80 3C 02 00 75 F6 E8", 0x2d, onUIText);
addCaller("RecordDescription", "07 00 00 48 8B D6 E8", 0xb, onUIText);
addCaller("RecordDetails", "F7 4C 8B C3 48 8B D7 E8", 0xc, onRecordDetails);
addCaller("Choice", "D8 00 00 00 49 C7 C0 FF FF FF FF 49 FF C0 42 80 3C 00 00 75 F6 48 8B D0 E8", 0x1d, onChoice);

const RDFG = 0x4644523c; // "<RDF" little endian

// message -> loaded script (+0x328) -> table of its block pointers in id order (+0x100), each pointing
// into the script text at "<RDFG id>"
const OFFSET_MESSAGE_SCRIPT = 0x328;
const OFFSET_SCRIPT_BLOCKS = 0x100;
const MAX_BLOCKS = 0x4000;

// "<RDFG 1867>..." -> 1867 (read as bytes: the header may be followed by a multi-byte character)
function readBlockId(block) {
    const bytes = new Uint8Array(block.add(6).readByteArray(10));
    let n = 0;
    for (const b of bytes) {
        if (b < 0x30 || b > 0x39) break;
        n = n * 10 + (b - 0x30);
    }
    return n;
}

function findScriptBlock(message, id) {
    try {
        const table = message.add(OFFSET_MESSAGE_SCRIPT).readPointer().add(OFFSET_SCRIPT_BLOCKS).readPointer();
        let best = null;
        let bestId = -1;
        for (let i = 0; i < MAX_BLOCKS; i++) {
            const block = table.add(i * Process.pointerSize).readPointer();
            if (block.isNull() === true || block.readU32() !== RDFG) break;
            const blockStart = readBlockId(block);
            if (blockStart <= id && blockStart > bestId) {
                bestId = blockStart;
                best = block;
            }
        }
        if (best === null) return null;
        // the block runs until the next one; the script text is NUL-terminated
        const s = best.readUtf8String();
        const end = s.indexOf("<RDFG ", 1);
        return end === -1 ? s : s.slice(0, end);
    }
    catch (e) {
        console.error(`[findScriptBlock] ${e.message}`);
        return null;
    }
}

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
            const message = args[1];
            onRead(args[2].toInt32(), (id) => findScriptBlock(message, id));
        }
    });
}

if (setSpeaker !== null) {
    Interceptor.attach(setSpeaker, {
        onLeave() {
            onSpeaker();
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
