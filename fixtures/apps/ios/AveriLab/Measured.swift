import SwiftUI
import UIKit

// The base family's cells that hold no target and ask one question of the trees or of the device
// (fixtures/apps/cells/base.json, `platforms: ["ios"]`), read by scripts/truth/measure-ios.ts in the owner's run
// (scripts/truth/batch/lab-measure-ios.ts):
// - `bare-rows`, `bare-rows-uikit` (backlog A188): a list whose rows draw something and name nothing.
// - `secure-fields` (A192): secure fields, SwiftUI's and UIKit's, to be read empty and typed into.
// - `insets`, `insets-landscape` (A219): the window's safe area and every touch, held upright or on its side.
// - `top-control`, `top-control-landscape` (A243): one control over the whole screen from y 0, held the same two ways.
// `nested-controls` (A245) is Nested.swift's.

/// The bare lists' shape: a named header over a list of `rows` plain coloured rows, so the list is the screen's one
/// scroll view and ends above nothing.
enum BareRows {
    static let swiftUI = "bare-rows"
    static let uiKit = "bare-rows-uikit"
    static let rows = 24
    static let height: CGFloat = 88

    static func colour(_ row: Int) -> UIColor { UIColor(hue: CGFloat(row % 12) / 12, saturation: 0.35, brightness: 0.95, alpha: 1) }
}

struct BareRowsScreen: View {
    @EnvironmentObject var lab: Lab
    let cell: Cell

    var body: some View {
        VStack(spacing: 0) {
            Text("Bare rows").font(.headline).padding()
            Group {
                if cell.id == BareRows.uiKit {
                    BareTable()
                } else {
                    ScrollView {
                        LazyVStack(spacing: 8) {
                            ForEach(0..<BareRows.rows, id: \.self) { row in
                                RoundedRectangle(cornerRadius: 12).fill(Color(uiColor: BareRows.colour(row))).frame(height: BareRows.height)
                            }
                        }
                        .padding(.horizontal, 16)
                    }
                    .labScroll("list", lab)
                }
            }
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { lab.scrollView("list", $0) }
        }
        .task {
            try? await Task.sleep(for: .milliseconds(800))
            lab.settled()
        }
    }
}

/// A plain UITableView whose cells hold one coloured view and no text: a feed still loading its rows.
struct BareTable: UIViewRepresentable {
    func makeUIView(context: Context) -> UITableView {
        let table = UITableView(frame: .zero, style: .plain)
        table.register(UITableViewCell.self, forCellReuseIdentifier: "bare")
        table.rowHeight = BareRows.height
        table.dataSource = context.coordinator
        return table
    }

    func updateUIView(_ table: UITableView, context: Context) {}
    func makeCoordinator() -> Rows { Rows() }

    final class Rows: NSObject, UITableViewDataSource {
        func tableView(_ table: UITableView, numberOfRowsInSection section: Int) -> Int { BareRows.rows }

        func tableView(_ table: UITableView, cellForRowAt path: IndexPath) -> UITableViewCell {
            let cell = table.dequeueReusableCell(withIdentifier: "bare", for: path)
            cell.selectionStyle = .none
            let block = cell.contentView.viewWithTag(1) ?? {
                let v = UIView(frame: cell.contentView.bounds.insetBy(dx: 16, dy: 4))
                v.tag = 1
                v.autoresizingMask = [.flexibleWidth, .flexibleHeight]
                cell.contentView.addSubview(v)
                return v
            }()
            block.backgroundColor = BareRows.colour(path.row)
            return cell
        }
    }
}

/// `secure-fields`: three secure fields of each toolkit, told apart by their placeholder: a word (`word`), four
/// bullets (`dots`: what a typed secret of four reads as) and none (`none`). Identified lab.<cell>.<tag>, the model's
/// value and focus in the state's `fields`. High on the screen, so no keyboard covers one.
struct SecureFieldsScreen: View {
    static let cell = "secure-fields"
    static let placeholders: [(tag: String, text: String)] = [("word", "Password"), ("dots", "••••"), ("none", "")]
    @EnvironmentObject var lab: Lab
    @State private var values: [String: String] = [:]
    @FocusState private var focus: String?
    let cell: Cell

    var body: some View {
        VStack(spacing: 10) {
            ForEach(Self.placeholders, id: \.tag) { p in
                let tag = "swiftui-\(p.tag)"
                SecureField(p.text, text: Binding { values[tag] ?? "" } set: { values[tag] = $0; report(tag, focus == tag) })
                    .textFieldStyle(.roundedBorder)
                    .focused($focus, equals: tag)
                    .frame(height: 36)
                    .accessibilityIdentifier("lab.\(cell.id).\(tag)")
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { lab.frame(tag, $0) }
            }
            ForEach(Self.placeholders, id: \.tag) { p in
                let tag = "uikit-\(p.tag)"
                SecureUITextField(id: "lab.\(cell.id).\(tag)", placeholder: p.text) { text, focused in
                    values[tag] = text
                    report(tag, focused)
                }
                .frame(height: 36)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { lab.frame(tag, $0) }
            }
            Spacer()
        }
        .padding()
        .onChange(of: focus) { was, now in
            if let was { report(was, false) }
            if let now { report(now, true) }
        }
        .task {
            for p in Self.placeholders { for kit in ["swiftui", "uikit"] { report("\(kit)-\(p.tag)", false) } }
            try? await Task.sleep(for: .milliseconds(800))
            lab.settled()
        }
    }

