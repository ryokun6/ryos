import SwiftUI
import UIKit

/// Native shell around the ryOS web desktop: splash while the web client
/// boots, offline banner, boot-error state, and the webview itself.
struct ShellView: View {
    @ObservedObject var shell: ShellViewModel

    @StateObject private var tabletop = TabletopInput()

    static let tabletopScale: CGFloat = 0.72

    static func desktopHeight(size: CGSize, division: CGRect?) -> CGFloat? {
        guard size.height > size.width, size.width >= 600, let division,
              division.width > division.height else { return nil }
        let middle = division.midY > 0 ? division.midY : size.height / 2
        guard middle > 300, size.height - middle > 340 else { return nil }
        return middle
    }

    private func desktopHeight(in geo: GeometryProxy) -> CGFloat? {
        guard #available(iOS 27.1, *) else { return nil }
        let fold = geo.reservedRegions(kind: .division, options: .includeInactive).first
        return Self.desktopHeight(size: geo.size, division: fold?.frame)
    }

    var body: some View {
        // The reader has to be the full screen. Laid out inside the safe
        // area, the webview stops at the Duo status strip and that band
        // stays black. Insets are still reported, so the page can clear
        // the bar and the dock.
        GeometryReader { geo in
            let topIsClearanceEdge = Self.isTopClearanceEdge(geo.safeAreaInsets)
            let sideTruth = Self.sideStatusBarTruth(
                isVerticalBar: !topIsClearanceEdge,
                viewSize: geo.size
            )
            // Read the physical division on every pass, including before boot.
            let divisionHeight = desktopHeight(in: geo)
            let height = tabletop.connected ? divisionHeight : nil
            // One transform, shared by hit testing and drawing. Use a desktop
            // viewport, not the mobile web layout (<768 CSS points).
            let scale: CGFloat = height == nil ? 1 : Self.tabletopScale
            VStack(spacing: 0) {
                duoBody(
                    showsTabletop: height != nil,
                    virtualTopInset: Self.virtualTopInset(
                        insets: geo.safeAreaInsets,
                        statusBarHeight: 0 // The holder measures the live status bar after layout.
                    ),
                    sideStatusBarExtent: sideTruth.extent,
                    sideStatusBarHasCamera: sideTruth.hasCamera
                )
                .frame(width: geo.size.width / scale, height: (height ?? geo.size.height) / scale)
                .scaleEffect(scale)
                .frame(width: geo.size.width, height: height ?? geo.size.height)
                .clipped()
                if let height {
                    TabletopPanel(input: tabletop, bottomSafe: geo.safeAreaInsets.bottom)
                        .frame(height: geo.size.height - height)
                }
            }
            .background(Color.black)
            .frame(width: geo.size.width, height: geo.size.height)
        }
        .overlay(alignment: .top) { ShellOverlay(shell: shell) }
        .ignoresSafeArea()
    }

    /// A vertical status bar shows up as a large side safe-area inset; when
    /// the bar is horizontal at the top (regular iPhone portrait) or rotated
    /// to a side narrower than the Duo strip (notched iPhone landscape,
    /// ~59pt), the page keeps main's behavior. 70pt separates the measured
    /// 84pt Duo strip (both poses) from every iPhone's landscape bar.
    static func isTopClearanceEdge(_ insets: EdgeInsets) -> Bool {
        max(insets.leading, insets.trailing) < sideBarMinimumInset
    }

    /// Side-inset width that means "this is the Duo status-bar strip".
    /// Measured 84pt on both Duo poses; a notched iPhone in landscape
    /// reports ~59pt.
    static let sideBarMinimumInset: CGFloat = 70

    /// Measured vertical extent of the system-drawn status cluster inside
    /// the trailing side bar, plus whether the camera dot is part of it.
    /// On the closed outer display (466×678, trailing strip 84pt) the
    /// cluster — camera dot, clock, wi-fi chip — occupies the top 150pt
    /// (pixel-scanned off the live simulator 2026-10-03: camera ~30–67,
    /// clock ~84–99, chip+dots ending at 150). On the open inner display
    /// the cluster is clock + wi-fi only, and it is 104pt whether that
    /// display is held tall or turned sideways. Height versus width cannot
    /// choose: the inner display held tall is tall too, and it has no camera.
    static let sideStatusBarExtentMeasured: CGFloat = 150
    static let sideStatusBarExtentOpenMeasured: CGFloat = 104

    /// Shorter side of the cover display is 466pt; the inner display's is
    /// 669pt in both orientations. The cover is the one with the camera.
    /// 560 sits in the gap either way the safe area is or isn't included.
    static let coverShortSideMaximum: CGFloat = 560

