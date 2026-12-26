# averi.yaml reference

Read this when you write or change `averi.yaml`. The schema is strict, and a load error says where: an unknown key is refused naming it, a value of the wrong type naming its path and the type it takes (`flows.login.steps.3.scroll_until.within.id: Expected string, received number`). A step has exactly one key, its kind (or `android`/`ios`, the platform override below); an unknown one is refused naming the kinds there are.

If the config is not in the working directory, pass `configPath:` to the tools. Paths inside the yaml resolve against the yaml file itself.

## Top-level keys

```yaml
app:
  android:
    package: com.example.dev
    apk: path/to.apk
    activity: .MainActivity     # pins the launch activity (e.g. when LeakCanary adds a second launcher)
  ios:
    bundleId: com.example.dev
    app: path/to.app
    treeSource: wda             # optional: auto (default — WebDriverAgent, idb if it cannot start), wda or idb; see troubleshooting.md
    keyboardDismiss:            # optional, ordered; acts while WebDriverAgent reads the tree (wda, or auto once it came up)
      - tap: { id: screen_title }   # a NON-interactive element whose tap does not submit
      - accessory: true             # the Done button on a number pad's accessory toolbar
credentials:                    # ${ENV} references only; never literal values
  username: ${APP_USERNAME}
  pin: ${APP_PIN}
environments:                   # optional: per-backend overrides of `credentials`
  staging:
    credentials: { username: ${STAGING_USERNAME} }   # declare only what differs
defaultEnvironment: staging     # optional; otherwise the `environment` argument or $AVERI_ENV
states: { … }
flows: { … }
```

Values come from the environment or from the gitignored `.env.averi` beside the yaml; real environment variables win. In that file a `# comment` may follow a quoted value, with a space before the `#`; an unquoted value is taken whole, `#` included. A backslash is an ordinary character: `\"` is not an escape, so put a value that holds a `"` in single quotes or in none. A flow refers to a credential as `$name`.
A step value that starts with `$` is always a credential name, so a literal `$100` is refused as an unknown credential; a `${` whose name is not letters, digits and `_` (no leading digit) is refused too, never typed as written.

## States

```yaml
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [dismiss_prompts, login]
```

