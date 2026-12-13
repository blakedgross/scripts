// ==UserScript==
// @name         The Hokkaido Serial Murder Case: The Okhotsk Disappearance ~Memories in Ice, Tearful Figurine~
// @version      1.0.0
// @author       blakedgross
// @description  Steam
// * G-MODE / room6
// * Unity (IL2CPP)
//
// https://store.steampowered.com/app/2920390/
// ==/UserScript==

const Mono = require("./libMono.js");

const handlerLine = trans.send((s) => s, "250+");

const IMAGE = "Scenes";
const NS = "Scenes.Investigation";

const offset = (className, fieldName) => Mono.findField(IMAGE, className, fieldName).offset;
const tmpTextOffset = Mono.findField("Unity.TextMeshPro", "TMPro.TMP_Text", "m_text").offset;
const listItemsOffset = Process.pointerSize * 2; // List<T>._items
const listSizeOffset = Process.pointerSize * 3;  // List<T>._size
const arrayDataOffset = Process.pointerSize * 4; // T[] elements

function cleanText(s) {
    return s
        .replace(/<r=[^>]*>(.*?)<\/r>/g, "$1") // <r=よみ>漢字</r> ruby: keep the base text
        .replace(/<[^>]*>/g, "")
        .replace(/\r?\n/g, "")
        .trim();
}

function readString(p) {
    return p.isNull() ? "" : p.readMonoString();
}

function readLabel(tmp) {
    return tmp.isNull() ? "" : cleanText(readString(tmp.add(tmpTextOffset).readPointer()));
}

// The command list reopens after every answer and re-applies when the cursor
// changes column; send each distinct list once so it doesn't bury the dialogue.
const sentMenus = new Set();
function sendMenu(text) {
    if (text === "" || sentMenus.has(text)) return;
    sentMenus.add(text);
    handlerLine(text);
}

// Dialogue: SetName then SetText for every line ("" name = narration)
let speaker = "";
Mono.setHook(IMAGE, `${NS}.TextWindow`, "SetName", 1, {
    onEnter(args) {
        speaker = cleanText(readString(args[1]));
    }
});

function onLine(args) {
    const text = cleanText(readString(args[1]));
    if (text === "") return;
    handlerLine(speaker === "" ? text : speaker + "\n" + text);
}
Mono.setHook(IMAGE, `${NS}.TextWindow`, "SetText", 1, { onEnter: onLine });
Mono.setHook(IMAGE, `${NS}.TextWindow`, "AppendText", 1, { onEnter: onLine });

// Command lists (場所移動 / 人に聞け / 調べろ ... and their sub-lists)
const captionOffset = offset(`${NS}.CommandSelector`, "CaptionLabel");
const itemsOffset = offset(`${NS}.CommandSelector`, "Items");
const itemLabelOffset = offset(`${NS}.CommandItem`, "Label");
Mono.setHook(IMAGE, `${NS}.CommandSelector`, "Apply", 0, {
    onEnter(args) {
        this.thiz = args[0];
    },
    onLeave() {
        const lines = [];
        const caption = readLabel(this.thiz.add(captionOffset).readPointer());
        if (caption !== "") lines.push(caption);

        const list = this.thiz.add(itemsOffset).readPointer();
        if (!list.isNull()) {
            const items = list.add(listItemsOffset).readPointer();
            const size = list.add(listSizeOffset).readS32();
            for (let i = 0; i < size; i++) {
                const item = items.add(arrayDataOffset + i * Process.pointerSize).readPointer();
                if (item.isNull()) continue;
                const label = readLabel(item.add(itemLabelOffset).readPointer());
                if (label !== "") lines.push(label);
            }
        }
        sendMenu(lines.join("\n"));
    }
});

// Phone book (電話をかけろ): one entry per item, merged by the handler
const dialNameOffset = offset(`${NS}.Gimmicks.Dialing.CommandNode`, "_name");
const dialNumberOffset = offset(`${NS}.Gimmicks.Dialing.CommandNode`, "_number");
Mono.setHook(IMAGE, `${NS}.Gimmicks.Dialing.CommandItem`, "Setup", 2, {
    onEnter(args) {
        const node = args[1];
        if (node.isNull()) return;
        const name = cleanText(readString(node.add(dialNameOffset).readPointer()));
        const number = cleanText(readString(node.add(dialNumberOffset).readPointer()));
        handlerLine(number === "" ? name : name + "　" + number);
    }
});

// Choices: Setup(int id, string label, UnityAction onClick)
Mono.setHook(IMAGE, `${NS}.Gimmicks.ChoiceBanner`, "Setup", 3, {
    onEnter(args) {
        const text = cleanText(readString(args[2]));
        if (text !== "") handlerLine(text);
    }
});

// Notifications (「人物相関図」が更新されました。)
const bannerTitleOffset = Mono.findField("GS", "GS.UI.NotificationBanner", "TitleLabel").offset;
const bannerMessageOffset = Mono.findField("GS", "GS.UI.NotificationBanner", "MessageLabel").offset;
Mono.setHook("GS", "GS.UI.NotificationBanner", "Setup", 2, {
    onEnter(args) {
        this.thiz = args[0];
    },
    onLeave() {
        const title = readLabel(this.thiz.add(bannerTitleOffset).readPointer());
        const message = readLabel(this.thiz.add(bannerMessageOffset).readPointer());
        const text = [title, message].filter((s) => s !== "").join("\n");
        if (text !== "") handlerLine(text);
    }
});
