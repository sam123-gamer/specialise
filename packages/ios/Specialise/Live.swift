import SwiftUI

/// What the agents on the Mac are doing, as it happens.
struct LiveView: View {
  @Environment(Client.self) private var client
  @Environment(\.scenePhase) private var scene
  @State private var opened: Approval?

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          TopRow()
          Header()
          if let lost = client.lost { Notice(text: lost) }
          if client.stale, let heard = client.lastHeard {
            Label("Last updated \(heard.formatted(date: .omitted, time: .shortened))", systemImage: "clock")
              .font(.footnote).foregroundStyle(Theme.amber)
          }
          Stats().opacity(client.stale ? 0.5 : 1)
          if !client.approvals.isEmpty { NeedsYou(opened: $opened) }
          MachineCard().opacity(client.stale ? 0.5 : 1)
          Agents()
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 32)
      }
      .background(Glow())
      // Content scrolls away under a soft fade instead of under the clock.
      .overlay(alignment: .top) {
        LinearGradient(colors: [.black, .black.opacity(0)], startPoint: .top, endPoint: .bottom)
          .frame(height: 64).ignoresSafeArea(edges: .top).allowsHitTesting(false)
      }
      .refreshable { await client.refresh() }
      .toolbar(.hidden, for: .navigationBar)
    }
    .sheet(item: $opened) { ApprovalSheet(approval: $0) }
    .onAppear { client.start() }
    // Control Center and other brief interruptions are only "inactive": keep the stream open for those.
    .onChange(of: scene) { _, now in
      if now == .active { client.start() } else if now == .background { client.stop() }
    }
  }
}

private struct TopRow: View {
  @Environment(Client.self) private var client
  @State private var leaving = false
  @ScaledMetric private var button: CGFloat = 40

  var body: some View {
    HStack {
      Mark(size: 34)
      Text("SPECIALISE").font(Theme.display(.subheadline)).tracking(0.5).lineLimit(1).minimumScaleFactor(0.5)
      Spacer()
      if client.isDemo {
        Text("Demo").font(.caption.weight(.bold)).lineLimit(1).fixedSize()
          .padding(.horizontal, 10).padding(.vertical, 5)
          .foregroundStyle(Theme.blue)
          .background(Theme.blue.opacity(0.15), in: Capsule())
          .overlay(Capsule().strokeBorder(Theme.blue.opacity(0.4)))
          .accessibilityLabel("Demo mode, showing sample data")
      }
      Menu {
        Button("Refresh", systemImage: "arrow.clockwise") { Task { await client.refresh() } }
        if client.isDemo {
          Button("Exit demo", systemImage: "xmark.circle") { client.endDemo() }
        } else {
          Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right") { Task { await client.signOut() } }
          Button("Use another Mac", systemImage: "desktopcomputer", role: .destructive) { leaving = true }
        }
      } label: {
        Image(systemName: "ellipsis").font(.headline).frame(width: min(button, 64), height: min(button, 64))
          .background(Theme.card, in: Circle()).overlay(Circle().strokeBorder(Theme.line))
      }
      .accessibilityLabel("More")
    }
    .padding(.top, 8)
    .alert("Use another Mac?", isPresented: $leaving) {
      Button("Use another Mac", role: .destructive) { client.forgetMac() }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("This phone forgets \(client.mac ?? "this Mac"). You'll need to pair again to come back.")
    }
  }
}

private struct Header: View {
  @Environment(Client.self) private var client

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(greeting).font(Theme.display(.title)).minimumScaleFactor(0.7).accessibilityAddTraits(.isHeader)
      HStack(spacing: 8) {
        LiveDot(on: client.live)
        Text(client.live ? "Live from \(client.mac ?? "your Mac")" : "Connecting to \(client.mac ?? "your Mac")…")
          .font(.subheadline).foregroundStyle(Theme.quiet).contentTransition(.opacity)
      }
    }
    .padding(.top, 4)
    .accessibilityElement(children: .combine)
  }

  private var greeting: String {
    let hour = Calendar.current.component(.hour, from: .now)
    let part = hour < 5 ? "Working late" : hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening"
    let name = client.user?.name.split(separator: " ").first.map(String.init)
    return name.map { "\(part), \($0)" } ?? part
  }
}

