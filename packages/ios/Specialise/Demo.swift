// Sample data for trying the app without a Mac (App Review, or anyone curious). It only makes values
// for Client to publish: nothing here touches the network or the keychain.
import Foundation

struct Demo {
  static let mac = "MacBook Pro (demo)"
  static let user = User(name: "Alex", email: "alex@example.com")
  /// Seconds between samples, as on a real Mac.
  static let beat: Duration = .seconds(2)

  private struct Job {
    let id: String
    var title: String
    let folder: String
    let agent: String
    var model: String? = nil
    var status = "completed"
    var state = "idle"
    var tokensIn: Int
    var tokensOut: Int
    var updated: Date
    /// What it still has to do while running.
    var steps: [String] = []
    /// Beats spent on the current step.
    var spent = 0
    /// Beats since it finished, for jobs that start over.
    var rested = 0

    var doing: String { status == "running" && state != "awaiting_approval" ? steps.first ?? "" : "" }

    mutating func begin(_ steps: [String]) {
      status = "running"
      state = "running"
      self.steps = steps
      spent = 0
      rested = 0
      updated = .now
    }
  }

  private struct Ask {
    let chat: String
    let proposal: Approval.Proposal
    let after: [String]
  }

  private static let asks: [Ask] = [
    Ask(chat: "pricing",
        proposal: .init(action: "edit", target: "src/pricing.tsx",
                        preview: "@@ Pro plan @@\n-  price: 12,\n+  price: 10,\n+  note: \"billed yearly\",\n   features: proFeatures,"),
        after: ["Editing src/pricing.tsx", "Checking types", "Updating the pricing tests", "Writing a summary"]),
    Ask(chat: "tests",
        proposal: .init(action: "command", target: "npm test", preview: "$ npm test\n> vitest run\n\nRuns the project's 48 tests. No files change."),
        after: ["Running npm test", "Reading the results", "Fixing a flaky date test", "Writing a summary"]),
    Ask(chat: "pricing",
        proposal: .init(action: "edit", target: "src/components/PlanCard.tsx",
                        preview: "-  <button>Buy</button>\n+  <button aria-label={`Choose ${plan.name}`}>\n+    Choose plan\n+  </button>"),
        after: ["Editing PlanCard.tsx", "Checking the page at phone width", "Writing a summary"]),
  ]

  private static let navSteps = ["Reading src/App.tsx", "Searching for the header styles", "Reading src/Nav.css", "Editing src/Nav.css",
                                 "Checking the layout at 375 px", "Running tests", "Writing a summary"]

  private var jobs: [Job]
  private var pending: [(approval: Approval, ask: Ask)] = []
  private var beats = 0
  private var asked = 0
  private var nextAsk = 3
  private var runs = 9
  private var finished = 6
  private var tokensIn = 412_000
  private var tokensOut = 58_000

  private(set) var sample: Sample
  private(set) var cpu: [Double] = []
  private var load = 34.0
  private var memory = 19.5e9
  private var graphics = 22.0
  private var down = 240_000.0
  private var up = 38_000.0
  private var battery = 82.0

  init() {
    let ago = { (minutes: Double) in Date.now.addingTimeInterval(-minutes * 60) }
    jobs = [
      Job(id: "nav", title: "Fix the mobile nav overlapping the hero", folder: "/demo/portfolio-site", agent: "claude-code",
          tokensIn: 38_200, tokensOut: 5_100, updated: .now),
      Job(id: "pricing", title: "Add yearly billing to the pricing page", folder: "/demo/storefront", agent: "engine", model: "kilo-auto/free",
          tokensIn: 21_700, tokensOut: 3_400, updated: ago(1)),
      Job(id: "tests", title: "Make the checkout tests reliable", folder: "/demo/storefront", agent: "codex",
          tokensIn: 54_900, tokensOut: 7_800, updated: ago(6)),
      Job(id: "docs", title: "Write setup steps for new contributors", folder: "/demo/api-server", agent: "claude-code",
          tokensIn: 18_300, tokensOut: 4_600, updated: ago(42)),
      Job(id: "images", title: "Shrink the gallery images", folder: "/demo/portfolio-site", agent: "engine", model: "kilo-auto/free",
          tokensIn: 9_800, tokensOut: 1_200, updated: ago(135)),
    ]
    jobs[0].begin(Self.navSteps)
    jobs[1].begin(["Reading src/pricing.tsx", "Planning the yearly toggle"])
    sample = Sample(cpu: 34, gpu: 22, memory: .init(used: 19.5e9, total: 36e9), network: .init(down: 240_000, up: 38_000),
                    disk: .init(free: 412e9, total: 1e12), battery: .init(percent: 82, charging: false))
    // A few readings to begin with, so the graph is already drawing.
    for _ in 0..<8 { measure() }
  }

