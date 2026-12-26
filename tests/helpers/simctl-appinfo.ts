export const appinfo = (
  display: string | undefined,
  name: string | undefined,
  bin: { path?: string; executable?: string } = {},
): string =>
  '{\n' +
  '    ApplicationType = System;\n' +
  `    CFBundleExecutable = ${bin.executable ?? 'Contacts'};\n` +
  (display === undefined ? '' : `    CFBundleDisplayName = ${display};\n`) +
  '    CFBundleIdentifier = "com.apple.MobileAddressBook";\n' +
  (name === undefined ? '' : `    CFBundleName = ${name};\n`) +
  '    GroupContainers =     {\n        "group.com.apple.contacts" = "file:///tmp/x/";\n    };\n' +
  (bin.path === undefined ? '' : `    Path = "${bin.path}";\n`) +
  '}\n';

/** Verbatim as recorded: docs/bugs/2026-10-09-ios-launch-app-reads-previous-apps-tree.md. */
export const BANK_APPINFO =
  '{\n' +
  '    ApplicationType = User;\n' +
  '    Bundle = "file:///Users/tester/Library/Developer/CoreSimulator/Devices/37956039-94EA-4F51-93E5-94F7723A4578/data/Containers/Bundle/Application/95E78B94-6D6B-4B15-8D47-45D88DDC2ABD/Internal.app/";\n' +
  '    BundleContainer = "file:///Users/tester/Library/Developer/CoreSimulator/Devices/37956039-94EA-4F51-93E5-94F7723A4578/data/Containers/Bundle/Application/95E78B94-6D6B-4B15-8D47-45D88DDC2ABD/";\n' +
  '    CFBundleDisplayName = "Skeleton Internal";\n' +
  '    CFBundleExecutable = Internal;\n' +
  '    CFBundleIdentifier = "com.finshape.dbosbanking";\n' +
  '    CFBundleName = Internal;\n' +
  '    CFBundleShortVersionString = "0.5.2";\n' +
  '    CFBundleVersion = 0;\n' +
  '    DataContainer = "file:///Users/tester/Library/Developer/CoreSimulator/Devices/37956039-94EA-4F51-93E5-94F7723A4578/data/Containers/Data/Application/27AF5801-71E8-4354-A3A8-7C83C4B7FD24/";\n' +
  '    GroupContainers =     {\n' +
  '    };\n' +
  '    IsAppClip = 0;\n' +
  '    IsDeveloperApp = 1;\n' +
  '    IsFirstParty = 0;\n' +
  '    IsHidden = 0;\n' +
  '    IsRemovable = 1;\n' +
  '    Path = "/Users/tester/Library/Developer/CoreSimulator/Devices/37956039-94EA-4F51-93E5-94F7723A4578/data/Containers/Bundle/Application/95E78B94-6D6B-4B15-8D47-45D88DDC2ABD/Internal.app";\n' +
  '    SBAppTags =     (\n' +
  '    );\n' +
  '}\n';