private struct LiveDot: View {
  let on: Bool
  @State private var beat = false
  @Environment(\.accessibilityReduceMotion) private var still
  var body: some View {
    Circle().fill(on ? Theme.green : Theme.amber).frame(width: 8, height: 8)
      .background(Circle().fill((on ? Theme.green : Theme.amber).opacity(0.35)).scaleEffect(beat ? 2.6 : 1).opacity(still || beat ? 0 : 1))
      .onAppear {
        guard !still else { return }
        withAnimation(.easeOut(duration: 1.6).repeatForever(autoreverses: false)) { beat = true }
      }
      .accessibilityHidden(true)
  }
}

private struct Notice: View {
  let text: String
  var body: some View {
    Label(text, systemImage: "wifi.exclamationmark").font(.footnote).foregroundStyle(Theme.amber)
      .padding(12).frame(maxWidth: .infinity, alignment: .leading)
      .background(Theme.amber.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
  }
}

// MARK: - Numbers

private struct Stats: View {
  @Environment(Client.self) private var client
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    let running = client.chats.filter(\.running).count
    let tokens = (client.today?.tokensIn ?? 0) + (client.today?.tokensOut ?? 0)
    // One column at the accessibility text sizes, so nothing is squeezed.
    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12), count: type.isAccessibilitySize ? 1 : 2), spacing: 12) {
      Tile(title: "Working now", value: "\(running)", icon: "cpu", tint: running > 0 ? Theme.green : Theme.blue,
           note: running == 0 ? "All quiet" : running == 1 ? "1 agent" : "\(running) agents")
      Tile(title: "Needs you", value: "\(client.approvals.count)", icon: "hand.raised.fill",
           tint: client.approvals.isEmpty ? Theme.blue : Theme.amber, note: client.approvals.isEmpty ? "Nothing waiting" : "Answer below")
      Tile(title: "Tasks today", value: "\(client.today?.runs ?? 0)", icon: "bolt.fill", tint: Theme.blue,
           note: "\(client.today?.finished ?? 0) finished")
      Tile(title: "Tokens today", value: compact(tokens), icon: "square.stack.3d.up.fill", tint: Theme.blue,
           note: tokens == 0 ? "None so far" : "\(compact(client.today?.tokensOut ?? 0)) written")
    }
  }
}

private struct Tile: View {
  let title: String, value: String, icon: String, tint: Color, note: String
  @ScaledMetric(relativeTo: .footnote) private var badge: CGFloat = 28
  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .top) {
        Text(title).font(.footnote.weight(.medium)).foregroundStyle(Theme.quiet)
        Spacer()
        Image(systemName: icon).font(.footnote).foregroundStyle(tint)
          .frame(width: badge, height: badge).background(tint.opacity(0.15), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
      }
      Text(value).font(Theme.display(.title)).lineLimit(1).minimumScaleFactor(0.5).contentTransition(.numericText()).animation(.snappy, value: value)
      Text(note).font(.caption).foregroundStyle(Theme.quiet)
    }
    .padding(14)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .background(Theme.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Theme.line))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("\(title): \(value). \(note)")
  }
}

// MARK: - Approvals

private struct NeedsYou: View {
  @Environment(Client.self) private var client
  @Binding var opened: Approval?

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      SectionTitle(text: "Needs you", count: client.approvals.count)
      ForEach(client.approvals) { approval in
        let chat = client.chats.first { $0.id == approval.chatId }
        Card {
          VStack(alignment: .leading, spacing: 10) {
            Button { opened = approval } label: {
              VStack(alignment: .leading, spacing: 10) {
                ViewThatFits(in: .horizontal) {
                  HStack(alignment: .firstTextBaseline) { heading(approval) }
                  VStack(alignment: .leading, spacing: 4) { heading(approval) }
                }
                if let chat { Text(chat.title).font(.footnote).foregroundStyle(Theme.quiet).lineLimit(2) }
                if !approval.proposal.preview.isEmpty {
                  Text(approval.proposal.preview).font(.system(.caption, design: .monospaced)).lineLimit(6).multilineTextAlignment(.leading)
                    .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.black.opacity(0.5), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                Label("See everything", systemImage: "arrow.up.left.and.arrow.down.right").font(.caption).foregroundStyle(Theme.blue)
              }
              .frame(maxWidth: .infinity, alignment: .leading)
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint("Shows the full request")
            Answers(approval: approval)
          }
        }
        .transition(.asymmetric(insertion: .move(edge: .top).combined(with: .opacity), removal: .scale(scale: 0.95).combined(with: .opacity)))
      }
    }
    .sensoryFeedback(.success, trigger: client.approvals.count)
    .animation(.snappy, value: client.approvals)
  }

