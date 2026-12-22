// Talks to SPECIALISE on the person's Mac: the same API and the same account as the dashboard.
import Foundation
import Observation
import Security
import UIKit

struct Problem: LocalizedError {
  let message: String
  var code: String? = nil
  var errorDescription: String? { message }
}

// MARK: - What the Mac sends

struct Sample: Decodable {
  struct Pair: Decodable { let used: Double; let total: Double }
  struct Net: Decodable { let down: Double; let up: Double }
  struct Disk: Decodable { let free: Double; let total: Double }
  struct Battery: Decodable { let percent: Double; let charging: Bool }
  let cpu: Double
  let gpu: Double?
  let memory: Pair
  let network: Net
  let disk: Disk
  let battery: Battery?
}

struct Chat: Decodable, Identifiable, Equatable {
  let id: String
  let title: String
  let folder: String
  let agent: String
  let model: String?
  let status: String
  let state: String
  let doing: String
  let tokensIn: Int
  let tokensOut: Int
  let updatedAt: String

  var running: Bool { status == "running" }
  var waiting: Bool { state == "awaiting_approval" }
  var project: String { URL(fileURLWithPath: folder).lastPathComponent }
  var who: String { agent == "engine" ? (model ?? "SPECIALISE") : agent }
  var updated: Date { Self.time.date(from: updatedAt) ?? .distantPast }
  static let time: ISO8601DateFormatter = { let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f }()
}

struct Approval: Decodable, Identifiable, Equatable {
  struct Proposal: Decodable, Equatable { let action: String; let target: String; let preview: String }
  let id: String
  let chatId: String
  let proposal: Proposal
  let askedAt: String
}

struct Day: Decodable { let day: String; let runs: Int; let finished: Int; let tokensIn: Int; let tokensOut: Int }
struct User: Decodable { let name: String; let email: String }
private struct Overview: Decodable { let chats: [Chat]; let approvals: [Approval] }
private struct Scan: Decodable { struct Hardware: Decodable { let model: String; let chip: String }; let hardware: Hardware }
private struct Kind: Decodable { let type: String }
private struct ChatMessage: Decodable { let chat: Chat }
private struct Removed: Decodable { let id: String }
private struct Approvals: Decodable { let approvals: [Approval] }
private struct Machine: Decodable { let sample: Sample }
private struct Answer: Decodable { let error: String?; let code: String? }

/// Either signed in, or a code is needed first.
enum SignInStep { case signedIn; case code(challenge: String, sentTo: String, app: Bool) }

// MARK: - Client

@MainActor @Observable
final class Client {
  enum Phase { case connect, signIn, live }

  private(set) var connection: Connection?
  private(set) var session: String?
  var phase: Phase { connection == nil ? .connect : session == nil ? .signIn : .live }
  /// A pairing link opened from the Camera app, waiting for the Connect screen.
  var incoming: PairLink?

  private(set) var user: User?
  /// Where codes go: "resend" or "relay" email them; "outbox" shows them on the Mac.
  private(set) var mail: String?
  private(set) var mac: String?
  private(set) var sample: Sample?
  private(set) var cpu: [Double] = []
  private(set) var chats: [Chat] = []
  private(set) var approvals: [Approval] = []
  private(set) var today: Day?
  /// The live connection to the Mac is open.
  private(set) var live = false
  private(set) var lost: String?

  private var stream: Task<Void, Never>?
  private var pulse: Task<Void, Never>?
  private var dayRefresh: Task<Void, Never>?

  init() {
    connection = Vault.get("connection").flatMap { try? JSONDecoder().decode(Connection.self, from: Data($0.utf8)) }
    session = Vault.get("session")
  }

  // MARK: Connecting and signing in

  /// A pasted link: a pairing link from the Mac's QR code, or the private link on the Mac itself.
  func connect(_ text: String) async throws {
    if let link = PairLink.parse(text) { return try await pair(with: link) }
    guard let found = Connection.local(text) else {
      throw Problem(message: "That isn't a SPECIALISE link. Scan the QR code on your Mac, or paste the link under it.")
    }
    try await keep(found)
  }

  /// Pairs from the QR code: the certificate must match the one in the code.
  func pair(with link: PairLink) async throws {
    guard let base = Pairing.base(host: link.host, port: link.port) else { throw Problem(message: "That pairing link is damaged. Make a new one on your Mac.") }
    try await pair(base: base, code: link.code, fingerprint: link.fingerprint, name: link.name)
  }

  /// Pairs with a Mac found nearby, using the code it shows. Its certificate is trusted from then on.
  func pair(with mac: NearbyMac, code: String) async throws {
    let address = try await Nearby.resolve(mac)
    guard let base = Pairing.base(host: address.host, port: address.port) else { throw Problem(message: "Couldn't find that Mac's address.") }
    try await pair(base: base, code: code, fingerprint: mac.fingerprint, name: mac.name)
  }

