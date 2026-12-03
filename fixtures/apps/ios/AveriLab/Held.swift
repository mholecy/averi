import SwiftUI
import UIKit

// The held family (fixtures/apps/cells/held.json, backlog D30): screens that render late, for the live golden's
// `ensure` group (scripts/truth/live-ensure.ts) — ensure_state's second look on a device, ADR 0033's held "no" — and
// one static screen of spinners.
//
// - `held-no`: ready at once while it draws nothing — plain white, no accessibility element: a bare tree
//   (src/ui-tree/bare-tree.ts; tests/truth/held-bare.test.ts) — for the catalog's `held.bareMs` (6 s: long, so the
//   launch rarely outruns the call); then Text "Welcome" and Button "Continue"; Continue shows Text "Home".
// - `held-no-spinner`: the same, with `held.spinnerMs` (4 s) of an unlabelled ProgressView (UIActivityIndicatorView
//   beneath) between the bare phase and Welcome.
// - `held-spinners` (iOS only, backlog D37/D50; HeldSpinners): no phases — three spinners from launch, ready at once:
//   how idb and WDA spell each kind.
//
// Each element is identified lab.<cell>.<tag>: welcome, continue, home in the cells of phases; swiftui, uikit,
// labelled in held-spinners. In the cells of phases every phase change is logged (`phase`, `bare` / `spinner` /
// `welcome` / `home`, or `unconfigured`) before it is drawn, Continue's press as the `tap` `continue` — the judges'
// clock; held-spinners logs no phase.

/// What a held cell of phases draws, its raw value the tag its `phase` event logs. `unconfigured`: the catalog gave the
/// cell no `held` (a stale catalog, an old build) — it stays bare, and says so (live-ensure.ts SKIPs on it).
enum HeldPhase: String {
    case bare, unconfigured, spinner, welcome, home
}

/// The held family's screen: held-spinners' three spinners, else a cell of phases.
struct HeldScreen: View {
    let cell: Cell

    var body: some View {
        if cell.id == HeldSpinners.cell { HeldSpinners(cell: cell) } else { HeldPhases(cell: cell) }
    }
}

/// A held cell of phases (held-no, held-no-spinner): bare, maybe a spinner, then Welcome.
struct HeldPhases: View {
    @EnvironmentObject var lab: Lab
    let cell: Cell
    @State private var phase = HeldPhase.bare

    var body: some View {
        ZStack {
            Color.white
            switch phase {
            case .bare, .unconfigured:
                EmptyView()
            case .spinner:
                ProgressView()
            case .welcome:
                VStack(spacing: 24) {
                    Text("Welcome")
                        .font(.largeTitle)
                        .accessibilityIdentifier("lab.\(cell.id).welcome")
                    Button("Continue") {
                        lab.event("tap", "continue")
                        show(.home)
                    }
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("lab.\(cell.id).continue")
                }
            case .home:
                Text("Home")
                    .font(.largeTitle)
                    .accessibilityIdentifier("lab.\(cell.id).home")
            }
        }
        .ignoresSafeArea()
        .task {
            lab.event("phase", HeldPhase.bare.rawValue)
            // Ready while nothing is drawn: the launch returns into the bare phase.
            lab.settled()
            guard let held = cell.held else { return show(.unconfigured) }
            try? await Task.sleep(for: .milliseconds(held.bareMs))
            if let spinner = held.spinnerMs {
                show(.spinner)
                try? await Task.sleep(for: .milliseconds(spinner))
            }
            show(.welcome)
        }
    }

    /// The next phase, logged before it is drawn.
    private func show(_ next: HeldPhase) {
        lab.event("phase", next.rawValue)
        phase = next
    }
}

/// `held-spinners`: an unlabelled SwiftUI ProgressView (lab.<cell>.swiftui), a UIKit UIActivityIndicatorView of style
/// medium, animating (UIKitSpinner, lab.<cell>.uikit), and a labelled ProgressView "Loading" (lab.<cell>.labelled),
/// down the screen's middle, from launch; ready once drawn.
struct HeldSpinners: View {
    static let cell = "held-spinners"
    @EnvironmentObject var lab: Lab
    let cell: Cell

    var body: some View {
        ZStack {
            Color.white
            VStack(spacing: 80) {
                ProgressView()
                    .accessibilityIdentifier("lab.\(cell.id).swiftui")
                UIKitSpinner(id: "lab.\(cell.id).uikit")
                    .frame(width: 20, height: 20)
                ProgressView("Loading")
                    .accessibilityIdentifier("lab.\(cell.id).labelled")
            }
        }
        .ignoresSafeArea()
        .task {
            try? await Task.sleep(for: .milliseconds(800))
            lab.settled()
        }
    }
}

/// A UIKit UIActivityIndicatorView of style medium, animating from the start, identified `id`.
struct UIKitSpinner: UIViewRepresentable {
    let id: String

    func makeUIView(context: Context) -> UIActivityIndicatorView {
        let spinner = UIActivityIndicatorView(style: .medium)
        spinner.accessibilityIdentifier = id
        spinner.startAnimating()
        return spinner
    }

    func updateUIView(_ spinner: UIActivityIndicatorView, context: Context) {}
}