    /// One contract everywhere (always reported, 0 where meaningless): a
    /// nonzero extent only where the Duo side bar exists (side inset ≥ 70,
    /// checked by the caller). The extent is the cluster's depth in that
    /// strip: 150 on the cover (camera), 104 on the inner display. These are
    /// the fallback; the holder replaces the extent with the live status
    /// column bottom (`liveSideStatusBottom`) whenever the system reports it.
    static func sideStatusBarTruth(isVerticalBar: Bool, viewSize: CGSize) -> (extent: CGFloat, hasCamera: Bool) {
        guard isVerticalBar else { return (0, false) }
        let cover = min(viewSize.width, viewSize.height) < coverShortSideMaximum
        if cover { return (sideStatusBarExtentMeasured, true) }
        return (sideStatusBarExtentOpenMeasured, false)
    }

    /// Live bottom of the status column, from the system's occlusion regions
    /// (iOS 27.1 `reservedRegions(kind: .occlusion)`), in screen points.
    /// On the folded Duo the region covers the strip from the top through
    /// the camera and the status items, and it grows with the Dynamic Island
    /// (a Live Activity pushes the clock and 5G down), so its bottom is where
    /// the status items end right now. Only regions inside a side strip of
    /// `stripWidth` that start near the top and end in the top 60% of the
    /// screen count. nil means nothing usable: keep the fixed extent.
    /// Rounded up to whole points so sub-point jitter is never pushed.
    static func liveSideStatusBottom(occlusions: [CGRect], screen: CGSize, stripWidth: CGFloat) -> CGFloat? {
        guard stripWidth >= sideBarMinimumInset, screen.width > 0, screen.height > 0 else { return nil }
        let strips = [
            CGRect(x: 0, y: 0, width: stripWidth, height: screen.height),
            CGRect(x: screen.width - stripWidth, y: 0, width: stripWidth, height: screen.height),
        ]
        var best: CGFloat?
        for region in occlusions where !region.isNull && !region.isEmpty {
            // Mostly inside one strip: the column, not a camera elsewhere.
            let inColumn = strips.contains { strip in
                let overlap = region.intersection(strip)
                return !overlap.isNull && overlap.width >= region.width * 0.5
            }
            guard inColumn,
                  region.minY < screen.height * 0.25,
                  region.maxY > 0,
                  region.maxY < screen.height * 0.6 else { continue }
            best = max(best ?? 0, region.maxY)
        }
        return best.map { $0.rounded(.up) }
    }

    /// Centre of the status column, in points from the screen edge that
    /// holds the side strip. The system draws the column (camera, clock,
    /// Wi-Fi) a little inward of the strip's centre: in the 84pt Duo strip
    /// the camera region's centre and the clock and Wi-Fi glyphs all sit
    /// 47.8pt from the edge, folded and open (iOS 27.1 simulator, 2026-11-23),
    /// not at 42. On the cover the camera occlusion region (37pt wide, inside
    /// the strip) gives the centre directly; it stays put when a Live Activity
    /// grows the island. A region narrower than the strip, mostly inside it
    /// and starting near the top, counts; the full-strip column region says
    /// nothing about the centre. nil means no such region (the inner display
    /// held sideways has none): use `sideStatusColumnCenterFallback`.
    /// Rounded to half points so sub-point jitter is never pushed.
    static func liveSideStatusCenter(occlusions: [CGRect], screen: CGSize, stripWidth: CGFloat) -> CGFloat? {
        guard stripWidth >= sideBarMinimumInset, screen.width > 0, screen.height > 0 else { return nil }
        var best: (top: CGFloat, center: CGFloat)?
        for region in occlusions where !region.isNull && !region.isEmpty {
            guard region.width < stripWidth - 1,
                  region.minY < screen.height * 0.25 else { continue }
            let right = CGRect(x: screen.width - stripWidth, y: 0, width: stripWidth, height: screen.height)
            let left = CGRect(x: 0, y: 0, width: stripWidth, height: screen.height)
            let center: CGFloat
            if region.intersection(right).width >= region.width * 0.9 {
                center = screen.width - region.midX
            } else if region.intersection(left).width >= region.width * 0.9 {
                center = region.midX
            } else {
                continue
            }
            if best == nil || region.minY < best!.top { best = (region.minY, center) }
        }
        return best.map { ($0.center * 2).rounded() / 2 }
    }

    /// Where the column centre is when no region gives it (the inner display
    /// held sideways): the same 6pt inward of the strip's centre measured on
    /// both poses. Only for a side strip; 0 otherwise.
    static func sideStatusColumnCenterFallback(stripWidth: CGFloat) -> CGFloat {
        guard stripWidth >= sideBarMinimumInset else { return 0 }
        return stripWidth / 2 + sideStatusColumnInwardShift
    }

