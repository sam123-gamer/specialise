import SwiftUI

@main
struct SpecialiseApp: App {
  @State private var client = Client()
  @State private var switching: PairLink?

  var body: some Scene {
    WindowGroup {
      Root()
        .environment(client)
        .preferredColorScheme(.dark)
        .tint(Theme.blue)
        // The QR code on the Mac opens here from the Camera app.
        .onOpenURL { url in
          guard let link = PairLink.parse(url.absoluteString) else { return }
          if client.phase == .connect { client.incoming = link } else { switching = link }
        }
        .confirmationDialog("Pair with \(switching?.name ?? "this Mac")?", isPresented: Binding(get: { switching != nil }, set: { if !$0 { switching = nil } }), titleVisibility: .visible) {
          Button("Pair with \(switching?.name ?? "this Mac")") {
            let link = switching
            client.forgetMac()
            client.incoming = link
          }
        } message: {
          Text("This phone stops showing \(client.mac ?? "the Mac it's paired with now").")
        }
    }
  }
}

struct Root: View {
  @Environment(Client.self) private var client

  var body: some View {
    Group {
      switch client.phase {
      case .connect: ConnectView()
      case .signIn: SignInView()
      case .live: LiveView()
      }
    }
    .animation(.smooth(duration: 0.35), value: client.phase)
  }
}

enum Theme {
  static let blue = Color(red: 0.161, green: 0.592, blue: 1.0)
  static let deepBlue = Color(red: 0, green: 0.4, blue: 0.8)
  static let green = Color(red: 0.19, green: 0.82, blue: 0.35)
  static let amber = Color(red: 1.0, green: 0.62, blue: 0.04)
  static let red = Color(red: 1.0, green: 0.27, blue: 0.23)
  static let card = Color(white: 0.085)
  static let line = Color.white.opacity(0.08)
  static let quiet = Color.white.opacity(0.55)

  /// Wide and heavy, like the website's display face.
  static func display(_ size: CGFloat) -> Font { .system(size: size, weight: .heavy).width(.expanded) }
}

/// The SPECIALISE mark: a black circle with a white plus, on the website's blue.
struct Mark: View {
  var size: CGFloat = 56
  var body: some View {
    RoundedRectangle(cornerRadius: size * 0.24, style: .continuous)
      .fill(LinearGradient(colors: [Theme.blue, Theme.deepBlue], startPoint: .topLeading, endPoint: .bottomTrailing))
      .frame(width: size, height: size)
      .overlay {
        Circle().fill(Color(white: 0.11)).frame(width: size * 0.64)
        Image(systemName: "plus").font(.system(size: size * 0.36, weight: .black)).foregroundStyle(.white)
      }
      .accessibilityHidden(true)
  }
}

struct Card<Content: View>: View {
  @ViewBuilder var content: Content
  var body: some View {
    content
      .padding(16)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Theme.card, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Theme.line))
  }
}
