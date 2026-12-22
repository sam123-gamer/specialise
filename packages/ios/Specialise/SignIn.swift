import SwiftUI

/// Step one: pair with the Mac. Nearby Macs show up by themselves; the QR code and a pasted link also work.
struct ConnectView: View {
  @Environment(Client.self) private var client
  @State private var nearby = Nearby()
  @State private var picked: NearbyMac?
  @State private var text = ""
  @State private var busy = false
  @State private var problem: String?
  @State private var pasting = false

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 26) {
        Mark(size: 60).padding(.top, 40)
        VStack(alignment: .leading, spacing: 10) {
          Text("Your agents,\nlive on your phone.").font(Theme.display(30)).fixedSize(horizontal: false, vertical: true)
          Text("Pair with SPECIALISE on your Mac to watch your agents work and answer them from anywhere in the house.")
            .foregroundStyle(Theme.quiet)
        }
        VStack(alignment: .leading, spacing: 12) {
          Text("On your Mac").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.quiet)
          step(1, "Open SPECIALISE, then Account.")
          step(2, "Under Your phone, choose Pair a phone.")
          step(3, "Scan the QR code with this phone's Camera, or pick your Mac below.")
        }
        macs
        if let problem { Text(problem).font(.footnote).foregroundStyle(Theme.red) }
        paste
      }
      .padding(24)
    }
    .scrollDismissesKeyboard(.interactively)
    .background(Glow())
    .onAppear { nearby.start() }
    .onDisappear { nearby.stop() }
    .sheet(item: $picked) { mac in CodeSheet(mac: mac).presentationDetents([.medium]).presentationDragIndicator(.visible) }
    .task(id: client.incoming) {
      guard let link = client.incoming else { return }
      client.incoming = nil
      await run { try await client.pair(with: link) }
    }
    .overlay { if busy { Busy(text: "Pairing…") } }
  }

  private var macs: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 8) {
        Text("Macs nearby").font(.headline)
        if nearby.macs.isEmpty { ProgressView().controlSize(.small) }
      }
      if nearby.macs.isEmpty {
        Text("Looking on this Wi-Fi… Your Mac shows up here once you choose Pair a phone on it.")
          .font(.footnote).foregroundStyle(Theme.quiet)
      } else {
        VStack(spacing: 0) {
          ForEach(nearby.macs) { mac in
            Button { picked = mac } label: {
              HStack(spacing: 12) {
                Image(systemName: "laptopcomputer").font(.title3).foregroundStyle(Theme.blue).frame(width: 30)
                VStack(alignment: .leading, spacing: 2) {
                  Text(mac.name).font(.body.weight(.semibold)).foregroundStyle(.white)
                  Text("Ready to pair").font(.caption).foregroundStyle(Theme.green)
                }
                Spacer()
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Theme.quiet)
              }
              .padding(14)
              .contentShape(Rectangle())
            }
            .accessibilityLabel("Pair with \(mac.name)")
            if mac.id != nearby.macs.last?.id { Divider().overlay(Theme.line).padding(.leading, 56) }
          }
        }
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Theme.line))
      }
    }
    .animation(.snappy, value: nearby.macs)
  }

  @ViewBuilder private var paste: some View {
    if pasting {
      VStack(alignment: .leading, spacing: 10) {
        HStack(spacing: 10) {
          TextField("Link", text: $text, prompt: Text("specialise://pair?… or http://…/#key=…").foregroundStyle(.white.opacity(0.3)))
            .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
            .font(.system(.footnote, design: .monospaced)).submitLabel(.go).onSubmit(go)
            .padding(14).background(Theme.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.line))
            .accessibilityLabel("Link from your Mac")
          PasteButton(payloadType: String.self) { strings in
            if let first = strings.first { text = first; go() }
          }
          .labelStyle(.iconOnly).buttonBorderShape(.roundedRectangle(radius: 14))
        }
        Button("Connect", action: go).buttonStyle(.borderedProminent).buttonBorderShape(.roundedRectangle(radius: 12))
          .disabled(text.trimmingCharacters(in: .whitespaces).isEmpty)
      }
    } else {
      Button { withAnimation(.snappy) { pasting = true } } label: {
        Label("Paste a link instead", systemImage: "link").font(.subheadline)
      }
      .foregroundStyle(Theme.quiet)
    }
  }

  private func step(_ n: Int, _ text: String) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      Text("\(n)").font(.footnote.weight(.bold)).frame(width: 24, height: 24).background(Theme.blue.opacity(0.18), in: Circle()).foregroundStyle(Theme.blue)
      Text(text)
    }
  }

  private func go() { Task { await run { try await client.connect(text) } } }

  private func run(_ work: () async throws -> Void) async {
    guard !busy else { return }
    busy = true
    problem = nil
    do { try await work() } catch { problem = error.localizedDescription }
    busy = false
  }
}