    static let sideStatusColumnInwardShift: CGFloat = 6

    /// On the folded cover the live column region runs ~17pt below the drawn
    /// status pill (region bottom 174, pill bottom 157.3), so the page's 12pt
    /// clearance left a 28.7pt visible gap above the dock. Ryo asked for half
    /// that: the reported extent is pulled up by this much on the cover only,
    /// for a ~14.7pt gap and a longer dock. The inner display keeps its gap.
    static let coverDockGapReduction: CGFloat = 14

    /// Top inset the page would otherwise miss. Geometry only, no device names.
    /// Duo (side inset at least 70): the real top inset is 0, but the top
    /// ~20pt is system-reserved. A reported top inset (regular iPhone
    /// portrait) already covers the bar, so adding to it would double.
    /// A wide side inset with no top inset is the landscape island, which
    /// sits on the side. No inset on any edge while a status bar is still
    /// drawn (iPad full screen, where the bar overlays without an inset)
    /// reports the bar's own height.
    static func virtualTopInset(insets: EdgeInsets, statusBarHeight: CGFloat) -> CGFloat {
        let side = max(insets.leading, insets.trailing)
        if side >= sideBarMinimumInset { return 20 }
        if insets.top > 1 { return 0 }
        if side >= 20 { return 0 }
        return max(0, statusBarHeight)
    }

    /// Height of the status bar actually drawn for this scene. 0 when the
    /// bar is hidden, which is how a windowed iPad scene reports itself.
    static func currentStatusBarHeight() -> CGFloat {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        guard let manager = scene?.statusBarManager, !manager.isStatusBarHidden else { return 0 }
        return manager.statusBarFrame.height
    }

    /// The webview is full bleed on every device and the page clears the
    /// system bars itself. Inside the shell the menubar, windows, icons and
    /// toasts start below env(safe-area-inset-top), and the wallpaper fills
    /// the strip behind the status bar.
    private func duoBody(showsTabletop: Bool, virtualTopInset: CGFloat, sideStatusBarExtent: CGFloat, sideStatusBarHasCamera: Bool) -> some View {
        ZStack(alignment: .top) {
            Color.black
                .ignoresSafeArea()

            ShellWebView(shell: shell, tabletop: tabletop, showsTabletop: showsTabletop,
                         virtualTopInset: virtualTopInset,
                         sideStatusBarExtent: sideStatusBarExtent,
                         sideStatusBarHasCamera: sideStatusBarHasCamera)
                .ignoresSafeArea()

        }
    }
}

/// Boot and network changes must not depend on a new fold geometry pass.
private struct ShellOverlay: View {
    @ObservedObject var shell: ShellViewModel

    var body: some View {
        ZStack(alignment: .top) {
            if shell.splashVisible {
                SplashView(bootPhase: shell.bootPhase, offline: shell.isOffline)
                    .transition(.opacity)
                    .zIndex(2)
            } else if shell.isOffline {
                OfflineBanner()
                    .padding(.top, 4)
                    .transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.25), value: shell.splashVisible)
        .animation(.easeOut(duration: 0.2), value: shell.isOffline)
    }
}
/// Launch screen: pure black, one rounded progress bar — nothing else
/// (Ryo's spec, exact values from Colo: 240×6pt bar, track white 20%,
/// fill white, no gradient, centered on screen). First-ever launch names
/// the step ("Downloading ryOS…"); later launches are the fast cache path.
struct SplashView: View {
    let bootPhase: ShellViewModel.BootPhase
    let offline: Bool

    var body: some View {
        ZStack {
            Color.black
                .ignoresSafeArea()

            VStack(spacing: 16) {
                SplashProgressBar(fraction: bootPhase == .loading ? 0.9 : 0.25)
                    .frame(width: 240, height: 6)

                if bootPhase == .downloading {
                    Text("Downloading ryOS…")
                        .font(.callout)
                        .foregroundStyle(.white.opacity(0.75))
                }
            }
        }
        .accessibilityElement()
        .accessibilityLabel(Text("Loading ryOS"))
    }
}

/// Minimal loading bar: 6pt capsule, gray track (white 20%), white fill,
/// fully rounded ends — no gradient, no glow.
struct SplashProgressBar: View {
    var fraction: Double

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.white.opacity(0.20))
                Capsule()
                    .fill(Color.white)
                    .frame(width: max(10, geo.size.width * fraction))
                    .animation(.easeOut(duration: 0.4), value: fraction)
            }
        }
        .frame(height: 6)
    }
}