  @ViewBuilder private func heading(_ approval: Approval) -> some View {
    Text(verb(approval.proposal.action)).font(.headline)
    Text(approval.proposal.target).font(.system(.subheadline, design: .monospaced)).foregroundStyle(Theme.blue).lineLimit(1).truncationMode(.middle)
  }
}

private struct Answers: View {
  let approval: Approval
  var done: () -> Void = {}
  @Environment(Client.self) private var client
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    let layout = type.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(spacing: 10))
    layout {
      Button { answer(true) } label: { Text("Allow once").frame(maxWidth: .infinity) }
        .buttonStyle(.borderedProminent)
        .accessibilityLabel("Allow \(subject)")
      Button { answer(false) } label: { Text("Don't allow").frame(maxWidth: .infinity) }
        .buttonStyle(.bordered).tint(.white)
        .accessibilityLabel("Don't allow \(subject)")
    }
    .controlSize(.large)
  }

  private func answer(_ allow: Bool) {
    done()
    Task { await client.answer(approval, allow: allow) }
  }

  /// What the buttons are about, like "changing notes.md".
  private var subject: String {
    let target = approval.proposal.target
    let file = URL(fileURLWithPath: target).lastPathComponent
    return switch approval.proposal.action {
    case "edit": "changing \(file)"
    case "command", "run": "running \(target)"
    case "read": "reading \(file)"
    case "agent": "starting agent \(target)"
    case "network", "fetch": "opening \(target)"
    default: "\(approval.proposal.action) \(target)"
    }
  }
}

/// The whole request, for reading before answering.
private struct ApprovalSheet: View {
  let approval: Approval
  @Environment(Client.self) private var client
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          Text(approval.proposal.target).font(.system(.subheadline, design: .monospaced)).foregroundStyle(Theme.blue).textSelection(.enabled)
          if !approval.proposal.preview.isEmpty {
            Text(approval.proposal.preview).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
              .padding(12).frame(maxWidth: .infinity, alignment: .leading)
              .background(Theme.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
      }
      .safeAreaInset(edge: .bottom) { Answers(approval: approval, done: { dismiss() }).padding(16).background(.black) }
      .navigationTitle(verb(approval.proposal.action))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
    }
    .presentationBackground(.black)
    // Answered somewhere else, or a pairing link needs the screen.
    .onChange(of: client.approvals) { _, now in if !now.contains(where: { $0.id == approval.id }) { dismiss() } }
    .onChange(of: client.incoming) { _, link in if link != nil { dismiss() } }
  }
}

private func verb(_ action: String) -> String {
  switch action {
  case "edit": "Change"
  case "command", "run": "Run"
  case "read": "Read"
  case "agent": "Start agent"
  case "network", "fetch": "Open"
  default: action.capitalized
  }
}

// MARK: - The Mac

private struct MachineCard: View {
  @Environment(Client.self) private var client
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      SectionTitle(text: "Your Mac")
      Card {
        if let sample = client.sample {
          VStack(spacing: 16) {
            ViewThatFits(in: .horizontal) {
              HStack(spacing: 0) { rings(sample) }
              VStack(spacing: 16) { rings(sample) }
            }
            VStack(alignment: .leading, spacing: 6) {
              HStack {
                Text("Processor").font(.caption.weight(.medium)).foregroundStyle(Theme.quiet)
                Spacer()
                Text(client.cpu.count < 2 ? "Collecting…" : "last \(client.cpu.count * 2) s").font(.caption).foregroundStyle(.white.opacity(0.6)).monospacedDigit()
              }
              Spark(points: client.cpu).frame(height: 44)
                .background(alignment: .bottom) { Rectangle().fill(Theme.line).frame(height: 1) }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Processor use over the last \(client.cpu.count * 2) seconds")
            Divider().overlay(Theme.line)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12, alignment: .leading), count: type.isAccessibilitySize ? 1 : 2), alignment: .leading, spacing: 10) {
              Fact(icon: "arrow.down.circle", text: "\(rate(sample.network.down)) down")
              Fact(icon: "arrow.up.circle", text: "\(rate(sample.network.up)) up")
              Fact(icon: "internaldrive", text: "\(bytes(sample.disk.free)) free")
              if let battery = sample.battery {
                Fact(icon: battery.charging ? "battery.100percent.bolt" : "battery.75percent", text: "\(Int(battery.percent))%\(battery.charging ? ", charging" : "")")
              } else {
                Fact(icon: "powerplug", text: "On power")
              }
            }
            .font(.footnote)
            .frame(maxWidth: .infinity, alignment: .leading)
          }
        } else {
          HStack(spacing: 12) { ProgressView(); Text("Reading your Mac…").foregroundStyle(Theme.quiet) }
            .frame(maxWidth: .infinity, minHeight: 120)
        }
      }
    }
  }

  @ViewBuilder private func rings(_ sample: Sample) -> some View {
    Ring(label: "CPU", value: sample.cpu, tint: sample.cpu > 85 ? Theme.amber : Theme.blue)
    Ring(label: "Memory", value: sample.memory.total > 0 ? sample.memory.used / sample.memory.total * 100 : 0, tint: Theme.blue)
    Ring(label: "Graphics", value: sample.gpu ?? 0, tint: Theme.green, missing: sample.gpu == nil)
  }
}