  private func pair(base: URL, code: String, fingerprint: String, name: String) async throws {
    let trial = Connection(kind: .paired, base: base, secret: "", fingerprint: fingerprint, name: name)
    var request = URLRequest(url: base.appending(path: "phone/pair"))
    request.httpMethod = "POST"
    request.timeoutInterval = 15
    request.setValue("application/json", forHTTPHeaderField: "content-type")
    request.httpBody = try JSONSerialization.data(withJSONObject: ["proof": Pairing.proof(code: code, fingerprint: fingerprint), "device": UIDevice.current.name])
    let (data, response): (Data, URLResponse)
    do { (data, response) = try await trial.session().data(for: request) } catch {
      throw Problem(message: "Couldn't reach \(name.isEmpty ? "your Mac" : name). Check it's on the same Wi-Fi and phone access is on.")
    }
    let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    guard (response as? HTTPURLResponse)?.statusCode == 200, let token = object["token"] as? String else {
      throw Problem(message: object["error"] as? String ?? "That code didn't work. Check the code on your Mac and try again.")
    }
    var paired = trial
    paired.secret = token
    paired.name = object["name"] as? String ?? name
    try await keep(paired)
  }

  /// Checks a connection answers before keeping it.
  private func keep(_ found: Connection) async throws {
    let state = try await send("accountState", [:], via: found, session: nil)
    mail = ((try? JSONSerialization.jsonObject(with: state)) as? [String: Any])?["mail"] as? String
    connection = found
    if let name = found.name { mac = name }
    Vault.set(String(data: try JSONEncoder().encode(found), encoding: .utf8), for: "connection")
  }

  func forgetMac() {
    stop()
    connection = nil
    session = nil
    user = nil
    mac = nil
    Vault.set(nil, for: "connection")
    Vault.set(nil, for: "session")
  }

  func readMail() async {
    guard let data = try? await call("accountState") else { return }
    mail = ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["mail"] as? String
  }

  func signIn(email: String, password: String) async throws -> SignInStep {
    var input: [String: Any] = ["email": email, "password": password]
    if let trusted = Vault.get("trusted:\(email.lowercased())") { input["trusted"] = trusted }
    return try await finish(try await call("signIn", input), email: email)
  }

  func verify(challenge: String, code: String, email: String) async throws {
    _ = try await finish(try await call("verifyCode", ["challenge": challenge, "code": code, "trustDevice": true]), email: email)
  }

  func resend(challenge: String) async throws {
    _ = try await call("resendCode", ["challenge": challenge])
  }

  private func finish(_ data: Data, email: String) async throws -> SignInStep {
    let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    if let token = object["session"] as? String {
      if let trusted = object["trusted"] as? String { Vault.set(trusted, for: "trusted:\(email.lowercased())") }
      session = token
      Vault.set(token, for: "session")
      return .signedIn
    }
    guard let challenge = object["challenge"] as? String else { throw Problem(message: "SPECIALISE answered in a way this app doesn't understand.") }
    return .code(challenge: challenge, sentTo: object["sentTo"] as? String ?? "your email", app: (object["method"] as? String) == "app")
  }

  func signOut() async {
    _ = try? await call("signOut")
    stop()
    session = nil
    user = nil
    Vault.set(nil, for: "session")
  }

  // MARK: Live

  func start() {
    guard stream == nil, session != nil else { return }
    Task { await refresh() }
    stream = Task { [weak self] in await self?.listen() }
    // The Mac only measures itself while someone is watching, so keep asking.
    pulse = Task { [weak self] in
      while !Task.isCancelled {
        _ = try? await self?.call("watchMachine")
        try? await Task.sleep(for: .seconds(15))
      }
    }
  }

  func stop() {
    stream?.cancel(); stream = nil
    pulse?.cancel(); pulse = nil
    dayRefresh?.cancel(); dayRefresh = nil
    live = false
  }

  func refresh() async {
    do {
      let overview = try JSONDecoder().decode(Overview.self, from: try await call("overview"))
      chats = overview.chats.sorted { $0.updated > $1.updated }
      approvals = overview.approvals
      lost = nil
    } catch { note(error) }
    await loadToday()
    if user == nil, let data = try? await call("me") { user = try? JSONDecoder().decode(User.self, from: data) }
    if mac == nil, let data = try? await call("machineScan"), let scan = try? JSONDecoder().decode(Scan.self, from: data) {
      mac = scan.hardware.chip.isEmpty ? scan.hardware.model : scan.hardware.chip
    }
  }

  func answer(_ approval: Approval, allow: Bool) async {
    approvals.removeAll { $0.id == approval.id }
    do { _ = try await call("answer", ["id": approval.id, "decision": allow ? "once" : "deny"]) } catch {
      note(error)
      await refresh()
    }
  }

  private func loadToday() async {
    guard let data = try? await call("days", ["count": 1]), let days = try? JSONDecoder().decode([Day].self, from: data) else { return }
    today = days.last
  }

