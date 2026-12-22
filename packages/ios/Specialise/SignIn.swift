import SwiftUI

/// Step one: pair with the Mac, by scanning its QR code or pasting its link.
struct ConnectView: View {
  @Environment(Client.self) private var client
  @Environment(\.scenePhase) private var scene
  @Environment(\.openURL) private var openURL
  @State private var nearby = Nearby()
  @State private var picked: NearbyMac?
  @State private var text = ""
  @State private var busy = false
  @State private var problem: String?
  @State private var pasting = false
  @Namespace private var glass
  @ScaledMetric private var badge: CGFloat = 24

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 26) {
        Mark(size: 60).padding(.top, 40)
        if let forgotten = client.forgotten {
          Label(forgotten, systemImage: "iphone.slash").font(.subheadline).foregroundStyle(Theme.amber)
            .padding(12).frame(maxWidth: .infinity, alignment: .leading)
            .glassCard(cornerRadius: 14, tint: Theme.amber.opacity(0.12))
        }
        VStack(alignment: .leading, spacing: 10) {
          Text("Your agents,\nlive on your phone.").font(Theme.display(.title)).fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
          Text("Pair with SPECIALISE on your Mac to watch your agents work and answer them from anywhere in the house.")
            .foregroundStyle(Theme.quiet)
        }
        VStack(alignment: .leading, spacing: 12) {
          Text("On your Mac").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.quiet).accessibilityAddTraits(.isHeader)
          step(1, "Open SPECIALISE, then Account.")
          step(2, "Under Your phone, choose Pair a phone.")
          step(3, "Scan the QR code with this iPhone's Camera, or paste the link under it below.")
        }
        macs
        if let problem = problem ?? client.pairProblem { Text(problem).font(.footnote).foregroundStyle(Theme.red) }
        paste
        demo
      }
      .padding(24)
    }
    .scrollDismissesKeyboard(.interactively)
    .background(Glow())
    .onAppear { nearby.start() }
    .onDisappear { nearby.stop() }
    // Back from Settings: look again.
    .onChange(of: scene) { _, now in
      if now == .active && nearby.trouble != nil { nearby.stop(); nearby.start() }
    }
    .overlay { if busy { Busy(text: "Connecting…") } }
  }

  private var macs: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 8) {
        Text("Macs nearby").font(.headline).accessibilityAddTraits(.isHeader)
        if nearby.macs.isEmpty && nearby.trouble == nil { ProgressView().controlSize(.small) }
      }
      if let trouble = nearby.trouble {
        Text(trouble).font(.footnote).foregroundStyle(Theme.amber)
        Button("Open Settings", systemImage: "gear") {
          if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
        }
        .font(.subheadline).glassButton(radius: 12)
      } else if nearby.macs.isEmpty {
        Text("Looking on this Wi-Fi… Your Mac shows up here once you choose Pair a phone on it.")
          .font(.footnote).foregroundStyle(Theme.quiet)
      }
      if !nearby.macs.isEmpty {
        VStack(spacing: 0) {
          ForEach(nearby.macs) { mac in
            Button { withAnimation(.snappy) { picked = mac } } label: {
              HStack(spacing: 12) {
                Image(systemName: "laptopcomputer").font(.title3).foregroundStyle(Theme.blue)
                VStack(alignment: .leading, spacing: 2) {
                  Text(mac.name).font(.body.weight(.semibold)).foregroundStyle(.white)
                  Text("Tap to see how to pair").font(.caption).foregroundStyle(Theme.green)
                }
                .multilineTextAlignment(.leading)
                Spacer()
                Image(systemName: "qrcode.viewfinder").font(.footnote.weight(.semibold)).foregroundStyle(Theme.quiet)
              }
              .padding(14)
              .contentShape(Rectangle())
            }
            .accessibilityLabel("How to pair with \(mac.name)")
            if mac.id != nearby.macs.last?.id { Divider().overlay(Theme.line).padding(.leading, 56) }
          }
        }
        .glassCard(cornerRadius: 18)
        if let picked {
          Text("On \(picked.name), open Account → Your phone → Pair a phone, then scan the QR code with this iPhone's Camera.")
            .font(.subheadline).padding(14).frame(maxWidth: .infinity, alignment: .leading)
            .glassCard(cornerRadius: 14, tint: Theme.blue.opacity(0.18))
        }
      }
    }
    .animation(.snappy, value: nearby.macs)
  }

  /// The link opens into the field's panel as one piece of glass.
  private var paste: some View {
    GlassGroup(spacing: 12) {
      if pasting {
        VStack(alignment: .leading, spacing: 10) {
          HStack(spacing: 10) {
            TextField("Link", text: $text, prompt: Text("specialise://pair?… or http://…/#key=…").foregroundStyle(.white.opacity(0.6)))
              .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
              .font(.system(.footnote, design: .monospaced)).submitLabel(.go).onSubmit(go)
              .padding(14).background(Color.black.opacity(0.35), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
              .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.line))
              .accessibilityLabel("Link from your Mac")
            PasteButton(payloadType: String.self) { strings in
              if let first = strings.first { text = first; go() }
            }
            .labelStyle(.iconOnly).buttonBorderShape(.roundedRectangle(radius: 14))
          }
          Button("Connect", action: go).glassButton(prominent: true, radius: 12)
            .disabled(text.trimmingCharacters(in: .whitespaces).isEmpty)
        }
        .padding(12)
        .glassCard(cornerRadius: 22)
        .glassMorphID("paste", in: glass)
      } else {
        Button { withAnimation(.snappy) { pasting = true } } label: {
          Label("Paste a link instead", systemImage: "link").font(.subheadline)
            .foregroundStyle(Theme.quiet)
            .padding(.horizontal, 14).padding(.vertical, 10)
            .contentShape(Capsule())
            .glassPill(interactive: true)
            .glassMorphID("paste", in: glass)
        }
        .buttonStyle(.plain)
      }
    }
  }

  private var demo: some View {
    VStack(spacing: 8) {
      Button { client.startDemo() } label: {
        Text("Try the demo").font(.headline).frame(maxWidth: .infinity).padding(.vertical, 8)
      }
      .glassButton(radius: 14)
      .disabled(busy)
      Text("Sample data, no Mac needed.").font(.footnote).foregroundStyle(Theme.quiet)
    }
  }

  private func step(_ n: Int, _ text: String) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      Text("\(n)").font(.footnote.weight(.bold)).frame(width: badge, height: badge).background(Theme.blue.opacity(0.18), in: Circle()).foregroundStyle(Theme.blue)
      Text(text)
    }
    .accessibilityElement(children: .combine)
  }

  private func go() {
    guard !busy else { return }
    busy = true
    problem = nil
    client.pairProblem = nil
    Task {
      do { try await client.connect(text) } catch { problem = error.localizedDescription }
      busy = false
    }
  }
}