private struct Ring: View {
  let label: String
  let value: Double
  let tint: Color
  var missing = false
  @ScaledMetric(relativeTo: .subheadline) private var scaled: CGFloat = 74

  var body: some View {
    VStack(spacing: 8) {
      ZStack {
        Circle().stroke(Color.white.opacity(0.08), lineWidth: 8)
        Circle().trim(from: 0, to: missing ? 0 : max(0.01, min(1, value / 100)))
          .stroke(AngularGradient(colors: [tint.opacity(0.6), tint], center: .center), style: StrokeStyle(lineWidth: 8, lineCap: .round))
          .rotationEffect(.degrees(-90))
          .animation(.smooth(duration: 0.8), value: value)
        Text(missing ? "–" : "\(Int(value.rounded()))%").font(.system(.subheadline, design: .rounded).weight(.bold))
          .lineLimit(1).minimumScaleFactor(0.5).padding(.horizontal, 8)
          .contentTransition(.numericText()).animation(.snappy, value: Int(value))
      }
      .frame(width: min(scaled, 150), height: min(scaled, 150))
      Text(label).font(.caption).foregroundStyle(Theme.quiet)
    }
    .frame(maxWidth: .infinity)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(missing ? "\(label): not available" : "\(label): \(Int(value.rounded())) percent")
  }
}

private struct Spark: View {
  let points: [Double]
  var body: some View {
    GeometryReader { box in
      if let line = line(in: box.size) {
        area(line, in: box.size).fill(LinearGradient(colors: [Theme.blue.opacity(0.28), .clear], startPoint: .top, endPoint: .bottom))
        line.stroke(Theme.blue, style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
      }
    }
  }

  private func step(_ size: CGSize) -> CGFloat { size.width / 39 }
  /// Scaled to what's been happening, so a quiet Mac still shows its ups and downs.
  private var top: Double { min(100, max(20, (points.max() ?? 0) * 1.4)) }
  private func start(_ size: CGSize) -> CGFloat { size.width - CGFloat(points.count - 1) * step(size) }

  private func line(in size: CGSize) -> Path? {
    guard points.count > 1 else { return nil }
    var path = Path()
    for (i, value) in points.enumerated() {
      let point = CGPoint(x: start(size) + CGFloat(i) * step(size), y: size.height - CGFloat(min(top, value) / top) * (size.height - 4) - 2)
      if i == 0 { path.move(to: point) } else { path.addLine(to: point) }
    }
    return path
  }

  private func area(_ line: Path, in size: CGSize) -> Path {
    var path = line
    path.addLine(to: CGPoint(x: size.width, y: size.height))
    path.addLine(to: CGPoint(x: start(size), y: size.height))
    path.closeSubpath()
    return path
  }
}

private struct Fact: View {
  let icon: String, text: String
  var body: some View { Label(text, systemImage: icon).labelStyle(.titleAndIcon).foregroundStyle(.white.opacity(0.8)).lineLimit(2).frame(maxWidth: .infinity, alignment: .leading) }
}

// MARK: - Agents

private struct Agents: View {
  @Environment(Client.self) private var client

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      SectionTitle(text: "Agents")
      if client.chats.isEmpty {
        Card {
          VStack(alignment: .leading, spacing: 6) {
            Text("Nothing yet").font(.headline)
            Text("Start a task on your Mac, and you'll see it here as it works.").font(.subheadline).foregroundStyle(Theme.quiet)
          }
        }
      } else {
        VStack(spacing: 0) {
          ForEach(client.chats.prefix(12)) { chat in
            Row(chat: chat)
            if chat.id != client.chats.prefix(12).last?.id { Divider().overlay(Theme.line).padding(.leading, 40) }
          }
        }
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Theme.line))
        .animation(.snappy, value: client.chats)
      }
    }
  }
}

