import SwiftUI

@main
struct SpecialiseApp: App {
  @State private var client = Client()

  var body: some Scene {
    WindowGroup {
      Root()
        .environment(client)
        .preferredColorScheme(.dark)
        .tint(Theme.blue)
        // The QR code on the Mac opens here from the Camera app.
        .onOpenURL { url in
          if let link = PairLink.parse(url.absoluteString) { client.offer(link) }
        }
    }
  }
}

struct Root: View {
  @Environment(Client.self) private var client

  var body: some View {
    @Bindable var client = client
    Group {
      switch client.phase {
      case .connect: ConnectView()
      // A different Mac starts its sign-in from scratch.
      case .signIn: SignInView().id(client.connection?.secret)
      case .live: LiveView()
      }
    }
    .animation(.smooth(duration: 0.35), value: client.phase)
    .overlay { if client.pairing { Busy(text: "Pairing…") } }
    // Every link is confirmed first, whether it was opened or pasted.
    .alert("Pair with \(name(client.incoming)) at \(client.incoming?.host ?? "")?",
           isPresented: Binding(get: { client.incoming != nil }, set: { if !$0 { client.incoming = nil } }),
           presenting: client.incoming) { link in
      Button("Pair") { client.confirm(link) }
      Button("Cancel", role: .cancel) {}
    } message: { _ in
      Text(client.connection == nil ? "Only continue if this is your Mac and you just asked it for a code."
        : "Only continue if this is your Mac. Once it pairs, this phone stops showing \(client.mac ?? "the current Mac").")
    }
    // The Connect screen shows problems itself.
    .alert("Couldn't pair", isPresented: Binding(get: { client.pairProblem != nil && client.phase != .connect }, set: { if !$0 { client.pairProblem = nil } })) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(client.pairProblem ?? "")
    }
  }

  private func name(_ link: PairLink?) -> String {
    guard let name = link?.name, !name.isEmpty else { return "this Mac" }
    return name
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

  /// Wide and heavy, like the website's display face. Follows the person's text size.
  static func display(_ style: Font.TextStyle) -> Font { .system(style, weight: .heavy).width(.expanded) }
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
        Image(systemName: "plus").resizable().scaledToFit().fontWeight(.black).frame(width: size * 0.3).foregroundStyle(.white)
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
