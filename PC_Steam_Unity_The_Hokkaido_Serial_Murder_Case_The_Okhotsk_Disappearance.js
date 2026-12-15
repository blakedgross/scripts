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
const FILE_NS = "Scenes.InvestigationFile";

function fieldOffsets(image, className, ...fields) {
    const offsets = [];
    for (const field of fields) {
        const info = Mono.findField(image, className, field);
        if (info == null) {
            console.warn(`Missing field: ${image} ${className}.${field}`);
            return null;
        }
        offsets.push(info.offset);
    }
    return offsets;
}

const tmpTextOffsets = fieldOffsets("Unity.TextMeshPro", "TMPro.TMP_Text", "m_text");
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

function labelTextPointer(tmp) {
    return tmp.isNull() ? tmp : tmp.add(tmpTextOffsets[0]).readPointer();
}

function readLabel(tmp) {
    return cleanText(readString(labelTextPointer(tmp)));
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

// Selector lists: Apply() fills List<Item> Items from nodes; send caption + item labels
function hookSelector(selectorClass, itemClass, itemLabelField) {
    if (tmpTextOffsets === null) return;
    const selectorOffsets = fieldOffsets(IMAGE, selectorClass, "CaptionLabel", "Items");
    const itemOffsets = fieldOffsets(IMAGE, itemClass, itemLabelField);
    if (selectorOffsets === null || itemOffsets === null) return;
    const [captionOffset, itemsOffset] = selectorOffsets;
    const [itemLabelOffset] = itemOffsets;
    Mono.setHook(IMAGE, selectorClass, "Apply", 0, {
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
}

// Command lists (場所移動 / 人に聞け / 調べろ ... and their sub-lists)
hookSelector(`${NS}.CommandSelector`, `${NS}.CommandItem`, "Label");

// 人物詳細: person list
hookSelector(`${FILE_NS}.CharacterProfile.PersonSelector`, `${FILE_NS}.CharacterProfile.PersonItem`, "NameLabel");

// 人物詳細: publish the profile after the iterator that updates its labels finishes.
function hookProfile() {
    if (tmpTextOffsets === null) return;
    const className = `${FILE_NS}.CharacterProfile.CharacterProfileProcess`;
    const offsets = fieldOffsets(IMAGE, className, "NameLabel", "RubyLabel", "BodyLabel");
    if (offsets === null) return;

    const ownerClass = Mono.findClass(IMAGE, className);
    const module = Mono._module;
    const nestedExport = module.findExportByName("il2cpp_class_get_nested_types");
    const nameExport = module.findExportByName("il2cpp_class_get_name");
    if (nestedExport === null || nameExport === null) {
        console.warn(`Cannot enumerate profile iterators: ${className}`);
        return;
    }
    const nextNested = new NativeFunction(nestedExport, "pointer", ["pointer", "pointer"]);
    const getName = new NativeFunction(nameExport, "pointer", ["pointer"]);
    const iter = Memory.alloc(Process.pointerSize);
    iter.writePointer(ptr(0));

    const latestWriter = new Map();
    let lastProfile = "";
    let hooked = false;
    const snapshot = (owner) => offsets.map((offset) => labelTextPointer(owner.add(offset).readPointer()));

    for (let nested; !(nested = nextNested(ownerClass.handle, iter)).isNull();) {
        const iteratorClass = `${className}$${getName(nested).readCString()}`;
        const ownerField = Mono.findField(IMAGE, iteratorClass, "<>4__this");
        if (ownerField == null) continue;
        const moveNext = Mono.findMethod(IMAGE, iteratorClass, "MoveNext", 0);
        if (moveNext == null) continue;

        const listener = Mono.setHook(moveNext, {
            onEnter(args) {
                this.iterator = args[0];
                this.owner = this.iterator.add(ownerField.offset).readPointer();
                if (!this.owner.isNull()) this.before = snapshot(this.owner);
            },
            onLeave(retval) {
                if (this.before === undefined) return;
                const after = snapshot(this.owner);
                const ownerKey = this.owner.toString();
                if (after.some((value, i) => !value.equals(this.before[i]))) {
                    latestWriter.set(ownerKey, this.iterator);
                }
                if ((retval.toInt32() & 0xff) !== 0 ||
                    !latestWriter.get(ownerKey)?.equals(this.iterator)) return;

                latestWriter.delete(ownerKey);
                const [name, ruby, body] = after.map((value) => cleanText(readString(value)));
                if (name === "") return;
                const text = (ruby === "" ? name : `${name}（${ruby}）`) + (body === "" ? "" : "\n" + body);
                if (text === lastProfile) return;
                lastProfile = text;
                handlerLine(text);
            }
        });
        if (listener != null) hooked = true;
    }
    if (!hooked) console.warn(`No profile iterators hooked: ${className}`);
}
hookProfile();

// 捜査マップ: spot name, area, introduction and memo
function hookSpot() {
    if (tmpTextOffsets === null) return;
    const spotClass = `${FILE_NS}.InvestigationMapViewer.SpotInformation`;
    const offsets = fieldOffsets(IMAGE, spotClass, "AreaNameLabel", "SpotNameLabel", "IntroductionLabel", "MemoLabel");
    if (offsets === null) return;

    let lastSpot = "";
    Mono.setHook(IMAGE, spotClass, "UpdateUI", 1, {
        onEnter(args) {
            this.thiz = args[0];
        },
        onLeave() {
            const lines = [];
            for (const offset of offsets) {
                const label = readLabel(this.thiz.add(offset).readPointer());
                if (label !== "" && !lines.includes(label)) lines.push(label);
            }
            const text = lines.join("\n");
            if (text === "" || text === lastSpot) return;
            lastSpot = text;
            handlerLine(text);
        }
    });
}
hookSpot();

// Phone book (電話をかけろ): one entry per item, merged by the handler
function hookPhoneBook() {
    const offsets = fieldOffsets(IMAGE, `${NS}.Gimmicks.Dialing.CommandNode`, "_name", "_number");
    if (offsets === null) return;
    const [nameOffset, numberOffset] = offsets;

    Mono.setHook(IMAGE, `${NS}.Gimmicks.Dialing.CommandItem`, "Setup", 2, {
        onEnter(args) {
            const node = args[1];
            if (node.isNull()) return;
            const name = cleanText(readString(node.add(nameOffset).readPointer()));
            const number = cleanText(readString(node.add(numberOffset).readPointer()));
            if (name === "" && number === "") return;
            handlerLine(name !== "" && number !== "" ? name + "　" + number : name || number);
        }
    });
}
hookPhoneBook();

// Choices: Setup(int id, string label, UnityAction onClick)
Mono.setHook(IMAGE, `${NS}.Gimmicks.ChoiceBanner`, "Setup", 3, {
    onEnter(args) {
        const text = cleanText(readString(args[2]));
        if (text !== "") handlerLine(text);
    }
});

// Notifications (「人物相関図」が更新されました。)
function hookNotification() {
    if (tmpTextOffsets === null) return;
    const bannerClass = "GS.UI.NotificationBanner";
    const offsets = fieldOffsets("GS", bannerClass, "TitleLabel", "MessageLabel");
    if (offsets === null) return;
    const [titleOffset, messageOffset] = offsets;

    Mono.setHook("GS", bannerClass, "Setup", 2, {
        onEnter(args) {
            this.thiz = args[0];
        },
        onLeave() {
            const title = readLabel(this.thiz.add(titleOffset).readPointer());
            const message = readLabel(this.thiz.add(messageOffset).readPointer());
            const text = [title, message].filter((s) => s !== "").join("\n");
            if (text !== "") handlerLine(text);
        }
    });
}
hookNotification();
