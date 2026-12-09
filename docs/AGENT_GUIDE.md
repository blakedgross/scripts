# Creating a new script: playbook for coding agents

How to add a text-extraction script for a new game to this repository. It is written for an AI coding agent working with a human who runs the game, and it was distilled from building `PC_Steam_Unreal_Professor_Layton_and_the_New_World_of_Steam.js`. Facts marked *(Layton)* were verified on that game's UE 5.x build only. Re-verify them on any other build.

## 1. What a script is

[Agent](https://github.com/0xDC00/agent) injects [Frida](https://frida.re) into the game (or emulator) process and runs one `.js` file from this repo. The script hooks a function that receives on-screen text and passes each string to `trans.send`, which forwards it to Agent's UI and translators.

Minimal shape:

```js
// ==UserScript==
// @name         Game Title
// @version      1.0.0
// @author       you
// @description  Steam            <- platform/emulator line
// * Publisher / Developer
//
// https://store.steampowered.com/app/<appid>/
// ==/UserScript==

const UE = require("./libUnrealEngine.js");          // engine/emulator helper, if one fits
const handlerLine = trans.send((s) => s, "250+");    // "N+" = join strings sent within N ms

UE.setHook("/Script/Module.Class:Function", {
    onEnter(args) { this.thiz = args[0]; },
    onLeave() { /* read text from this.thiz, filter, handlerLine(text) */ }
});
```

`trans.send(handler, "200+")` merges messages that arrive within 200 ms into one. Most scripts use `200+` or `250+`.

### File naming

| Prefix | Platform / runtime | Usual helper |
|---|---|---|
| `PC_Steam_<Engine>_<Title>.js` | Native PC (Steam) | `libUnrealEngine.js`, `libMono.js` (Unity/Mono), `libPCKiriKiriZ.js`, `libPCMAGES.js`, `libPCAtlus.js`, or none |
| `NS_<TitleID>_<Title>.js` | Switch (Yuzu family / Ryujinx) | `libYuzu.js` / `libRyujinx.cjs` |
| `PSVita_<ID>_…`, `PSP_…`, `PS2_…`, `PS3_…`, `3DS_…` | Vita3K, PPSSPP, PCSX2, RPCS3, Citra | `libVita3k.js`, `libPPSSPP.js`, `libPCSX2.js`, `libRPCS3.js`, `libCitra.js` |

Copy the header and handler style of the closest existing script for the same engine or emulator. Don't invent a new convention.

## 2. Workflow

```mermaid
flowchart LR
  A[Identify exe + engine] --> B[Branch]
  B --> C[Harness outside Agent]
  C --> D[Discovery hooks + user plays]
  D --> E[Locate text in memory]
  E --> F[Write script + filters]
  F --> G[Replay test + live test]
  G --> H[Commit]
```

### 2.1 Identify the target
- Find the real process. Steam launchers are often stubs. For example, `LaytonGame.exe` → `LaytonGame.ini` → `L5LT_UE\Binaries\Win64\LaytonGame-Win64-Shipping.exe`.
- Engine fingerprints: `Engine\` + `*.pak/*.utoc/*.ucas` = Unreal (ucas/utoc = UE5); `*_Data\Managed` / `GameAssembly.dll` = Unity Mono / IL2CPP; `*.xp3` = KiriKiri.
- Game module names: `strings -e l <exe> | grep '^/Script/'` lists Unreal script packages. The game's own package is usually the non-engine one (e.g. `/Script/L5LT_UE`).
- Steam app id: `steamapps/appmanifest_<appid>.acf`. Launch or relaunch with `start "" steam://rungameid/<appid>`.

### 2.2 Branch
Check `git remote -v`. If the user names a fork, add it as a remote (e.g. `upstream`), fetch, and branch from its default branch. Commit locally and don't push unless asked.

### 2.3 Build a harness outside Agent
Iterating inside Agent forces the user to reload scripts by hand. Attach Frida yourself instead (`pip install frida`) and load the library and the script with shims:

```python
import frida, sys, time, json
lib  = open("libUnrealEngine.js", encoding="utf8").read()
game = open(sys.argv[1], encoding="utf8").read().replace('const UE = require("./libUnrealEngine.js");', '')
src = ("const module={exports:{}};let exports=module.exports;(function(module,exports){" + lib + "})(module,exports);"
       "const UE=module.exports; const trans={send:(f,d)=>(t)=>send('LINE '+f(t))};" + game + "\nsend('READY');")
# defer: heavy init inside load() hits frida's load timeout
src = "setTimeout(function(){try{" + src + "}catch(e){send('ERR '+e.stack)}},0);"
s = frida.attach("Game-Win64-Shipping.exe"); sc = s.create_script(src)
out = open(sys.argv[2], "w", encoding="utf8")
sc.on("message", lambda m, d: (out.write(json.dumps(m.get("payload", m), ensure_ascii=False) + "\n"), out.flush()))
sc.load(); time.sleep(float(sys.argv[3])); sc.unload(); s.detach()
```

Differences between stock Frida and Agent's runtime:
- `Breakpoint` exists only in Agent. `libUnrealEngine.setHookSetText` uses it, so in the harness use `setHook` (the VM thunk) and read fields in `onLeave`.
- `require` and `trans` must be shimmed as above.
- Write all output to a file and summarize it with a second command. Japanese text in a Windows console can raise `OSError`; open stdout with UTF-8.

### 2.4 Discovery with the user
The user is your controller. Protocol:
1. Ask the user to put the game in the right state (e.g. "conversation with a name box on screen"), and wait for "ready".
2. Start the hooks in the background, poll the output file for `READY`, *then* tell the user **"Go"** with exact actions and a time window.
3. Read the results only after the window ends or the user says "done".

Useful discovery passes (Unreal):
- Dump every UFunction name (`Object.keys(UE.functions)`) and grep for `SetText`, `Talk`, `Message`, `Subtitle`, `Quiz`, `Hint`, `Name`.
- Several UFunctions can share one generic native thunk, which shows up as identical hit counts on unrelated functions. Ignore those.
- Broad text logger: hook the candidate setters, record `(getObjectFullName(obj), text)` deduplicated, and let the user go through dialogue, a cutscene, a puzzle, a hint and menus. The widget paths tell you what each text is (`...TalkWindowView.WidgetTree.NameText`, `...CutsceneSubtitles...richText`, ...).

### 2.5 Locate the text in memory
Don't guess offsets by scanning objects for strings: you get pointers into code that decode as CJK garbage. Use reflection *(Layton, UE 5.x)*:

| Structure | Field | Offset |
|---|---|---|
| UObject | Class / Name (FName index) / Outer | 0x10 / 0x18 / 0x20 |
| UStruct | SuperStruct / ChildProperties (FField*) | 0x40 / 0x50 |
| FField | Class (FFieldClass*, FName at +0) / Next / Name | 0x08 / 0x18 / 0x20 |
| FProperty | Offset_Internal | 0x44 |
| FText → ITextData | display FString `{TCHAR*, int32 Num incl. NUL, int32 Max}` | +0x20 |

Walk `obj.Class → ChildProperties`, follow `Next`, then `SuperStruct`, and print `name @offset`. In Layton, `UITextBase.CustomText @0x350` points to a `UTextBlock`, whose `Text @0x1a0` is the FText. `URichTextBlock.Text` is also `@0x1a0`.

`libUnrealEngine.readFTextString` predates UE5 and returns garbage there. Read the FString at `ITextData+0x20` instead.

### 2.6 Write the script and filter the noise
Problems seen in Layton, with their fixes:

| Symptom | Cause | Fix |
|---|---|---|
| Same text arrives growing: `全`, `全ての`, `条件`, `全ての条件を` | Furigana text boxes reveal ruby segments | Collect distinct values per widget path; on flush drop any value contained in another |
| Whole block sent twice | Widget set twice on show | Use a `Set` per path; skip a block equal to one already in the batch |
| `<ruby text="よみ">漢字</>`, `<img id=.../>`, `<text_align text="..."/>` | Rich-text markup | Keep the base text / `text=` attribute, strip other tags, decode `&amp;` etc. |
| Typewriter copies of every line | Separate furigana widget animates the line | Ignore that widget path; hook the widget that receives the full line once |
| Name repeated on every line | Name widget set per bubble, lines set one by one | Hold the name until the next line, send it once, then clear |
| Labels not visible on screen (ポーズ中, 会話ログ, ...) | Control guides set while hidden | Ignore those widget names explicitly |
| Lone numbers (`004`, `0`) | Counters | Drop numeric-only strings |

Batch multi-widget UI (puzzle title + question, menus) with a debounce of about 500 ms, and send one message per batch.

### 2.7 Verify
1. `node --check <script>.js`.
2. **Replay test:** load the script with `new Function('require','trans', src + 'return {onText, flush};')`, stubbing `UE.setHook`/`getObjectFullName`. Feed it sequences captured from the live session, including the edge cases (replays, segments, hidden labels), and compare against the expected messages.
3. **Live test:** load the final file through the harness, have the user exercise each text type, and check the output.

Report the commands you ran and their results.

### 2.8 Commit
Use the eval `commit` namespace (`d = await commit.draft(); await d.commit(subject, [body lines])`) so only your lines are staged. Delete throwaway harness files. Tell the user to reload the script in Agent.

## 3. Safety rules

- **Never read arbitrary memory across the whole process.** Thread-stack guard pages turn into crashes after you touch them. Reading the first qword of each `rw-` range (what the library does) is fine. Scanning or dereferencing whole heaps crashed the game twice in Layton.
- Restrict pointer chasing to module `rw-` ranges, or check `Process.findRangeByAddress(p)` before reading.
- The game can crash anyway. Relaunch through Steam and have the user return to the same state; module addresses usually stay the same, heap addresses don't.
- Keep each Frida session short-lived and unload it before starting the next one.

## 4. Unreal library notes

`libUnrealEngine.js` finds `FNamePool` (signature `1e 01 'None' 10 03 'Byte...'`) and the `GUObjectArray` chunks, then caches every UFunction's native pointer in `UE.functions`.

UE 5.x builds whose `FUObjectItem` is `{FlagsAndRefCount, Object, SerialNumber}` (stride 0x18, Object at +8) are handled by `getGUObjectArrayByObject0`. It recognises chunk ranges by the `0x10000` header and rebases the chunk pointers onto the Object field. If initialization throws `[Init Error] GUObjectArray: null`, inspect the bytes at the base of the `0x10000`-headed ranges and extend that fallback rather than adding a parallel mechanism.