struct Busy: View {
  let text: String
  var body: some View {
    ZStack {
      Color.black.opacity(0.5).ignoresSafeArea()
      VStack(spacing: 12) { ProgressView().controlSize(.large); Text(text).font(.subheadline) }
        .padding(24).glassCard(cornerRadius: 20)
    }
    .accessibilityAddTraits(.isModal)
  }
}

/// Step two: the same account as the dashboard on the Mac.
struct SignInView: View {
  @Environment(Client.self) private var client
  @State private var email = ""
  @State private var password = ""
  @State private var code = ""
  @State private var challenge: (id: String, sentTo: String, app: Bool)?
  @State private var busy = false
  @State private var problem: String?
  @State private var sent: String?
  @State private var leaving = false
  @FocusState private var focus: Field?
  enum Field { case email, password, code }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 24) {
        Mark(size: 52).padding(.top, 40)
        VStack(alignment: .leading, spacing: 8) {
          Text(challenge == nil ? "Sign in" : challenge!.app ? "Enter your code" : onMac ? "Check your Mac" : "Check your email").font(Theme.display(.title))
            .accessibilityAddTraits(.isHeader)
          Text(challenge.map {
            $0.app ? "Enter the code from your authenticator app."
              : onMac ? "Email isn't set up on your Mac yet, so SPECIALISE shows the code there." : "Enter the code sent to \($0.sentTo)."
          } ?? "Use the SPECIALISE account you made on your Mac.")
            .foregroundStyle(Theme.quiet)
        }
        if challenge == nil {
          field("Email", text: $email, field: .email).textContentType(.username).keyboardType(.emailAddress)
          SecureField("Password", text: $password).textContentType(.password).focused($focus, equals: .password)
            .submitLabel(.go).onSubmit(submit).modifier(Box())
        } else {
          // Letters and dashes are for recovery codes; only six digits send themselves.
          TextField("123456", text: $code).keyboardType(.numbersAndPunctuation).textContentType(.oneTimeCode).focused($focus, equals: .code)
            .textInputAutocapitalization(.never).autocorrectionDisabled().submitLabel(.go).onSubmit(submit)
            .font(.system(.title, design: .monospaced, weight: .semibold)).multilineTextAlignment(.center).modifier(Box())
            .accessibilityLabel("Sign-in code or recovery code")
            .onChange(of: code) { _, value in if Self.isSixDigits(value) { submit() } }
          Text("Lost access? Type one of your recovery codes instead.").font(.footnote).foregroundStyle(Theme.quiet)
        }
        if let problem { Text(problem).font(.footnote).foregroundStyle(Theme.red) }
        Button(action: submit) {
          HStack { if busy { ProgressView().tint(.white) }; Text(challenge == nil ? "Sign in" : "Continue") }
            .font(.headline).frame(maxWidth: .infinity).padding(.vertical, 14)
        }
        .glassButton(prominent: true, radius: 14).disabled(busy)
        if let sent { Text(sent).font(.footnote).foregroundStyle(Theme.green) }
        HStack {
          if let challenge, !challenge.app {
            Button("Send a new code") { resend(challenge.id) }
          }
          Spacer()
          Button(challenge == nil ? "Use another Mac" : "Start again") {
            if challenge == nil { leaving = true } else { challenge = nil; code = ""; problem = nil; sent = nil }
          }
          .foregroundStyle(Theme.quiet)
        }
        .font(.subheadline)
      }
      .padding(24)
    }
    .scrollDismissesKeyboard(.interactively)
    .background(Glow())
    .onAppear { focus = .email }
    .task { await client.readMail() }
    .alert("Use another Mac?", isPresented: $leaving) {
      Button("Use another Mac", role: .destructive) { client.forgetMac() }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("This phone forgets \(client.mac ?? "this Mac"). You'll need to pair again to come back.")
    }
  }

  private static func isSixDigits(_ value: String) -> Bool {
    let code = value.filter { !$0.isWhitespace }
    return code.count == 6 && code.allSatisfy(\.isNumber)
  }

  private func resend(_ challenge: String) {
    problem = nil
    sent = nil
    Task {
      do {
        try await client.resend(challenge: challenge)
        sent = onMac ? "A new code is showing on your Mac." : "A new code is on its way."
      } catch { problem = error.localizedDescription }
    }
  }

  private var onMac: Bool { client.mail == "outbox" }

  private func field(_ title: String, text: Binding<String>, field: Field) -> some View {
    TextField(title, text: text).textInputAutocapitalization(.never).autocorrectionDisabled()
      .focused($focus, equals: field).submitLabel(.next).onSubmit { focus = .password }.modifier(Box())
  }

  private func submit() {
    guard !busy else { return }
    busy = true
    problem = nil
    sent = nil
    Task {
      do {
        if let challenge {
          try await client.verify(challenge: challenge.id, code: code.filter { !$0.isWhitespace }, email: email)
        } else if case let .code(id, sentTo, app) = try await client.signIn(email: email.trimmingCharacters(in: .whitespaces), password: password) {
          challenge = (id, sentTo, app)
          focus = .code
        }
      } catch {
        problem = error.localizedDescription
        if challenge != nil { code = "" }
      }
      busy = false
    }
  }
}