private struct Row: View {
  let chat: Chat
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    HStack(alignment: .top, spacing: 12) {
      Status(chat: chat).padding(.top, 5)
      VStack(alignment: .leading, spacing: 3) {
        Text(chat.title).font(.subheadline.weight(.semibold)).lineLimit(type.isAccessibilitySize ? nil : 2)
        Text(line).font(.footnote).foregroundStyle(Theme.quiet).lineLimit(type.isAccessibilitySize ? 3 : 1).contentTransition(.opacity)
        Group {
          if type.isAccessibilitySize {
            Text("\(chat.project) · \(chat.who) · \(compact(chat.tokensIn + chat.tokensOut)) tokens")
            time
          } else {
            HStack(spacing: 6) {
              Text(chat.project)
              Text("·")
              Text(chat.who).lineLimit(1)
              Text("·")
              Text("\(compact(chat.tokensIn + chat.tokensOut)) tokens")
            }
          }
        }
        .font(.caption2).foregroundStyle(.white.opacity(0.6))
      }
      Spacer(minLength: 0)
      if !type.isAccessibilitySize { time.font(.caption2).foregroundStyle(.white.opacity(0.6)) }
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 12)
    .accessibilityElement(children: .combine)
  }

  private var time: some View {
    TimelineView(.periodic(from: .now, by: 30)) { _ in
      Text(ago(chat.updated)).monospacedDigit()
    }
  }

  private var line: String {
    if chat.waiting { return "Waiting for you" }
    if chat.running { return chat.doing.isEmpty ? "Working…" : chat.doing }
    switch chat.status {
    case "completed": return "Finished"
    case "failed": return "Stopped with a problem"
    case "stopped", "cancelled": return "Stopped"
    case "interrupted": return "Interrupted when the app closed"
    case "new": return "Not started"
    default: return chat.status.capitalized
    }
  }
}

private struct Status: View {
  let chat: Chat
  @State private var spin = false
  @Environment(\.accessibilityReduceMotion) private var still
  var body: some View {
    let tint = chat.waiting ? Theme.amber : chat.running ? Theme.green : chat.status == "failed" ? Theme.red : Color.white.opacity(0.3)
    ZStack {
      Circle().fill(tint).frame(width: 10, height: 10)
      if chat.running && !chat.waiting {
        Circle().trim(from: 0, to: 0.3).stroke(tint, lineWidth: 2).frame(width: 18, height: 18)
          .rotationEffect(.degrees(spin ? 360 : 0))
          .onAppear {
            guard !still else { return }
            withAnimation(.linear(duration: 1).repeatForever(autoreverses: false)) { spin = true }
          }
      }
    }
    .frame(width: 18, height: 18)
    .accessibilityHidden(true)
  }
}

private struct SectionTitle: View {
  let text: String
  var count: Int? = nil
  var body: some View {
    HStack(spacing: 8) {
      Text(text).font(.title3.weight(.bold)).accessibilityAddTraits(.isHeader)
      if let count { Text("\(count)").font(.caption.weight(.bold)).padding(.horizontal, 8).padding(.vertical, 3).background(Theme.amber, in: Capsule()).foregroundStyle(.black) }
    }
    .padding(.top, 8)
  }
}

// MARK: - Formatting

func ago(_ date: Date) -> String {
  let seconds = max(0, Date.now.timeIntervalSince(date))
  if seconds < 60 { return "now" }
  if seconds < 3600 { return "\(Int(seconds / 60))m" }
  if seconds < 86_400 { return "\(Int(seconds / 3600))h" }
  return "\(Int(seconds / 86_400))d"
}

/// Token counts in K and M everywhere, as developers read them (not lakh or crore).
func compact(_ n: Int) -> String { n.formatted(.number.notation(.compactName).locale(Locale(identifier: "en_US"))) }
func bytes(_ n: Double) -> String { n >= 1e12 ? String(format: "%.1f TB", n / 1e12) : "\(Int((n / 1e9).rounded())) GB" }
/// Like the dashboard: 288 B/s, 43 KB/s, 2.7 MB/s.
func rate(_ n: Double) -> String { n < 1000 ? "\(Int(n)) B/s" : n < 1_000_000 ? "\(Int(n / 1000)) KB/s" : String(format: "%.1f MB/s", n / 1_000_000) }
