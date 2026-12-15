// ==UserScript==
// @name         Kamaitachi no Yoru x3
// @version      1.0.0
// @author       blakedgross
// @description  Steam
// * Spike Chunsoft
//
// https://store.steampowered.com/app/2612660/
// ==/UserScript==

const __e = Process.enumerateModules()[0];
const handler = trans.send((s) => s, "200+");
const decoder = new TextDecoder("shift_jis");

// Script opcodes (SCCODE_* table in the executable)
const OP_RETURN = 0x04;
const OP_PAUSE = 0x09;
const OP_PAGE = 0x0b;
const OP_NO_WAIT_PAGE = 0x0c;
const OP_SELECTION_END = 0x16;
const OP_BRANCH = 0x6c;
const OP_ADD_SELECT = 0x76;

function findHooks(name, sig) {
    const addresses = [];
    for (const range of __e.enumerateRanges("r-x")) {
        for (const result of Memory.scanSync(range.base, range.size, sig)) addresses.push(result.address);
    }
    if (addresses.length === 0) console.error(`[${name}] Hook not found!`);
    else console.log(`[${name}] Found hook ${addresses.join(", ")}`);
    return addresses;
}

// Shift-JIS bytes of the text drawn since the last pause
let bytes = [];

function flush() {
    if (bytes.length === 0) return;
    const text = decoder.decode(new Uint8Array(bytes)).trim();
    bytes = [];
    if (text !== "") handler(text);
}

// Every script fetcher takes (state, vm): vm+0x70 -> context, context+0x1a0 -> program counter
const onFetch = {
    onEnter(args) {
        const pc = args[1].add(0x70).readPointer().add(0x1a0).readPointer();
        if (pc.isNull()) return;
        switch (pc.readU8()) {
            case OP_RETURN:
                if (bytes.length !== 0) bytes.push(0x0a);
                break;
            case OP_PAUSE:
            case OP_PAGE:
            case OP_NO_WAIT_PAGE:
            case OP_BRANCH: // prompt text before a choice menu
            case OP_ADD_SELECT:
            case OP_SELECTION_END: // end of one choice; choices drawn together merge in the handler
                flush();
                break;
        }
    }
};

(function () {
    // Line-wrap check that runs once per character the message window commits,
    // after the typewriter delay; player and character names pass through here too.
    // (this, u16 chars[3] = current + two look-ahead, ...)
    const charSig = "4C 89 44 24 18 53 55 56 57 41 55 41 56 41 57 48 83 EC 30 8B 41 28 48 8B F9 48 8B 09 49 8B F1";
    const [charAddress] = findHooks("Character", charSig);
    if (charAddress === undefined) return;

    // Script fetch for story text
    const opSig = "48 89 5C 24 08 57 48 83 EC 20 48 8B 5A 70 45 33 D2 48 8B F9 4C 8B 83 A0 01 00 00 4D 85 C0";
    const opAddresses = findHooks("Opcode", opSig);
    if (opAddresses.length === 0) return;

    // Per-state copies of the fetch, each with its own allowed-opcode table;
    // StateSelectPrint's copy runs while a choice menu prints its options.
    const stateOpSig = "48 89 74 24 18 41 56 48 83 EC 20 4C 8B 52 70 45 33 C9 48 8B F2 4C 8B F1 4D 8B 82 A0 01 00 00 4D 85 C0";
    const stateOpAddresses = findHooks("StateOpcode", stateOpSig);
    if (stateOpAddresses.length === 0) return;

    Interceptor.attach(charAddress, {
        onEnter(args) {
            const code = args[1].readU16();
            bytes.push(code >> 8, code & 0xff);
        }
    });

    for (const address of opAddresses.concat(stateOpAddresses)) Interceptor.attach(address, onFetch);
})();
