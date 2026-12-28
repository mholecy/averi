# AveriLabRN — the truth lab's React Native app

The third lab app (docs/plans/2026-10-15-ground-truth-lab-app.md, round 7): React Native's own controls, which the
native lab apps (`fixtures/apps/ios`, SwiftUI; `fixtures/apps/android`, Compose) cannot build. It builds the
`react-native` family of the cell catalog alone (`fixtures/apps/cells/react-native.json`;
`scripts/truth/schema.ts#appOf`) — first `rn-field`, calibration.json #18's field half: an RN `TextInput` under its
floating label, the field with an icon, a multiline field. Then `rn-banner` (round 9, LR3), `rn-format` (D18: fields
that reformat as typed, src/format.ts) and `rn-format-eager` (L7: an IBAN with an eager space as each group of four
ends, D60's live path, and a phone in threes; the live forms cases rfe1–rfe3). Its eager field has a backspace trap
by design: a backspace over the eager space has it added straight back. `rn-spinner` (an `<ActivityIndicator>`) and
`rn-disabled` (a `Pressable` with `disabled` beside its enabled twin) are static screens with no targets: how each
tree source spells React Native's spinner and a control it disables (backlog D37/D50, D66). `rn-wrapper` and `rn-row`
(src/Flattened.tsx, backlog A230): a target inside its own `testID` wrapper, and a `testID` row with its own link,
which React Native mounts beside each other; each with controls that are real covers. `rn-rtl` (src/Rtl.tsx, Android
only, backlog A232): a target and an opaque panel in a slot View whose `direction` the cell sets, right to left or left to
right. `rn-bare-rows` and `rn-secure`
(src/Measured.tsx, iOS only) are read by the owner's measurement run (`scripts/truth/batch/lab-measure-ios.ts`, backlog
A188 and A192).

React Native 0.88.0 from the community CLI's bare template (`@react-native-community/cli@20.2.0 init`), the new
architecture, Hermes; no Expo. Bundle `dev.averi.lab.rn` on iOS, package `dev.averi.lab.rn` on Android — beside the
native lab app (`dev.averi.lab`), never in its place.

## The lab's contract

