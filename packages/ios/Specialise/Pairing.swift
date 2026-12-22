// How the phone reaches the Mac: the private link on the Mac itself, or a paired, pinned connection
// over the local network. The protocol is in PAIRING.md.
import CryptoKit
import Foundation
import Network
import Observation

/// Where SPECIALISE is, and the secret that opens it.
struct Connection: Codable, Equatable {
  enum Kind: String, Codable { case local, paired }
  var kind: Kind
  var base: URL
  /// The launch key from the private link, or this phone's device token.
  var secret: String
  /// The Mac's certificate, pinned. Paired connections only.
  var fingerprint: String?
  var name: String?

  func api(_ method: String) -> URL { base.appending(path: kind == .local ? "api/\(method)" : "phone/api/\(method)") }
  var live: URL { base.appending(path: kind == .local ? "api/live" : "phone/live") }

  /// The link SPECIALISE prints on the Mac, like http://127.0.0.1:10467/#key=…
  static func local(_ text: String) -> Connection? {
    guard let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)), let scheme = url.scheme?.lowercased(),
          scheme == "http" || scheme == "https", let host = url.host, let fragment = url.fragment else { return nil }
    let key = fragment.split(separator: "&").first { $0.hasPrefix("key=") }.map { String($0.dropFirst(4)) } ?? ""
    guard key.count >= 20 else { return nil }
    var parts = URLComponents()
    parts.scheme = scheme
    parts.host = host
    parts.port = url.port
    return parts.url.map { Connection(kind: .local, base: $0, secret: key) }
  }

  /// One URL session per connection, so a paired one only ever trusts the Mac's own certificate.
  @MainActor func session() -> URLSession {
    guard kind == .paired, let fingerprint else { return .shared }
    if let cached = Self.sessions[fingerprint] { return cached }
    let made = URLSession(configuration: .ephemeral, delegate: Pinning(fingerprint: fingerprint), delegateQueue: nil)
    Self.sessions[fingerprint] = made
    return made
  }
  @MainActor private static var sessions: [String: URLSession] = [:]
}

/// specialise://pair?h=<ip>&p=<port>&c=<code>&f=<fingerprint>&n=<name>, from the QR code on the Mac.
struct PairLink: Equatable {
  let host: String
  let port: Int
  let code: String
  let fingerprint: String
  let name: String

  static func parse(_ text: String) -> PairLink? {
    guard let parts = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
          parts.scheme?.lowercased() == "specialise", parts.host == "pair" else { return nil }
    let value = { (key: String) in parts.queryItems?.first { $0.name == key }?.value ?? "" }
    guard !value("h").isEmpty, let port = Int(value("p")), (1...65_535).contains(port),
          value("c").count == 6, value("f").count == 64 else { return nil }
    return PairLink(host: value("h"), port: port, code: value("c"), fingerprint: value("f").lowercased(), name: value("n"))
  }
}

enum Pairing {
  /// Proves the phone knows the code without sending it, bound to the certificate the phone actually sees.
  static func proof(code: String, fingerprint: String) -> String {
    let mac = HMAC<SHA256>.authenticationCode(for: Data(fingerprint.utf8), using: SymmetricKey(data: Data(code.utf8)))
    return mac.map { String(format: "%02x", $0) }.joined()
  }

  /// Whether a host can only be on the local network: a private or link-local address, or a .local name.
  static func isLocal(_ host: String) -> Bool {
    var text = host.lowercased()
    if text.hasPrefix("["), text.hasSuffix("]") { text = String(text.dropFirst().dropLast()) }
    if text.contains(":") {
      guard let address = IPv6Address(String(text.prefix { $0 != "%" })) else { return false }
      let bytes = [UInt8](address.rawValue)
      return (bytes[0] == 0xfe && bytes[1] & 0xc0 == 0x80) || bytes[0] & 0xfe == 0xfc
    }
    let parts = text.split(separator: ".", omittingEmptySubsequences: false)
    // Plain dotted decimal only: a leading zero would be read as octal when connecting.
    let numbers = parts.compactMap { part in UInt8(part).flatMap { String($0) == part ? $0 : nil } }
    if parts.count == 4 && numbers.count == 4 {
      let (a, b) = (numbers[0], numbers[1])
      return a == 10 || (a == 172 && (16...31).contains(b)) || (a == 192 && b == 168) || (a == 169 && b == 254) || (a == 100 && (64...127).contains(b))
    }
    let name = text.hasSuffix(".") ? String(text.dropLast()) : text
    return name.hasSuffix(".local") && name.count > 6 && name.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == ".") }
  }

  static func base(host: String, port: Int) -> URL? {
    var parts = URLComponents()
    parts.scheme = "https"
    parts.host = host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host
    parts.port = port
    return parts.url
  }
}

