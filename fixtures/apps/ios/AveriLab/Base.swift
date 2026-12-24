import SwiftUI
import UIKit

// The base family (fixtures/apps/cells/base.json): the coloured-target host every coloured-target cell is drawn on —
// four slots down the screen, each target a solid rectangle of its own colour reporting its frame. The `open` cell is
// this host alone; a presented cell raises its layer over it (Presented.swift#PresentedLayer, which also marks the
// state ready). `card-tall` (backlog D89) is the host with its one target drawn tall (TallCard). `open-disabled`
// (backlog D66) is no host: DisabledScreen's buttons, disabled and enabled.

/// Where a slot's target is centred, in points from the screen's top-left: four rows down the screen, clear of the
/// status band (62 pt on the iPhone 17).
enum Slot {
    static let size = CGSize(width: 300, height: 64)
    static func centre(_ slot: Int, in screen: CGSize) -> CGPoint {
        CGPoint(x: screen.width / 2, y: 142 + CGFloat(slot) * 180)
    }
}

/// `card-tall`'s one target: Slot's width, from 10 % of the screen's height to 90 %, centred — no scroll view, so a
/// stroke over the screen box touches down and lifts off on it.
enum TallCard {
    static let cell = "card-tall"
    static let top: CGFloat = 0.1
    static let height: CGFloat = 0.8
}

/// One target: a solid rectangle of its own colour, `size` (a slot's, or TallCard's), no visible text, its action
/// logged; its frame reported in screen coordinates (`.global` — the window fills the screen).
struct TargetView: View {
    @EnvironmentObject var lab: Lab
    let cell: Cell
    let target: Target
    var size: CGSize = Slot.size

    var body: some View {
        Button {
            lab.event("tap", target.tag)
        } label: {
            Rectangle().fill(Color(hex: target.color))
        }
        .buttonStyle(Flat())
        .frame(width: size.width, height: size.height)
        .accessibilityIdentifier("lab.\(cell.id).\(target.tag)")
        .accessibilityLabel("Target \(target.tag)")
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { lab.frame(target.tag, $0) }
    }
}

/// No pressed highlight: a screenshot taken during a probe tap must still show the target's own colour.
struct Flat: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label }
}

/// The targets beneath the layer, each at its slot (`card-tall`'s TallCard); the cell's layer (none for `open`) raised
/// by PresentedLayer.
struct CellScreen: View {
    @EnvironmentObject var lab: Lab
    let cell: Cell

    var body: some View {
        GeometryReader { geo in
            let screen = CGSize(width: geo.size.width + geo.safeAreaInsets.leading + geo.safeAreaInsets.trailing,
                                height: geo.size.height + geo.safeAreaInsets.top + geo.safeAreaInsets.bottom)
            ZStack(alignment: .topLeading) {
                Color.white
                ForEach(cell.targets.filter { !$0.onLayer }, id: \.tag) { t in
                    if cell.id == TallCard.cell {
                        TargetView(cell: cell, target: t, size: CGSize(width: Slot.size.width, height: screen.height * TallCard.height))
                            .position(x: screen.width / 2, y: screen.height * (TallCard.top + TallCard.height / 2))
                    } else {
                        TargetView(cell: cell, target: t).position(Slot.centre(t.slot, in: screen))
                    }
                }
            }
            .frame(width: screen.width, height: screen.height)
            .ignoresSafeArea()
        }
        .ignoresSafeArea()
        .modifier(PresentedLayer(cell: cell))
    }
}

/// The base family's screen: open-disabled's buttons (DisabledScreen), a measured cell's (Measured.swift, Nested.swift), else the
/// coloured-target host.
struct BaseScreen: View {
    let cell: Cell

    var body: some View {
        switch cell.id {
        case DisabledScreen.cell: DisabledScreen(cell: cell)
        case BareRows.swiftUI, BareRows.uiKit: BareRowsScreen(cell: cell)
        case SecureFieldsScreen.cell: SecureFieldsScreen(cell: cell)
        case InsetsScreen.upright, InsetsScreen.sideways, TopControl.upright, TopControl.sideways: InsetsScreen(cell: cell)
        case NestedScreen.cell: NestedScreen(cell: cell)
        default: CellScreen(cell: cell)
        }
    }
}

/// `open-disabled`: a SwiftUI Button `.disabled(true)` (lab.<cell>.off, "Disabled"), its enabled twin (lab.<cell>.on,
/// "Enabled") and a UIKit UIButton with isEnabled false (DisabledUIButton, lab.<cell>.uikit-off, "UIKit disabled"),
/// down the screen's middle; ready once drawn. A press of a button that takes it logs its `tap`.
struct DisabledScreen: View {
    static let cell = "open-disabled"
    @EnvironmentObject var lab: Lab
    let cell: Cell

    var body: some View {
        ZStack {
            Color.white
            VStack(spacing: 80) {
                Button("Disabled") { lab.event("tap", "off") }
                    .buttonStyle(.borderedProminent)
                    .disabled(true)
                    .accessibilityIdentifier("lab.\(cell.id).off")
                Button("Enabled") { lab.event("tap", "on") }
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("lab.\(cell.id).on")
                DisabledUIButton(id: "lab.\(cell.id).uikit-off", title: "UIKit disabled")
                    .frame(width: 200, height: 44)
                    .disabled(true)
            }
        }
        .ignoresSafeArea()
        .task {
            try? await Task.sleep(for: .milliseconds(800))
            lab.settled()
        }
    }
}

/// A UIKit system UIButton titled `title`, identified `id`, with isEnabled false — a UIKit screen's disabled control.
/// SwiftUI writes a hosted UIControl's isEnabled from its environment, so isEnabled set in makeUIView alone did not
/// hold (captured 2026-12-03: drawn blue, idb `enabled: true`, WDA `isEnabled` 1); the caller's `.disabled(true)` and
/// updateUIView keep it false.
struct DisabledUIButton: UIViewRepresentable {
    let id: String
    let title: String

    func makeUIView(context: Context) -> UIButton {
        let button = UIButton(type: .system)
        button.setTitle(title, for: .normal)
        button.accessibilityIdentifier = id
        button.isEnabled = false
        return button
    }

    func updateUIView(_ button: UIButton, context: Context) { button.isEnabled = false }
}