The same as the native apps' (`scripts/truth/schema.ts`): one cell per launch, chosen by the launch argument
`-cell <id>` (iOS) or the intent extra `cell` (Android), handed to `App.tsx` as the root's initial property; the state
file `lab-state.json` (iOS: the data container's `Documents/`; Android: `files/`, read with `run-as`), whose frames are
in the tree's units (points on iOS, screen pixels on Android) and whose `touch` events are every touch the app's
windows receive before anything handles it. The JS model (`src/lab.ts`) owns the state; a small native module
(`ios/AveriLabRN/LabStateFile.m`, `android/…/LabStateFile.kt`) owns the file and the touch log and writes the two
merged. The catalog is the generated `../cells.json`, read at bundle time (`metro.config.js` watches `fixtures/apps`).

The harness drives it with `--app react-native` (`scripts/truth/lab-device.ts#LAB_APP`): its captures go to runs of
their own, `tests/fixtures/truth/ios-rn-iphone17-ios27` and `android-rn-averi_lab-api33` (manifest `app`
`AveriLabRN`); the Android development build's go to `android-rn-dev-averi_lab37-api37`.

## Build (outside the sandbox: network installs and the builds)

```sh
cd fixtures/apps/rn
npm install                       # node_modules here, not the repo root's
(cd ios && pod install)           # Pods, not committed

# iOS: a Release build for the simulator — the JS bundled in, no Metro needed
(cd ios && xcodebuild -workspace AveriLabRN.xcworkspace -scheme AveriLabRN -configuration Release \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath build/dd \
  CODE_SIGNING_ALLOWED=NO build)
xcrun simctl install 3AB1E82E-47C1-4BEF-9F89-1FF62DBBC348 \
  ios/build/dd/Build/Products/Release-iphonesimulator/AveriLabRN.app

# Android: the release variant (the JS bundled in), debuggable so run-as reads the state file; arm64-v8a only.
# JDK 17: the lab build's lookup (scripts/truth/batch/lab-lines.ts#jdk17Of) — JAVA_HOME if it is a JDK 17,
# else `/usr/libexec/java_home -v 17`, else the first *.jdk in /Library/Java/JavaVirtualMachines, then in
# ~/Library/Java/JavaVirtualMachines, whose release says 17 and that has bin/javac (e.g. zulu-17.jdk/Contents/Home;
# java_home finds none inside the agent's sandbox). The line below keeps a JAVA_HOME already set — keep it only if it
# is a JDK 17 (unlike the lab build's lookup, this line does not check it); if it is still
# empty, set it to the folder JDK by hand, e.g. export JAVA_HOME=/Library/Java/JavaVirtualMachines/zulu-17.jdk/Contents/Home
export JAVA_HOME="${JAVA_HOME:-$(/usr/libexec/java_home -v 17 2>/dev/null)}"
(cd android && ./gradlew assembleRelease)
adb -s emulator-5554 install -r android/app/build/outputs/apk/release/app-release.apk
```

After a catalog change (`node --import tsx scripts/truth/catalog.ts`), rebuild both: the catalog is in the bundle. On
Android `./gradlew assembleRelease` alone is not enough: React Native's bundle task does not count `../cells.json` among
its inputs, so when nothing else changed Gradle calls it up to date and the APK keeps the old catalog. Make it run:

```sh
(cd android && ./gradlew :app:createBundleReleaseJsAndAssets --rerun :app:assembleRelease)
```

Gate B builds and installs the Android app so itself, for its `react-native` block
(`scripts/truth/batch/android-rn.ts`).

### The Android development build

Its screens lie under React Native's DebuggingOverlay, as a consumer's do while they develop. `-PlabDev` bundles the JS
into the debug APK, so no Metro is needed; the app must not find one either, or it would run that server's bundle, so its
port is one nothing answers on:

```sh
(cd android && ./gradlew -PlabDev -PreactNativeDevServerPort=9 :app:createBundleDebugJsAndAssets --rerun \
  :app:assembleDebug)
adb -s emulator-5556 install -r android/app/build/outputs/apk/debug/app-debug.apk   # the averi_lab37 AVD
```

The first such build on a host downloads React Native's debug libraries. `src/debug/AndroidManifest.xml` takes out the
local-network permission they declare: on API 37 its prompt would lie over the app's first screen. It does so for
every debug build, so an ordinary one that loads its JS from Metro may not reach Metro on API 37. The capture and the
live golden take this build with `--dev-build`, on `averi_lab37` only:

```sh
node --import tsx scripts/truth/capture-android.ts --serial emulator-5556 --app react-native --dev-build \
  --cells rn-field,rn-wrapper,rn-row --out tests/fixtures/truth/android-rn-dev-averi_lab37-api37
node --import tsx scripts/truth/live.ts --serial emulator-5556 --app react-native --dev-build \
  --groups forms,visibility --cases <id>,<id> --record <file>.json
```

## Run

```sh
xcrun simctl launch 3AB1E82E-47C1-4BEF-9F89-1FF62DBBC348 dev.averi.lab.rn -cell rn-field
adb -s emulator-5554 shell am start -n dev.averi.lab.rn/.MainActivity --es cell rn-field

# capture (repo root): the lab simulator and the averi_lab AVD only, one at a time
node --import tsx scripts/truth/capture.ts --udid 3AB1E82E-47C1-4BEF-9F89-1FF62DBBC348 --app react-native \
  --family react-native --out tests/fixtures/truth/ios-rn-iphone17-ios27
node --import tsx scripts/truth/capture-android.ts --serial emulator-5554 --app react-native \
  --family react-native --out tests/fixtures/truth/android-rn-averi_lab-api33

# live golden: the RN forms cases and the visibility cases of its truth
node --import tsx scripts/truth/live.ts --udid 3AB1E82E-47C1-4BEF-9F89-1FF62DBBC348 --app react-native \
  --groups forms,visibility --record docs/truth/live-records/<file>.json
node --import tsx scripts/truth/live.ts --serial emulator-5554 --app react-native --groups forms,visibility \
  --record docs/truth/live-records/<file>.json
```

`node_modules`, `ios/Pods`, `ios/build`, `android/build`, `android/app/build` and the JS bundle stay out of git
(`.gitignore`).