/// Offline capsule docked under the status bar, above the web menubar
/// (spec §3). Tapping retries by reloading the webview's current state.
struct OfflineBanner: View {
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "wifi.slash")
                .font(.system(size: 12, weight: .semibold))
            Text("Offline · showing last loaded version")
                .font(.footnote)
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 14)
        .frame(height: 36)
        .background(.ultraThinMaterial, in: Capsule())
        .shadow(color: .black.opacity(0.35), radius: 4, y: 2)
        .padding(.top, 4)
        .accessibilityLabel(Text("Offline. Showing last loaded version. Double-tap to retry."))
    }
}

// MARK: - Tabletop input

private extension Color {
    init(rgb: Int) {
        self.init(red: Double((rgb >> 16) & 255) / 255, green: Double((rgb >> 8) & 255) / 255, blue: Double(rgb & 255) / 255)
    }
}

struct TabletopTheme {
    var id = "macosx"
    var dark = false
    var glass = false
    var aqua: Bool { id == "macosx" }
    var xp: Bool { id == "xp" }
    var windows: Bool { xp || id == "win98" }
    var classic: Bool { id == "system7" }
    var ink: Color { dark ? Color.white.opacity(aqua ? 0.92 : 1) : .black }
    var panel: Color {
        if dark { return Color(rgb: 0x282A30) }
        if xp { return Color(rgb: 0xECE9D8) }
        if classic { return .white }
        return Color(rgb: aqua ? (glass ? 0xD5D8E0 : 0xF8F8F8) : 0xC0C0C0)
    }
    var border: Color { classic ? .black : Color(rgb: xp ? 0x526480 : 0x84868D) }
}

/// Match the web desktop's dark secondary Aqua button. The same translucent
/// face sits on the striped deck or on the live Glass material beneath it.
private struct DarkAquaSurface: View {
    let radius: CGFloat
    let down: Bool

    private var lighting: LinearGradient {
        LinearGradient(stops: [
            .init(color: .white.opacity(down ? 0.10 : 0.22), location: 0),
            .init(color: .white.opacity(down ? 0.03 : 0.06), location: 0.29),
            .init(color: .white.opacity(0), location: 0.5),
            .init(color: .white.opacity(0), location: 0.58),
            .init(color: .white.opacity(down ? 0.02 : 0.04), location: 0.7816),
            .init(color: .white.opacity(down ? 0.06 : 0.12), location: 1)
        ], startPoint: .top, endPoint: .bottom)
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: radius)
        let face = down ? [Color(rgb: 0x303034), Color(rgb: 0x16161A)]
                        : [Color(rgb: 0x48484E), Color(rgb: 0x222226)]
        ZStack {
            LinearGradient(colors: face, startPoint: .top, endPoint: .bottom)
                .opacity(down ? 0.35 : 0.25)
            lighting
            if !down {
                GeometryReader { g in
                    Capsule().fill(LinearGradient(colors: [.white.opacity(0.12), .white.opacity(0.03)], startPoint: .top, endPoint: .bottom))
                        .frame(height: min(15, g.size.height * 0.22))
                        .padding(.horizontal, 4).padding(.top, 2)
                }
                LinearGradient(stops: [.init(color: .white.opacity(0), location: 0.78), .init(color: .white.opacity(0.06), location: 1)], startPoint: .top, endPoint: .bottom)
            }
        }
        .clipShape(shape)
        .overlay {
            if down {
                // Clip the blurred outer stroke to the face to make a recessed edge.
                ZStack {
                    shape.stroke(.black.opacity(0.35), lineWidth: 4).offset(y: 1).blur(radius: 2)
                    shape.stroke(.black.opacity(0.25), lineWidth: 2).offset(y: 1).blur(radius: 1)
                }.clipShape(shape)
            }
        }
        .overlay(shape.strokeBorder(.black.opacity(down ? 0.28 : 0.30), lineWidth: 1))
        .background {
            if !down {
                shape.strokeBorder(.black.opacity(0.20), lineWidth: 2).offset(y: 2).blur(radius: 3)
                shape.strokeBorder(.black.opacity(0.30), lineWidth: 1).offset(y: 1).blur(radius: 1)
            }
        }
    }
}

/// Secondary Aqua web buttons have no border. Their depth comes from two
/// inset bevels, two outside shadows, and an extra halo while held.
private struct LightAquaSurface: View {
    private func bevel(_ shape: RoundedRectangle) -> some View {
        ZStack {
            shape.stroke(Color(rgb: 0xBBBBBB), lineWidth: 2).offset(y: 2).blur(radius: 1.5)
            shape.stroke(.black.opacity(0.4), lineWidth: 1).offset(y: 1).blur(radius: 1)
        }
    }