private struct Box: ViewModifier {
  func body(content: Content) -> some View {
    content.padding(14).glassCard(cornerRadius: 14)
  }
}

/// The page's soft glow, as on the dashboard, with slowly drifting colour for the glass to bend.
struct Glow: View {
  @Environment(\.accessibilityReduceMotion) private var still

  var body: some View {
    TimelineView(.animation(minimumInterval: 1 / 20, paused: still)) { timeline in
      let t = still ? 0 : timeline.date.timeIntervalSinceReferenceDate
      ZStack {
        Color.black
        RadialGradient(colors: [Theme.blue.opacity(0.22), .clear], center: .top, startRadius: 0, endRadius: 420).offset(y: -120)
        field(Theme.blue.opacity(0.2), size: 420, x: -150 + 50 * sin(t / 7), y: -60 + 60 * cos(t / 9))
        field(Color.indigo.opacity(0.26), size: 480, x: 160 + 60 * cos(t / 11), y: 130 + 70 * sin(t / 8))
        field(Color.teal.opacity(0.14), size: 440, x: -90 + 70 * cos(t / 10), y: 340 + 50 * sin(t / 12))
      }
    }
    .ignoresSafeArea()
    .accessibilityHidden(true)
  }

  private func field(_ color: Color, size: CGFloat, x: Double, y: Double) -> some View {
    // Overlaid on a clear layer, so a field wider than the screen never widens it.
    Color.clear.overlay {
      Circle().fill(RadialGradient(colors: [color, .clear], center: .center, startRadius: 0, endRadius: size / 2))
        .frame(width: size, height: size).offset(x: x, y: y)
    }
  }
}