- `detect` takes `element`, `state`, `any` and `all`; `any:` and `all:` need at least one condition. An element condition can carry `absent: true`, so "row visible AND card face gone" is expressible.
- A bare tree (a cold launch's decor or splash; on iOS also SpringBoard's status bar and the launching app's icon) decides no condition. An `absent:` check there is not satisfied, `ensure_state` looks again for up to ~20 s, and `wait:`/`branch:` keep polling. On iOS a `launch_app` or `launch:` also waits (up to 3 s) until the tree is the launched app's, not the app it covered — on the idb tree source (and under the default `auto` before WebDriverAgent came up) by the tree's Application label, under WebDriverAgent by its active app once WDA is running. With WebDriverAgent's build cached, the first launch on a simulator brings WDA up before it launches the app (`auto` and `wda` alike), so even that launch's wait asks WDA; without a cached build the first tree read builds and starts it, which outlasts the switch. It is therefore safe to call `ensure_state` right after `launch_app`. A ⚠ line in the reply means the wait never saw the app: read again before you trust an absence.
- A state with no `reach:` can only be detected. `ensure_state` on it fails if it is not already on screen.

## Flows

```yaml
flows:
  login:
    destructive: true        # optional; inferred from launch { clearState: true }
    requires: some_state     # optional; ensured before the first step
    steps: [ … ]
```

The recovery pass never re-runs a destructive flow, one whose `requires:` chain wipes, or the ladder's last rung.

## Steps

| Step | Shape | Notes |
|---|---|---|
| `launch` | `{ clearState: bool }`; Android: `activity`, `intent: { action, data, mimeType, categories, extras }` | `clearState: true` wipes the app's data. An `intent` without an `activity` goes to the activity whose intent filter matches, and `app.android.activity` is not applied. iOS has no intents; use deep links. |
| `tap` | element spec, optional `timeout:` | Waits for the element to appear and hold still. |
| `type` | `{ value }` | Types into the focused field; nothing is read back. Into a field that reformats as it is typed (an IBAN, an amount), use `fill`, which reads back and types a dropped tail again. It types what `fill` types. |
| `fill` | element spec + `value`, optional `clear`, `dismissKeyboard` | Typing APPENDS: pass `clear: true` whenever the field may already hold text. Printable ASCII is typed, and on iOS under WebDriverAgent (`wda`, or `auto` once it came up) also Latin, Greek, Cyrillic and Han letters, punctuation and symbols: anything else fails `cannot type U+…` before the tap (ADR 0037; references/tools.md#type_text). |
| `type_pin` | `{ value, keypad: { id_pattern: "pin_key_{digit}" } }` or `text_pattern: "{digit}"`; optional `twice: true` | Only the digits are used; a value with no digits is refused. A keypad pattern must hold `{digit}`. `twice` covers set + confirm. |
| `swipe` | `{ direction, times }` | |
| `scroll_until` | `{ element, direction?, maxSwipes?, timeout?, fully?, within? }` | `fully: true` before you measure the element, since a default stop only has its centre on screen, below the status bar and clear of anything of the app drawn over it: the rest may still be clipped or covered. With the soft keyboard up, the viewport is the screen above it. `within` is an element spec of the scroll view to swipe until the element is first read, or of an element inside it (its nearest scroll view), for a row of a list beside the screen's largest: `scroll_until: { element: { id: row_o }, within: { id: lower_list } }`. It is resolved and refused as the tool's `within` is (references/tools.md#scroll_until); a rect or a selector string is refused when the file loads, because a rect only fits one device's layout and a flow names elements by spec, as `element` does. A failure that names a list the swipes did not go over asks for an element spec of it or of an element inside it, not its rect. |
| `assert` | a LIST of element asserts: `assert: [ { element: { id: x }, text: "…" } ]`, each with at most one of `text`, `match`, `error` | A failure fails the flow, with the diff in the trace. |
| `wait` | `{ element: … }` or `{ state: … }`, `timeout:` | |
| `branch` | list of `{ when: <condition>, do: [steps] }` | The first matching arm runs. With no matching arm the step times out and fails, so cover every outcome. |
| `optional` | `[steps]` | A step whose element is absent is skipped, and so are the failures listed below. A config refusal, a tap refused on a present element, and a `fill` whose value did not land or was refused fail the flow (see below). |

For platforms that need different steps, a step can be `{ android: <step>, ios: <step> }`. Either side may be left out, and the step is then skipped on that platform.

## `optional:` semantics

- An optional `tap` gives its element ~1.5 s to appear, then skips; so does a platform override's (`{ android: { tap: … } }`). Add `timeout:` to widen that window for interstitials that wait on the network. The full window is spent on every run where the interstitial never shows, so prefer a gate state (see SKILL.md) when the alternative screen is detectable.
- An optional step is skipped when its element is absent: the trace reads `skipped … (not present)`, meaning the element was never found on a readable screen.
  - On Android the line goes on `(not present) (the tree lists only the active window: if a sheet or a dialog is open over the screen, close it first)` when the window manager does not say the app's screen is shown alone: uiautomator lists the active window only, so an element beneath a sheet or a dialog the tree does not list reads as absent. A skipped `wait:` on an element carries the same parenthesis after its `Timed out …`. On a bare last read the step is not `(not present)`: see "A bare last read" below.
  - A target that matched only 0×0 nodes is absent too, and its line says so: `(not present) (it matched only 0×0 nodes (scrolled off screen, or collapsed) — if it is in a scroll view, scroll_until it first)` — scroll to it before the optional step if it may be scrolled away.
- It is also skipped, with its own failure in the parentheses instead of `(not present)`, in exactly these cases:
  - **After averi acted on the keyboard:** a soft keyboard failure after averi pressed `back` (`Pressed back to hide the soft keyboard …`) or tapped a configured dismissal (`Tapped … to hide the soft keyboard …`). averi cannot know the element is still there.
  - **Lost on the second look:** the keyboard guard saw the element on a first look, and it did not resolve again on the second (`… the second look failed …`).
  - **An optional `scroll_until` that found its element but could not stop on it:** still clipped, covered, or under the status bar when the content ran out; under a soft keyboard that leaves nothing to judge; or out of swipes or time with the element seen.
  - **An optional `scroll_until` whose `within` matches nothing on the screen:** `scroll_until … stopped before any swipe — within … matches nothing in the tree …`. The list, like the interstitial, may not be on this screen. Its other refusals fail the flow (below).
  - **A tap (or a `type_pin` key) whose element never held still:** `Timed out … to hold still (found, but never at the same position in two consecutive reads)`, or `… (found once, but no second read came within the budget to confirm its position)` / `… (found once; the one read after the budget did not find it again)` when the device was too slow for a second read (one more is taken after the budget; a static element is tapped on it, and one it finds at a DIFFERENT position reads `found, but never at the same position in two consecutive reads` — it moved). `found on the last read` replaces `found once` when it had been seen earlier too.
  - **A tap whose element the presence check saw, then left:** `Timed out … to appear` from the tap itself, after the ~1.5 s presence check had found it. It WAS there.
  - **A tap or typing command the device refused** (an `adb` or WDA error) on a found element. This includes a `fill`'s typing or clearing command: a device error while typing is still skipped. A `fill` whose field could not be read back after the focus tap is not; it fails the flow (below).
  - **A failed `assert`:** `N/M flow asserts failed`.
  - **A step with no element of its own:** a `wait:` or `branch:` that timed out (the text names what it waited for); a `swipe` or a `type` that failed; a `launch` the device refused (not one with no `app.<platform>` section: that is a config refusal).
  - **Android: a dialog or sheet listed alone:** `Timed out … is not in the tree, which lists only the window presented on top … — close it first` (an optional `scroll_until`: its own `… element never appeared in the tree (… presented over it, … — close it first)`). uiautomator lists only the active window, so with a dialog or a bottom sheet up the screen beneath was not seen: the element is not known to be absent.
  - **A bare last read** (a launch's decor or splash, a layer holding only a spinner): the step's own failure, with `(the last UI tree read was bare, … so it could not decide this — …)` in it once. Nothing on the screen was seen yet.
  - **A dead device:** `(last UI tree read failed: …)`. The device could not be read, which is not the same as the element being missing. The skip line quotes the read error's first line, as a step's `✗` line and a rung's `⚠ reach` line do; the rest of it (idb's advice for an empty tree) follows once per reply, on a `↳ read error: …` line after the line, or the assert block, that first quotes it. The exceptions are a `fill` whose field could not be read again after its focus tap, and a read failure no wait cures: each fails the flow (below).

  The first four are skipped deliberately. Each of the others means the step got further than "the interstitial is absent": the element was found, or the step failed on something other than an element. Read such a skip as a descriptor or app bug, not a missing interstitial — except a dead device, a bare read, or an Android dialog or sheet listed alone, where nobody could see the screen: read those as the screen not being seen, not as the element being absent.
- Everything else fails the flow even inside `optional:`:
  - A config refusal: an undeclared or empty credential, an unset `${VAR}`, a PIN with no digits, a `launch` with no `app.<platform>` section in averi.yaml. A malformed `timeout:` anywhere fails when the file loads, naming its path (`flows.f.steps.0.wait.timeout: Invalid duration "5 sec" — …`), so no flow runs with one.
  - A `scroll_until` whose `within` names no scroll view for any reason but an absent match: it matches several elements, it matches one in no scroll view, the scroll view it names scrolls only the other way, or the tree lists no scroll view (idb's: `treeSource: idb`, or `auto` read through idb). No screen fixes these; the step does. The `✗` line reads `optional step not skipped: its within names no scroll view to swipe, which no screen cures — …`.
  - A `scroll_until` whose `within` names a scroll view on the screen that has no room for a swipe: the soft keyboard covers all of it but a strip, or too little of it is on screen. The list is there, so skipping would run on as if it had been scrolled. Hide the keyboard in an earlier step (Android: `dismissKeyboard: true` on the `fill` before it; iOS: a `tap:` on a neutral element such as the screen title), or add a `swipe:` step before it so more of the list shows; then run the flow again. The `✗` line reads `optional step not skipped: its within names a scroll view on this screen with no room to swipe it, which an earlier step must make — …`.
  - A tap (or a `fill`'s focus tap) on an element that IS on screen but that averi refuses to tap. The interstitial the step was written for is there. Refused means one of:
    - the element's centre is off screen, or under another node drawn over it with too little of the element showing;
    - the element is cut by its scroll container's edge to a strip too thin to tap (`… is cut at its scroll container's … edge …`; Android);
    - the element's centre is under the status bar of a portrait screen (on iOS the top safe-area inset, 62 pt on a 402x874 iPhone; on Android the visible system status bar, 66 px on a 1080x2220 phone, which an app drawn edge-to-edge lays its top under). This counts as off screen even though the centre lies inside the rect you see on screen, because a tap there goes to the status bar. A target PINNED there, in no scroll view (a layout that does not keep clear of the bar, such as a close button drawn at the very top), is refused every time, and no scroll moves it: the refusal says `it is pinned under the status bar`. Under `optional:` it fails the flow like any other refusal;
    - a soft keyboard covers it and averi sent nothing: on iOS no usable `keyboardDismiss` entry, on Android the window state and the input method disagree about the keyboard.

    The `✗` line reads `optional step not skipped: its element is present, but the tap was refused — …`.
  - A `fill` whose text did not land: the read-back shows something else (`fill: typed N characters but the field shows M …` — `shows 0` for a field that dropped every character, an empty field reading no value), the clear left text twice (`fill: field still shows … after clearing twice`), or the field could not be read again after the focus tap (`fill: could not re-read …`). The field was tapped and may hold partial text, and a half-typed form must not run on. The `✗` line reads `optional step not skipped: its field is present, but its value did not land — …`.

    This is an exception, kept on purpose: a dead device or an `adb` error during an optional fill's read-back fails the flow; elsewhere it is skipped.
  - A `fill` whose value holds a control character (`cannot type U+000A …`) or a character the project cannot type (`cannot type U+…`: non-ASCII on idb and Android; under WebDriverAgent (`wda`, or `auto` once it came up), an emoji or another script). The `✗` line reads `optional step not skipped: averi refused its value before anything was typed — …`.

    For each of these five, inside a `reach:` ladder averi then checks `detect` once more: if the rung already reached the state, the call passes. Otherwise the ladder stops there and does NOT escalate to the next rung, even when a later rung might have cleared the screen, because that rung may be the destructive one. Fix the step (`scroll_until` the element first, configure a dismissal, or hide the keyboard in an earlier step) or the screen. For a target pinned under the status bar only the screen's layout can be fixed.
  - A tree read no wait cures: `idb cannot read the UI tree: the simulator's accessibility service named no frontmost application`. idb's accessibility service stays so until the simulator reboots, so nobody can see the screen, and no re-run, relaunch or later rung cures it: the ladder stops there, with no second look at `detect`. Reboot the simulator as the error says, or read through WebDriverAgent.
- Since 2026-10-08 a `tap:` or `fill:` on an element whose centre is off screen FAILS the flow, and since 2026-10-09 inside `optional:` too. Before, the tap went to a point off the screen and the step passed; the failure surfaced steps later. Add a `scroll_until` before such a step (`fully: true` if the element sits at a screen edge).

## `dismissKeyboard` on `fill`

- **Android:** presses `back` unless averi can see the keyboard is already hidden. If the input method says a keyboard is up but the window gives it no area (a keyboard still coming up, for example), it presses nothing and the trace has a `⚠ fill` line saying so. A floating Gboard is pressed `back` for like a docked one (measured on Android 13).
- **iOS under WebDriverAgent (`wda`, or `auto` once it came up):** when the keyboard is up, taps the usable `keyboardDismiss` entries in order, the next only when the one before left the keyboard up, until it is gone. Once an entry was tapped and the keyboard is still up after the last, the fill fails (`Tapped id:"…" at (x,y) to hide the soft keyboard after the fill, but it is still up …`): a tap may have changed the screen. Unlike the guard before a tap, it never tries averi's own drag: the drag is anchored on a target, and a fill's dismissal has none. With no usable entry nothing is tapped, and a `⚠ fill` line says the keyboard was left up.
- **iOS on idb's tree (`treeSource: idb`, or `auto` read through idb):** has no effect: the tree marks no keyboard.

No key hides the iOS keyboard without side effects: the return key submits. A flow that needs to submit taps the app's own submit control.