    let radius: CGFloat
    let down: Bool
    let pill: Bool

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: radius)
        let face = LinearGradient(colors: [Color(rgb: 0xA0A0A0), .white], startPoint: .top, endPoint: .bottom)
        shape.fill(face.opacity(0.625))
            .overlay {
                ZStack {
                    bevel(shape).zIndex(pill ? 1 : 0)
                    GeometryReader { g in
                        VStack(spacing: 0) {
                            UnevenRoundedRectangle(topLeadingRadius: 12, bottomLeadingRadius: 2, bottomTrailingRadius: 2, topTrailingRadius: 12)
                                .fill(LinearGradient(colors: [.white.opacity(0.9), .white.opacity(0.3)], startPoint: .top, endPoint: .bottom))
                                .frame(height: pill ? 14 : min(12, g.size.height * 0.33))
                                .padding(.horizontal, pill ? 12 : 5)
                                .padding(.top, pill ? 4 : 2)
                            Spacer(minLength: 0)
                            RoundedRectangle(cornerRadius: 4)
                                .fill(LinearGradient(colors: [.white.opacity(0), .white.opacity(0.5)], startPoint: .top, endPoint: .bottom))
                                .frame(height: min(24, g.size.height * 0.33)).padding(.horizontal, 4)
                        }
                        .clipShape(RoundedRectangle(cornerRadius: pill ? radius : 0).inset(by: pill ? 3 : 0))
                    }
                }.clipShape(shape)
            }
            .background {
                // Keep the shadow outside the translucent face on both materials.
                ZStack {
                    shape.fill(.black.opacity(0.20)).offset(y: 2).blur(radius: 1.5)
                    shape.fill(.black.opacity(0.30)).offset(y: 1).blur(radius: 0.5)
                    if down { shape.fill(.black.opacity(0.25)).blur(radius: 1.5) }
                    shape.fill(.black).blendMode(.destinationOut)
                }.compositingGroup()
            }
    }
}

private struct KeySurface: View {
    let theme: TabletopTheme
    var radius: CGFloat = 10
    var active = false
    var pressed = false
    var pad = false
    private var down: Bool { active || pressed }
    private var stops: [Gradient.Stop] {
        if theme.classic {
            let color = down ? theme.ink : theme.panel
            return [.init(color: color, location: 0), .init(color: color, location: 1)]
        }
        if down { return [.init(color: Color(rgb: 0xB8E3FF), location: 0), .init(color: Color(rgb: 0x639FDA), location: 1)] }
        if theme.xp { return [.init(color: Color(rgb: 0xFFFFF0), location: 0), .init(color: Color(rgb: 0xE2DFCF), location: 1)] }
        if theme.dark { return [.init(color: Color(rgb: 0x555962), location: 0), .init(color: Color(rgb: 0x303238), location: 1)] }
        if pad { return [.init(color: Color(rgb: 0xC8C9CC), location: 0), .init(color: .white, location: 0.65)] }
        return [.init(color: Color(rgb: 0xFAFAFC), location: 0), .init(color: Color(rgb: 0xDCDDE2), location: 0.32), .init(color: .white, location: 0.9)]
    }

    var body: some View {
        if theme.aqua && theme.dark {
            DarkAquaSurface(radius: radius, down: down)
        } else if theme.aqua {
            LightAquaSurface(radius: radius, down: down, pill: radius == 27)
        } else if theme.id == "win98" {
            let inset = down || pad
            Rectangle().fill(pad ? Color(rgb: 0xD4D0C8) : theme.panel)
                .overlay {
                    Canvas { context, size in
                        let area = CGRect(origin: .zero, size: size)
                        for i in [CGFloat(0), 1] {
                            let r = area.insetBy(dx: i + 0.5, dy: i + 0.5)
                            let light = i == 0 ? Color.white : Color(white: 0.86)
                            let dark = i == 0 ? Color.black : Color.gray
                            var edge = Path()
                            edge.move(to: CGPoint(x: r.minX, y: r.maxY))
                            edge.addLine(to: CGPoint(x: r.maxX, y: r.maxY))
                            edge.addLine(to: CGPoint(x: r.maxX, y: r.minY))
                            context.stroke(edge, with: .color(inset ? light : dark))
                            var top = Path()
                            top.move(to: CGPoint(x: r.minX, y: r.maxY))
                            top.addLine(to: CGPoint(x: r.minX, y: r.minY))
                            top.addLine(to: CGPoint(x: r.maxX, y: r.minY))
                            context.stroke(top, with: .color(inset ? dark : light))
                        }
                    }
                    if down { Rectangle().strokeBorder(style: StrokeStyle(lineWidth: 1, dash: [1, 1])).foregroundStyle(.black).padding(4) }
                }
        } else {
            let shape = RoundedRectangle(cornerRadius: theme.xp ? 4 : 3)
            let lip = theme.classic ? Color.black : theme.border
            shape.fill(LinearGradient(stops: stops, startPoint: .top, endPoint: .bottom))
                .clipShape(shape)
                .overlay(shape.strokeBorder(theme.xp && down ? Color(rgb: 0x245EDB) : theme.border, lineWidth: 1))
                .background(shape.fill(lip).offset(x: theme.classic ? 1 : 0, y: pressed ? 0 : 1))
        }
    }
}