  private func listen() async {
    var wait: Double = 1
    while !Task.isCancelled, let connection, let session {
      do {
        var request = URLRequest(url: connection.live)
        sign(&request, via: connection, session: session)
        request.timeoutInterval = 90
        let (bytes, response) = try await connection.session().bytes(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 {
          let answer = try? await JSONDecoder().decode(Answer.self, from: bytes.lines.reduce(into: "") { $0 += $1 }.data(using: .utf8) ?? Data())
          if connection.kind == .paired && answer?.code == nil { unpaired(); return }
          signedOut(); return
        }
        guard status == 200 else { throw Problem(message: "The Mac answered \(status).") }
        live = true
        lost = nil
        wait = 1
        await refresh()
        for try await line in bytes.lines where line.hasPrefix("data:") {
          handle(Data(line.dropFirst(5).utf8))
        }
        live = false
      } catch {
        live = false
        if Task.isCancelled { return }
        lost = "Can't reach your Mac. Trying again…"
      }
      try? await Task.sleep(for: .seconds(wait))
      wait = min(wait * 2, 20)
    }
  }

  private func handle(_ data: Data) {
    let decoder = JSONDecoder()
    guard let kind = try? decoder.decode(Kind.self, from: data) else { return }
    switch kind.type {
    case "machine":
      guard let one = try? decoder.decode(Machine.self, from: data) else { return }
      sample = one.sample
      cpu = Array((cpu + [one.sample.cpu]).suffix(40))
    case "chat":
      guard let one = try? decoder.decode(ChatMessage.self, from: data) else { return }
      chats.removeAll { $0.id == one.chat.id }
      chats.insert(one.chat, at: 0)
      laterLoadToday()
    case "chat_removed":
      guard let one = try? decoder.decode(Removed.self, from: data) else { return }
      chats.removeAll { $0.id == one.id }
    case "approvals":
      guard let one = try? decoder.decode(Approvals.self, from: data) else { return }
      approvals = one.approvals
    default:
      break
    }
  }

  /// Tokens and runs change with every step; ask for today's totals at most every few seconds.
  private func laterLoadToday() {
    guard dayRefresh == nil else { return }
    dayRefresh = Task { [weak self] in
      try? await Task.sleep(for: .seconds(3))
      await self?.loadToday()
      self?.dayRefresh = nil
    }
  }

  private func note(_ error: Error) {
    if (error as? Problem)?.code == "signed_out" { signedOut() } else { lost = error.localizedDescription }
  }

  private func signedOut() {
    stop()
    session = nil
    Vault.set(nil, for: "session")
  }

  // MARK: Requests

  @discardableResult
  private func call(_ name: String, _ input: [String: Any] = [:]) async throws -> Data {
    guard let connection else { throw Problem(message: "Connect to your Mac first.") }
    do { return try await send(name, input, via: connection, session: session) } catch let problem as Problem where problem.code == "signed_out" && name != "signIn" {
      signedOut()
      throw problem
    }
  }

  private func send(_ name: String, _ input: [String: Any], via connection: Connection, session: String?) async throws -> Data {
    var request = URLRequest(url: connection.api(name))
    request.httpMethod = "POST"
    request.timeoutInterval = 20
    sign(&request, via: connection, session: session)
    request.setValue("application/json", forHTTPHeaderField: "content-type")
    request.httpBody = try JSONSerialization.data(withJSONObject: input)
    let data: Data, response: URLResponse
    do { (data, response) = try await connection.session().data(for: request) } catch {
      throw Problem(message: "Can't reach your Mac. Check SPECIALISE is open and this phone is on the same network.")
    }
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    if status == 200 { return data }
    let answer = try? JSONDecoder().decode(Answer.self, from: data)
    if status == 401 && answer?.code == nil {
      if connection.kind == .paired, self.connection == connection { unpaired() }
      throw Problem(message: connection.kind == .paired ? (answer?.error ?? "This phone isn't paired any more. Pair it again from your Mac.")
        : "That link has expired. Copy the new one SPECIALISE shows on your Mac.")
    }
    throw Problem(message: answer?.error ?? "Your Mac answered \(status).", code: answer?.code)
  }

  /// The Mac forgot this phone: go back to pairing.
  private func unpaired() {
    forgetMac()
    lost = nil
  }

  private func sign(_ request: inout URLRequest, via connection: Connection, session: String?) {
    request.setValue("Bearer \(connection.secret)", forHTTPHeaderField: "authorization")
    if let session { request.setValue(session, forHTTPHeaderField: "x-specialise-session") }
    // Shown in the account's session list on the Mac.
    request.setValue("SPECIALISE-iPhone/0.1 (iPhone; iOS)", forHTTPHeaderField: "user-agent")
  }
}

// MARK: - Keychain

/// The link and session are secrets, so they live in the keychain, only on this device.
enum Vault {
  private static let service = "app.specialise.mobile"

  static func get(_ name: String) -> String? {
    let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: name,
                                kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
    var result: AnyObject?
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
    return String(data: data, encoding: .utf8)
  }

  static func set(_ value: String?, for name: String) {
    let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: name]
    SecItemDelete(query as CFDictionary)
    guard let value else { return }
    var add = query
    add[kSecValueData as String] = Data(value.utf8)
    add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    SecItemAdd(add as CFDictionary, nil)
  }
}