/// The 6-digit code the Mac shows next to its QR code.
private struct CodeSheet: View {
  let mac: NearbyMac
  @Environment(Client.self) private var client
  @Environment(\.dismiss) private var dismiss
  @State private var code = ""
  @State private var busy = false
  @State private var problem: String?
  @FocusState private var focused: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      Text("Pair with \(mac.name)").font(Theme.display(22)).lineLimit(2).minimumScaleFactor(0.7)
      Text("Enter the 6-digit code shown on your Mac.").foregroundStyle(Theme.quiet)
      TextField("000000", text: $code).keyboardType(.numberPad).textContentType(.oneTimeCode).focused($focused)
        .font(.system(size: 34, weight: .semibold, design: .monospaced)).multilineTextAlignment(.center)
        .padding(14).background(Theme.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.line))
        .onChange(of: code) { _, value in
          let digits = String(value.filter(\.isNumber).prefix(6))
          if digits != value { code = digits }
          if digits.count == 6 { submit() }
        }
      if let problem { Text(problem).font(.footnote).foregroundStyle(Theme.red) }
      Button(action: submit) {
        HStack { if busy { ProgressView().tint(.white) }; Text(busy ? "Pairing…" : "Pair") }.font(.headline).frame(maxWidth: .infinity).padding(.vertical, 12)
      }
      .buttonStyle(.borderedProminent).buttonBorderShape(.roundedRectangle(radius: 14)).disabled(busy || code.count != 6)
      Spacer(minLength: 0)
    }
    .padding(24)
    .presentationBackground(.black)
    .onAppear { focused = true }
  }

  private func submit() {
    guard !busy, code.count == 6 else { return }
    busy = true
    problem = nil
    Task {
      do { try await client.pair(with: mac, code: code); dismiss() } catch {
        problem = error.localizedDescription
        code = ""
      }
      busy = false
    }
  }
}

private struct Busy: View {
  let text: String
  var body: some View {
    ZStack {
      Color.black.opacity(0.5).ignoresSafeArea()
      VStack(spacing: 12) { ProgressView().controlSize(.large); Text(text).font(.subheadline) }
        .padding(24).background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    }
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
  @FocusState private var focus: Field?
  enum Field { case email, password, code }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 24) {
        Mark(size: 52).padding(.top, 40)
        VStack(alignment: .leading, spacing: 8) {
          Text(challenge == nil ? "Sign in" : challenge!.app ? "Enter your code" : onMac ? "Check your Mac" : "Check your email").font(Theme.display(30))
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
          TextField("123456", text: $code).keyboardType(.numberPad).textContentType(.oneTimeCode).focused($focus, equals: .code)
            .font(.system(size: 30, weight: .semibold, design: .monospaced)).multilineTextAlignment(.center).modifier(Box())
            .onChange(of: code) { _, value in if value.filter(\.isNumber).count == 6 { submit() } }
        }
        if let problem { Text(problem).font(.footnote).foregroundStyle(Theme.red) }
        Button(action: submit) {
          HStack { if busy { ProgressView().tint(.white) }; Text(challenge == nil ? "Sign in" : "Continue") }
            .font(.headline).frame(maxWidth: .infinity).padding(.vertical, 14)
        }
        .buttonStyle(.borderedProminent).buttonBorderShape(.roundedRectangle(radius: 14)).disabled(busy)
        HStack {
          if let challenge, !challenge.app {
            Button("Send a new code") { Task { try? await client.resend(challenge: challenge.id) } }
          }
          Spacer()
          Button(challenge == nil ? "Use another Mac" : "Start again") {
            if challenge == nil { client.forgetMac() } else { challenge = nil; code = "" }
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
    Task {
      do {
        if let challenge {
          try await client.verify(challenge: challenge.id, code: code.filter(\.isNumber), email: email)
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
    content.padding(14).background(Theme.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.line))
  }
}

/// The page's one soft glow, as on the dashboard.
struct Glow: View {
  var body: some View {
    ZStack {
      Color.black
      RadialGradient(colors: [Theme.blue.opacity(0.22), .clear], center: .top, startRadius: 0, endRadius: 420).offset(y: -120)
    }
    .ignoresSafeArea()
  }
}