/// Accepts exactly one certificate: the Mac's, by its SHA-256.
final class Pinning: NSObject, URLSessionDelegate, Sendable {
  let fingerprint: String
  init(fingerprint: String) { self.fingerprint = fingerprint }

  func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge) async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
    guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
          let trust = challenge.protectionSpace.serverTrust,
          let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first else { return (.cancelAuthenticationChallenge, nil) }
    let seen = SHA256.hash(data: SecCertificateCopyData(leaf) as Data).map { String(format: "%02x", $0) }.joined()
    return seen == fingerprint ? (.useCredential, URLCredential(trust: trust)) : (.cancelAuthenticationChallenge, nil)
  }
}

// MARK: - Finding Macs on this Wi-Fi

struct NearbyMac: Identifiable, Hashable {
  let id: String
  let name: String
  let fingerprint: String
  let endpoint: NWEndpoint
}

/// Lists Macs running SPECIALISE with phone access on, from their Bonjour adverts.
@MainActor @Observable
final class Nearby {
  private(set) var macs: [NearbyMac] = []
  private(set) var searching = false
  /// Why nothing can be found, such as Local Network access being off.
  private(set) var trouble: String?
  private var browser: NWBrowser?
  private var retry: Task<Void, Never>?

  func start() {
    guard browser == nil else { return }
    let browser = NWBrowser(for: .bonjourWithTXTRecord(type: "_specialise._tcp", domain: nil), using: .tcp)
    browser.browseResultsChangedHandler = { [weak self] results, _ in
      let found: [NearbyMac] = results.compactMap { result in
        guard case let .service(name, _, _, _) = result.endpoint, case let .bonjour(txt) = result.metadata,
              let fingerprint = txt["fp"], fingerprint.count == 64 else { return nil }
        return NearbyMac(id: name, name: name, fingerprint: fingerprint.lowercased(), endpoint: result.endpoint)
      }
      Task { @MainActor in self?.macs = found.sorted { $0.name < $1.name } }
    }
    browser.stateUpdateHandler = { [weak self, weak browser] state in
      Task { @MainActor in
        // Late news from a browser that has been replaced or stopped is ignored.
        guard let self, let browser, self.browser === browser else { return }
        switch state {
        case .ready:
          self.searching = true
          self.trouble = nil
        case .waiting:
          self.searching = false
          self.trouble = "SPECIALISE can't look for your Mac. Check that Wi-Fi is on and Local Network is allowed for this app in Settings."
        case .failed:
          self.searching = false
          self.trouble = "Searching this Wi-Fi failed. If it keeps happening, check that Local Network is allowed for this app in Settings."
          browser.cancel()
          self.browser = nil
          self.retry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(3))
            if !Task.isCancelled { self?.start() }
          }
        default: break
        }
      }
    }
    browser.start(queue: .main)
    self.browser = browser
  }

  func stop() {
    retry?.cancel()
    retry = nil
    browser?.cancel()
    browser = nil
    searching = false
  }

  /// Turns a Bonjour name into an IPv4 address and port.
  static func resolve(_ mac: NearbyMac) async throws -> (host: String, port: Int) {
    let parameters = NWParameters.tcp
    (parameters.defaultProtocolStack.internetProtocol as? NWProtocolIP.Options)?.version = .v4
    let connection = NWConnection(to: mac.endpoint, using: parameters)
    defer { connection.cancel() }
    return try await withCheckedThrowingContinuation { (done: CheckedContinuation<(host: String, port: Int), Error>) in
      let once = Once()
      connection.stateUpdateHandler = { state in
        switch state {
        case .ready:
          if case let .hostPort(host, port) = connection.currentPath?.remoteEndpoint {
            let text: String
            switch host {
            case let .ipv4(address): text = "\(address)"
            case let .ipv6(address): text = "\(address)"
            case let .name(name, _): text = name
            @unknown default: text = "\(host)"
            }
            once.run { done.resume(returning: (text.split(separator: "%").first.map(String.init) ?? text, Int(port.rawValue))) }
          } else {
            once.run { done.resume(throwing: Problem(message: "Couldn't find that Mac's address.")) }
          }
        case .failed, .waiting:
          once.run { done.resume(throwing: Problem(message: "Couldn't reach that Mac. Check it's on the same Wi-Fi.")) }
        default: break
        }
      }
      connection.start(queue: .global())
      DispatchQueue.global().asyncAfter(deadline: .now() + 8) {
        once.run { done.resume(throwing: Problem(message: "That Mac didn't answer. Check it's on the same Wi-Fi.")) }
      }
    }
  }
}

/// Resumes a continuation once, whichever callback comes first.
private final class Once: @unchecked Sendable {
  private var done = false
  private let lock = NSLock()
  func run(_ work: () -> Void) {
    lock.lock(); defer { lock.unlock() }
    guard !done else { return }
    done = true
    work()
  }
}