private struct KeyStyle: ButtonStyle {
    var theme: TabletopTheme
    var active = false
    var radius: CGFloat = 10

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle((active || configuration.isPressed) && theme.classic ? theme.panel : theme.ink)
            .shadow(color: theme.aqua && !theme.dark ? .black.opacity(0.25) : .clear, radius: 1, y: 2)
            .background(KeySurface(theme: theme, radius: radius, active: active, pressed: configuration.isPressed))
            .overlay(alignment: .topLeading) {
                if active { Circle().fill(theme.classic ? theme.panel : theme.ink).frame(width: 5, height: 5).padding(7) }
            }
            .offset(y: configuration.isPressed && !(theme.aqua && !theme.dark) ? 1 : 0)
    }
}

private struct TabletopPanel: View {
    @ObservedObject var input: TabletopInput
    let bottomSafe: CGFloat
    @State private var trackpad = false
    @State private var system = false
    @State private var deleteTask: Task<Void, Never>?
    @State private var modifiers = Set<String>()
    private var theme: TabletopTheme { input.theme }

    private static let rows: [[String]] = [
        ["esc"] + Array("1234567890-=").map { String($0) } + ["delete"],
        ["tab"] + Array("QWERTYUIOP[]\\").map { String($0) },
        ["caps lock"] + Array("ASDFGHJKL;'").map { String($0) } + ["return"],
        ["shift"] + Array("ZXCVBNM,.").map { String($0) } + ["shift", "▲", "/"],
        ["globe", "⌃", "⌥", "⌘", " ", "⌘", "⌥", "◀", "▼", "▶"]
    ]
    private static let shifted = Dictionary(uniqueKeysWithValues: zip(Array("1234567890-=[]\\;',./"),Array("!@#$%^&*()_+{}|:\"<>?")).map { (String($0), String($1)) })
    private static let labels = ["esc":"Escape", "delete":"Delete", "tab":"Tab", "caps lock":"Caps Lock", "shift":"Shift", "return":"Return", " ":"Space", "⌃":"Control", "⌥":"Option", "⌘":"Command", "▲":"Up Arrow", "▼":"Down Arrow", "◀":"Left Arrow", "▶":"Right Arrow", ".":"Period", ",":"Comma", "'":"Apostrophe", "\"":"Quotation mark", "?":"Question mark", "!":"Exclamation mark", "-":"Hyphen", "_":"Underscore", "/":"Slash", "\\":"Backslash", ":":"Colon", ";":"Semicolon", "@":"At sign"]
    private static let special = ["esc":"Escape", "delete":"Backspace", "tab":"Tab", "return":"Enter", "▲":"ArrowUp", "▼":"ArrowDown", "◀":"ArrowLeft", "▶":"ArrowRight"]
    private static let toggles = ["shift", "caps lock", "⌃", "⌥", "⌘"]

    private func value(_ face: String) -> String {
        if let key = Self.special[face] { return key }
        let shift = modifiers.contains("shift")
        if let symbol = Self.shifted[face] { return shift ? symbol : face }
        return shift != modifiers.contains("caps lock") ? face : face.lowercased()
    }

    private func press(_ face: String) {
        if face == "globe" {
            system.toggle()
            input.call("system", [system])
        } else if Self.toggles.contains(face) {
            modifiers.formSymmetricDifference([face])
        } else {
            input.call("type", [value(face), modifiers.contains("shift"), modifiers.contains("⌘"), modifiers.contains("⌥"), modifiers.contains("⌃")])
            modifiers = modifiers.intersection(["caps lock"])
        }
    }

    private func width(_ face: String, index: Int) -> CGFloat {
        switch face {
        case "delete": 2
        case "tab", "\\": 1.5
        case "caps lock": 1.75
        case "return": 2.25
        case "shift": index == 0 ? 2.25 : 1.75
        case "⌘": 1.25
        case " ": 5.5
        default: 1
        }
    }

