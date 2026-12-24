import SwiftUI
import UIKit

// `nested-controls` (fixtures/apps/cells/base.json, backlog A245), the iOS twin of Android's views-nested
// (ViewsNested.kt): a control with a second one over its centre, in SwiftUI and in UIKit. Rows, top to bottom, SwiftUI's
// first: `inside`, a button in the target; `beside`, a button drawn over it; `handler`, a view drawn over it with a tap
// gesture and no button role; `beneath`, a button the target is drawn over, which shows nothing. Each row is a 300x64
// target (lab.<cell>.<kit>.<row>) and a 100x40 control at its centre (lab.<cell>.<kit>.<row>.over); a tap logs `tap`
// with the tag of the one that took it, and both frames are reported.

struct NestedScreen: View {
    static let cell = "nested-controls"
    static let rows = ["inside", "beside", "handler", "beneath"]
    static let over = CGSize(width: 100, height: 40)
    static let targetColour = UIColor(red: 0.12, green: 0.53, blue: 0.9, alpha: 1)
    static let overColour = UIColor(red: 0.99, green: 0.85, blue: 0.21, alpha: 1)
    @EnvironmentObject var lab: Lab
    let cell: Cell

    var body: some View {
        VStack(spacing: 20) {
            ForEach(Self.rows, id: \.self) { NestedRow(cell: cell, row: $0) }
            ForEach(Self.rows, id: \.self) { row in
                let tag = "uikit.\(row)"
                NestedUIKitRow(cell: cell, row: row, lab: lab)
                    .frame(width: Slot.size.width, height: Slot.size.height)
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { f in
                        lab.frame(tag, f)
                        lab.frame("\(tag).over", Self.overFrame(in: f))
                    }
            }
        }
        .task {
            try? await Task.sleep(for: .milliseconds(800))
            lab.settled()
        }
    }

    static func overFrame(in target: CGRect) -> CGRect {
        CGRect(x: target.midX - over.width / 2, y: target.midY - over.height / 2, width: over.width, height: over.height)
    }
}

/// One SwiftUI row.
struct NestedRow: View {
    @EnvironmentObject var lab: Lab
    let cell: Cell
    let row: String

    var body: some View {
        let tag = "swiftui.\(row)"
        ZStack {
            if row == "beneath" { button("\(tag).over", NestedScreen.over, NestedScreen.overColour) }
            button(tag, Slot.size, NestedScreen.targetColour) {
                if row == "inside" { button("\(tag).over", NestedScreen.over, NestedScreen.overColour) }
            }
            if row == "beside" { button("\(tag).over", NestedScreen.over, NestedScreen.overColour) }
            if row == "handler" {
                named("\(tag).over", Color(uiColor: NestedScreen.overColour)
                    .frame(width: NestedScreen.over.width, height: NestedScreen.over.height)
                    .onTapGesture { lab.event("tap", "\(tag).over") }
                    .accessibilityElement())
            }
        }
    }

    private func button(_ tag: String, _ size: CGSize, _ colour: UIColor, @ViewBuilder inner: () -> some View = { EmptyView() }) -> some View {
        named(tag, Button { lab.event("tap", tag) } label: {
            ZStack {
                Color(uiColor: colour)
                inner()
            }
            .frame(width: size.width, height: size.height)
        }
        .buttonStyle(Flat()))
    }

    private func named(_ tag: String, _ view: some View) -> some View {
        view
            .accessibilityIdentifier("lab.\(cell.id).\(tag)")
            .accessibilityLabel(tag)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { lab.frame(tag, $0) }
    }
}

/// One UIKit row: two UIButtons, `handler`'s second a plain view with a tap recognizer.
struct NestedUIKitRow: UIViewRepresentable {
    let cell: Cell
    let row: String
    let lab: Lab

    func makeUIView(context: Context) -> UIView {
        let tag = "uikit.\(row)"
        let holder = UIView(frame: CGRect(origin: .zero, size: Slot.size))
        let target = button(tag, NestedScreen.targetColour, holder.bounds)
        let at = NestedScreen.overFrame(in: holder.bounds)
        let over = row == "handler" ? named(TappedView { [lab] in lab.event("tap", "\(tag).over") }, "\(tag).over", NestedScreen.overColour, at) : button("\(tag).over", NestedScreen.overColour, at)
        switch row {
        case "inside":
            holder.addSubview(target)
            target.addSubview(over)
        case "beneath":
            holder.addSubview(over)
            holder.addSubview(target)
        default:
            holder.addSubview(target)
            holder.addSubview(over)
        }
        return holder
    }

    func updateUIView(_ view: UIView, context: Context) {}

    private func button(_ tag: String, _ colour: UIColor, _ frame: CGRect) -> UIView {
        let button = UIButton(type: .custom)
        button.addAction(UIAction { [lab] _ in lab.event("tap", tag) }, for: .touchUpInside)
        return named(button, tag, colour, frame)
    }

    private func named(_ view: UIView, _ tag: String, _ colour: UIColor, _ frame: CGRect) -> UIView {
        view.frame = frame
        view.backgroundColor = colour
        view.accessibilityLabel = tag
        view.accessibilityIdentifier = "lab.\(cell.id).\(tag)"
        return view
    }

    /// A view that takes taps with a recognizer: an accessibility element with no trait of a control.
    final class TappedView: UIView {
        private let tapped: () -> Void

        init(_ tapped: @escaping () -> Void) {
            self.tapped = tapped
            super.init(frame: .zero)
            isAccessibilityElement = true
            addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(fire)))
        }

        required init?(coder: NSCoder) { fatalError("not from a nib") }
        @objc private func fire() { tapped() }
    }
}
