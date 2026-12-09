# Tutorial: writing your first Agent script

This tutorial teaches you how to make [Agent](https://github.com/0xDC00/agent) extract text from a game that has no script yet. It uses the real example of *Professor Layton and the New World of Steam* (Unreal Engine 5, Steam) and explains the reasoning at each step, so you can apply it to other games.

You don't need to be a reverse engineer. You need to be comfortable reading JavaScript, running commands in a terminal, and trying things repeatedly.

---

## Part 0: Concepts

**Hooking.** A game draws text by calling functions such as "set the text of this label to X". Agent uses [Frida](https://frida.re) to insert itself into the running game and *intercept* (hook) one of those functions. Each time the game calls it, your code runs first or afterwards and can read the text.

**A script** is one JavaScript file from this repository. It:
1. finds the function to hook,
2. reads the text when it's called,
3. cleans and filters it,
4. passes it to `trans.send`, and Agent shows and translates it.

**Helper libraries** (`lib*.js`) do the hard engine-specific parts. For example, `libUnrealEngine.js` can find any Unreal function by name, and `libYuzu.js` hooks Switch games inside the Yuzu emulator. Use a helper when one fits your game.

**Widget paths.** In Unreal, every UI element has a full name like
`/Engine/Transient.GameEngine.BP_LTGameInstance_C.WBP_TalkEventRoot_C.WidgetTree.TalkWindowView.WidgetTree.NameText`.
Read it right to left: this is the *NameText* inside the *TalkWindowView* inside the *talk event* screen. These names are how you tell dialogue apart from menus.

---

## Part 1: Set up

1. Install **Python 3** and run `pip install frida`.
2. Install **Node.js** (used only for syntax checks).
3. Clone this repository (or your fork) and create a branch:
   ```sh
   git switch -c my-game-name
   ```
4. Install the game and start it at least once.

> Why use Frida outside Agent? Agent is the end product. While you are still exploring, you'll load and unload dozens of experiments, and a small Python runner (Part 4) makes that much faster.

---

## Part 2: Learn what you're dealing with

### Find the real executable
Open the game folder. Many Steam games start through a small launcher. In our example:

```
LaytonGame.exe            <- launcher
LaytonGame.ini            -> ApplicationPath=L5LT_UE\Binaries\Win64\LaytonGame-Win64-Shipping.exe
```

The process you'll attach to is `LaytonGame-Win64-Shipping.exe`.

### Identify the engine

| You see | Engine | Helper |
|---|---|---|
| `Engine\`, `Content\Paks\*.pak` (+ `.utoc/.ucas` = UE5) | Unreal | `libUnrealEngine.js` |
| `GameName_Data\Managed\*.dll` | Unity (Mono) | `libMono.js` |
| `*.xp3` archives | KiriKiri | `libPCKiriKiriZ.js` |
| The game runs in an emulator | depends | `libYuzu.js`, `libPPSSPP.js`, `libVita3k.js`, ... |

### Look at an existing script for the same engine
Open `PC_Steam_Unreal_OCTOPATH_TRAVELER_0.js`. It's about 100 lines and shows the whole pattern: hook a `SetText`, get the widget's name, compare it against the widgets you want, send the text. Your script will look similar.

---

## Part 3: Find the functions that show text

With an Unreal helper, you can list every scripted function in the game. First, list the game's own module:

```sh
strings -e l LaytonGame-Win64-Shipping.exe | grep '^/Script/' | sort -u
```

Most entries are engine modules. The odd one out, `/Script/L5LT_UE`, is the game.

After attaching (Part 4), print all function names and search them:

```js
for (const name of Object.keys(UE.functions))
    if (/L5LT_UE.*(Text|Talk|Message|Subtitle|Quiz)/.test(name)) send(name);
```

In our example this turned up promising names such as:

```
/Script/L5LT_UE.UITextBase:SetText
/Script/L5LT_UE.TalkEventTextWindowView:SetTalk
/Script/L5LT_UE.UWViewSubtitles:SetDialogueText
/Script/UMG.RichTextBlock:SetText
```

You won't know yet which ones matter. The next part finds out.

---

## Part 4: The experiment loop

Create a small runner, `run.py`, outside the repository:

```python
import frida, sys, time, json
lib  = open("C:/path/to/scripts/libUnrealEngine.js", encoding="utf8").read()
user = open(sys.argv[1], encoding="utf8").read()
src = ("const module={exports:{}};let exports=module.exports;"
       "(function(module,exports){" + lib + "})(module,exports);"
       "const UE=module.exports;" + user + "\nsend('READY');")
src = "setTimeout(function(){try{" + src + "}catch(e){send('ERR '+e.stack)}},0);"

session = frida.attach("LaytonGame-Win64-Shipping.exe")
script = session.create_script(src)
out = open(sys.argv[2], "w", encoding="utf8")
script.on("message", lambda m, d: (out.write(json.dumps(m.get("payload", m), ensure_ascii=False) + "\n"), out.flush()))
script.load()
time.sleep(float(sys.argv[3]))   # keep hooks alive this many seconds
script.unload(); session.detach()
```

Usage: `python run.py experiment.js output.txt 120`. Wait until `READY` appears in `output.txt`, then play the game.

Notes:
- The `setTimeout` wrapper matters. The library takes a few seconds to start, and Frida gives up if loading takes too long.
- Write results to a file, not the console. Japanese text can crash the Windows console.

### Experiment 1: which widgets receive text?

```js
function name(o) { try { return UE.getObjectFullName(o); } catch { return "?"; } }
const seen = {};
UE.setHook("/Script/L5LT_UE.UITextBase:SetText", {
    onEnter(args) { this.o = args[0]; },
    onLeave() {
        const n = name(this.o);
        if (seen[n]) return; seen[n] = 1;
        send(n);
    }
});
```

Run it, then talk to someone in the game. You'll see names such as
`...TalkWindowView.WidgetTree.NameText` and `...TalkWindowView.WidgetTree.TalkText`. Those are the speaker and the line.

---

## Part 5: Read the actual text

You know which widget changes, but not where its text lives. Guessing offsets ("try every 8 bytes and see if a string comes out") mostly produces garbage. Unreal describes its own objects, so ask it instead.

Every class has a list of properties with names and offsets. Walking that list (see the offsets table in [`AGENT_GUIDE.md`](AGENT_GUIDE.md#25-locate-the-text-in-memory)) printed this for our widget:

```
UITextBase.CustomText  @350    <- pointer to a TextBlock
TextBlock.Text         @1a0    <- the FText we want
```

An `FText` points to a text-data object, and on this engine version the visible string sits 0x20 bytes into it:

```js
function readFText(address) {
    const textData = address.readPointer();
    if (textData.isNull()) return "";
    const str = textData.add(0x20).readPointer();
    const len = textData.add(0x28).readS32();      // includes the terminating NUL
    return (str.isNull() || len <= 1) ? "" : str.readUtf16String(len - 1);
}
```

So the speaker's name is `readFText(widget.add(0x350).readPointer().add(0x1a0))`. When we printed it, we got **ポーター**. That one readable name confirmed the whole chain.

---

## Part 6: Turn raw text into clean lines

Real games are messy. These are the problems we hit, and they're common.

1. **Typewriter effects.** One widget received `何`, `何か`, `何かお`, ... one character at a time. A different widget (`TalkText`) received the full line once. Hook the one that gets the finished line.
2. **Furigana markup.** Rich text looks like `<ruby text="せんせい">先生</>`. Keep the base text:
   ```js
   s.replace(/<ruby[^>]*>(.*?)<\/>/g, "$1").replace(/<[^>]*>/g, "")
   ```
3. **Segmented reveals and repeats.** Puzzle text arrived as `全`, `全ての`, `条件`, `全ての条件を`, ..., and sometimes the whole sequence repeated. The fix: collect every value for a short time (500 ms), drop any value that is contained in another, and send what's left once.
4. **Speaker names.** The name widget is set once per speech bubble, while lines arrive one by one. Remember the name and attach it to the next line only.
5. **Invisible labels.** Some widgets get text while hidden (a "pause" label, for example). If players report text that isn't on screen, find its widget name and ignore it.

Each fix came from looking at real output and asking why a line looked wrong. Expect to go round this loop several times.

---

## Part 7: Write the real script

Start from the header used by every script:

```js
// ==UserScript==
// @name         Professor Layton and the New World of Steam
// @version      1.0.0
// @author       you
// @description  Steam
// * LEVEL-5
//
// https://store.steampowered.com/app/3384600/
// ==/UserScript==

const UE = require("./libUnrealEngine.js");
const handlerLine = trans.send((s) => s, "250+");
```

Then add your hooks and filters. Name the file to match the others, e.g. `PC_Steam_Unreal_<Title>.js`. The finished example is `PC_Steam_Unreal_Professor_Layton_and_the_New_World_of_Steam.js`; read it alongside this section.

---

## Part 8: Test it

1. **Syntax:** `node --check PC_Steam_Unreal_<Title>.js`
2. **Live in your runner:** load the real script with `trans` replaced by a stub that prints, e.g. `const trans={send:(f)=>(t)=>send('LINE '+f(t))};`, and the `require` line removed. Then play dialogue, a cutscene, a puzzle, a hint and a menu.
3. **In Agent:** load the script the normal way and play for a while.

Optionally, save some real captured sequences and write a tiny Node test that feeds them to your filter functions. That catches regressions when you tweak the filters later.

---

## Part 9: Share it

Commit on your branch and open a pull request. In the description, list what is captured (dialogue, cutscenes, puzzles, ...) and the game version you tested.

---

## Troubleshooting

| Problem | What to try |
|---|---|
| `Function not found: ...` | The name is wrong or the class isn't loaded yet. Print `Object.keys(UE.functions)` and search for it. |
| `[Init Error] GUObjectArray: null` | The library doesn't understand this engine build. See "Unreal library notes" in `AGENT_GUIDE.md`. |
| The game crashes when you attach | Don't scan or read all of memory; read only specific objects. Restart the game and try again. |
| Text is garbage (random CJK) | You're reading a pointer to code, not to a string. Find the real field offset with reflection (Part 5). |
| Nothing is printed | The function you hooked isn't called for that text. Go back to Experiment 1 and try other setters. |
| `ReferenceError: Breakpoint is not defined` | That helper only works inside Agent. Use `UE.setHook` in your runner. |
| Same line printed many times | Add deduplication. See Part 6, item 3. |