  // MARK: What Client publishes

  var chats: [Chat] {
    jobs.map {
      Chat(id: $0.id, title: $0.title, folder: $0.folder, agent: $0.agent, model: $0.model, status: $0.status, state: $0.state,
           doing: $0.doing, tokensIn: $0.tokensIn, tokensOut: $0.tokensOut, updatedAt: Chat.time.string(from: $0.updated))
    }
  }

  var approvals: [Approval] { pending.map(\.approval) }

  var today: Day {
    Day(day: String(Chat.time.string(from: .now).prefix(10)), runs: runs, finished: finished, tokensIn: tokensIn, tokensOut: tokensOut)
  }

  // MARK: Time passing

  mutating func tick() {
    beats += 1
    for i in jobs.indices { advance(i) }
    if beats >= nextAsk { ask() }
    measure()
  }

  private mutating func advance(_ i: Int) {
    if jobs[i].status != "running" {
      // The nav task starts over after a short rest, so there is always one to watch.
      guard jobs[i].id == "nav" else { return }
      jobs[i].rested += 1
      if jobs[i].rested >= 10 { jobs[i].begin(Self.navSteps); runs += 1; raise("nav") }
      return
    }
    guard jobs[i].state != "awaiting_approval" else { return }
    let read = Int.random(in: 400...1_600), wrote = Int.random(in: 60...300)
    jobs[i].tokensIn += read
    jobs[i].tokensOut += wrote
    tokensIn += read
    tokensOut += wrote
    jobs[i].spent += 1
    guard jobs[i].spent >= 3 else { return }
    jobs[i].spent = 0
    jobs[i].updated = .now
    if !jobs[i].steps.isEmpty { jobs[i].steps.removeFirst() }
    if jobs[i].steps.isEmpty {
      jobs[i].status = "completed"
      jobs[i].state = "idle"
      finished += 1
    }
  }

  private mutating func ask() {
    // Every 25 seconds or so.
    nextAsk = beats + 12
    let next = Self.asks[asked % Self.asks.count]
    guard !pending.contains(where: { $0.ask.chat == next.chat }), let i = jobs.firstIndex(where: { $0.id == next.chat }) else {
      asked += 1
      return
    }
    asked += 1
    if jobs[i].status != "running" { runs += 1 }
    jobs[i].begin([])
    jobs[i].state = "awaiting_approval"
    let approval = Approval(id: "demo-\(asked)", chatId: next.chat, proposal: next.proposal, askedAt: Chat.time.string(from: .now))
    pending.append((approval, next))
    raise(next.chat)
  }

  mutating func answer(_ id: String, allow: Bool) {
    guard let index = pending.firstIndex(where: { $0.approval.id == id }) else { return }
    let ask = pending.remove(at: index).ask
    guard let i = jobs.firstIndex(where: { $0.id == ask.chat }) else { return }
    if allow {
      jobs[i].begin(ask.after)
    } else {
      jobs[i].status = "stopped"
      jobs[i].state = "idle"
      jobs[i].steps = []
      jobs[i].updated = .now
    }
    // Give a moment to see what happened before the next question.
    nextAsk = max(nextAsk, beats + 8)
  }

  /// The most recent news goes to the top, as with a real Mac.
  private mutating func raise(_ id: String) {
    guard let i = jobs.firstIndex(where: { $0.id == id }) else { return }
    jobs.insert(jobs.remove(at: i), at: 0)
  }

  private mutating func measure() {
    let busy = Double(jobs.filter { $0.status == "running" }.count)
    load = wander(load, toward: 18 + busy * 12, by: 9, in: 4...96)
    graphics = wander(graphics, toward: 24, by: 6, in: 3...85)
    memory = wander(memory, toward: 18e9 + busy * 1.5e9, by: 0.4e9, in: 14e9...30e9)
    down = wander(down, toward: 320_000, by: 180_000, in: 2_000...2_800_000)
    up = wander(up, toward: 60_000, by: 30_000, in: 500...600_000)
    battery = max(20, battery - 0.02)
    sample = Sample(cpu: load, gpu: graphics, memory: .init(used: memory, total: 36e9), network: .init(down: down, up: up),
                    disk: .init(free: 412e9, total: 1e12), battery: .init(percent: battery.rounded(), charging: false))
    cpu = Array((cpu + [load]).suffix(40))
  }

  private func wander(_ value: Double, toward target: Double, by step: Double, in range: ClosedRange<Double>) -> Double {
    min(range.upperBound, max(range.lowerBound, value + (target - value) * 0.15 + .random(in: -step...step)))
  }
}