    @ViewBuilder private func legend(_ face: String, index: Int) -> some View {
        if face == "globe" { Image(systemName: "globe").font(.system(size: 17)) }
        else if let upper = Self.shifted[face] {
            VStack(spacing: 4) { Text(upper); Text(face) }.font(.system(size: 15, weight: .medium))
        } else if theme.windows && ["⌃", "⌥", "⌘"].contains(face) {
            Text(face == "⌃" ? "Ctrl" : face == "⌥" ? "Alt" : "Win").font(.system(size: 13, weight: .medium))
        } else if face.count > 1 {
            Text(face).font(.system(size: 12, weight: .medium))
                .padding(6)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: index == 0 ? .bottomLeading : .bottomTrailing)
        } else {
            Text(face).font(.system(size: "◀▶▲▼⌥⌘⌃".contains(face) ? 18 : 20, weight: .medium, design: theme.classic ? .monospaced : .default))
        }
    }

    private func key(_ face: String, index: Int, unit: CGFloat) -> some View {
        let globe = face == "globe"
        let translated = theme.windows ? ["⌃":"Control", "⌥":"Alt", "⌘":"Windows"][face] : nil
        let label = globe ? (system ? "Use ryOS Keyboard" : "Use iPhone Keyboard") : translated ?? Self.labels[face] ?? Self.labels[value(face)] ?? value(face)
        let active = globe ? system : modifiers.contains(face)
        return Button { press(face) } label: {
            legend(face, index: index)
                .frame(width: unit * width(face, index: index) - 4)
                .frame(maxHeight: .infinity)
                .contentShape(Rectangle())
        }
        .buttonStyle(KeyStyle(theme: theme, active: active))
        .simultaneousGesture(DragGesture(minimumDistance: 0)
            .onChanged { drag in
                guard face == "delete", deleteTask == nil else { return }
                deleteTask = Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(400))
                    while !Task.isCancelled {
                        press("delete")
                        try? await Task.sleep(for: .milliseconds(80))
                    }
                }
            }
            .onEnded { _ in deleteTask?.cancel(); deleteTask = nil })
        .accessibilityRemoveTraits(.isButton)
        .accessibilityAddTraits(.isKeyboardKey)
        .accessibilityLabel(Text(label))
        .accessibilityValue(Text(Self.toggles.contains(face) ? (active ? "On" : "Off") : ""))
        .accessibilityHint(Text(face == "shift" ? "Capitalizes the next letter." : face == "delete" ? "Deletes the character before the cursor. Hold to keep deleting." : ""))
    }

    var body: some View {
        VStack(spacing: 10) {
            if trackpad {
                Trackpad(input: input)
                    .background(KeySurface(theme: theme, radius: 22, pad: true))
                    .accessibilityLabel("Trackpad")
            } else {
                GeometryReader { g in
                    VStack(spacing: 4) {
                        ForEach(Self.rows.indices, id: \.self) { i in
                            let row = Self.rows[i]
                            HStack(spacing: 4) {
                                ForEach(row.indices, id: \.self) { j in
                                    key(row[j], index: j, unit: (g.size.width + 4) / 15)
                                }
                            }
                            .frame(height: (g.size.height - 16) / 5)
                        }
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityLabel("Keyboard")
            }
            Button {
                modifiers = modifiers.intersection(["caps lock"])
                deleteTask?.cancel(); deleteTask = nil
                trackpad.toggle()
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: trackpad ? "keyboard.fill" : "cursorarrow").font(.system(size: 18))
                    Text(trackpad ? "Keyboard" : "Trackpad")
                }
                    .font(.system(size: 16, weight: .semibold))
                    .frame(width: 192, height: 54)
                    .contentShape(Rectangle())
            }
            .buttonStyle(KeyStyle(theme: theme, radius: 27))
        }
        .opacity(system ? 0 : 1)
        .allowsHitTesting(!system)
        .accessibilityHidden(system)
        .onDisappear { deleteTask?.cancel() }
        .padding(.horizontal, 8).padding(.top, 24).padding(.bottom, max(14, bottomSafe))
        .background {
            theme.panel.opacity(theme.glass ? 0.65 : 1).overlay {
                if (theme.aqua && !theme.glass) || theme.classic {
                    Canvas { context, size in
                        for y in stride(from: CGFloat.zero, to: size.height, by: 2) {
                            if theme.classic {
                                var line = Path()
                                line.move(to: CGPoint(x: y.truncatingRemainder(dividingBy: 4), y: y))
                                line.addLine(to: CGPoint(x: size.width, y: y))
                                context.stroke(line, with: .color(theme.ink), style: StrokeStyle(lineWidth: 1, dash: [1,3]))
                            } else if !theme.dark {
                                context.fill(Path(CGRect(x: 0, y: y, width: size.width, height: 1)), with: .color(Color(rgb: 0xECECEC)))
                            }
                        }
                    }
                }
            }
        }
        .background { if theme.glass { Rectangle().fill(.regularMaterial) } }
        .clipShape(UnevenRoundedRectangle(topLeadingRadius: theme.aqua ? 25 : 0, topTrailingRadius: theme.aqua ? 25 : 0))
        .padding(.top, 8)
        .overlay(alignment: .top) {
            if system {
                Button("Use ryOS Keyboard") {
                    input.call("system", [false])
                    system = false
                }
                // Stay above WebKit’s floating accessory bar as well as the
                // system keyboard. The panel starts immediately at the fold.
                .buttonStyle(.borderedProminent)
                .offset(y: -130)
            }
        }
        .environment(\.layoutDirection, .leftToRight)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            if system { system = false; input.call("system", [false]) }
        }
    }
}