    private func report(_ tag: String, _ focused: Bool) {
        lab.field(tag, FieldState(value: values[tag] ?? "", focused: focused, error: nil))
    }
}

/// A UIKit UITextField with isSecureTextEntry, telling its text and focus as they change.
struct SecureUITextField: UIViewRepresentable {
    let id: String
    let placeholder: String
    let changed: (String, Bool) -> Void

    func makeUIView(context: Context) -> UITextField {
        let field = UITextField()
        field.isSecureTextEntry = true
        field.placeholder = placeholder.isEmpty ? nil : placeholder
        field.borderStyle = .roundedRect
        field.accessibilityIdentifier = id
        field.delegate = context.coordinator
        field.addTarget(context.coordinator, action: #selector(Told.told(_:)), for: .editingChanged)
        return field
    }

    func updateUIView(_ field: UITextField, context: Context) { context.coordinator.changed = changed }
    func makeCoordinator() -> Told { Told(changed) }

    final class Told: NSObject, UITextFieldDelegate {
        var changed: (String, Bool) -> Void
        init(_ changed: @escaping (String, Bool) -> Void) { self.changed = changed }
        @objc func told(_ field: UITextField) { changed(field.text ?? "", field.isEditing) }
        func textFieldDidBeginEditing(_ field: UITextField) { changed(field.text ?? "", true) }
        func textFieldDidEndEditing(_ field: UITextField) { changed(field.text ?? "", false) }
    }
}

/// `insets`, `insets-landscape`: a bare screen, and `top-control`, `top-control-landscape`: TopControl over all of it —
/// each reporting its bounds and safe area as they are now, whatever the device; every touch is in the state's events
/// already (TouchRecorder). LabDelegate holds each to its orientation.
struct InsetsScreen: View {
    static let upright = "insets"
    static let sideways = "insets-landscape"
    @EnvironmentObject var lab: Lab
    let cell: Cell

    var body: some View {
        ZStack {
            if cell.id == TopControl.upright || cell.id == TopControl.sideways {
                TopControl(cell: cell, lab: lab)
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { lab.frame("control", $0) }
            } else {
                Color.white
                Text(cell.id)
            }
        }
        .ignoresSafeArea()
        .onGeometryChange(for: CGSize.self) { $0.size } action: { _ in lab.windowGeometry() }
        .task {
            if LabDelegate.isSideways(cell.id) { Self.turn() }
            // The rotation and the insets it changes land within a second of the launch.
            try? await Task.sleep(for: .milliseconds(1500))
            lab.windowGeometry()
            lab.settled()
        }
    }

    @MainActor private static func turn() {
        for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) {
            scene.requestGeometryUpdate(.iOS(interfaceOrientations: .landscapeRight)) { _ in }
        }
    }
}

/// The one control of `top-control` and `top-control-landscape` (lab.<cell>.control, labelled with the cell's id), over
/// the whole screen: a tap it takes logs `tap` with its point. It lies in a scroll view that is off its top, the
/// screen's only one, which logs `statusbar` when iOS asks it to go there, and does not go.
struct TopControl: UIViewRepresentable {
    static let upright = "top-control"
    static let sideways = "top-control-landscape"
    let cell: Cell
    let lab: Lab

    func makeUIView(context: Context) -> Scroller { Scroller(cell: cell, lab: lab) }
    func updateUIView(_ view: Scroller, context: Context) {}

    final class Scroller: UIScrollView, UIScrollViewDelegate {
        private static let offTop: CGFloat = 200
        private let control = UIControl()
        private let lab: Lab

        init(cell: Cell, lab: Lab) {
            self.lab = lab
            super.init(frame: .zero)
            contentInsetAdjustmentBehavior = .never
            delaysContentTouches = false
            delegate = self
            control.backgroundColor = UIColor(red: 0.73, green: 0.87, blue: 0.98, alpha: 1)
            control.isAccessibilityElement = true
            control.accessibilityTraits = .button
            control.accessibilityLabel = cell.id
            control.accessibilityIdentifier = "lab.\(cell.id).control"
            control.addTarget(self, action: #selector(pressed(_:event:)), for: .touchUpInside)
            addSubview(control)
        }

        required init?(coder: NSCoder) { fatalError("not from a nib") }

        /// Laid out again only for a new size: a scroll view lays out on every move too.
        override func layoutSubviews() {
            super.layoutSubviews()
            guard control.bounds.size != bounds.size else { return }
            contentSize = CGSize(width: bounds.width, height: bounds.height + 2 * Self.offTop)
            contentOffset = CGPoint(x: 0, y: Self.offTop)
            control.frame = CGRect(x: 0, y: Self.offTop, width: bounds.width, height: bounds.height)
        }

        @objc private func pressed(_ sender: UIControl, event: UIEvent) {
            if let p = event.allTouches?.first?.onScreen { lab.event("tap", p) }
        }

        func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
            lab.event("statusbar", "")
            return false
        }
    }
}

/// Every cell upright, as when the app listed portrait alone, but the two `-landscape` ones, on their side. The cell is the
/// launch argument's: the system asks before the lab's model is up.
final class LabDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        Self.isSideways(UserDefaults.standard.string(forKey: "cell")) ? .landscapeRight : .portrait
    }

    static func isSideways(_ cell: String?) -> Bool { cell == InsetsScreen.sideways || cell == TopControl.sideways }
}