private struct Trackpad: UIViewRepresentable {
    let input: TabletopInput
    func makeUIView(context: Context) -> PadView { PadView(input: input) }
    func updateUIView(_ uiView: PadView, context: Context) {}
    static func dismantleUIView(_ uiView: PadView, coordinator: ()) { uiView.endDrag() }

    class PadView: UIView {
        let input: TabletopInput
        private var dragging = false
        private var scrolling = false
        private var moving = false
        private var start = CGPoint.zero
        private var previous = CGPoint.zero
        private var hold: Task<Void, Never>?

        init(input: TabletopInput) {
            self.input = input
            super.init(frame: .zero)
            isMultipleTouchEnabled = true
            isAccessibilityElement = true
            accessibilityLabel = "Trackpad"
            accessibilityTraits = .button
            updateActions()
        }
        required init?(coder: NSCoder) { nil }

        override func accessibilityActivate() -> Bool {
            if dragging { endDrag() } else { input.pointer("click") }
            return true
        }

        private func updateActions() {
            var actions = [UIAccessibilityCustomAction(name: dragging ? "End Drag" : "Start Drag") { [weak self] _ in
                guard let self else { return false }
                if self.dragging { self.endDrag() } else { self.beginDrag() }
                UIAccessibility.post(notification: .announcement, argument: self.dragging ? "Drag started" : "Drag ended")
                return true
            }]
            for (direction, x, y) in [("Left", -1, 0), ("Right", 1, 0), ("Up", 0, -1), ("Down", 0, 1)] {
                for scroll in [false, true] {
                    let name = (scroll ? "Scroll " : "Move Pointer ") + direction
                    actions.append(UIAccessibilityCustomAction(name: name) { [weak self] _ in
                        let step: CGFloat = scroll ? -120 : 8
                        self?.input.pointer(scroll ? "scroll" : "move", dx: CGFloat(x) * step, dy: CGFloat(y) * step)
                        return true
                    })
                }
            }
            accessibilityCustomActions = actions
        }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
            guard let touch = touches.first else { return }
            if event?.touches(for: self)?.count ?? 0 > 1 {
                scrolling = true
                endDrag()
                return
            }
            start = touch.location(in: self)
            previous = start
            moving = false
            scrolling = false
            hold = Task { @MainActor [weak self] in
                do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
                self?.beginDrag()
            }
        }

        override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
            guard let touch = touches.first else { return }
            if scrolling {
                guard let all = event?.touches(for: self), all.count >= 2 else { return }
                let delta = all.reduce(CGPoint.zero) { sum, t in
                    let p = t.location(in: self), q = t.previousLocation(in: self)
                    return CGPoint(x: sum.x + p.x - q.x, y: sum.y + p.y - q.y)
                }
                input.pointer("scroll", dx: delta.x * 0.75, dy: delta.y * 0.75)
                return
            }
            let p = touch.location(in: self)
            guard dragging || moving || hypot(p.x - start.x, p.y - start.y) > 5 else { return }
            moving = true
            hold?.cancel()
            input.pointer("move", dx: (p.x - previous.x) * 1.5, dy: (p.y - previous.y) * 1.5)
            previous = p
        }

        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
            if !moving && !scrolling && !dragging { input.pointer("click") }
            endDrag()
        }
        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) { endDrag() }
        private func beginDrag() {
            dragging = true
            input.pointer("down")
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            updateActions()
        }
        func endDrag() {
            hold?.cancel()
            if dragging {
                input.pointer("up")
                dragging = false
                updateActions()
            }
        }
    }
}
